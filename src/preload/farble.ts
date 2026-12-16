// Fingerprinting protection that runs in the page's main world ("farbling", after Brave).
//
// `installFarbling` is handed to contextBridge.executeInMainWorld by the page preload
// (src/preload/page.ts). Electron serialises it to source and runs it in the page's own world
// before any page script, so it must be completely self-contained: it may not refer to anything
// outside its own body (no imports, no module-level helpers). Everything it needs is defined
// inside, and every built-in it relies on is captured before the page can change it.
//
// What it does, with the per-site key main derived for this frame (HMAC-SHA256 of a per-session
// secret and the top-level site; the secret never reaches the renderer):
//   - canvas readback (toDataURL, toBlob, getImageData, OffscreenCanvas convertToBlob): a few
//     pixels change by one shade, at positions picked by a PRNG seeded from the key and the image;
//   - WebGL readPixels: the same; the unmasked GPU vendor/renderer report a common pair;
//   - audio readback (AudioBuffer getChannelData/copyFromChannel, AnalyserNode getters): noise
//     around -80 dB, deterministic for the key;
//   - hardwareConcurrency 4 or 8, deviceMemory 8, screen = the window's size, no Battery API,
//     no gamepads, WebGPU adapter info reports the same common GPU;
//   - in 'strict', canvas and WebGL readback become a noise image and the GPU name is hidden;
//   - always (even with protection off): navigator.userAgentData reports stable Chrome's brands,
//     matching the request headers; with "common language", navigator.language(s) is en-US.
// Nothing is collected or sent: the only message out is `report(n)`, a count of randomised calls.
//
// Patched functions are Proxies over the real ones, so name, length, property layout and
// `typeof` are unchanged, and Function.prototype.toString answers for the real function.
// A determined script can still tell that something is patched (for example from stack traces
// or timing); it cannot read the real values, and the values differ between sites and sessions.
//
// The noise generator is a plain, non-cryptographic PRNG (sfc32) seeded from the per-site key.
// Its output is meant to be seen; unlinkability rests on HMAC-SHA256 in main (node:crypto).

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface FarbleBrand {
  brand: string;
  version: string;
}

export interface FarbleConfig {
  level: 'off' | 'standard' | 'strict';
  /** 64 hex characters, per site and session. Empty when level is 'off'. */
  key: string;
  gpu: { vendor: string; renderer: string; wgVendor: string; wgArch: string };
  /** Present en-US as the only language. */
  lang: boolean;
  ua: { brands: FarbleBrand[]; fullVersionList: FarbleBrand[]; uaFullVersion: string } | null;
  /** The tab's size, for cross-origin frames that cannot read the top window's. */
  view: { w: number; h: number };
  /** Tests only: return the pure noise functions without touching any global. */
  kitOnly?: boolean;
}

export interface FarbleKit {
  seed(key: string, salt: number): Uint32Array;
  rand(state: Uint32Array): number;
  hashBytes(data: ArrayLike<number>, w: number, h: number): number;
  farblePixels(data: Uint8Array | Uint8ClampedArray, w: number, h: number, key: string, strict: boolean, minPixels: number): number;
  farbleAudio(data: Float32Array, key: string): void;
  farbleFloatFreq(data: Float32Array, key: string): void;
  farbleBytes(data: Uint8Array, key: string): void;
  hardwareConcurrency(real: number): number;
}

