// Guard QA: launches the real built app with throwaway profiles and checks the security
// behaviour end to end. Exits non-zero if any check fails.
//   node scripts/qa-guard.mjs [--only=name] [--offline]
//   sections: baseline network downloads prompts internet doh engine hardening storage startup fingerprint
// Needs Playwright (resolved from DEPS, default: the current folder). Uses the internet
// for three checks (certificate details, HTTPS-Only upgrade, tracker lists parse); --offline skips them.
// All servers here listen on loopback only. All credentials used are throwaway test values for
// the local test server in this script.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FP_PAGE, FP_FRAME } from './qa-fingerprint-page.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const offline = 'offline' in args;
const deps = process.env.DEPS ?? process.cwd() + '/';
const require = createRequire(deps.endsWith('/') ? deps : `${deps}/`);
const { _electron } = require('playwright');
const electronPath = createRequire(import.meta.url)('electron');

// ── tiny harness ─────────────────────────────────────────────────────────────
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step);
  }
}

// ── local servers: "first" (the site) and "third" (the other party, many hostnames) ──
const log = [];
const rnd = Math.random().toString(36).slice(2, 10);
const UNIQUE_PATH = `/qa-visited-${rnd}`;
let authSeen = null;
function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

const third = await listen((req, res) => {
  const host = (req.headers.host ?? '').split(':')[0];
  log.push({ host, url: req.url, cookie: req.headers.cookie ?? '', gpc: req.headers['sec-gpc'] ?? '', auth: req.headers.authorization ?? '', referer: req.headers.referer ?? '' });
  if (req.url.startsWith('/pixel')) {
    res.writeHead(200, { 'Content-Type': 'image/gif', 'Set-Cookie': 'tp=1; Path=/; SameSite=None; Secure' });
    return res.end(gif);
  }
  if (req.url.startsWith('/top')) {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'tp=1; Path=/; SameSite=None; Secure' });
    return res.end('<!doctype html><title>third top</title>third party as top level');
  }
  res.writeHead(200, { 'Content-Type': 'application/javascript' });
  res.end('/* ok */');
});

const first = await listen((req, res) => {
  const host = (req.headers.host ?? '').split(':')[0];
  log.push({ host, url: req.url, cookie: req.headers.cookie ?? '', gpc: req.headers['sec-gpc'] ?? '', auth: req.headers.authorization ?? '', referer: req.headers.referer ?? '' });
  const html = (body) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'own=1; Path=/' });
    res.end(`<!doctype html><meta charset=utf-8><title>qa page</title>${body}`);
  };
  if (req.url === '/') {
    return html(`<img src="/own.gif"><img src="http://third.localhost:${third.port}/pixel.gif">
      <script src="http://ads.doubleclick.net:${third.port}/pagead/js/adsbygoogle.js"></script>`);
  }
  if (req.url === '/own.gif') {
    res.writeHead(200, { 'Content-Type': 'image/gif' });
    return res.end(gif);
  }
  if (req.url === UNIQUE_PATH) return html('<p>unique visit</p>');
  if (req.url.startsWith('/ref-page')) {
    // The page asks for its full address to be sent everywhere; FORMA must cut it to the origin cross-site.
    return html(`<img referrerpolicy="unsafe-url" src="http://third.localhost:${third.port}/pixel.gif?ref-test"><img referrerpolicy="unsafe-url" src="/own.gif?ref-test">`);
  }
  if (req.url.startsWith('/clean')) return html('<p>clean</p>');
  if (req.url.startsWith('/long')) return html('<div style="height:5000px">long</div>');
  if (req.url.startsWith('/loop')) {
    // A server that insists on a tracking parameter: FORMA must not loop.
    if (!req.url.includes('utm_source')) {
      res.writeHead(302, { Location: '/loop?utm_source=server' });
      return res.end();
    }
    return html('<p>loop settled</p>');
  }
  if (req.url === '/auth') {
    authSeen = req.headers.authorization ?? null;
    if (authSeen) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<!doctype html><title>authed</title>welcome');
    }
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="qa-realm"', 'Content-Type': 'text/html' });
    return res.end('<!doctype html><title>denied</title>denied');
  }
  if (req.url === '/dl-exe') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="qa-test.exe"' });
    return res.end('not a program');
  }
  if (req.url === '/dl-rlo') {
    const name = encodeURIComponent('qa\u202Egpj.exe');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${name}` });
    return res.end('x');
  }
  res.writeHead(404);
  res.end('not found');
});

const FIRST = `http://first.localhost:${first.port}`;
const THIRD = `http://third.localhost:${third.port}`;

// ── launching ────────────────────────────────────────────────────────────────
const profiles = [];
function newProfile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-qa-guard-'));
  profiles.push(dir);
  return dir;
}

async function launch(profile, extraArgs = []) {
  const app = await _electron.launch({
    executablePath: electronPath,
    args: [
      '.',
      `--host-resolver-rules=MAP *.doubleclick.net 127.0.0.1`,
      // What a FORMA launcher passes (src/main/engine/switches.ts LAUNCH_ARGS).
      '--enable-features=OverlayScrollbar',
      ...extraArgs,
    ],
    env: { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '' },
  });
  await app.firstWindow();
  // The overlay surface can be the first window to appear; the chrome is the other one.
  const ui = await until(
    async () => app.windows().find((w) => w.url().startsWith('forma-ui://app/') && !w.url().includes('surface=overlay')),
    20000,
  );
  await ui.waitForSelector('.app:not(.app--loading)');
  const h = {
    app,
    ui,
    send: (cmd) => ui.evaluate((c) => window.forma.send(c), cmd),
    query: (q) => ui.evaluate((c) => window.forma.query(c), q),
    snap: () => ui.evaluate(() => window.forma.hello()),
    main: (fn, arg) => app.evaluate(fn, arg),
    async tab() {
      const s = await h.snap();
      return s.tabs.find((t) => t.id === s.activeTabId);
    },
    async go(url, wait = 8000) {
      let s = await h.snap();
      if (!s.activeTabId) {
        await h.send({ type: 'tab.new', url });
      } else {
        await h.send({ type: 'tab.navigate', id: s.activeTabId, input: url });
      }
      await sleep(150);
      await until(async () => {
        const t = await h.tab();
        return t && !t.loading && (t.url.startsWith(url.split('?')[0].slice(0, 20)) || t.error);
      }, wait);
      await sleep(300);
      return h.tab();
    },
    async close() {
      await app.close().catch(() => {});
    },
  };
  return h;
}

const cookiesOf = (h, filter = {}) =>
  h.main(async ({ session }, f) => session.fromPartition('persist:web').cookies.get(f), filter);

const want = (name) => !args.only || args.only === name;
const reqs = (host, url) => log.filter((l) => l.host === host && (!url || l.url.startsWith(url)));

