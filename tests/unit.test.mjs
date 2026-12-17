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
import { processBackground, processPortrait, processPortraitFramedNavy, matteStats, mattePasses, cornerLuminance, BUST } from '../server/imaging.mjs';
import { chooseFallback } from '../server/portraits.mjs';
import { portraitPrompt } from '../server/monid.mjs';
import { decodePng } from '../tools/png.mjs';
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

// chroma-key portrait: silver hair + white scarf (the hard case for a light background) with soft
// anti-aliased edges, on the magenta key (default) or green; `cloth` puts e.g. key-coloured clothing on.
const MAGENTA = [255, 0, 255], GREEN = [20, 190, 70];
const chromaJpeg = ({ cloth = [245, 245, 245], key = MAGENTA } = {}) => {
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

t('portrait prompt: magenta key, locked costume, expression only from the scene text', () => {
  const p = portraitPrompt('a young man with a frost-bitten scarf and nervous, wide eyes', { character: 'Bram', costume: 'anime style, black spiky hair, charcoal grey coat, light grey scarf', hasReference: true });
  assert.ok(p.startsWith('Bram, anime style, black spiky hair, charcoal grey coat, light grey scarf, nervous, wide eyes'), p);
  for (const s of ['anime cel-shaded bust portrait', 'same art style as reference', 'flat solid pure magenta (#FF00FF) background', 'no shadows', 'no gradient', 'no magenta or pink on the character', 'no green, teal, sage, pink or purple']) assert.ok(p.includes(s), s);
  assert.doesNotMatch(p, /frost-bitten/);
  assert.ok(p.length <= 1500);
});

t('magenta key keeps silver hair and a white scarf: no halo, no spill, no holes, solid interior', () => {
  const r = processPortrait(chromaJpeg());
  assert.equal(r.mask, 'chroma'); assert.equal(r.key, 'magenta');
  const s = matteStats(r.rgba, r.key);
  assert.ok(mattePasses(s), JSON.stringify(s));
  const at = (x, y) => r.rgba.data[(y * r.rgba.width + x) * 4 + 3];
  assert.ok(at(180, 120) > 250 && at(180, 360) > 250, 'hair and scarf interior opaque');
  assert.ok(at(5, 5) < 5, 'background transparent');
  // no magenta left in the semi-transparent edge pixels (spill suppression)
  let worst = 0;
  for (let p = 0; p < r.rgba.width * r.rgba.height; p++) {
    const a = r.rgba.data[p * 4 + 3]; if (a < 26 || a > 229) continue;
    const [R, G, B] = r.rgba.data.subarray(p * 4, p * 4 + 3); worst = Math.max(worst, Math.min(R, B) - G);
  }
  assert.ok(worst <= 8, `edge spill ${worst}`);
});

t('green key still works (older cached portraits)', () => {
  const r = processPortrait(chromaJpeg({ key: GREEN }));
  assert.equal(r.key, 'green'); assert.ok(mattePasses(matteStats(r.rgba, r.key)));
});

t('matte check rejects a character wearing the key colour (magenta coat, green coat on green)', () => {
  for (const [cloth, key] of [[[200, 40, 190], MAGENTA], [[230, 70, 220], MAGENTA], [[60, 150, 80], GREEN]]) {
    const r = processPortrait(chromaJpeg({ cloth, key }));
    const s = matteStats(r.rgba, r.key);
    assert.ok(!mattePasses(s), `${cloth} ${JSON.stringify(s)}`);
  }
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

t('navy framed bust: backdrop keyed to message-window navy (dark corners, no light box), frame copy', () => {
  const f = processPortraitFramedNavy(chromaJpeg());
  assert.equal(f.mask, 'framed'); assert.equal(f.fill, 'navy');
  assert.equal(f.bytes.readUInt32BE(16), BUST.w); assert.equal(f.bytes.readUInt32BE(20), BUST.h);
  assert.equal(f.framedBytes.readUInt32BE(16), BUST.w + BUST.pad * 2);
  const img = decodePng(f.bytes);
  assert.ok(cornerLuminance(img) < 60, `corner luminance ${cornerLuminance(img)}`);
  const mid = (img.height * 0.3 | 0) * img.width + (img.width / 2 | 0);
  assert.ok(img.data[mid * 4] > 150, 'silver hair kept bright inside the bust');
});

t('fallback order: navy bust if the interior survived, else a passing sibling, never nothing', () => {
  const good = { holes: 0, translucent: 0.001 }, bad = { holes: 0.05, translucent: 0.3 };
  assert.equal(chooseFallback([{ matte: good }], 'sib').mode, 'framed');
  assert.deepEqual([chooseFallback([{ matte: bad }], 'sib').mode, chooseFallback([{ matte: bad }], 'sib').of], ['alias', 'sib']);
  assert.equal(chooseFallback([{ matte: bad }], null).mode, 'framed');
  assert.equal(chooseFallback([{ matte: bad }, { matte: good }], 'sib').attempt.matte, good);
});

t('7 demo portraits valid: decoded files pass the matte check, or are navy busts / same-character aliases (skipped without art)', () => {
  const idx = JSON.parse(readFileSync(new URL('../cache/assets.json', import.meta.url), 'utf8'));
  const pics = new URL('../game/img/pictures/', import.meta.url).pathname;
  const demo = Object.entries(idx).filter(([, e]) => e.kind === 'portrait' && (e.attempts || []).some((a) => a.key === 'magenta'));
  assert.equal(demo.length, 7);
  let n = 0;
  for (const [k, e] of demo) {
    assert.doesNotMatch(e.file, /_bust\.png$/, 'no grey bust in use');
    if (!existsSync(pics + e.file)) continue;
    const img = decodePng(readFileSync(pics + e.file));
    if (e.mask === 'chroma') {
      const s = matteStats(img, 'magenta');
      assert.ok(mattePasses(s), `${k} ${JSON.stringify(s)}`);
      if (e.aliasOf) assert.equal(idx[e.aliasOf].file, e.file, k);
      else assert.ok(e.attempts.some((a) => a.pass && a.file === e.file), k);
    } else {
      assert.equal(e.mask, 'framed', k); assert.equal(e.fill, 'navy', k);
      assert.ok(cornerLuminance(img) < 80, `${k} corner luminance ${cornerLuminance(img)}`);
      assert.ok(existsSync(pics + e.framedFile), e.framedFile);
    }
    n++;
  }
  console.log(`   (demo portrait files checked: ${n})`);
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
