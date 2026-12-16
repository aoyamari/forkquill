// Offline test: Monid client + cache with a fake fetch. Proves 1 run on first request, 0 on replay,
// spend-cap refusal, async polling. No network, no spend.
import { Monid, findImage, hashOf } from '../server/monid.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const calls = [];
const fakeFetch = async (url, init) => {
  calls.push([init.method, new URL(url).pathname]);
  const path = new URL(url).pathname;
  const body = (o, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(o) });
  if (path === '/v1/run') return body({ runId: 'r1', status: 'RUNNING' }, 202);
  if (path === '/v1/runs/r1') return body({ runId: 'r1', status: 'COMPLETED', output: { data: { image_urls: ['https://cdn.example/x.png'] } } });
  return body({ code: 404 }, 404);
};
const ledgerPath = mkdtempSync(tmpdir() + '/monid-') + '/ledger.json';
const m = new Monid({ apiKey: 'test', ledgerPath, capUsd: 0.01, fetchImpl: fakeFetch });
const cache = new Map();
async function getAsset(input) {
  const h = hashOf(input);
  if (cache.has(h)) return { source: 'cache', h };
  const out = await m.run('minimax', '/v1/image_generation', input, { estimateUsd: 0.0035, pollMs: 1 });
  cache.set(h, findImage(out.output));
  return { source: 'monid', h, img: cache.get(h) };
}
let pass = 0;
const a = await getAsset({ prompt: 'mira' }); assert.equal(a.source, 'monid'); assert.equal(a.img.url, 'https://cdn.example/x.png'); pass++;
const b = await getAsset({ prompt: 'mira' }); assert.equal(b.source, 'cache'); assert.equal(m.calls, 1); pass++;
assert.deepEqual(calls.map((c) => c[1]), ['/v1/run', '/v1/runs/r1']); pass++;
await getAsset({ prompt: 'b' }); // 0.007 spent
await assert.rejects(getAsset({ prompt: 'c' }), /spend cap/); pass++;
assert.equal(m.ledger().spentUsd, 0.007); pass++;
assert.deepEqual(findImage({ a: [{ b64_json: 'data:image/png;base64,AAAA' }] }), { b64: 'AAAA' }); pass++;
console.log(`monid-cache: ${pass}/6 passed`);