// ═══ 1. Process isolation: every web contents ═════════════════════════════════
async function runSecurityBaseline(h) {
  await h.go(`${FIRST}/`);
  const all = await h.main(({ webContents }) =>
    webContents.getAllWebContents().map((w) => {
      const p = w.getLastWebPreferences?.() ?? {};
      return { type: w.getType(), url: w.getURL().slice(0, 60), sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: !!p.nodeIntegration, webSecurity: p.webSecurity !== false };
    }),
  );
  const bad = all.filter((w) => w.sandbox !== true || w.contextIsolation !== true || w.nodeIntegration || !w.webSecurity);
  check('every web contents has sandbox + contextIsolation, no nodeIntegration, webSecurity on', all.length >= 3 && bad.length === 0, `${all.length} contents${bad.length ? `, offenders: ${JSON.stringify(bad)}` : ''}`);

  const csp = await h.main(async ({ session }) => {
    const r = await session.fromPartition('forma-ui').fetch('forma-ui://app/index.html');
    return { csp: r.headers.get('content-security-policy'), nosniff: r.headers.get('x-content-type-options') };
  });
  check('UI CSP header present and restrictive', !!csp.csp && csp.csp.includes("default-src 'none'") && csp.csp.includes("script-src 'self'") && csp.csp.includes("connect-src 'none'") && csp.nosniff === 'nosniff', csp.csp?.slice(0, 50));

  // A page has no bridge at all.
  const pageSees = await h.main(async ({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('first.localhost'));
    return wc.executeJavaScript('JSON.stringify({forma: typeof window.forma, require: typeof require, process: typeof process})');
  });
  check('web page sees no FORMA bridge, no require, no process', pageSees === JSON.stringify({ forma: 'undefined', require: 'undefined', process: 'undefined' }), pageSees);

  // A window that has the UI preload but is not a registered UI surface is refused.
  const before = (await h.snap()).tabs.length;
  const imposter = await h.main(async ({ BrowserWindow }, preload) => {
    const w = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true } });
    await w.loadURL('data:text/html,<title>imposter</title>');
    const hello = await w.webContents.executeJavaScript('window.forma.hello()');
    const sent = await w.webContents.executeJavaScript("window.forma.send({type:'tab.new', url:'https://imposter.example/'})");
    const q = await w.webContents.executeJavaScript("window.forma.query({type:'history.recent', limit:5})");
    w.destroy();
    return { hello, sent, q };
  }, path.resolve('out/preload/ui.cjs'));
  await sleep(300);
  const after = (await h.snap()).tabs.length;
  check('IPC from a non-UI sender is rejected (hello, send and query all null; no tab opened)', imposter.hello === null && imposter.sent === null && imposter.q === null && after === before, JSON.stringify(imposter));

  // Malformed commands from the real UI are dropped.
  const bogus = await h.ui.evaluate(async () => [
    await window.forma.send({ type: 'guard.set', patch: { dohProvider: 'https://evil.example/dns' } }),
    await window.forma.send({ type: 'guard.set', patch: { __proto__: { gpc: false }, nope: 1 } }),
    await window.forma.send({ type: 'guard.site', host: 'bad host!', what: 'trackers', allow: true }),
  ]);
  const prefs = (await h.snap()).guard.prefs;
  check('malformed guard commands are dropped', bogus.every((x) => x === null) && prefs.dohProvider === 'cloudflare' && prefs.gpc === true);
}

// ═══ 2. Third-party cookies + GPC + trackers ═══════════════════════════════════
async function runNetwork(h) {
  // GPC on a first-party and third-party request
  log.length = 0;
  await h.send({ type: 'guard.set', patch: { thirdPartyCookies: 'allow', trackerBlocking: false } });
  await h.go(`${FIRST}/`);
  await sleep(600);
  const own = reqs(`first.localhost`, '/own.gif')[0];
  const tp = reqs('third.localhost', '/pixel')[0];
  check('Sec-GPC: 1 is sent on first- and third-party requests (default on)', own?.gpc === '1' && tp?.gpc === '1', `${own?.gpc}/${tp?.gpc}`);

  // control: with blocking OFF the third-party cookie is stored. Proves the test can fail.
  const ctrl = await cookiesOf(h, { name: 'tp' });
  check('control: third-party cookie IS stored when blocking is off', ctrl.length === 1, `${ctrl.length}`);
  await h.send({ type: 'data.clear', what: 'cookies' });

  // treatment: block
  await h.send({ type: 'guard.set', patch: { thirdPartyCookies: 'block' } });
  log.length = 0;
  await h.go(`${FIRST}/`);
  await sleep(600);
  const blockedTp = await cookiesOf(h, { name: 'tp' });
  const ownCookie = await cookiesOf(h, { name: 'own' });
  check('third-party Set-Cookie is dropped when blocking', blockedTp.length === 0 && reqs('third.localhost', '/pixel').length >= 1, `tp cookies=${blockedTp.length}`);
  check('first-party cookies are unaffected', ownCookie.length === 1);
  let t = await h.tab();
  let g = (await h.snap()).guard.tabs[t.id];
  check('per-tab blocked-cookie counter is reported', !!g && g.cookies >= 1, JSON.stringify(g && { cookies: g.cookies }));

  // visiting the third party directly is first party: allowed, and then NOT sent as third party
  await h.go(`${THIRD}/top`);
  const direct = await cookiesOf(h, { name: 'tp' });
  check('the same site visited directly may set its cookie', direct.length === 1);
  log.length = 0;
  await h.go(`${FIRST}/`);
  await sleep(600);
  const sentBlocked = reqs('third.localhost', '/pixel')[0];
  check('stored cookie is not sent on a third-party request', !!sentBlocked && sentBlocked.cookie === '', `cookie header "${sentBlocked?.cookie}"`);

  // per-site allow
  await h.send({ type: 'guard.site', host: 'first.localhost', what: 'cookies', allow: true });
  log.length = 0;
  await h.go(`${FIRST}/`);
  await sleep(600);
  const sentAllowed = reqs('third.localhost', '/pixel')[0];
  check('per-site exception sends the cookie again', !!sentAllowed && sentAllowed.cookie.includes('tp=1'), `cookie header "${sentAllowed?.cookie}"`);
  await h.send({ type: 'guard.site', host: 'first.localhost', what: 'cookies', allow: false });

  // trackers
  await h.send({ type: 'guard.set', patch: { trackerBlocking: true } });
  log.length = 0;
  await h.go(`${FIRST}/`);
  await sleep(800);
  t = await h.tab();
  g = (await h.snap()).guard.tabs[t.id];
  const adHits = log.filter((l) => l.host.endsWith('doubleclick.net'));
  check('known tracker (3rd party) is blocked before it reaches the network', adHits.length === 0 && !!g && g.trackers >= 1, `server hits=${adHits.length}, counter=${g?.trackers}, domains=${JSON.stringify(g?.domains)}`);
  check('first-party and ordinary third-party resources still load', reqs('first.localhost', '/own.gif').length === 1 && reqs('third.localhost', '/pixel').length === 1);

  // per-site tracker exception
  await h.send({ type: 'guard.site', host: 'first.localhost', what: 'trackers', allow: true });
  log.length = 0;
  await h.go(`${FIRST}/`);
  await sleep(800);
  check('per-site tracker exception lets it through', log.filter((l) => l.host.endsWith('doubleclick.net')).length === 1);
  await h.send({ type: 'guard.site', host: 'first.localhost', what: 'trackers', allow: false });

  // site info for a plain http local page
  t = await h.tab();
  const info = await h.query({ type: 'guard.siteInfo', tabId: t.id });
  check('siteInfo answers for the active tab (local address, no cert, cookie count)', info && info.security === 'local' && info.cert === null && info.cookieCount >= 1 && info.trackerProtection.on === true, JSON.stringify({ s: info?.security, c: info?.cookieCount }));
  const other = await h.query({ type: 'guard.siteInfo', tabId: 'does-not-exist' });
  check('siteInfo for an unknown tab is null', other === null);

  // clear for this site
  await h.send({ type: 'guard.clearSite', tabId: t.id });
  await sleep(300);
  const left = await cookiesOf(h, { name: 'own' });
  check('"Clear for this site" removes that site\'s cookies', left.length === 0);
}

