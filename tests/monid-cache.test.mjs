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
assert.deepEqual(findImage({ data: { image_base64: ['QUJD'] } }), { b64: 'QUJD' }); pass++;
// Provider failure inside a COMPLETED run must throw and book the real cost (0), not the estimate.
const failFetch = async (url) => ({ ok: true, status: 200, text: async () => JSON.stringify({ runId: 'f1', status: 'COMPLETED', providerResponse: { httpStatus: 502, error: { base_resp: { status_msg: 'infer error' } } }, cost: { value: 0, currency: 'USD' }, billedUnits: 0, output: null }) });
const m2 = new Monid({ apiKey: 'test', ledgerPath: mkdtempSync(tmpdir() + '/monid-') + '/l.json', fetchImpl: failFetch });
await assert.rejects(m2.run('minimax', '/v1/image_generation', {}, { estimateUsd: 0.0035 }), /provider error HTTP 502/); pass++;
assert.equal(m2.ledger().spentUsd, 0); assert.equal(m2.ledger().runs[0].costSource, 'response'); pass++;
console.log(`monid-cache: ${pass}/9 passed`);
