// One-off repair (no new Monid runs): two demo scenes of Isolde had the same locked-costume prompt and
// so the same file hash; the second scene's attempt overwrote the first scene's image. This re-reads the
// first run's output with GET /v1/runs/<runId> (a read, not a run) and stores both attempts under
// per-asset hashes. Usage: node tools/recover-run.mjs
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { key } from '../server/providers.mjs';
import { Monid, hashOf, findImage } from '../server/monid.mjs';
import { measureAttempt } from '../server/portraits.mjs';
import { CACHE, PICS, readJson, saveIndex } from './demo-portraits.mjs';

const idx = readJson(join(CACHE, 'assets.json'));
const byOriginal = new Map();
for (const [k, e] of Object.entries(idx)) for (const a of e.attempts || []) if (a.key === 'magenta') {
  if (!byOriginal.has(a.original)) byOriginal.set(a.original, []);
  byOriginal.get(a.original).push([k, a]);
}
const monid = new Monid({ apiKey: key('MONID_API_KEY'), ledgerPath: join(CACHE, 'monid-ledger.json'), capUsd: 0 });
for (const [orig, users] of byOriginal) {
  if (users.length < 2) continue;
  // the last writer's bytes are on disk; every earlier one is fetched again from its run
  const lastAt = users.map(([, a]) => a.at).sort().at(-1);
  for (const [k, a] of users) {
    const h = hashOf({ asset: k, original: orig, runId: a.runId });
    let raw;
    if (a.at === lastAt) raw = readFileSync(join(CACHE, 'originals', orig));
    else {
      const run = await monid.getRun(a.runId);
      const img = findImage(run.output ?? run);
      if (!img?.b64) throw new Error(`run ${a.runId}: no base64 image in the stored output`);
      raw = Buffer.from(img.b64, 'base64');
    }
    writeFileSync(join(CACHE, 'originals', `${h}.jpg`), raw);
    const m = measureAttempt(raw);
    writeFileSync(join(PICS, `fq_${h}.png`), m.processed.bytes);
    Object.assign(a, { file: `fq_${h}.png`, original: `${h}.jpg`, detected: m.key, matte: m.matte, pass: m.pass, recovered: a.at !== lastAt ? 'GET /v1/runs' : undefined });
    console.log(k.slice(0, 60), a.n, a.runId, '->', h, 'pass', m.pass, JSON.stringify(m.matte));
  }
}
saveIndex(idx);