export function installFarbling(cfg: FarbleConfig, report: ((n: number) => void) | null): FarbleKit | undefined {
  'use strict';

  // ── pure noise kit ──────────────────────────────────────────────────────────────────────
  const imul = Math.imul;
  const parseHex = (s: string, i: number): number => {
    const v = Number.parseInt(s.slice(i * 8, i * 8 + 8), 16);
    return Number.isFinite(v) ? v >>> 0 : 0x9e3779b9;
  };
  /** splitmix32 step, to spread a 32-bit value over the state. */
  const mix = (x: number): number => {
    x = (x + 0x9e3779b9) >>> 0;
    x = imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
    x = imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
    return (x ^ (x >>> 16)) >>> 0;
  };
  function seed(key: string, salt: number): Uint32Array {
    const s = new Uint32Array(4);
    // Both halves of the 256-bit key go through different mixing, so no key pattern cancels out.
    for (let i = 0; i < 4; i++) s[i] = mix((parseHex(key, i) ^ mix((parseHex(key, i + 4) ^ mix((salt + i) >>> 0)) >>> 0)) >>> 0);
    for (let i = 0; i < 12; i++) rand(s); // warm up
    return s;
  }
  /** sfc32: returns a float in [0, 1). */
  function rand(s: Uint32Array): number {
    const a = s[0]!, b = s[1]!, c = s[2]!, d = s[3]!;
    const t = (((a + b) >>> 0) + d) >>> 0;
    s[3] = (d + 1) >>> 0;
    s[0] = (b ^ (b >>> 9)) >>> 0;
    s[1] = (c + (c << 3)) >>> 0;
    const r = ((c << 21) | (c >>> 11)) >>> 0;
    s[2] = (r + t) >>> 0;
    return t / 4294967296;
  }
  /** FNV-1a over at most ~4096 evenly spaced bytes, plus the dimensions. */
  function hashBytes(data: ArrayLike<number>, w: number, h: number): number {
    let x = 0x811c9dc5;
    x = imul(x ^ (w >>> 0), 16777619) >>> 0;
    x = imul(x ^ (h >>> 0), 16777619) >>> 0;
    const n = data.length;
    const step = n > 4096 ? Math.floor(n / 4096) : 1;
    for (let i = 0; i < n; i += step) x = imul(x ^ (data[i]! & 0xff), 16777619) >>> 0;
    return x >>> 0;
  }
  /**
   * Change a few pixels by one shade (lowest bit of R, G or B of opaque pixels), at positions
   * drawn from the key and the image. Reads smaller than `minPixels` are left alone (colour
   * pickers and GPU picking read single pixels and need them exact). 'strict' replaces the
   * whole image with noise that depends only on the key and the size. Returns pixels changed.
   */
  function farblePixels(data: Uint8Array | Uint8ClampedArray, w: number, h: number, key: string, strict: boolean, minPixels: number): number {
    const n = Math.floor(data.length / 4);
    if (!n || !key) return 0;
    if (strict) {
      const s = seed(key, mix(w) ^ mix(h + 0x5bd1e995));
      for (let i = 0; i < n * 4; i++) data[i] = (i & 3) === 3 ? 255 : Math.floor(rand(s) * 256);
      return n;
    }
    if (n < minPixels) return 0;
    const s = seed(key, hashBytes(data, w, h));
    const want = Math.min(n, Math.max(8, Math.ceil(n / 2000)));
    let changed = 0;
    for (let tries = 0; tries < want * 6 && changed < want; tries++) {
      const p = Math.floor(rand(s) * n) * 4;
      const ch = Math.floor(rand(s) * 3);
      const alpha = data[p + 3]!;
      // Opaque pixels first: a semi-transparent one may lose a one-shade change to premultiplication.
      if (alpha === 255 || (alpha > 0 && tries >= want * 3)) {
        data[p + ch] = data[p + ch]! ^ 1;
        changed++;
      }
    }
    return changed;
  }
  /** Multiply each sample by 1 ± 1e-4 (about -80 dB), the same sequence for the same key. */
  function farbleAudio(data: Float32Array, key: string): void {
    if (!key) return;
    const s = seed(key, 0xa0d10);
    for (let i = 0; i < data.length; i++) {
      const r = rand(s);
      const v = data[i]!;
      if (v !== 0) data[i] = v * (1 + (r - 0.5) * 2e-4);
    }
  }
  function farbleFloatFreq(data: Float32Array, key: string): void {
    if (!key) return;
    const s = seed(key, 0xf4e9);
    for (let i = 0; i < data.length; i++) {
      const r = rand(s);
      const v = data[i]!;
      if (Number.isFinite(v)) data[i] = v + (r - 0.5) * 1e-3;
    }
  }
  /** Byte analyser data: flip the lowest bit of a few non-silent, non-saturated bins. */
  function farbleBytes(data: Uint8Array, key: string): void {
    if (!key || !data.length) return;
    const s = seed(key, 0xb17e);
    const want = Math.max(1, Math.ceil(data.length / 64));
    for (let k = 0; k < want; k++) {
      const p = Math.floor(rand(s) * data.length);
      const v = data[p]!;
      if (v > 0 && v < 255) data[p] = v ^ 1;
    }
  }
  const hardwareConcurrency = (real: number): number => (real > 4 ? 8 : 4);

  const kit: FarbleKit = { seed, rand, hashBytes, farblePixels, farbleAudio, farbleFloatFreq, farbleBytes, hardwareConcurrency };
  if (cfg.kitOnly) return kit;

  // ── captured built-ins (before any page script can replace them) ──────────────────────────
  const top0: any = globalThis;
  const RA: (f: any, t: any, a: ArrayLike<any>) => any = Reflect.apply;
  const P = Proxy;
  const gOPD = Object.getOwnPropertyDescriptor;
  const dP = Object.defineProperty;
  const freeze = Object.freeze;
  const WM = WeakMap;
  const WS = WeakSet;
  const natives: WeakMap<object, unknown> = new WM();
  const installed: WeakSet<object> = new WS();
  const level = cfg.level;
  const strict = level === 'strict';
  const key = cfg.key;
  const on = level !== 'off' && !!key;
  /** Reads below this many pixels stay exact in 'standard'. */
  const MIN_PIXELS = strict ? 1 : 256;
  const UNMASKED_VENDOR = 0x9245;
  const UNMASKED_RENDERER = 0x9246;
  const origToString = Function.prototype.toString;
  const NAMELESS_NATIVE = 'function () { [native code] }';
  const setTimeoutOrig = top0.setTimeout;

  // ── counting (numbers only) ──────────────────────────────────────────────────────────────
  let pending = 0;
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    const n = pending;
    pending = 0;
    try {
      if (n > 0 && report) report(n);
    } catch {
      /* the isolated world went away (frame closing) */
    }
  };
  const hit = () => {
    pending++;
    if (!scheduled && report && typeof setTimeoutOrig === 'function') {
      scheduled = true;
      try {
        RA(setTimeoutOrig, top0, [flush, 500]);
      } catch {
        scheduled = false;
      }
    }
  };

  // ── patch helpers ────────────────────────────────────────────────────────────────────────
  function wrapMethod(obj: any, name: string, fn: (t: any, th: any, a: any[]) => any): void {
    if (!obj) return;
    const d = gOPD(obj, name);
    if (!d || typeof d.value !== 'function') return;
    const orig = d.value;
    const p = new P(orig, { apply: (t: any, th: any, a: any[]) => fn(t, th, a) });
    natives.set(p, orig);
    dP(obj, name, { value: p, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable });
  }
  function wrapGetter(obj: any, name: string, fn: (t: any, th: any, a: any[]) => any): void {
    if (!obj) return;
    const d = gOPD(obj, name);
    if (!d || typeof d.get !== 'function') return;
    const orig = d.get;
    const p = new P(orig, { apply: (t: any, th: any, a: any[]) => fn(t, th, a) });
    natives.set(p, orig);
    dP(obj, name, { get: p, set: d.set, enumerable: d.enumerable, configurable: d.configurable });
  }
  function wrapSetter(obj: any, name: string, after: () => void): void {
    if (!obj) return;
    const d = gOPD(obj, name);
    if (!d || typeof d.set !== 'function') return;
    const orig = d.set;
    const p = new P(orig, {
      apply: (t: any, th: any, a: any[]) => {
        const r = RA(t, th, a);
        after();
        return r;
      },
    });
    natives.set(p, orig);
    dP(obj, name, { get: d.get, set: p, enumerable: d.enumerable, configurable: d.configurable });
  }
  const getterOf = (obj: any, name: string): any => {
    const d = obj ? gOPD(obj, name) : undefined;
    return d && typeof d.get === 'function' ? d.get : null;
  };

  // ── one realm (the page's window, or a same-origin frame or popup reached from it) ─────────
  function install(win: any): void {
    if (!win || installed.has(win)) return;
    let canvasProto: any;
    try {
      canvasProto = win.HTMLCanvasElement && win.HTMLCanvasElement.prototype;
      // Another instance of this script already patched this realm (its own preload ran): leave it.
      const td = canvasProto && gOPD(canvasProto, 'toDataURL');
      if (td && typeof td.value === 'function' && !natives.has(td.value) && RA(origToString, td.value, []) === NAMELESS_NATIVE) {
        installed.add(win);
        return;
      }
    } catch {
      return; // cross-origin: not ours to patch (its own preload does that)
    }
    installed.add(win);

    // toString answers for the real function behind every Proxy made here.
    wrapMethod(win.Function && win.Function.prototype, 'toString', (t, th, a) => RA(t, natives.has(th) ? natives.get(th) : th, a));

    // Same-origin frames created by script (about:blank, srcdoc, document.write) get no preload
    // of their own in time: patch them from here before the page can reach them.
    const patchFrame = (w: any) => {
      try {
        if (w && w !== win && !installed.has(w)) {
          void w.document; // throws for cross-origin windows
          install(w);
        }
      } catch {
        /* cross-origin */
      }
    };
    const lengthGet = getterOf(win, 'length');
    const scanFrames = () => {
      try {
        const n = lengthGet ? RA(lengthGet, win, []) : 0;
        for (let i = 0; i < n; i++) patchFrame(win[i]);
      } catch {
        /* ignore */
      }
    };
    for (const ctor of ['HTMLIFrameElement', 'HTMLFrameElement', 'HTMLObjectElement']) {
      const proto = win[ctor] && win[ctor].prototype;
      wrapGetter(proto, 'contentWindow', (t, th, a) => {
        const w = RA(t, th, a);
        patchFrame(w);
        return w;
      });
      wrapGetter(proto, 'contentDocument', (t, th, a) => {
        const d = RA(t, th, a);
        if (d) patchFrame(d.defaultView);
        return d;
      });
    }
    const afterInsert = (t: any, th: any, a: any[]) => {
      const r = RA(t, th, a);
      scanFrames();
      return r;
    };
    const nodeP = win.Node && win.Node.prototype;
    for (const m of ['appendChild', 'insertBefore', 'replaceChild']) wrapMethod(nodeP, m, afterInsert);
    const elP = win.Element && win.Element.prototype;
    for (const m of ['append', 'prepend', 'before', 'after', 'replaceWith', 'replaceChildren', 'insertAdjacentElement', 'insertAdjacentHTML', 'setHTMLUnsafe']) wrapMethod(elP, m, afterInsert);
    const docP = win.Document && win.Document.prototype;
    for (const m of ['write', 'writeln', 'append', 'prepend', 'replaceChildren']) wrapMethod(docP, m, afterInsert);
    wrapMethod(win.DocumentFragment && win.DocumentFragment.prototype, 'append', afterInsert);
    wrapMethod(win.Range && win.Range.prototype, 'insertNode', afterInsert);
    wrapSetter(elP, 'innerHTML', scanFrames);
    wrapSetter(elP, 'outerHTML', scanFrames);
    wrapSetter(win.ShadowRoot && win.ShadowRoot.prototype, 'innerHTML', scanFrames);
    wrapMethod(win, 'open', (t, th, a) => {
      const w = RA(t, th, a);
      patchFrame(w);
      return w;
    });

    // User-Agent Client Hints: the same brands the request headers carry (stable Chrome).
    const ua = cfg.ua;
    const uadP = ua && win.NavigatorUAData && win.NavigatorUAData.prototype;
    if (ua && uadP) {
      const mk = (list: FarbleBrand[]) => {
        const arr = new win.Array();
        for (let i = 0; i < list.length; i++) {
          const o = new win.Object();
          o.brand = list[i]!.brand;
          o.version = list[i]!.version;
          arr[i] = o;
        }
        return arr;
      };
      const brands = win.Object.freeze(mk(ua.brands));
      const thenOrig = win.Promise.prototype.then;
      wrapGetter(uadP, 'brands', () => brands);
      wrapMethod(uadP, 'toJSON', (t, th, a) => {
        const v = RA(t, th, a);
        if (v && typeof v === 'object') v.brands = mk(ua.brands);
        return v;
      });
      wrapMethod(uadP, 'getHighEntropyValues', (t, th, a) =>
        RA(thenOrig, RA(t, th, a), [
          (v: any) => {
            if (v && typeof v === 'object') {
              if ('brands' in v) v.brands = mk(ua.brands);
              if ('fullVersionList' in v) v.fullVersionList = mk(ua.fullVersionList);
              if ('uaFullVersion' in v) v.uaFullVersion = ua.uaFullVersion;
            }
            return v;
          },
        ]),
      );
    }

    const navP = win.Navigator && win.Navigator.prototype;
    if (cfg.lang && navP) {
      const langs = win.Object.freeze(win.Array.of('en-US', 'en'));
      wrapGetter(navP, 'language', () => 'en-US');
      wrapGetter(navP, 'languages', () => langs);
    }

    if (!on) return;

    // ── canvas ──
    const ctx2dP = win.CanvasRenderingContext2D && win.CanvasRenderingContext2D.prototype;
    const offP = win.OffscreenCanvas && win.OffscreenCanvas.prototype;
    const offCtxP = win.OffscreenCanvasRenderingContext2D && win.OffscreenCanvasRenderingContext2D.prototype;
    const docCreate = docP && gOPD(docP, 'createElement')?.value;
    const getContext = canvasProto && gOPD(canvasProto, 'getContext')?.value;
    const offGetContext = offP && gOPD(offP, 'getContext')?.value;
    const setterOf = (obj: any, name: string): any => {
      const d = obj ? gOPD(obj, name) : undefined;
      return d && typeof d.set === 'function' ? d.set : null;
    };
    const cwSet = setterOf(canvasProto, 'width');
    const chSet = setterOf(canvasProto, 'height');
    const cwGet = getterOf(canvasProto, 'width');
    const chGet = getterOf(canvasProto, 'height');
    const owGet = getterOf(offP, 'width');
    const ohGet = getterOf(offP, 'height');
    const getImageData = ctx2dP && gOPD(ctx2dP, 'getImageData')?.value;
    const putImageData = ctx2dP && gOPD(ctx2dP, 'putImageData')?.value;
    const drawImage = ctx2dP && gOPD(ctx2dP, 'drawImage')?.value;
    const offGetImageData = offCtxP && gOPD(offCtxP, 'getImageData')?.value;
    const offPutImageData = offCtxP && gOPD(offCtxP, 'putImageData')?.value;
    const offDrawImage = offCtxP && gOPD(offCtxP, 'drawImage')?.value;
    const idDataGet = getterOf(win.ImageData && win.ImageData.prototype, 'data');
    const OffscreenCanvasCtor = win.OffscreenCanvas;
    const doc = win.document;

    /** A detached copy of `src` with its pixels farbled, or null to fall back to the original call. */
    const farbledCopy = (src: any, w: number, h: number, offscreen: boolean): any => {
      if (!w || !h) return null;
      let c: any, ctx: any, gid: any, pid: any, di: any;
      if (offscreen) {
        c = new OffscreenCanvasCtor(w, h);
        ctx = RA(offGetContext, c, ['2d']);
        gid = offGetImageData;
        pid = offPutImageData;
        di = offDrawImage;
      } else {
        c = RA(docCreate, doc, ['canvas']); // detached: never inserted, invisible to observers
        RA(cwSet, c, [w]);
        RA(chSet, c, [h]);
        ctx = RA(getContext, c, ['2d']);
        gid = getImageData;
        pid = putImageData;
        di = drawImage;
      }
      if (!ctx) return null;
      let img: any;
      if (strict) {
        img = RA(gid, ctx, [0, 0, w, h]);
      } else {
        RA(di, ctx, [src, 0, 0]);
        img = RA(gid, ctx, [0, 0, w, h]); // throws SecurityError for a tainted canvas: caller falls back
      }
      if (!farblePixels(RA(idDataGet, img, []), w, h, key, strict, 1)) return null; // whole-canvas exports: always
      RA(pid, ctx, [img, 0, 0]);
      return c;
    };
    const readback = (offscreen: boolean) => (t: any, th: any, a: any[]) => {
      let copy: any = null;
      try {
        const w = RA(offscreen ? owGet : cwGet, th, []);
        const h = RA(offscreen ? ohGet : chGet, th, []);
        copy = farbledCopy(th, w, h, offscreen);
      } catch {
        copy = null;
      }
      if (!copy) return RA(t, th, a); // also gives the page the real error for a tainted canvas
      hit();
      return RA(t, copy, a);
    };
    if (canvasProto && docCreate && getContext && getImageData && putImageData && drawImage && cwGet && chGet && cwSet && chSet && idDataGet) {
      wrapMethod(canvasProto, 'toDataURL', readback(false));
      wrapMethod(canvasProto, 'toBlob', readback(false));
    }
    if (offP && OffscreenCanvasCtor && offGetContext && offGetImageData && offPutImageData && offDrawImage && owGet && ohGet && idDataGet) {
      wrapMethod(offP, 'convertToBlob', readback(true));
    }
    const imageDataRead = (t: any, th: any, a: any[]) => {
      const img = RA(t, th, a);
      try {
        const sw = Math.abs(Number(a[2]) | 0);
        const sh = Math.abs(Number(a[3]) | 0);
        if (farblePixels(RA(idDataGet, img, []), sw, sh, key, strict, MIN_PIXELS)) hit();
      } catch {
        /* leave the real data */
      }
      return img;
    };
    if (idDataGet) {
      wrapMethod(ctx2dP, 'getImageData', imageDataRead);
      wrapMethod(offCtxP, 'getImageData', imageDataRead);
    }

    // ── WebGL ──
    const gpu = cfg.gpu;
    for (const name of ['WebGLRenderingContext', 'WebGL2RenderingContext']) {
      const glP = win[name] && win[name].prototype;
      if (!glP) continue;
      wrapMethod(glP, 'readPixels', (t, th, a) => {
        const r = RA(t, th, a);
        try {
          const dst = a[6];
          if (dst && typeof dst === 'object' && (dst instanceof win.Uint8Array || dst instanceof win.Uint8ClampedArray)) {
            const w = Math.abs(Number(a[2]) | 0);
            const h = Math.abs(Number(a[3]) | 0);
            const off = Number(a[7]) | 0;
            const view = off > 0 ? dst.subarray(off) : dst;
            const bytes = Math.min(view.length, w * h * 4);
            if (bytes >= 4 && farblePixels(view.subarray(0, bytes), w, h, key, strict, MIN_PIXELS)) hit();
          }
        } catch {
          /* leave the real data */
        }
        return r;
      });
      wrapMethod(glP, 'getParameter', (t, th, a) => {
        const p = a[0];
        if (p === UNMASKED_VENDOR || p === UNMASKED_RENDERER) {
          const real = RA(t, th, a);
          if (real === null || real === undefined) return real; // extension not enabled: real behaviour
          hit();
          if (strict) return null;
          return p === UNMASKED_VENDOR ? gpu.vendor : gpu.renderer;
        }
        return RA(t, th, a);
      });
      if (strict) {
        wrapMethod(glP, 'getExtension', (t, th, a) => {
          if (typeof a[0] === 'string' && a[0].toLowerCase() === 'webgl_debug_renderer_info') {
            hit();
            return null;
          }
          return RA(t, th, a);
        });
        wrapMethod(glP, 'getSupportedExtensions', (t, th, a) => {
          const list = RA(t, th, a);
          if (!list) return list;
          const out = new win.Array();
          for (let i = 0; i < list.length; i++) if (list[i] !== 'WEBGL_debug_renderer_info') out[out.length] = list[i];
          return out;
        });
      }
    }

    // ── WebGPU adapter info: the same common GPU (or nothing in strict) ──
    const infoP = win.GPUAdapterInfo && win.GPUAdapterInfo.prototype;
    if (infoP) {
      const fake: Record<string, string> = strict
        ? { vendor: '', architecture: '', device: '', description: '' }
        : { vendor: gpu.wgVendor, architecture: gpu.wgArch, device: '', description: '' };
      for (const k of ['vendor', 'architecture', 'device', 'description']) {
        wrapGetter(infoP, k, (t, th, a) => {
          const real = RA(t, th, a);
          if (real) hit();
          return fake[k];
        });
      }
    }

    // ── audio ──
    const abP = win.AudioBuffer && win.AudioBuffer.prototype;
    const getChannelData = abP && gOPD(abP, 'getChannelData')?.value;
    const farbledBuffers: WeakSet<object> = new WS();
    const farbleBuffer = (buf: any) => {
      if (farbledBuffers.has(buf)) return;
      farbledBuffers.add(buf);
      const chans = Number(buf.numberOfChannels) | 0;
      for (let c = 0; c < chans; c++) farbleAudio(RA(getChannelData, buf, [c]), key);
      hit();
    };
    if (getChannelData) {
      wrapMethod(abP, 'getChannelData', (t, th, a) => {
        const data = RA(t, th, a); // throws the real error for a bad channel
        try {
          farbleBuffer(th);
        } catch {
          /* leave the real data */
        }
        return data;
      });
      wrapMethod(abP, 'copyFromChannel', (t, th, a) => {
        try {
          farbleBuffer(th);
        } catch {
          /* leave the real data */
        }
        return RA(t, th, a);
      });
    }
    const anP = win.AnalyserNode && win.AnalyserNode.prototype;
    const analyser = (fn: (d: any, k: string) => void) => (t: any, th: any, a: any[]) => {
      const r = RA(t, th, a);
      try {
        fn(a[0], key);
        hit();
      } catch {
        /* leave the real data */
      }
      return r;
    };
    wrapMethod(anP, 'getFloatFrequencyData', analyser(farbleFloatFreq));
    wrapMethod(anP, 'getFloatTimeDomainData', analyser(farbleAudio));
    wrapMethod(anP, 'getByteFrequencyData', analyser(farbleBytes));
    wrapMethod(anP, 'getByteTimeDomainData', analyser(farbleBytes));

    // ── hardware ──
    if (navP) {
      wrapGetter(navP, 'hardwareConcurrency', (t, th, a) => hardwareConcurrency(Number(RA(t, th, a)) || 4));
      wrapGetter(navP, 'deviceMemory', () => 8);
      wrapMethod(navP, 'getGamepads', (t, th, a) => {
        const real = RA(t, th, a);
        const out = new win.Array();
        const n = real && typeof real.length === 'number' ? real.length : 4;
        for (let i = 0; i < n; i++) out[i] = null;
        return out;
      });
      try {
        delete navP.getBattery;
      } catch {
        /* not configurable */
      }
    }
    try {
      delete win.BatteryManager;
    } catch {
      /* not configurable */
    }

    // ── screen: the window's size; devicePixelRatio stays real ──
    const iwGet = getterOf(win, 'innerWidth');
    const ihGet = getterOf(win, 'innerHeight');
    const topGet = getterOf(win, 'top');
    const viewSize = (): [number, number] => {
      try {
        const t = topGet ? RA(topGet, win, []) : win;
        return [RA(iwGet, t, []) | 0, RA(ihGet, t, []) | 0];
      } catch {
        /* cross-origin top */
      }
      try {
        return [RA(iwGet, win, []) | 0, RA(ihGet, win, []) | 0];
      } catch {
        return [cfg.view.w | 0, cfg.view.h | 0];
      }
    };
    if (iwGet && ihGet) {
      const scrP = win.Screen && win.Screen.prototype;
      wrapGetter(scrP, 'width', () => viewSize()[0]);
      wrapGetter(scrP, 'availWidth', () => viewSize()[0]);
      wrapGetter(scrP, 'height', () => viewSize()[1]);
      wrapGetter(scrP, 'availHeight', () => viewSize()[1]);
      wrapGetter(scrP, 'availLeft', () => 0);
      wrapGetter(scrP, 'availTop', () => 0);
      wrapGetter(win, 'outerWidth', () => viewSize()[0]);
      wrapGetter(win, 'outerHeight', () => viewSize()[1]);
      for (const k of ['screenX', 'screenY', 'screenLeft', 'screenTop']) wrapGetter(win, k, () => 0);
    }
  }

  install(top0);
  return undefined;
}