// ═══ 3. Internet-dependent: certificate, HTTPS-Only, cert errors ═════════════════
async function runInternet(h) {
  let t = await h.go('https://example.com/', 15000);
  await sleep(500);
  const info = await h.query({ type: 'guard.siteInfo', tabId: t.id });
  const now = Date.now();
  check('site info shows the certificate Chromium verified (subject, issuer, validity)', !!info?.cert && !!info.cert.issuer.commonName && info.cert.validFrom < now && info.cert.validTo > now && info.cert.verification === 'net::OK' && /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(info.cert.fingerprint), info?.cert ? `${info.cert.subject.commonName} / ${info.cert.issuer.commonName}` : 'no cert');
  check('https page is reported secure', info?.security === 'secure');

  // certificate errors stay errors
  t = await h.go('https://expired.badssl.com/', 15000);
  check('an expired certificate is never loaded (error page, no proceed)', !!t.error && t.error.certificate === true, JSON.stringify(t.error && { code: t.error.code, cert: t.error.certificate }));

  // HTTPS-Only
  await h.send({ type: 'guard.set', patch: { httpsOnly: true } });
  t = await h.go('http://example.com/', 15000);
  check('HTTPS-Only upgrades an http:// page', t.url.startsWith('https://example.com'), t.url);
  const g = (await h.snap()).guard.tabs[t.id];
  check('upgrade is reported for the tab', !!g?.upgraded);
  t = await h.go(`${FIRST}/`);
  check('HTTPS-Only never upgrades local addresses', t.url.startsWith('http://first.localhost'), t.url);
  await h.send({ type: 'guard.set', patch: { httpsOnly: false } });
}

// ═══ 4. Downloads: mark of the web, filename hygiene ═══════════════════════════
async function runDownloads(h) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-qa-dl-'));
  profiles.push(dir);
  await h.main(({ app }, d) => app.setPath('downloads', d), dir);
  await h.go(`${FIRST}/`);
  await h.send({ type: 'tab.navigate', id: (await h.tab()).id, input: `${FIRST}/dl-exe` });
  const done1 = await until(async () => (await h.snap()).downloads.find((d) => d.state === 'completed'), 8000);
  check('download completes into the chosen folder', !!done1 && fs.existsSync(path.join(dir, 'qa-test.exe')), done1?.filename);
  if (process.platform === 'win32' && done1) {
    let zone = null;
    try {
      zone = fs.readFileSync(`${path.join(dir, 'qa-test.exe')}:Zone.Identifier`, 'utf8');
    } catch {
      /* absent */
    }
    check('downloaded file carries the Mark-of-the-Web (Zone.Identifier ZoneId=3)', !!zone && /ZoneId=3/.test(zone), zone ? zone.replace(/\r?\n/g, ' | ') : 'missing');
  }
  await h.send({ type: 'tab.navigate', id: (await h.tab()).id, input: `${FIRST}/dl-rlo` });
  const done2 = await until(async () => (await h.snap()).downloads.find((d) => d.state === 'completed' && d.filename !== 'qa-test.exe'), 8000);
  check('bidi-override in a suggested filename is removed', !!done2 && !/[\u202a-\u202e]/.test(done2.filename) && done2.filename.endsWith('.exe'), JSON.stringify(done2?.filename));
}

// ═══ 5. Prompts: HTTP auth and screen capture ══════════════════════════════════
async function runPrompts(h) {
  // Without the prompts surface mounted, auth is refused instead of hanging. The sidebar mounts
  // the surface at startup, so say it is gone (what an unmount sends), as the capture check does.
  await h.send({ type: 'guard.uiReady', ready: false });
  authSeen = null;
  let t = await h.go(`${FIRST}/auth`);
  check('HTTP auth with no prompt surface is cancelled, not hung', authSeen === null && t.title !== 'authed' && !t.loading);

  await h.send({ type: 'guard.uiReady', ready: true });
  authSeen = null;
  const tid = (await h.tab()).id;
  await h.send({ type: 'tab.navigate', id: tid, input: `${FIRST}/auth` });
  const prompt = await until(async () => (await h.snap()).guard.prompts.find((p) => p.kind === 'login'), 6000);
  check('HTTP auth raises a login prompt in trusted chrome with host, realm and security state', !!prompt && prompt.realm === 'qa-realm' && prompt.host.startsWith('first.localhost') && prompt.secure === false, JSON.stringify(prompt));
  if (prompt) {
    await h.send({ type: 'guard.authRespond', id: prompt.id, username: 'qa-user', password: 'qa-pass-123' });
    const ok = await until(async () => authSeen, 5000);
    const expected = `Basic ${Buffer.from('qa-user:qa-pass-123').toString('base64')}`;
    check('credentials are sent only on explicit submit, and only once answered', ok === expected);
    const gone = (await h.snap()).guard.prompts.length === 0;
    check('prompt is gone after answering', gone);
    // nothing stored: scan the profile later (see storage check)
  }
  // cancel path
  authSeen = null;
  await h.send({ type: 'tab.navigate', id: tid, input: `${FIRST}/auth?again` });
  const p2 = await until(async () => (await h.snap()).guard.prompts.find((p) => p.kind === 'login'), 6000);
  if (p2) await h.send({ type: 'guard.authRespond', id: p2.id, cancel: true });
  await sleep(600);
  check('cancelling a login prompt sends no credentials', authSeen === null && (await h.snap()).guard.prompts.length === 0);
  // a response from outside the owning window cannot answer a prompt: unknown id is ignored
  const ignored = await h.send({ type: 'guard.authRespond', id: 'not-a-real-id', username: 'x', password: 'y' });
  check('responding to an unknown prompt id changes nothing', ignored === null || ignored === undefined);

  // screen capture
  await h.send({ type: 'guard.uiReady', ready: false });
  await h.go(`${FIRST}/`);
  const askCapture = () =>
    h.main(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('first.localhost'));
      return wc.executeJavaScript(
        `navigator.mediaDevices.getDisplayMedia({video:true}).then(s => { const n = s.getVideoTracks().length; s.getTracks().forEach(t => t.stop()); return 'granted:' + n }, e => 'denied:' + e.name)`,
        true,
      );
    });
  const noUi = await askCapture();
  check('screen capture is refused when no prompt surface is mounted', /^denied:/.test(noUi), noUi);

  await h.send({ type: 'guard.uiReady', ready: true });
  const pending = askCapture();
  const cap = await until(async () => (await h.snap()).guard.prompts.find((p) => p.kind === 'capture'), 8000);
  check('screen capture raises a picker prompt naming the origin', !!cap && cap.origin.startsWith('http://first.localhost'), JSON.stringify(cap));
  if (cap) {
    const sources = await h.query({ type: 'guard.sources', id: cap.id });
    check('picker lists real screens or windows with thumbnails', Array.isArray(sources) && sources.length > 0 && sources.some((s) => s.thumbnail.startsWith('data:image/')), `${sources?.length} sources`);
    await h.send({ type: 'guard.capturePick', id: cap.id, cancel: true });
    const res = await Promise.race([pending, sleep(8000).then(() => 'timeout')]);
    check('cancelling the picker denies the page', /^denied:/.test(res), res);
  }
  const pending2 = askCapture();
  const cap2 = await until(async () => (await h.snap()).guard.prompts.find((p) => p.kind === 'capture'), 8000);
  if (cap2) {
    const sources = await h.query({ type: 'guard.sources', id: cap2.id });
    const bad = await h.send({ type: 'guard.capturePick', id: cap2.id, sourceId: 'screen:999:999' });
    const still = (await h.snap()).guard.prompts.some((p) => p.id === cap2.id);
    check('an unknown source id does not answer the prompt', still && (bad === null || bad === undefined));
    await h.send({ type: 'guard.capturePick', id: cap2.id, sourceId: sources[0].id, audio: false });
    const res2 = await Promise.race([pending2, sleep(10000).then(() => 'timeout')]);
    check('choosing a source grants exactly that capture', res2 === 'granted:1', res2);
  } else check('second capture prompt appears', false);
  await h.send({ type: 'guard.uiReady', ready: false });
}

