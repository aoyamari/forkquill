// Demo portrait bookkeeping shared by tools/regen-demo-portraits.mjs and tools/apply-portrait-fallback.mjs.
process.env.OPENUI_TELEMETRY_DISABLED = '1';
process.env.DO_NOT_TRACK = '1';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createParser } from '@openuidev/lang-core';
import { library, ROOT as ROOT_COMPONENT } from '../src/library.mjs';
import { assetKey, storyKey } from '../src/keys.mjs';
import { measureAttempt, chooseFallback, processPortraitFramedNavy } from '../server/portraits.mjs';

export const ROOT = new URL('..', import.meta.url).pathname;
export const CACHE = join(ROOT, 'cache');
export const PICS = join(ROOT, 'game/img/pictures');
export const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

export const demoStory = () => readJson(join(ROOT, 'game/forkquill/demo.json'));

/** asset key -> { character, prompt } for every Speaker portrait in the recorded demo branches. */
export function demoPortraits() {
  const story = demoStory();
  const manifest = readJson(join(CACHE, 'stories', `${storyKey(story)}.json`));
  const parser = createParser(library.toJSONSchema(), ROOT_COMPONENT);
  const used = new Map();
  for (const k of Object.keys(manifest.branches)) {
    const rec = readJson(join(CACHE, 'recordings', `${k}.json`));
    for (const b of parser.parse(rec.text).root?.props?.beats || []) {
      if (b.typeName !== 'Speaker' || !b.props.portrait) continue;
      used.set(assetKey('portrait', b.props.name, b.props.portrait), { character: b.props.name, prompt: b.props.portrait });
    }
  }
  return used;
}

/** Older entries kept the green attempt as `chromaAttempt`: move it into the `attempts` history. */
export function migrate(e) {
  e.attempts ||= [];
  if (e.chromaAttempt) { e.attempts.unshift({ key: 'green', n: 1, ...e.chromaAttempt }); delete e.chromaAttempt; }
  delete e.bustSource;
  return e;
}

/**
 * Final file per demo portrait from its magenta attempts:
 *  1. a passing magenta cut-out;
 *  2. else chooseFallback: navy framed bust / passing cut-out of the same character / navy bust anyway.
 * Writes the picture files and updates the entries. Returns rows for a report.
 */
export function applyDecisions(idx, used) {
  const rows = [], failing = [];
  for (const [k, { character }] of used) {
    const e = migrate(idx[k]);
    const magenta = e.attempts.filter((a) => a.key === 'magenta');
    for (const a of magenta) { // re-measure from the original (deterministic) and rewrite the cut-out file
      const m = measureAttempt(readFileSync(join(CACHE, 'originals', a.original)));
      const keyed = m.key === 'magenta';
      Object.assign(a, { detected: m.key, matte: keyed ? m.matte : null, pass: keyed && m.pass });
      writeFileSync(join(PICS, a.file), m.processed.bytes);
    }
    const ok = magenta.find((a) => a.pass);
    if (ok) Object.assign(e, { file: ok.file, mask: 'chroma', framedFile: null, aliasOf: null, fill: null, decision: `magenta cut-out passed (attempt ${ok.n})` });
    else failing.push(k);
  }
  for (const k of failing) {
    const e = idx[k], character = used.get(k).character;
    const magenta = e.attempts.filter((a) => a.key === 'magenta');
    const sibling = [...used.keys()].find((o) => o !== k && used.get(o).character === character && idx[o].mask === 'chroma' && !idx[o].aliasOf);
    const fb = chooseFallback(magenta, sibling || null);
    if (fb.mode === 'framed') {
      const h = fb.attempt.original.replace(/\.jpg$/, '');
      const f = processPortraitFramedNavy(readFileSync(join(CACHE, 'originals', fb.attempt.original)));
      const file = `fq_${h}_navy.png`, framedFile = `fq_${h}_navy_framed.png`;
      writeFileSync(join(PICS, file), f.bytes);
      writeFileSync(join(PICS, framedFile), f.framedBytes);
      Object.assign(e, { file, framedFile, mask: 'framed', fill: 'navy', aliasOf: null, decision: `${fb.reason} (from attempt ${fb.attempt.n})` });
    } else if (fb.mode === 'alias') {
      Object.assign(e, { file: idx[sibling].file, framedFile: null, mask: 'chroma', fill: null, aliasOf: sibling, decision: fb.reason });
    } else {
      throw new Error(`${k}: no magenta attempt to fall back on`);
    }
  }
  for (const [k, { character }] of used) {
    const e = idx[k];
    const last = e.attempts.filter((a) => a.key === 'magenta');
    rows.push({ character, final: e.mask + (e.fill ? `/${e.fill}` : '') + (e.aliasOf ? ' (alias)' : ''), file: e.file, attempts: last.map((a) => `${a.n}:${a.pass ? 'pass' : 'fail'}`).join(' '), ...(last.at(-1)?.matte || {}) });
  }
  return rows;
}

export function saveIndex(idx) { writeFileSync(join(CACHE, 'assets.json'), JSON.stringify(idx, null, 2)); }

/** Copy locked costumes from the demo cast into cache/characters.json (used by the live server too). */
export function syncCostumes() {
  const chars = readJson(join(CACHE, 'characters.json'));
  for (const c of demoStory().cast) if (chars[c.name]) { chars[c.name].costume = c.costume || null; delete chars[c.name].framed; }
  writeFileSync(join(CACHE, 'characters.json'), JSON.stringify(chars, null, 2));
  return chars;
}

export { existsSync };
