// Development: Vite dev server for the UI, esbuild watch for main/preload, Electron restarted on main changes.
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import { context } from 'esbuild';
import electron from 'electron';

const server = await createServer({ configFile: 'vite.config.ts' });
await server.listen();
const url = `http://localhost:${server.config.server.port}`;

let child = null;
let restarting = false;
const start = () => {
  child = spawn(electron, ['.', '--enable-features=OverlayScrollbar', ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, FORMA_DEV_URL: url } });
  child.on('exit', () => { if (!restarting) { server.close(); process.exit(0); } });
};
const restart = () => {
  if (!child) return start();
  restarting = true;
  child.once('exit', () => { restarting = false; start(); });
  child.kill();
};

const common = { bundle: true, platform: 'node', target: 'node24', sourcemap: true, external: ['electron'], logLevel: 'warning' };
let first = true;
const plugin = { name: 'restart', setup(b) { b.onEnd((r) => { if (r.errors.length) return; if (first) return; restart(); }); } };
const ctxs = await Promise.all([
  context({ ...common, entryPoints: ['src/main/index.ts'], outfile: 'out/main/index.js', format: 'esm', plugins: [plugin],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } }),
  context({ ...common, entryPoints: ['src/preload/ui.ts'], outfile: 'out/preload/ui.cjs', format: 'cjs', plugins: [plugin] }),
  context({ ...common, entryPoints: ['src/preload/page.ts'], outfile: 'out/preload/page.cjs', format: 'cjs', sourcemap: false, plugins: [plugin] }),
]);
await Promise.all(ctxs.map((c) => c.rebuild()));
first = false;
await Promise.all(ctxs.map((c) => c.watch()));
start();