// ═══ 6. DNS over HTTPS plumbing ════════════════════════════════════════════════
async function runDoh(h) {
  await h.send({ type: 'guard.set', patch: { dohMode: 'secure', dohProvider: 'quad9' } });
  await sleep(200);
  let p = (await h.snap()).guard.prefs;
  check('DoH preference is stored (strict, Quad9) and applied without error', p.dohMode === 'secure' && p.dohProvider === 'quad9');
  if (!offline) {
    const t = await h.go('https://example.com/', 20000);
    check('sites load through the DoH resolver', !t.error && t.url.startsWith('https://example.com'), t.error?.description ?? t.url);
  }
  await h.send({ type: 'guard.set', patch: { dohMode: 'off' } });
  p = (await h.snap()).guard.prefs;
  check('DoH can be switched off again', p.dohMode === 'off');
}

// ═══ 7. Storage: no plaintext on disk; migration; clear on exit ═════════════════
const listFiles = (dir) => {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
};
const contains = (file, needle) => {
  try {
    return fs.readFileSync(file).toString('latin1').includes(needle);
  } catch {
    return false;
  }
};

async function runStorage() {
  const profile = newProfile();
  let h = await launch(profile);
  const secretUrl = `${FIRST}${UNIQUE_PATH}`;
  await h.go(secretUrl);
  await h.send({ type: 'note.set', spaceId: (await h.snap()).activeSpaceId, text: `qa-note-${rnd}` });
  // Library (flow) and Studio palette are sealed with the same vault.
  await h.send({ type: 'flow.library.savePage' });
  const lib = await until(async () => {
    const l = await h.query({ type: 'flow.library.list' });
    return l?.items?.find((i) => i.url === secretUrl);
  }, 10000);
  const libThumb = lib ? await until(async () => (await h.query({ type: 'flow.library.thumbs', ids: [lib.id] }))?.[lib.id], 6000) : null;
  check('a page saved to the Library reads back with its thumbnail', !!lib && typeof libThumb === 'string' && libThumb.startsWith('data:image/'), lib ? `${lib.title} thumb=${String(libThumb).slice(0, 22)}` : 'not saved');
  await h.send({ type: 'studio.palette.add', hex: '#A1B2C3' });
  const vs = await until(async () => {
    const v = (await h.snap()).guard.vault;
    return v.cookieEncryption !== 'unknown' && v.library !== 'unknown' ? v : null;
  }, 8000);
  check('Library is reported sealed; cookie encryption state is read from the binary (dev Electron: off)', vs?.library === 'sealed' && vs?.cookieEncryption === 'off', JSON.stringify(vs && { library: vs.library, cookies: vs.cookieEncryption }));
  await h.send({ type: 'tab.new', url: `${FIRST}/?second-tab-${rnd}` });
  await sleep(800);
  const snap = await h.snap();
  check('vault is on, backed by the OS key store', snap.guard.vault.state === 'on' && snap.guard.vault.keyStore.length > 0, JSON.stringify(snap.guard.vault));
  const hist = await h.query({ type: 'history.search', q: 'qa-visited', limit: 5 });
  check('history search still finds the page (in-memory index)', hist.some((e) => e.url === secretUrl), `${hist.length} hits`);
  await h.close();

  const db = path.join(profile, 'forma.db');
  const dbFiles = [db, `${db}-wal`, `${db}-shm`];
  const needles = [UNIQUE_PATH.slice(1), `qa-note-${rnd}`, `second-tab-${rnd}`, 'first.localhost', 'qa page'];
  for (const n of needles) {
    const hit = dbFiles.filter((f) => contains(f, n));
    check(`forma.db (+wal, +shm) contains no plaintext "${n}"`, hit.length === 0, hit.map((f) => path.basename(f)).join(','));
  }
  check('forma.db contains no plaintext Studio palette colour', !dbFiles.some((f) => contains(f, 'A1B2C3') || contains(f, 'a1b2c3')));
  const libDb = path.join(profile, 'library.db');
  const libFiles = [libDb, `${libDb}-wal`, `${libDb}-shm`];
  for (const n of [UNIQUE_PATH.slice(1), 'first.localhost', 'qa page']) {
    const hit = libFiles.filter((f) => contains(f, n));
    check(`library.db (+wal, +shm) contains no plaintext "${n}"`, hit.length === 0, hit.map((f) => path.basename(f)).join(','));
  }
  const images = fs.existsSync(path.join(profile, 'library')) ? fs.readdirSync(path.join(profile, 'library')) : [];
  const plainImages = images.filter((f) => fs.readFileSync(path.join(profile, 'library', f)).subarray(0, 4).toString('latin1') !== 'FVF1');
  check('every Library image file is encrypted (FVF1 header, per-file key)', images.length >= 1 && plainImages.length === 0, `${images.length} files${plainImages.length ? `, plaintext: ${plainImages.join(',')}` : ''}`);
  check('wrapped key file exists and does not contain the raw key format', fs.existsSync(path.join(profile, 'vault.key')) && JSON.parse(fs.readFileSync(path.join(profile, 'vault.key'), 'utf8')).wrapped.length > 40);
  const elsewhere = listFiles(profile).filter((f) => !dbFiles.includes(f) && contains(f, UNIQUE_PATH.slice(1)));
  console.log(`INFO  files in the profile OUTSIDE forma.db that do contain the visited path (Chromium-managed, not covered by the vault): ${elsewhere.length ? elsewhere.map((f) => path.relative(profile, f)).join(', ') : 'none'}`);

  // restart: everything reads back
  h = await launch(profile);
  const s2Pre = await until(async () => { const x = await h.snap(); return JSON.stringify(x.studio ?? {}).includes('#A1B2C3') ? x : null; }, 5000) ?? (await h.snap());
  const again = await h.query({ type: 'history.recent', limit: 10 });
  const s2 = await h.snap();
  check('the sealed Studio palette reads back after a restart (control for the palette check)', JSON.stringify(s2Pre.studio ?? {}).includes('#A1B2C3'), JSON.stringify(s2Pre.studio?.palette));
  const lib2 = await h.query({ type: 'flow.library.list' });
  check('the sealed Library reads back after a restart', !!lib2?.items?.some((i) => i.url === secretUrl));
  check('data survives a restart (history, notes, restored tabs)', again.some((e) => e.url === secretUrl) && Object.values(s2.notes).includes(`qa-note-${rnd}`) && s2.tabs.some((t) => t.url.includes(`second-tab-${rnd}`)));
  await h.send({ type: 'guard.set', patch: { clearOnExit: { history: true, siteData: false, cache: false } } });
  await h.close();

  h = await launch(profile);
  const cleared = await h.query({ type: 'history.recent', limit: 10 });
  check('clear-history-on-exit emptied history at quit', cleared.length === 0, `${cleared.length} entries`);
  await h.close();

  // migration of a pre-encryption profile
  const legacy = newProfile();
  const old = new DatabaseSync(path.join(legacy, 'forma.db'));
  old.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE history (url TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', host TEXT NOT NULL DEFAULT '', visit_count INTEGER NOT NULL DEFAULT 0, last_visit INTEGER NOT NULL);
    CREATE TABLE permissions (origin TEXT NOT NULL, permission TEXT NOT NULL, decision TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (origin, permission));
    CREATE TABLE favicons (host TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);`);
  old.prepare('INSERT INTO history VALUES (?,?,?,?,?)').run(`https://legacy-${rnd}.example/page`, 'Legacy Title', `legacy-${rnd}.example`, 2, Date.now());
  old.prepare('INSERT INTO permissions VALUES (?,?,?,?)').run(`https://legacy-${rnd}.example`, 'geolocation', 'allow', Date.now());
  old.prepare('INSERT INTO kv VALUES (?,?)').run('notes', JSON.stringify({ personal: `legacy-note-${rnd}` }));
  old.close();
  const legacyDb = path.join(legacy, 'forma.db');
  check('fixture: the legacy database really is plaintext', contains(legacyDb, `legacy-${rnd}.example`) || contains(`${legacyDb}-wal`, `legacy-${rnd}.example`));
  h = await launch(legacy);
  const migrated = await h.query({ type: 'history.recent', limit: 5 });
  const perms = await h.query({ type: 'permissions.list' });
  const s3 = await h.snap();
  check('legacy rows are readable after migration', migrated.some((e) => e.title === 'Legacy Title') && perms.some((p) => p.permission === 'geolocation') && s3.notes.personal === `legacy-note-${rnd}`);
  await h.close();
  const leftover = [legacyDb, `${legacyDb}-wal`, `${legacyDb}-shm`].filter((f) => contains(f, `legacy-${rnd}`) || contains(f, 'Legacy Title'));
  check('migration scrubbed the old plaintext from the database and WAL', leftover.length === 0, leftover.map((f) => path.basename(f)).join(','));
}

// ═══ 8. Engine: hardening, isolated spaces, link cleaning, startup protection ═════
async function runEngine(h) {
  // UI surfaces: no default menu, DevTools close at once, no navigation, no windows, no network.
  const menu = await h.main(({ Menu }) => Menu.getApplicationMenu() === null);
  check('production: no hidden application menu (its accelerators reloaded the UI and opened its DevTools)', process.platform === 'darwin' || menu);
  const devtools = await h.main(async ({ webContents, session }) => {
    const ui = webContents.getAllWebContents().find((w) => w.session === session.fromPartition('forma-ui'));
    ui.openDevTools({ mode: 'detach' });
    await new Promise((r) => setTimeout(r, 800));
    return ui.isDevToolsOpened();
  });
  check('trusted UI: DevTools are closed as soon as they open (production)', devtools === false);
  const nav = await h.ui.evaluate(async () => {
    const w = window.open('https://example.com/', '_blank');
    try {
      location.href = 'https://example.com/';
    } catch {
      /* blocked */
    }
    await new Promise((r) => setTimeout(r, 600));
    return { opened: !!w, href: location.href };
  });
  check('trusted UI cannot navigate away or open windows', !nav.opened && nav.href.startsWith('forma-ui://app/'), JSON.stringify(nav));
  log.length = 0;
  const uiNet = await h.main(async ({ session }, url) => {
    try {
      const r = await session.fromPartition('forma-ui').fetch(url);
      return `status ${r.status}`;
    } catch (e) {
      return `blocked: ${e.message.slice(0, 60)}`;
    }
  }, `${FIRST}/own.gif?from-ui`);
  check('UI session refuses every http(s) request (defence in depth behind the CSP)', uiNet.startsWith('blocked') && reqs('first.localhost', '/own.gif?from-ui').length === 0, uiNet);

  // Command line: nothing that weakens a control, in the browser or any child process.
  const cl = await h.main(({ app }) => ({ argv: process.argv, metrics: app.getAppMetrics().length }));
  const forbidden = ['--no-sandbox', '--disable-web-security', '--ignore-certificate-errors', '--allow-insecure-localhost', '--disable-site-isolation-trials', '--allow-running-insecure-content', '--disable-renderer-backgrounding', '--js-flags', '--remote-debugging-port', '--inspect'];
  // Playwright itself launches Electron with --inspect=0 --remote-debugging-port=0 to drive it;
  // those two exact values are the harness, anything else is FORMA's.
  const harness = new Set(['--inspect=0', '--remote-debugging-port=0']);
  const offending = cl.argv.filter((a) => !harness.has(a) && forbidden.some((f) => a.startsWith(f)));
  check('no Chromium switch that weakens security on the command line (besides the QA harness\'s own debugger)', offending.length === 0, offending.join(' '));
  // With the launcher's flag, page scrollbars are overlays: they take no layout width.
  await h.go(`${FIRST}/long`);
  const sb = await h.main(async ({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/long'));
    return wc.executeJavaScript('window.innerWidth - document.documentElement.clientWidth', true);
  });
  check('page scrollbars are thin overlays (no layout width) with the launch flag', sb === 0, `${sb} px`);

  // Every web tab: WebRTC limited to the default public interface (no local address leak).
  await h.go(`${FIRST}/`);
  const rtc = await h.main(({ webContents }) =>
    webContents.getAllWebContents().filter((w) => /^https?:/.test(w.getURL())).map((w) => w.getWebRTCIPHandlingPolicy()),
  );
  check('web tabs use WebRTC policy default_public_interface_only', rtc.length > 0 && rtc.every((p) => p === 'default_public_interface_only'), rtc.join(','));
  const bg = await h.main(({ webContents }) =>
    webContents.getAllWebContents().filter((w) => /^https?:/.test(w.getURL())).map((w) => w.getLastWebPreferences?.().backgroundThrottling),
  );
  check('web tabs keep background throttling on', bg.every((b) => b !== false), JSON.stringify(bg));

  // Referrer: a page that asks for unsafe-url still sends only its origin to another site.
  await h.send({ type: 'guard.set', patch: { trackerBlocking: false, thirdPartyCookies: 'allow' } });
  log.length = 0;
  await h.go(`${FIRST}/ref-page?secret=ref-${rnd}`);
  await sleep(600);
  const tpRef = reqs('third.localhost', '/pixel.gif?ref-test')[0];
  const ownRef = reqs('first.localhost', '/own.gif?ref-test')[0];
  check('cross-site Referer is cut to the origin even when the page asks for unsafe-url', !!tpRef && tpRef.referer === `${FIRST}/`, `"${tpRef?.referer}"`);
  check('same-site Referer is left as the page chose', !!ownRef && ownRef.referer.includes(`secret=ref-${rnd}`), `"${ownRef?.referer}"`);

  // Tracking parameters.
  log.length = 0;
  let t = await h.go(`${FIRST}/clean?keep=1&utm_source=qa&fbclid=qa${rnd}`);
  const hits = reqs('first.localhost', '/clean');
  const g = (await h.snap()).guard.tabs[t.id];
  check('tracking parameters are removed before the request leaves (utm_source, fbclid), other keys kept', hits.length === 1 && hits[0].url === '/clean?keep=1' && t.url === `${FIRST}/clean?keep=1` && g?.cleaned === 2, `${hits.map((x) => x.url)} | ${t.url} | cleaned=${g?.cleaned}`);
  await h.send({ type: 'guard.set', patch: { stripTracking: false } });
  log.length = 0;
  t = await h.go(`${FIRST}/clean?utm_source=kept`);
  check('with "Remove tracking from links" off, the address is left alone', reqs('first.localhost', '/clean?utm_source=kept').length === 1 && t.url.includes('utm_source=kept'));
  await h.send({ type: 'guard.set', patch: { stripTracking: true } });
  t = await h.go(`${FIRST}/loop`);
  check('a server that puts the parameter back does not cause a redirect loop', !t.error && t.title === 'qa page' && t.url.includes('/loop'), `${t.url} ${t.error?.description ?? ''}`);
  await h.send({ type: 'guard.set', patch: { trackerBlocking: true, thirdPartyCookies: 'block' } });

  // Isolated spaces: own partition, every protection, rehoming, clearing.
  const before = await h.snap();
  const spaceId = await h.send({ type: 'space.create', name: 'QA isolated' });
  await h.send({ type: 'space.isolate', id: spaceId, on: true });
  await h.send({ type: 'tab.new', url: `${FIRST}/` });
  await until(async () => (await h.snap()).tabs.find((x) => x.spaceId === spaceId && x.url.startsWith(FIRST) && !x.loading));
  await sleep(800);
  const iso = await h.main(({ webContents, session }) => {
    const isoSes = [...webContents.getAllWebContents()].map((w) => w.session).find((s) => s.getStoragePath?.()?.includes('space-'));
    return { path: isoSes?.getStoragePath() ?? '', isShared: isoSes === session.fromPartition('persist:web') };
  });
  const isoCookies = await h.main(async ({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.session.getStoragePath()?.includes('space-'));
    return wc ? (await wc.session.cookies.get({ name: 'own' })).length : -1;
  });
  check('an isolated space\'s tabs live in their own persistent partition', /space-/.test(iso.path) && !iso.isShared && isoCookies === 1, iso.path.split(/[\\/]/).slice(-2).join('/'));
  const tIso = (await h.snap()).tabs.find((x) => x.spaceId === spaceId);
  const gIso = (await h.snap()).guard.tabs[tIso.id];
  const adIso = log.filter((l) => l.host.endsWith('doubleclick.net')).length;
  check('isolated partition has the same protections (trackers blocked, third-party cookies stripped, GPC sent)', !!gIso && gIso.trackers >= 1 && adIso === 0 && reqs('first.localhost', '/own.gif').some((r) => r.gpc === '1'), JSON.stringify(gIso && { t: gIso.trackers, c: gIso.cookies }));
  await h.send({ type: 'space.isolate', id: spaceId, on: false });
  await sleep(1200);
  const rehomed = await h.main(({ webContents, session }) =>
    webContents.getAllWebContents().filter((w) => w.getURL().startsWith('http://first.localhost')).every((w) => w.session === session.fromPartition('persist:web')),
  );
  check('turning isolation off moves its tabs back to the shared partition', rehomed);
  await h.send({ type: 'space.isolate', id: spaceId, on: true });
  await sleep(800);
  await h.send({ type: 'data.clear', what: 'cookies' });
  await sleep(500);
  const leftIso = await h.main(async ({ session }, id) => (await session.fromPartition(`persist:space-${id}`).cookies.get({})).length, spaceId);
  check('"Clear cookies" also clears isolated spaces', leftIso === 0, `${leftIso} left`);
  await h.send({ type: 'space.delete', id: spaceId });
  await h.send({ type: 'tab.activate', id: before.activeTabId }).catch(() => undefined);
}

// ═══ 9. Startup: protection before the tracker engine is ready; vault key migration ═══
async function runStartup() {
  // A page opened from the command line loads during startup, while the tracker engine is still
  // loading: its third-party tracker must still be blocked (held until the engine is ready).
  // (Restored tabs stay asleep until shown, so they make no request at startup at all.)
  const profile = newProfile();
  log.length = 0;
  let h = await launch(profile, [`${FIRST}/`]);
  await until(async () => reqs('first.localhost', '/own.gif').length > 0, 8000);
  await sleep(1500);
  const marks = await h.main(() => ({ ...globalThis.__formaPerf }));
  const ad = log.filter((l) => l.host.endsWith('doubleclick.net')).length;
  check('a page opened at startup has its tracker blocked (requests wait for the engine)', reqs('first.localhost', '/').length >= 1 && ad === 0, `page requests=${reqs('first.localhost', '/').length}, ad hits=${ad}, held=${marks.trackerHeld ?? 0}, engine ready at ${marks.trackersReady ?? '?'} ms, windows at ${marks.windowsCreated} ms`);
  const key = JSON.parse(fs.readFileSync(path.join(profile, 'vault.key'), 'utf8'));
  check('the vault key file is written with the async safeStorage API (v2)', key.v === 2);

  // A v1 key file (written with the deprecated sync API) is migrated, same key, data still readable.
  const fixture = await h.main(({ safeStorage }) => {
    const k = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    return { k: k.toString('base64'), wrapped: safeStorage.encryptString(k.toString('base64')).toString('base64') };
  });
  await h.close();
  fs.writeFileSync(path.join(profile, 'vault.key'), JSON.stringify({ v: 1, store: 'Windows DPAPI', wrapped: fixture.wrapped }));
  h = await launch(profile);
  const snap = await h.snap();
  const after = JSON.parse(fs.readFileSync(path.join(profile, 'vault.key'), 'utf8'));
  const same = await h.main(async ({ safeStorage }, w) => (await safeStorage.decryptStringAsync(Buffer.from(w, 'base64'))).result, after.wrapped);
  const origin = await h.main(() => globalThis.__formaPerf?.vaultOrigin);
  check('a v1 key file (sync API) is re-wrapped as v2 with the same key, no "key replaced"', snap.guard.vault.state === 'on' && after.v === 2 && same === fixture.k, `state=${snap.guard.vault.state} v=${after.v} via=${origin ?? '?'}`);
  await h.close();
}

// ═══ 10. Hardening audit: sandbox, site isolation, permissions, devices, file:, mixed content ═══
async function runHardening(h) {
  await h.go(`${FIRST}/`);
  const metrics = await h.main(({ app }) => app.getAppMetrics().map((m) => ({ type: m.type, sandboxed: m.sandboxed })));
  const renderers = metrics.filter((m) => m.type === 'Tab');
  check('every renderer process runs in the OS sandbox (app.getAppMetrics)', renderers.length >= 2 && renderers.every((m) => m.sandboxed === true), JSON.stringify(renderers));

  const pageEval = (code, gesture = false) =>
    h.main(async ({ webContents }, a) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(a.origin));
      return wc.executeJavaScript(a.code, a.gesture);
    }, { origin: FIRST, code, gesture });

  const perms = JSON.parse(await pageEval(`(async () => {
    const out = {};
    for (const name of ['accelerometer', 'gyroscope', 'magnetometer', 'ambient-light-sensor', 'local-fonts', 'window-management', 'idle-detection', 'storage-access', 'midi', 'background-sync', 'clipboard-read', 'geolocation', 'camera', 'microphone', 'notifications']) {
      try { out[name] = (await navigator.permissions.query({ name })).state; } catch (e) { out[name] = 'unsupported'; }
    }
    try { out['midi-sysex'] = (await navigator.permissions.query({ name: 'midi', sysex: true })).state; } catch { out['midi-sysex'] = 'unsupported'; }
    return JSON.stringify(out);
  })()`));
  const denied = ['accelerometer', 'gyroscope', 'magnetometer', 'local-fonts', 'window-management', 'idle-detection', 'storage-access'];
  check('sensors, local fonts, window management, idle detection and storage access are denied by default', denied.every((n) => perms[n] === 'denied' || perms[n] === 'unsupported'), denied.map((n) => `${n}=${perms[n]}`).join(' '));
  check('MIDI (and MIDI sysex) is never granted silently', perms.midi !== 'granted' && perms['midi-sysex'] !== 'granted', `midi=${perms.midi} sysex=${perms['midi-sysex']}`);
  check('camera, microphone, location and notifications are not pre-granted', ['camera', 'microphone', 'geolocation', 'notifications'].every((n) => perms[n] !== 'granted'), ['camera', 'microphone', 'geolocation', 'notifications'].map((n) => `${n}=${perms[n]}`).join(' '));

  const devices = JSON.parse(await pageEval(`(async () => {
    const race = (p) => Promise.race([p.then(() => 'granted', (e) => 'rejected:' + e.name), new Promise((r) => setTimeout(() => r('timeout'), 4000))]);
    return JSON.stringify({
      bluetooth: navigator.bluetooth ? await race(navigator.bluetooth.requestDevice({ acceptAllDevices: true })) : 'absent',
      usb: navigator.usb ? await race(navigator.usb.requestDevice({ filters: [] })) : 'absent',
      hid: navigator.hid ? await race(navigator.hid.requestDevice({ filters: [] }).then((d) => { if (!d.length) throw Object.assign(new Error('none'), { name: 'NotFoundError' }); })) : 'absent',
      serial: navigator.serial ? await race(navigator.serial.requestPort()) : 'absent',
    });
  })()`, true));
  check('Bluetooth, USB, HID and serial device pickers grant nothing (even with a user gesture)', Object.values(devices).every((v) => v === 'absent' || v.startsWith('rejected:')), JSON.stringify(devices));

  // file:// is unreachable from a web page: navigation, frame and fetch.
  const target = process.platform === 'win32' ? 'file:///C:/Windows/win.ini' : 'file:///etc/hosts';
  const fileFetch = await pageEval(`fetch(${JSON.stringify(target)}).then(() => 'loaded', (e) => 'blocked:' + e.name)`);
  await pageEval(`(() => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(target)}; document.body.appendChild(f); return 1; })()`);
  await pageEval(`(() => { location.href = ${JSON.stringify(target)}; return 1; })()`);
  await sleep(1200);
  const frames = await h.main(({ webContents }, origin) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(origin));
    return wc ? { top: wc.getURL(), frames: wc.mainFrame.framesInSubtree.map((f) => f.url) } : { top: 'gone', frames: [] };
  }, FIRST);
  check('a web page cannot reach file:// (navigation, iframe and fetch all blocked)', fileFetch.startsWith('blocked') && frames.top.startsWith(FIRST) && !frames.frames.some((u) => u.startsWith('file:')), `${fileFetch} top=${frames.top.slice(0, 40)} frames=${frames.frames.length}`);

  // The guard owns the session: no web session has a permission or device handler that grants by default.
  const tabsSession = await h.main(({ session }) => {
    const s = session.fromPartition('persist:web');
    return { spellcheck: s.isSpellCheckerEnabled(), preloads: s.getPreloadScripts().map((p) => p.id) };
  });
  check('web sessions carry only the fingerprinting page preload (no Node, sandboxed frames)', tabsSession.preloads.length === 1 && tabsSession.preloads[0] === 'forma-page', JSON.stringify(tabsSession.preloads));
}

