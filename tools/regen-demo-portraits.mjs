// Regenerate ONLY the portraits used by the recorded demo story: magenta key for every character, the
// character's locked costume palette, and the existing first (anime) portrait as subject_reference.
// A portrait that fails the matte checks gets ONE retry. Spend cap for this run: ledger total at
// start + MONID_CAP_USD (default 0.06). Then the fallback chain decides the final file per portrait.
// Usage: node tools/regen-demo-portraits.mjs [--dry]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { key } from '../server/providers.mjs';
import { Monid, hashOf, findImage, imageInput, IMAGE_TOOL } from '../server/monid.mjs';
import { measureAttempt } from '../server/portraits.mjs';
import { CACHE, PICS, readJson, demoPortraits, migrate, applyDecisions, saveIndex, syncCostumes, existsSync } from './demo-portraits.mjs';

const dry = process.argv.includes('--dry');
const used = demoPortraits();
const chars = syncCostumes();
const ledgerPath = join(CACHE, 'monid-ledger.json');
const baseline = existsSync(ledgerPath) ? readJson(ledgerPath).spentUsd : 0;
const stepCap = Number(process.env.MONID_CAP_USD || 0.06);
const monid = new Monid({ apiKey: key('MONID_API_KEY'), ledgerPath, capUsd: Number((baseline + stepCap).toFixed(6)), log: (m) => console.log('[monid]', m) });
const idx = readJson(join(CACHE, 'assets.json'));
let stopped = null;

for (const [k, { character, prompt }] of used) {
  if (stopped) break;
  const e = migrate(idx[k]);
  const first = chars[character];
  const ref = first ? `data:image/jpeg;base64,${readFileSync(join(CACHE, 'originals', first.original)).toString('base64')}` : undefined;
  const input = imageInput('portrait', prompt, { referenceDataUrl: ref, character, costume: first?.costume });
  if (dry) { console.log(`${character} [ref ${first?.hash}]: ${input.prompt}`); continue; }
  for (let n = 1; n <= 2; n++) { // first try + ONE retry if the matte checks fail
    // the asset key is part of the hash: with a locked costume two scenes can produce the same prompt
    const h = hashOf({ asset: k, provider: IMAGE_TOOL.provider, endpoint: IMAGE_TOOL.endpoint, input: { ...input, subject_reference: ref ? first.hash : undefined }, key: 'magenta', attempt: n });
    let out;
    try { out = await monid.runWithRetry(IMAGE_TOOL.provider, IMAGE_TOOL.endpoint, input, { estimateUsd: IMAGE_TOOL.estimateUsd }); }
    catch (err) { console.log(`stop: ${err.message}`); stopped = err.message; break; }
    const img = findImage(out.output ?? out);
    if (!img) throw new Error('Monid output had no image');
    const raw = img.b64 ? Buffer.from(img.b64, 'base64') : Buffer.from(await (await fetch(img.url)).arrayBuffer());
    writeFileSync(join(CACHE, 'originals', `${h}.jpg`), raw);
    const m = measureAttempt(raw);
    writeFileSync(join(PICS, `fq_${h}.png`), m.processed.bytes);
    e.attempts.push({ key: 'magenta', detected: m.key, n, file: `fq_${h}.png`, original: `${h}.jpg`, runId: out.runId, costUsd: out.cost?.value ?? null, prompt: input.prompt, subjectReference: ref ? first.hash : null, matte: m.matte, pass: m.pass, at: new Date().toISOString() });
    saveIndex(idx); // after every run, so the index matches the ledger even if interrupted
    console.log(JSON.stringify({ character, n, key: m.key, cost: out.cost?.value, pass: m.pass, ...(m.matte || {}) }));
    if (m.pass) break;
  }
}
if (!dry) {
  const rows = applyDecisions(idx, used);
  saveIndex(idx);
  console.table(rows.map(({ edgePx, edgeLum, innerLum, ...r }) => r));
  const l = readJson(ledgerPath);
  console.log(`step spend: $${(l.spentUsd - baseline).toFixed(4)} (cap $${stepCap})${stopped ? ' STOPPED: ' + stopped : ''}`);
}
