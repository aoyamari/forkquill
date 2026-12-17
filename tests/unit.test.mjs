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
import { processBackground, processPortrait, matteStats, mattePasses } from '../server/imaging.mjs';
import { chooseFallback, boxAssets, hairTone, hairExpectation } from '../server/portraits.mjs';
import * as imaging from '../server/imaging.mjs';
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

t('cast look fix: recordedLook keeps the demo story key, so all 6 recordings still match (and look alone would not)', () => {
  const demo = JSON.parse(readFileSync(new URL('../game/forkquill/demo.json', import.meta.url), 'utf8'));
  const isolde = demo.cast.find((c) => c.name === 'Isolde');
  assert.match(isolde.look, /^young ferrywoman, silver side braid, green eyes, brown leather coat, cream scarf$/);
  assert.ok(!/weathered|fifties|grey/i.test(isolde.look));
  const manifest = readdirSync(new URL('../cache/stories/', import.meta.url)).map((f) => f.replace(/\.json$/, ''));
  assert.deepEqual(manifest, [storyKey(demo)]);
  for (const f of readdirSync(new URL('../cache/recordings/', import.meta.url))) {
    const rec = JSON.parse(readFileSync(new URL('../cache/recordings/' + f, import.meta.url), 'utf8'));
    assert.equal(branchKey({ ...demo, path: rec.path }), rec.branchKey, f);
  }
  const noRecorded = { ...demo, cast: demo.cast.map(({ recordedLook, ...c }) => c) };
  assert.notEqual(storyKey(noRecorded), storyKey(demo)); // negative control: the new look alone is a new story
  const chars = JSON.parse(readFileSync(new URL('../cache/characters.json', import.meta.url), 'utf8'));
  assert.equal(chars.Isolde.look, isolde.look);
});

t('no box fallback exists: only cut-outs, a same-character alias, or no portrait', () => {
  assert.deepEqual([chooseFallback('sib').mode, chooseFallback('sib').of], ['alias', 'sib']);
  assert.equal(chooseFallback(null).mode, 'none');
  for (const name of ['processPortraitFramed', 'processPortraitFramedNavy', 'BUST', 'NAVY']) assert.equal(imaging[name], undefined, name);
});

t('box-asset check flags any framed / _bust / _navy entry (negative control)', () => {
  assert.deepEqual(boxAssets({ a: { kind: 'portrait', file: 'fq_1.png', mask: 'chroma' }, b: { kind: 'portrait', file: null, mask: 'none' } }), []);
  assert.deepEqual(boxAssets({ g: { file: 'fq_1_bust.png' }, n: { file: 'fq_2_navy.png' }, f: { file: 'x.png', mask: 'framed' }, ff: { file: 'x.png', framedFile: 'x_framed.png' } }), ['g', 'n', 'f', 'ff']);
});

t('no active asset is a box: cache/assets.json and the static build (dist/) if present', () => {
  const idx = JSON.parse(readFileSync(new URL('../cache/assets.json', import.meta.url), 'utf8'));
  assert.deepEqual(boxAssets(idx), [], 'cache/assets.json');
  const dist = new URL('../dist/forkquill/assets.json', import.meta.url);
  if (existsSync(dist)) assert.deepEqual(boxAssets(JSON.parse(readFileSync(dist, 'utf8'))), [], 'dist/forkquill/assets.json');
  const pics = new URL('../dist/img/pictures/', import.meta.url).pathname;
  if (existsSync(pics)) assert.deepEqual(readdirSync(pics).filter((f) => /_(bust|navy)|framed/i.test(f)), [], 'dist pictures');
});

t('7 demo portraits valid: decoded cut-outs pass the matte check, aliases point at one, else no portrait (skipped without art)', () => {
  const idx = JSON.parse(readFileSync(new URL('../cache/assets.json', import.meta.url), 'utf8'));
  const pics = new URL('../game/img/pictures/', import.meta.url).pathname;
  const demo = Object.entries(idx).filter(([, e]) => e.kind === 'portrait' && (e.attempts || []).some((a) => a.key === 'magenta'));
  assert.equal(demo.length, 7);
  let n = 0;
  for (const [k, e] of demo) {
    assert.ok(['chroma', 'none'].includes(e.mask), `${k}: mask ${e.mask}`);
    if (e.mask === 'none') { assert.equal(e.file, null, k); n++; continue; }
    if (!existsSync(pics + e.file)) continue;
    const s = matteStats(decodePng(readFileSync(pics + e.file)), 'magenta');
    assert.ok(mattePasses(s), `${k} ${JSON.stringify(s)}`);
    if (e.aliasOf) assert.equal(idx[e.aliasOf].file, e.file, k);
    else assert.ok(e.attempts.some((a) => a.pass && a.file === e.file), k);
    n++;
  }
  console.log(`   (demo portraits checked: ${n})`);
});

