// Real Monid round trip: discover -> inspect -> (optional) run 1 image. Needs MONID_API_KEY.
// Prints only non-secret fields. Full inspect/run JSON is saved under cache/monid/ for the record.
import { Monid, findImage } from '../server/monid.mjs';
import { readFileSync, existsSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { imageInput } from '../server/monid.mjs';

const dir = `${homedir()}/.config/btc-rpgmaker`;
let apiKey = process.env.MONID_API_KEY || '';
if (!apiKey && existsSync(dir)) for (const f of readdirSync(dir)) { const m = readFileSync(`${dir}/${f}`, 'utf8').match(/^MONID_API_KEY=["']?([^"'\n]+)/m); if (m) apiKey = m[1].trim(); }
if (!apiKey) { console.log('MONID_API_KEY not set'); process.exit(2); }

const out = new URL('../cache/monid/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const monid = new Monid({ apiKey, ledgerPath: new URL('../cache/monid-ledger.json', import.meta.url).pathname, capUsd: Number(process.env.MONID_CAP_USD || 3) });
const keys = (o) => (o && typeof o === 'object' ? Object.keys(o) : typeof o);

const d = await monid.discover('text to image generation');
const list = d.items ?? d.endpoints ?? d.results ?? d;
console.log('discover: top-level keys', JSON.stringify(keys(d)), 'items', Array.isArray(list) ? list.length : '?');
const i = await monid.inspect('minimax', '/v1/image_generation');
writeFileSync(out + 'inspect-minimax-image_generation.json', JSON.stringify(i, null, 2));
const { input, ...rest } = i;
console.log('inspect (without input schema):', JSON.stringify(rest).slice(0, 2500));

if (process.argv.includes('--run')) {
  const before = await monid.balance();
  console.log('balance before:', JSON.stringify(before));
  const inp = imageInput('portrait', 'a tired young lantern keeper with short dark hair and an oil-stained coat');
  let r;
  try { r = await monid.run('minimax', '/v1/image_generation', inp, { estimateUsd: 0.0035 }); }
  catch (e) { console.log('run error:', e.message); r = e.runId ? await monid.getRun(e.runId) : { error: e.message }; }
  const after = await monid.balance();
  console.log('balance after:', JSON.stringify(after));
  // Save the run response with long base64/url strings shortened.
  const shrink = (v) => (typeof v === 'string' && v.length > 200 ? `${v.slice(0, 80)}…(${v.length} chars)` : Array.isArray(v) ? v.map(shrink) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shrink(x)])) : v);
  const { caller, owner, hints, ...pub } = r; // drop account identifiers before saving
  writeFileSync(out + 'run-minimax-image_generation.json', JSON.stringify(shrink(pub), null, 2));
  console.log('run response (shortened):', JSON.stringify(shrink(pub)).slice(0, 3000));
  const img = findImage(r.output ?? r);
  console.log('image found:', img ? (img.url ? 'url' : 'b64') : 'NONE');
  if (img) {
    const bytes = img.b64 ? Buffer.from(img.b64, 'base64') : Buffer.from(await (await fetch(img.url)).arrayBuffer());
    writeFileSync(out + 'smoke-portrait.bin', bytes);
    console.log('image bytes:', bytes.length, 'magic:', bytes.subarray(0, 4).toString('hex'));
  }
  console.log('ledger:', JSON.stringify(monid.ledger()));
}