async function runHardeningInternet(h) {
  let t = await h.go('https://example.com/', 15000);
  const mixed = await h.main(async ({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('https://example.com'));
    return wc.executeJavaScript(`Promise.all([
      fetch('http://example.com/').then(() => 'loaded', (e) => 'blocked:' + e.name),
      new Promise((r) => { const s = document.createElement('script'); s.src = 'http://example.com/qa-mixed.js'; s.onload = () => r('loaded'); s.onerror = () => r('blocked'); document.head.appendChild(s); }),
    ]).then((a) => a.join(','))`);
  });
  check('mixed content is blocked on an https page (http fetch and http script)', mixed === 'blocked:TypeError,blocked', mixed);

  t = await h.go('https://httpbin.org/headers', 20000);
  const body = await h.main(async ({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('https://httpbin.org'));
    return wc ? wc.executeJavaScript('document.body.innerText') : '';
  });
  let headers = {};
  try { headers = JSON.parse(body).headers ?? {}; } catch { /* page did not load */ }
  const ua = headers['User-Agent'] ?? '';
  const chua = headers['Sec-Ch-Ua'] ?? '';
  check('over https the User-Agent header has no Electron or FORMA token and a reduced Chrome version', /Chrome\/\d+\.0\.0\.0 Safari/.test(ua) && !/electron|forma/i.test(ua), ua);
  check('over https Sec-CH-UA names Google Chrome and Chromium like stable Chrome', /"Google Chrome";v="\d+"/.test(chua) && /"Chromium";v="\d+"/.test(chua) && !/electron|forma/i.test(chua), chua);
  check('over https Sec-CH-UA-Platform and -Mobile are sent', !!headers['Sec-Ch-Ua-Platform'] && headers['Sec-Ch-Ua-Mobile'] === '?0', `${headers['Sec-Ch-Ua-Platform']} ${headers['Sec-Ch-Ua-Mobile']}`);

  // Honest reporting, not a pass/fail: Electron ships without Chrome's CT log list and CRLSet updates.
  for (const host of ['no-sct.badssl.com', 'revoked.badssl.com']) {
    t = await h.go(`https://${host}/`, 15000);
    console.log(`INFO  https://${host}/ -> ${t.error ? `blocked (${t.error.code} ${t.error.description ?? ''})` : 'LOADED (not enforced by this Electron build; see docs/THREAT_MODEL.md B4-T1)'}`);
  }
}