// Every shipped portrait: right character (hair tone from the locked costume), a passing magenta cut-out,
// either its own passing attempt or an alias of one. Runs on cache/assets.json and on dist/ if built.
function portraitProblems(idx, pics, chars) {
  const out = [];
  for (const [k, e] of Object.entries(idx)) {
    if (e.kind !== 'portrait' || !(e.file || e.name)) continue;
    const file = e.file || e.name, who = k.split('|')[1];
    if (e.character && e.character !== who) out.push(`${k}: character ${e.character}`);
    if (e.mask !== 'chroma') out.push(`${k}: mask ${e.mask}`);
    if (e.attempts || e.aliasOf) { // full cache entry
      const ok = e.aliasOf ? idx[e.aliasOf] && idx[e.aliasOf].file === file && !idx[e.aliasOf].aliasOf && idx[e.aliasOf].character === who
        : e.attempts.some((a) => a.pass && a.file === file);
      if (!ok) out.push(`${k}: neither a passing attempt nor an alias of one`);
    }
    if (!existsSync(pics + file)) continue;
    const img = decodePng(readFileSync(pics + file));
    if (!mattePasses(matteStats(img, 'magenta'))) out.push(`${k}: ${file} fails the matte check`);
    const want = hairExpectation(chars[who] && chars[who].costume), tone = hairTone(img);
    if (!want) out.push(`${k}: no hair colour in ${who}'s costume`);
    else if (!want.ok(tone)) out.push(`${k}: ${file} hair tone ${tone.toFixed(1)}, ${who} should be ${want.tone}`);
  }
  return out;
}
t('every portrait shipped (cache index and dist/) is its labelled character and a passing cut-out or an alias of one', () => {
  const chars = JSON.parse(readFileSync(new URL('../cache/characters.json', import.meta.url), 'utf8'));
  const idx = JSON.parse(readFileSync(new URL('../cache/assets.json', import.meta.url), 'utf8'));
  const game = new URL('../game/img/pictures/', import.meta.url).pathname;
  assert.deepEqual(portraitProblems(idx, game, chars), []);
  // negative control: the two orphan takes removed from the index are flagged (wrong character + key mask)
  const orphans = {
    'portrait|Bram|Bram with a frost-bitten scarf wrapped tightly, his eyes wide and darting toward the cracking ice': { kind: 'portrait', character: 'Bram', file: 'fq_1cd16971c8ce51dc.png', mask: 'key', attempts: [] },
    'portrait|Isolde|Isolde with her thick grey braid and heavy, salt-stained wool coat, holding a glowing lantern': { kind: 'portrait', character: 'Isolde', file: 'fq_3e4ebb478106708f.png', mask: 'key', attempts: [] },
  };
  const neg = portraitProblems(orphans, game, chars);
  assert.ok(neg.some((p) => /Bram.*mask key/.test(p)) && neg.some((p) => /Isolde.*mask key/.test(p)), neg.join('; '));
  if (existsSync(game + 'fq_1cd16971c8ce51dc.png')) assert.ok(neg.some((p) => /fq_1cd16971c8ce51dc\.png hair tone .*Bram should be dark/.test(p)), neg.join('; '));
  // dist/: every picture is in the public index, every portrait there passes the same checks
  const dist = new URL('../dist/', import.meta.url).pathname;
  if (existsSync(dist + 'forkquill/assets.json')) {
    const pub = JSON.parse(readFileSync(dist + 'forkquill/assets.json', 'utf8'));
    const named = new Set(Object.values(pub).map((e) => e.name).filter(Boolean));
    assert.deepEqual(readdirSync(dist + 'img/pictures').filter((f) => /^fq_/.test(f) && !named.has(f)), [], 'unreferenced pictures in dist');
    const portraits = Object.fromEntries(Object.entries(pub).filter(([, e]) => e.kind === 'portrait' && e.name).map(([k, e]) => [k, { ...e, character: k.split('|')[1] }]));
    assert.deepEqual(portraitProblems(portraits, dist + 'img/pictures/', chars), []);
    console.log(`   (dist portraits checked: ${Object.keys(portraits).length} keys, ${new Set(Object.values(portraits).map((e) => e.name)).size} files)`);
  }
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
