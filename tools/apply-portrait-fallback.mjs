// Decide, per character, between the chroma-keyed portrait and the framed bust fallback, and write the
// final demo portrait files. Rule: if ANY of a character's chroma portraits fails the matte checks
// (halo / spill / holes / translucent interior), that character uses framed busts for every portrait.
// The framed bust is cropped (no keying) from the character's original portrait (the pre-chroma image,
// same art style as the rest of the demo); the chroma attempt is kept in the entry as `chromaAttempt`.
// No Monid calls. Re-runnable. Usage: node tools/apply-portrait-fallback.mjs
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { processPortrait, processPortraitFramed, matteStats, mattePasses } from '../server/imaging.mjs';
import { demoPortraits } from './regen-demo-portraits.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const CACHE = join(ROOT, 'cache'), PICS = join(ROOT, 'game/img/pictures');
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const hashOfFile = (f) => f.replace(/^fq_/, '').replace(/(_bust)?\.png$/, '');

const idx = readJson(join(CACHE, 'assets.json'));
const chars = readJson(join(CACHE, 'characters.json'));
const used = demoPortraits();
const verdicts = {};
const rows = [];
for (const [k, { character }] of used) {
  const e = idx[k];
  const attempt = e.chromaAttempt || { file: e.file, original: `${hashOfFile(e.file)}.jpg`, runId: e.runId, costUsd: e.costUsd };
  const r = processPortrait(readFileSync(join(CACHE, 'originals', attempt.original)));
  const stats = r.mask === 'chroma' ? matteStats(r.rgba, r.key) : null;
  attempt.matte = stats;
  attempt.pass = Boolean(stats && mattePasses(stats));
  writeFileSync(join(PICS, attempt.file), r.bytes); // keyed attempt stays on disk for comparison (not used)
  e.chromaAttempt = attempt;
  verdicts[character] = (verdicts[character] ?? true) && attempt.pass;
}
for (const [k, { character }] of used) {
  const e = idx[k];
  const pass = verdicts[character];
  if (pass) {
    Object.assign(e, { file: e.chromaAttempt.file, mask: 'chroma', framedFile: null });
  } else {
    const prior = e.replaced?.file && !e.replaced.file.includes('_bust') ? e.replaced.file : null;
    const sourceHash = prior ? hashOfFile(prior) : hashOfFile(e.chromaAttempt.file);
    const src = join(CACHE, 'originals', `${sourceHash}.jpg`);
    if (!existsSync(src)) throw new Error(`missing original ${sourceHash}`);
    const f = processPortraitFramed(readFileSync(src));
    const file = `fq_${sourceHash}_bust.png`, framedFile = `fq_${sourceHash}_bust_framed.png`;
    writeFileSync(join(PICS, file), f.bytes);
    writeFileSync(join(PICS, framedFile), f.framedBytes);
    Object.assign(e, { file, framedFile, mask: 'framed', bustSource: `${sourceHash}.jpg` });
  }
  rows.push({ character, mask: e.mask, file: e.file, chroma: e.chromaAttempt.file, pass: e.chromaAttempt.pass, ...(e.chromaAttempt.matte || {}) });
}
for (const [c, pass] of Object.entries(verdicts)) if (chars[c]) chars[c].framed = !pass;
writeFileSync(join(CACHE, 'assets.json'), JSON.stringify(idx, null, 2));
writeFileSync(join(CACHE, 'characters.json'), JSON.stringify(chars, null, 2));
console.table(rows.map(({ edgePx, edgeLum, innerLum, ...r }) => r));
console.log('per character:', JSON.stringify(Object.fromEntries(Object.entries(verdicts).map(([c, p]) => [c, p ? 'chroma' : 'framed']))));