// ═══ 11. Fingerprinting protection, user agent and client hints ═════════════════
async function runFingerprint() {
  const fpLog = [];
  const fp = await listen((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0];
    fpLog.push({ host, url: req.url, lang: req.headers['accept-language'] ?? '', chua: req.headers['sec-ch-ua'] ?? '', ua: req.headers['user-agent'] ?? '' });
    const other = host === 'localhost' ? `http://127.0.0.1:${fp.port}` : `http://localhost:${fp.port}`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(req.url.startsWith('/fp-frame') ? FP_FRAME : FP_PAGE.replace('__OTHER__', other));
  });
  const profile = newProfile();
  const run = async (h, host) => {
    await h.go(`http://${host}:${fp.port}/`);
    return h.main(async ({ webContents }, host) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(`http://${host}:`));
      return wc.executeJavaScript('window.run()', true);
    }, host);
  };
  const row = (r) => ({ early: r.early, canvas: r.canvas.dataURL, imageData: r.canvas.imageData, xoFrame: r.xoFrame?.frameCanvas, webgl: r.webgl.readPixels, webglURL: r.webgl.dataURL, audio: r.audio.hash, audioSum: Number(r.audio.sum).toFixed(9) });
  const table = [];
  let h = await launch(profile);
  try {
    const a1 = await run(h, '127.0.0.1');
    const a2 = await run(h, '127.0.0.1');
    const b1 = await run(h, 'localhost');
    await sleep(800);
    const g = (await h.snap()).guard;
    const tabId = (await h.snap()).activeTabId;
    const counted = await until(async () => (await h.snap()).guard.tabs[tabId]?.fingerprint ?? 0, 4000);
    table.push(['standard, 127.0.0.1', row(a1)], ['standard, 127.0.0.1 reload', row(a2)], ['standard, localhost', row(b1)]);

    const frameProcs = await h.main(({ webContents }, port) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(`http://localhost:${port}`));
      return wc.mainFrame.framesInSubtree.map((f) => ({ url: f.url.slice(0, 40), pid: f.osProcessId }));
    }, fp.port);
    const xo = frameProcs.find((f) => f.url.includes('/fp-frame'));
    check('site isolation: a cross-site iframe runs in another process', !!xo && xo.pid !== frameProcs[0].pid, JSON.stringify(frameProcs));

    await h.send({ type: 'guard.set', patch: { fingerprinting: 'strict' } });
    const s1 = await run(h, '127.0.0.1');
    table.push(['strict, 127.0.0.1', row(s1)]);
    await h.send({ type: 'guard.set', patch: { fingerprinting: 'standard' } });
    await h.send({ type: 'guard.site', host: '127.0.0.1', what: 'fingerprint', allow: true });
    const e1 = await run(h, '127.0.0.1');
    const info = await h.query({ type: 'guard.siteInfo', tabId: (await h.snap()).activeTabId });
    await h.send({ type: 'guard.site', host: '127.0.0.1', what: 'fingerprint', allow: false });
    await h.send({ type: 'guard.set', patch: { fingerprinting: 'off' } });
    const o1 = await run(h, '127.0.0.1');
    const o2 = await run(h, 'localhost');
    table.push(['off, 127.0.0.1 (real values)', row(o1)], ['off, localhost (real values)', row(o2)]);
    await h.send({ type: 'guard.set', patch: { fingerprinting: 'standard', commonLanguage: true } });
    fpLog.length = 0;
    const l1 = await run(h, '127.0.0.1');
    const langHeader = fpLog.find((l) => l.url === '/')?.lang;
    await h.send({ type: 'guard.set', patch: { commonLanguage: false } });
    await h.close();
    h = await launch(profile);
    const c1 = await run(h, '127.0.0.1');
    table.push(['standard, 127.0.0.1 after relaunch', row(c1)]);

    const keys = ['early', 'canvas', 'imageData', 'webgl', 'webglURL', 'audio'];
    const differs = (x, y) => keys.every((k) => row(x)[k] !== row(y)[k]);
    const same = (x, y) => keys.every((k) => row(x)[k] === row(y)[k]);
    check('control: with protection off the readouts are the real ones (identical on both sites)', same(o1, o2));
    check('standard: canvas, WebGL and audio readouts differ from the real ones', differs(a1, o1), keys.map((k) => `${k}:${row(a1)[k] === row(o1)[k] ? 'REAL' : 'farbled'}`).join(' '));
    check('standard: the first inline script already sees farbled values (patched before page scripts)', a1.early !== o1.early);
    check('standard: stable for one site within a session (reload gives the same values)', same(a1, a2));
    check('standard: differs between sites (127.0.0.1 vs localhost)', differs(a1, b1));
    check('standard: differs after a relaunch (new session key)', differs(a1, c1));
    check('a script-created about:blank frame is farbled like its parent', a1.iframeBlank.dataURL === a1.canvas.dataURL);
    check('a cross-site iframe is farbled with the top site\'s key', !!a1.xoFrame?.frameCanvas && a1.xoFrame.frameCanvas === a1.canvas.dataURL && a1.xoFrame.frameCanvas !== o1.xoFrame?.frameCanvas, `${a1.xoFrame?.frameCanvas} vs real ${o1.xoFrame?.frameCanvas}`);
    check('a single-pixel WebGL read (colour picking) stays exact in standard', a1.webgl.onePixel === o1.webgl.onePixel, `${a1.webgl.onePixel} / ${o1.webgl.onePixel}`);
    check('standard: GPU name is a common one, not the real GPU', !!a1.webgl.renderer && a1.webgl.renderer !== o1.webgl.renderer, `${a1.webgl.renderer} (real: ${o1.webgl.renderer})`);
    check('standard: hardwareConcurrency 4 or 8, deviceMemory 8, no Battery API, gamepads empty', [4, 8].includes(a1.hc) && a1.dm === 8 && a1.battery === false && JSON.parse(a1.gamepads).every((x) => x === null), `hc=${a1.hc} dm=${a1.dm} battery=${a1.battery} real hc=${o1.hc} dm=${o1.dm}`);
    const [sw, sh, aw, ah, ow, oh, iw, ih, sx] = a1.screen.split(',').map(Number);
    check('standard: screen reports the window size (screen = avail = outer = inner, screenX 0)', sw === iw && sh === ih && aw === iw && ah === ih && ow === iw && oh === ih && sx === 0, a1.screen);
    check('patched functions look native (toString, name, length, own keys, no globals added)', a1.toString === 'function toDataURL() { [native code] }' && a1.toStringOfToString === 'function toString() { [native code] }' && a1.ifrToString === a1.toString && a1.name === 'toDataURL/0' && a1.ownKeys === 'length,name' && a1.globals === o1.globals, JSON.stringify({ ts: a1.toString, k: a1.ownKeys, extraGlobals: a1.globals.split(',').filter((g) => !o1.globals.split(',').includes(g)) }));
    check('per-tab counter of randomised reads is reported', counted > 0, `${counted}`);
    check('strict: canvas/WebGL become noise, GPU name hidden, single pixels farbled (audio as standard)', ['early', 'canvas', 'imageData', 'webgl', 'webglURL'].every((k) => row(s1)[k] !== row(a1)[k] && row(s1)[k] !== row(o1)[k]) && s1.webgl.vendor === null && s1.webgl.renderer === null && s1.webgl.onePixel !== o1.webgl.onePixel, `vendor=${s1.webgl.vendor} 1px=${s1.webgl.onePixel}`);
    check('per-site exception gives that site the real values and is shown in site info', same(e1, o1) && info?.fingerprinting?.excepted === true && info.fingerprinting.level === 'off', JSON.stringify(info?.fingerprinting));
    check('navigator.userAgent has no Electron or FORMA token; brands include Google Chrome', !/electron|forma/i.test(a1.ua) && /Chrome\/\d+\.0\.0\.0/.test(a1.ua) && /Google Chrome \d+/.test(a1.brands) && /Chromium \d+/.test(a1.brands), `${a1.brands}`);
    check('high-entropy fullVersionList names Google Chrome too', /Google Chrome/.test(a1.hev) && !/electron/i.test(a1.hev), a1.hev);
    check('user agent is normalised even with protection off (not a fingerprinting setting)', !/electron|forma/i.test(o1.ua) && /Google Chrome/.test(o1.brands));
    check('Common language: navigator.languages and Accept-Language are en-US', l1.langs === 'en-US,en' && langHeader === 'en-US,en;q=0.9', `${l1.langs} / ${langHeader}`);
    check('Sec-CH-UA is sent to a potentially trustworthy origin (loopback) with Google Chrome', fpLog.some((l) => /"Google Chrome"/.test(l.chua)), fpLog.find((l) => l.chua)?.chua ?? 'none');
    console.log(`INFO  dedicated worker (not covered, documented): hc=${a1.worker?.hc} canvas=${a1.worker?.canvas} (real ${o1.worker?.canvas}) brands=${a1.worker?.brands}`);
    console.log('\nHASHES (first 16 hex of SHA-256)');
    console.log(['run'.padEnd(36), ...Object.keys(row(a1)).map((k) => k.padEnd(17))].join(''));
    for (const [k, v] of table) console.log([k.padEnd(36), ...Object.values(v).map((x) => String(x).padEnd(17))].join(''));
    console.log('');
  } finally {
    await h.close();
    fp.server.close();
  }
}

// ═══ run ═════════════════════════════════════════════════════════════════════
let exit = 0;
try {
  const profile = newProfile();
  const h = await launch(profile);
  try {
    if (want('baseline')) await runSecurityBaseline(h);
    if (want('network')) await runNetwork(h);
    if (want('downloads')) await runDownloads(h);
    if (want('prompts')) await runPrompts(h);
    if (want('internet') && !offline) await runInternet(h);
    if (want('doh')) await runDoh(h);
    if (want('engine')) await runEngine(h);
    if (want('hardening')) await runHardening(h);
    if (want('hardening') && !offline) await runHardeningInternet(h);
  } finally {
    await h.close();
  }
  if (want('storage')) await runStorage();
  if (want('startup')) await runStartup();
  if (want('fingerprint')) await runFingerprint();
} catch (err) {
  console.error('QA aborted:', err);
  exit = 1;
} finally {
  first.server.close();
  third.server.close();
  for (const p of profiles) {
    try {
      fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      /* Chromium may still hold files for a moment; the OS temp folder is cleaned later */
    }
  }
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) console.log(`FAILED:\n  ${failed.map((f) => f.name).join('\n  ')}`);
process.exit(failed.length || exit ? 1 : 0);
