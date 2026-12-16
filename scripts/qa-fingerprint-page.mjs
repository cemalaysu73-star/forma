// The fingerprint test page for scripts/qa-guard.mjs: a first inline script that reads a canvas
// before anything else runs, canvas / WebGL / audio / hardware / screen / UA readouts, a
// script-created about:blank frame, a cross-site frame (the other loopback hostname) and a worker.
export const FP_PAGE = `<!doctype html><meta charset=utf-8><title>fp</title>
<script>
// First inline script: reads the canvas before anything else runs.
window.__early = (() => { const c = document.createElement('canvas'); c.width = 40; c.height = 20; const x = c.getContext('2d'); x.fillStyle = '#f60'; x.fillRect(0,0,40,20); x.fillStyle = '#069'; x.font = '11px Arial'; x.fillText('Fp', 2, 14); return c.toDataURL(); })();
</script>
<body><p>fingerprint test</p>
<script>
async function sha(buf) { const d = await crypto.subtle.digest('SHA-256', buf); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2,'0')).join('').slice(0,16); }
const enc = (s) => new TextEncoder().encode(s);
function drawCanvas(c) { c.width = 240; c.height = 60; const x = c.getContext('2d'); x.textBaseline = 'top'; x.font = '14px Arial'; x.fillStyle = '#f60'; x.fillRect(125,1,62,20); x.fillStyle = '#069'; x.fillText('Cwm fjordbank glyphs vext quiz, \u03A9\u2248\u00E7', 2, 15); x.fillStyle = 'rgba(102,204,0,0.7)'; x.fillText('Cwm fjordbank glyphs vext quiz, \u03A9\u2248\u00E7', 4, 17); x.beginPath(); x.arc(50,50,20,0,Math.PI*2); x.fill(); return x; }
async function canvasHashes(doc) {
  const c = doc.createElement('canvas'); const x = drawCanvas(c);
  const data = c.toDataURL(); const img = x.getImageData(0,0,c.width,c.height).data;
  return { dataURL: await sha(enc(data)), imageData: await sha(img.buffer) };
}
async function webgl() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 64;
  const gl = c.getContext('webgl', { preserveDrawingBuffer: true }); if (!gl) return { error: 'no webgl' };
  const vs = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(vs, 'attribute vec2 p; varying vec2 v; void main(){ v = p; gl_Position = vec4(p,0.,1.); }'); gl.compileShader(vs);
  const fs = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(fs, 'precision mediump float; varying vec2 v; void main(){ gl_FragColor = vec4(v*0.5+0.5, sin(v.x*7.)*0.5+0.5, 1.); }'); gl.compileShader(fs);
  const pr = gl.createProgram(); gl.attachShader(pr, vs); gl.attachShader(pr, fs); gl.linkProgram(pr); gl.useProgram(pr);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, 0,1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0); gl.drawArrays(gl.TRIANGLES, 0, 3);
  const px = new Uint8Array(64*64*4); gl.readPixels(0,0,64,64,gl.RGBA,gl.UNSIGNED_BYTE,px);
  const one = new Uint8Array(4); gl.readPixels(10,10,1,1,gl.RGBA,gl.UNSIGNED_BYTE,one);
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return { readPixels: await sha(px.buffer), onePixel: [...one].join(','), dataURL: await sha(enc(c.toDataURL())), vendor: dbg && gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL), renderer: dbg && gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL), precision: JSON.stringify(gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)) };
}
async function audio() {
  const ctx = new OfflineAudioContext(1, 44100, 44100); const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 10000;
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -50; comp.knee.value = 40; comp.ratio.value = 12; comp.attack.value = 0; comp.release.value = 0.25;
  o.connect(comp); comp.connect(ctx.destination); o.start(0);
  const buf = await ctx.startRendering(); const d = buf.getChannelData(0);
  let sum = 0; for (let i = 4500; i < 5000; i++) sum += Math.abs(d[i]);
  const copy = new Float32Array(100); buf.copyFromChannel(copy, 0, 4500);
  return { sum: String(sum), hash: await sha(d.slice().buffer), copyHash: await sha(copy.buffer) };
}
async function worker() {
  const src = 'onmessage = async () => { let c = null; try { const oc = new OffscreenCanvas(60,20); const x = oc.getContext("2d"); x.fillStyle="#f60"; x.fillRect(0,0,60,20); x.fillStyle="#069"; x.font="11px Arial"; x.fillText("worker",2,14); const b = await oc.convertToBlob(); const a = await b.arrayBuffer(); const d = await crypto.subtle.digest("SHA-256", a); c = [...new Uint8Array(d)].map(b=>b.toString(16).padStart(2,"0")).join("").slice(0,16); } catch (e) { c = String(e); } postMessage({ hc: navigator.hardwareConcurrency, canvas: c, ua: navigator.userAgent, brands: navigator.userAgentData && navigator.userAgentData.brands.map(b=>b.brand).join("|") }); };';
  const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  return new Promise((r) => { w.onmessage = (e) => { r(e.data); w.terminate(); }; w.postMessage(1); setTimeout(() => r('timeout'), 4000); });
}
window.__frameMsg = new Promise((r) => addEventListener('message', (e) => { if (e.data && e.data.frameCanvas) r(e.data); }));
window.run = async () => {
  const f = document.createElement('iframe'); document.body.appendChild(f);
  const ifr = await canvasHashes(f.contentDocument);
  const ifrToString = f.contentWindow.Function.prototype.toString.call(f.contentWindow.HTMLCanvasElement.prototype.toDataURL);
  const out = {
    early: await sha(enc(window.__early)),
    canvas: await canvasHashes(document), iframeBlank: ifr, webgl: await webgl(), audio: await audio(),
    hc: navigator.hardwareConcurrency, dm: navigator.deviceMemory, battery: 'getBattery' in navigator, gamepads: JSON.stringify(navigator.getGamepads()),
    screen: [screen.width, screen.height, screen.availWidth, screen.availHeight, outerWidth, outerHeight, innerWidth, innerHeight, screenX, devicePixelRatio].join(','),
    toString: Function.prototype.toString.call(HTMLCanvasElement.prototype.toDataURL), toStringOfToString: Function.prototype.toString.call(Function.prototype.toString),
    ifrToString, name: HTMLCanvasElement.prototype.toDataURL.name + '/' + HTMLCanvasElement.prototype.toDataURL.length,
    ownKeys: Object.getOwnPropertyNames(HTMLCanvasElement.prototype.toDataURL).join(','),
    globals: Object.keys(window).filter(k => !['__early','run','sha','enc','drawCanvas','canvasHashes','webgl','audio','worker'].includes(k)).join(','),
    brands: navigator.userAgentData.brands.map(b => b.brand + ' ' + b.version).join('|'), ua: navigator.userAgent, langs: navigator.languages.join(','),
    hev: JSON.stringify((await navigator.userAgentData.getHighEntropyValues(['fullVersionList'])).fullVersionList),
    worker: await worker(),
    xoFrame: await Promise.race([window.__frameMsg, new Promise((r) => setTimeout(() => r('timeout'), 4000))]),
  };
  return out;
};
</script>
<iframe id="xo" src="__OTHER__/fp-frame"></iframe>`;

export const FP_FRAME = `<!doctype html><meta charset=utf-8><script>
function drawCanvas(c) { c.width = 240; c.height = 60; const x = c.getContext('2d'); x.textBaseline = 'top'; x.font = '14px Arial'; x.fillStyle = '#f60'; x.fillRect(125,1,62,20); x.fillStyle = '#069'; x.fillText('Cwm fjordbank glyphs vext quiz, \u03A9\u2248\u00E7', 2, 15); x.fillStyle = 'rgba(102,204,0,0.7)'; x.fillText('Cwm fjordbank glyphs vext quiz, \u03A9\u2248\u00E7', 4, 17); x.beginPath(); x.arc(50,50,20,0,Math.PI*2); x.fill(); return x; }
(async () => { const c = document.createElement('canvas'); drawCanvas(c); const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(c.toDataURL())); parent.postMessage({ frameCanvas: [...new Uint8Array(d)].map(b => b.toString(16).padStart(2,'0')).join('').slice(0,16), hc: navigator.hardwareConcurrency }, '*'); })();
</script>`;
