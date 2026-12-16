// One real Monid round trip: discover -> inspect -> run (1 image). Needs MONID_API_KEY.
// Prints only non-secret fields (endpoint, price, status, runId, cost).
import { Monid, findImage } from '../server/monid.mjs';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
const dir = `${homedir()}/.config/btc-rpgmaker`;
let apiKey = process.env.MONID_API_KEY || '';
if (!apiKey && existsSync(dir)) for (const f of readdirSync(dir)) { const m = readFileSync(`${dir}/${f}`, 'utf8').match(/^MONID_API_KEY=(.+)$/m); if (m) apiKey = m[1].trim(); }
if (!apiKey) { console.log('MONID_API_KEY not set: create a key at https://app.monid.ai/access/api-keys and save it to ~/.config/btc-rpgmaker/monid.env'); process.exit(2); }
const monid = new Monid({ apiKey, ledgerPath: new URL('../cache/monid-ledger.json', import.meta.url).pathname });
const d = await monid.discover('text to image generation');
console.log('discover:', JSON.stringify(d).slice(0, 1500));
const i = await monid.inspect('minimax', '/v1/image_generation');
console.log('inspect:', JSON.stringify(i).slice(0, 3000));
if (process.argv.includes('--run')) {
  const out = await monid.run('minimax', '/v1/image_generation', { model: 'image-01', prompt: 'test portrait of a lantern keeper', aspect_ratio: '1:1', response_format: 'url', n: 1 }, { estimateUsd: 0.0035 });
  console.log('run:', out.status, out.runId, 'image:', JSON.stringify(findImage(out.output ?? out)).slice(0, 120));
  console.log('ledger:', JSON.stringify(monid.ledger()));
}
