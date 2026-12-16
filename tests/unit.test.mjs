// Offline unit tests (no network, no spend): keys, prompt rotation + story summary, stream stats,
// Monid retry/cap, image processing, Rule-Zero validation of the recorded demo scenes.
process.env.OPENUI_TELEMETRY_DISABLED = '1';
process.env.DO_NOT_TRACK = '1';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import jpeg from 'jpeg-js';
import { createParser } from '@openuidev/lang-core';
import { library, ROOT } from '../src/library.mjs';
import { branchKey, storyKey, assetKey, hash16 } from '../src/keys.mjs';
import { EXAMPLES, exampleIndex, systemPrompt, userMessage } from '../src/prompt.mjs';
import { streamStats } from '../server/providers.mjs';
import { Monid } from '../server/monid.mjs';
import { processBackground, processPortrait, processPortraitFramed, matteStats, mattePasses, BUST } from '../server/imaging.mjs';
import { existsSync } from 'node:fs';

let n = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

t('keys are stable, 16 hex chars, and path-sensitive', () => {
  const s = { premise: 'p', cast: [{ name: 'A', look: 'x' }] };
  assert.match(hash16('x'), /^[0-9a-f]{16}$/);
  assert.equal(storyKey(s), storyKey({ ...s, path: ['z'] }));
  assert.notEqual(branchKey({ ...s, path: [] }), branchKey({ ...s, path: ['a'] }));
  assert.notEqual(branchKey({ ...s, path: ['a', 'b'] }), branchKey({ ...s, path: ['b', 'a'] }));
  assert.equal(assetKey('portrait', 'A', 'x'), 'portrait|A|x');
});

t('system prompt examples rotate by seed and are all neutral (no demo names)', () => {
  const picked = new Set(Array.from({ length: 30 }, (_, i) => exampleIndex(`seed-${i}`)));
  assert.equal(picked.size, EXAMPLES.length);
  for (let i = 0; i < 12; i++) assert.doesNotMatch(systemPrompt(`s${i}`), /Mira|Lantern Gate|Isolde|Bram/);
});

t('user message carries the story summary (speakers + facts + picks)', () => {
  const m = userMessage({ premise: 'P', cast: [{ name: 'Ann', look: 'red coat' }], story: [{ title: 'One', speakers: [{ name: 'Ann', portrait: 'red coat' }], facts: ['Ann lies.'], picked: 'Run' }], pick: { label: 'Run', message: 'I run.' } });
  for (const s of ['P', 'Ann', 'red coat', 'Ann lies.', 'Run']) assert.ok(m.includes(s), s);
});

t('streamStats: TTFB, chunk rate, chars per chunk', () => {
  const s = streamStats([[800, 90], [900, 90], [1000, 92]], 1100);
  assert.equal(s.ttfbMs, 800); assert.equal(s.chunks, 3); assert.equal(s.chars, 272); assert.equal(s.chunksPerSec, 10);
});

t('Monid retries once on a provider error inside a COMPLETED run, books only real cost', async () => {
  let runs = 0;
  const fetchImpl = async (url) => {
    const p = new URL(url).pathname;
    const body = (o) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });
    if (p === '/v1/run') { runs++; return body(runs === 1 ? { runId: 'a', status: 'COMPLETED', providerResponse: { httpStatus: 502 }, cost: { value: 0, currency: 'USD' } } : { runId: 'b', status: 'COMPLETED', providerResponse: { httpStatus: 200 }, cost: { value: 0.0035, currency: 'USD' }, output: { data: { image_base64: ['eA=='] } } }); }
    return { ok: false, status: 404, text: async () => '{}' };
  };
  const m = new Monid({ apiKey: 'k', ledgerPath: mkdtempSync(tmpdir() + '/fq-') + '/l.json', capUsd: 1, fetchImpl, log: () => {} });
  const out = await m.runWithRetry('minimax', '/v1/image_generation', {}, { estimateUsd: 0.0035 });
  assert.equal(runs, 2); assert.equal(out.runId, 'b');
  assert.equal(m.ledger().spentUsd, 0.0035);
});

t('Monid refuses a run that would pass the spend cap', async () => {
  const m = new Monid({ apiKey: 'k', ledgerPath: mkdtempSync(tmpdir() + '/fq-') + '/l.json', capUsd: 0.001, fetchImpl: async () => { throw new Error('must not call'); }, log: () => {} });
  await assert.rejects(m.run('minimax', '/v1/image_generation', {}, { estimateUsd: 0.0035 }), /cap/i);
});

const fakeJpeg = (w, h, bg, fg) => {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inside = Math.hypot(x - w / 2, y - h * 0.55) < w * 0.42;
    const c = inside ? fg : bg; const i = (y * w + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  }
  return jpeg.encode({ data, width: w, height: h }, 90).data;
};

t('background -> 816x624 JPEG (.jpg)', () => {
  const r = processBackground(fakeJpeg(400, 300, [30, 60, 90], [200, 200, 200]));
  assert.equal(r.ext, 'jpg');
  const d = jpeg.decode(r.bytes); assert.equal(d.width, 816); assert.equal(d.height, 624);
});

