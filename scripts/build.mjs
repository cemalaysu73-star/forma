// Production build: renderer with Vite, main (ESM) and preload (CJS, sandboxed) with esbuild.
import { build as vite } from 'vite';
import { build as esbuild, context } from 'esbuild';

const watch = process.argv.includes('--watch');
const common = { bundle: true, platform: 'node', target: 'node24', sourcemap: true, external: ['electron'], logLevel: 'warning' };
const targets = [
  { ...common, entryPoints: ['src/main/index.ts'], outfile: 'out/main/index.js', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } },
  { ...common, entryPoints: ['src/preload/ui.ts'], outfile: 'out/preload/ui.cjs', format: 'cjs' },
  // Page preload (fingerprinting protection, guard feature): sandboxed, so one self-contained CJS file.
  { ...common, entryPoints: ['src/preload/page.ts'], outfile: 'out/preload/page.cjs', format: 'cjs', sourcemap: false },
];

if (watch) {
  for (const t of targets) await (await context(t)).watch();
  console.log('[build] watching main + preload');
} else {
  await Promise.all(targets.map((t) => esbuild(t)));
  if (!process.argv.includes('--no-renderer')) await vite({ configFile: 'vite.config.ts', logLevel: 'warn' });
  console.log('[build] done');
}
