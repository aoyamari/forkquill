// Re-run the portrait decisions for the demo from the recorded magenta attempts (no Monid calls):
// passing magenta cut-out, else navy framed bust / passing portrait of the same character.
// Usage: node tools/apply-portrait-fallback.mjs
import { join } from 'node:path';
import { CACHE, readJson, demoPortraits, applyDecisions, saveIndex, syncCostumes } from './demo-portraits.mjs';

syncCostumes();
const idx = readJson(join(CACHE, 'assets.json'));
const rows = applyDecisions(idx, demoPortraits());
saveIndex(idx);
console.table(rows.map(({ edgePx, edgeLum, innerLum, ...r }) => r));