t('portrait on plain background -> PNG with transparent keyed background', () => {
  const r = processPortrait(fakeJpeg(300, 400, [220, 220, 222], [120, 60, 40]));
  assert.equal(r.ext, 'png'); assert.equal(r.mask, 'key');
  assert.ok(r.keyedRatio > 0.3 && r.keyedRatio < 0.75);
  assert.equal(r.bytes.subarray(1, 4).toString(), 'PNG');
});

t('portrait whose background floods the subject falls back to a vignette', () => {
  const r = processPortrait(fakeJpeg(300, 400, [20, 20, 20], [24, 22, 22]));
  assert.equal(r.mask, 'vignette');
});

// chroma-key portrait: silver hair + white scarf (the hard case for a light background) on green,
// with soft anti-aliased edges; `cloth` lets a test put key-coloured clothing on the character.
const chromaJpeg = ({ cloth = [245, 245, 245], key = [20, 190, 70] } = {}) => {
  const w = 360, h = 480, data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const head = Math.hypot(x - 180, y - 200) - 110;
    const d = y > 300 ? Math.min(head, Math.abs(x - 180) - 150) : head;
    const t = Math.min(1, Math.max(0, 0.5 - d / 4));
    const sub = y > 300 ? cloth : [200, 200, 205];
    const i = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) data[i + c] = sub[c] * t + key[c] * (1 - t);
    data[i + 3] = 255;
  }
  return jpeg.encode({ data, width: w, height: h }, 90).data;
};

t('chroma key keeps silver hair and a white scarf: no halo, no spill, no holes, solid interior', () => {
  const r = processPortrait(chromaJpeg());
  assert.equal(r.mask, 'chroma'); assert.equal(r.key, 'green');
  const s = matteStats(r.rgba, r.key);
  assert.ok(mattePasses(s), JSON.stringify(s));
  const at = (x, y) => r.rgba.data[(y * r.rgba.width + x) * 4 + 3];
  assert.ok(at(180, 120) > 250 && at(180, 360) > 250, 'hair and scarf interior opaque');
  assert.ok(at(5, 5) < 5, 'background transparent');
});

t('matte check rejects a character wearing the key colour (falls back to framed)', () => {
  const r = processPortrait(chromaJpeg({ cloth: [60, 150, 80] }));
  const s = matteStats(r.rgba, r.key);
  assert.ok(!mattePasses(s), JSON.stringify(s));
});

t('matte check rejects a light halo on the silhouette (edge-luminance control)', () => {
  const w = 120, h = 160, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x - w / 2, y - h * 0.5) - 45, i = (y * w + x) * 4, ring = d >= -3 && d < 0;
    data[i] = data[i + 1] = data[i + 2] = ring ? 225 : 60;
    data[i + 3] = d >= 0 ? 0 : ring ? 128 : 255;
  }
  const s = matteStats({ data, width: w, height: h });
  assert.ok(s.halo > 20 && !mattePasses(s), JSON.stringify(s));
});

t('framed bust fallback: opaque rectangular crop + export copy with the frame baked in', () => {
  const f = processPortraitFramed(chromaJpeg());
  assert.equal(f.mask, 'framed');
  assert.equal(f.bytes.readUInt32BE(16), BUST.w); assert.equal(f.bytes.readUInt32BE(20), BUST.h);
  assert.equal(f.framedBytes.readUInt32BE(16), BUST.w + BUST.pad * 2);
});

t('every demo portrait is a passing chroma cut-out or a framed bust, and its files exist (skipped without art)', () => {
  const idx = JSON.parse(readFileSync(new URL('../cache/assets.json', import.meta.url), 'utf8'));
  const pics = new URL('../game/img/pictures/', import.meta.url).pathname;
  let n = 0;
  for (const e of Object.values(idx)) {
    if (e.kind !== 'portrait' || !e.chromaAttempt) continue;
    assert.ok(e.mask === 'framed' || (e.mask === 'chroma' && e.chromaAttempt.pass), e.file);
    if (e.mask === 'framed') assert.ok(e.framedFile);
    if (existsSync(pics + e.file)) { assert.ok(!e.framedFile || existsSync(pics + e.framedFile)); n++; }
  }
  console.log(`   (demo portraits checked: ${n})`);
});

t('every recorded demo scene is valid OpenUI Lang (Rule Zero: no prose, no parse errors)', () => {
  const parser = createParser(library.toJSONSchema(), ROOT);
  const dir = new URL('../cache/recordings/', import.meta.url).pathname;
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 3);
  for (const f of files) {
    const rec = JSON.parse(readFileSync(dir + f, 'utf8'));
    const r = parser.parse(rec.text);
    assert.equal(r.root?.typeName, 'Scene', f);
    assert.deepEqual((r.meta.errors || []).filter((e) => e.code !== 'unknown-component'), [], f);
    const prose = rec.text.split('\n').filter((l) => l.trim() && !/^\s*[A-Za-z_][A-Za-z0-9_]*\s*=/.test(l));
    assert.deepEqual(prose, [], f);
    assert.ok(rec.timing.length >= 1 && rec.ttfbMs > 0, f);
  }
});

for (const [name, fn] of tests) { await fn(); n++; console.log('ok -', name); }
console.log(`${n}/${tests.length} unit tests passed`);
