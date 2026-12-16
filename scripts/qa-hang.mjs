// r6 unresponsive-page prompt on the real built app, WITHOUT CDP: Chromium ignores a hung renderer
// while a debugger is attached (Playwright attaches to every page), so qa-daily cannot test this.
// FORMA is started as a plain process with a loopback page; main is driven through its own Node
// inspector (--inspect on main only, nothing attaches to pages). FORMA_QA_NO_DIALOGS=1 answers the
// prompt "Stop page" in code (no native dialog on screen); FORMA_QA_INACTIVE=1 takes no focus.
//   node scripts/build.mjs && node scripts/qa-hang.mjs [--app=<dir>]
// PASS when: the page hangs, main asks (counter hangPrompts), and the renderer ends (sad tab).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const APP = path.resolve(args.app || process.cwd());
const electronPath = createRequire(import.meta.url)('electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = await new Promise((res) => { const s = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!doctype html><title>hang</title><body style="height:2000px">hang</body>'); }); s.listen(0, '127.0.0.1', () => res(s)); });
const L = `http://127.0.0.1:${server.address().port}`;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-hangp-'));
const port = 9341;
const child = spawn(electronPath, [APP, `--inspect=${port}`, `${L}/h`], { cwd: APP, env: { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '', FORMA_QA_INACTIVE: '1', FORMA_QA_NO_DIALOGS: '1' }, stdio: 'ignore' });
let wsUrl; for (let i = 0; i < 100 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())[0]?.webSocketDebuggerUrl; } catch {} if (!wsUrl) await sleep(200); }
const ws = new WebSocket(wsUrl); await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const ev = (expr) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: `(async () => { const { app, webContents } = process.mainModule.require('electron'); ${expr} })()`, awaitPromise: true, returnByValue: true } })); }).then((m) => m.result?.result?.value ?? JSON.stringify(m.result?.exceptionDetails ?? m));
await sleep(5000);
const t0 = Date.now();
const started = await ev(`
  const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(${JSON.stringify(L)}));
  if (!wc) return 'no page';
  globalThis.__hang = [];
  wc.on('unresponsive', () => globalThis.__hang.push(['unresponsive', Date.now()]));
  wc.on('render-process-gone', (_e, d) => globalThis.__hang.push(['gone:' + d.reason, Date.now()]));
  void wc.executeJavaScript('setTimeout(() => { for (;;) {} }, 50); 1');
  let i = 0;
  const iv = setInterval(() => { if (wc.isDestroyed()) return clearInterval(iv); wc.sendInputEvent(i++ % 2 ? { type: 'mouseUp', x: 200, y: 200, button: 'left', clickCount: 1 } : { type: 'mouseDown', x: 200, y: 200, button: 'left', clickCount: 1 }); }, 200);
  setTimeout(() => clearInterval(iv), 60000);
  return 'ok';`);
if (started !== 'ok') throw new Error(`could not start: ${started}`);
let out = null;
for (let i = 0; i < 14 && !out; i++) { await sleep(5000); const r = JSON.parse(await ev(`return JSON.stringify({ ev: globalThis.__hang, prompts: globalThis.__formaPerf.hangPrompts ?? 0 });`)); if (r.ev.some((e) => e[0].startsWith('gone')) || i === 13) out = r; }
const ok = out.prompts > 0 && out.ev.some((e) => e[0] === 'unresponsive') && out.ev.some((e) => e[0].startsWith('gone'));
console.log(`${ok ? 'PASS' : 'FAIL'} hang-prompt: after ${((Date.now() - t0) / 1000).toFixed(0)} s: ${JSON.stringify(out)}`);
process.exitCode = ok ? 0 : 1;
ws.close(); spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
await sleep(1500); server.close(); try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch {}
