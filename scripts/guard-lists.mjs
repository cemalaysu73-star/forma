// Build-time step: fetch the tracking-protection filter lists once and serialize them into
// assets/guard/engine.bin, which the app ships and loads. FORMA itself never fetches lists
// at startup; the only runtime fetch is the user-triggered "Update lists" in Settings.
//   node scripts/guard-lists.mjs            rebuild now
//   node scripts/guard-lists.mjs --if-missing   rebuild only when assets/guard/engine.bin is absent
import fs from 'node:fs';
import path from 'node:path';
import { FiltersEngine, adsAndTrackingLists } from '@ghostery/adblocker';

// Network blocking only. No cosmetic filters, no scriptlets, no HTML filtering: nothing from
// a list is ever injected into a page.
export const ENGINE_CONFIG = {
  loadNetworkFilters: true,
  loadExceptionFilters: true,
  loadCosmeticFilters: false,
  loadGenericCosmeticsFilters: false,
  loadCSPFilters: false,
  loadPreprocessors: false,
  enableHtmlFiltering: false,
  enableMutationObserver: false,
  guessRequestTypeFromUrl: true,
};

const dir = path.resolve('assets/guard');
const bin = path.join(dir, 'engine.bin');
if (process.argv.includes('--if-missing') && fs.existsSync(bin)) process.exit(0);

fs.mkdirSync(dir, { recursive: true });
const engine = await FiltersEngine.fromLists(fetch, adsAndTrackingLists, ENGINE_CONFIG);
const bytes = engine.serialize();
fs.writeFileSync(bin, bytes);
const { networkFilters } = engine.getFilters();
const meta = {
  builtAt: new Date().toISOString(),
  adblocker: JSON.parse(fs.readFileSync('node_modules/@ghostery/adblocker/package.json', 'utf8')).version,
  rules: networkFilters.length,
  bytes: bytes.byteLength,
  sources: adsAndTrackingLists,
};
fs.writeFileSync(path.join(dir, 'lists.json'), JSON.stringify(meta, null, 2) + '\n');
console.log(`[guard-lists] ${meta.rules} network rules, ${meta.bytes} bytes`);
