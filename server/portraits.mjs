// Portrait quality decisions, shared by the live server and the demo regeneration tools.
// Cut-out portraits only: a magenta-key cut-out that passes the matte checks, else a passing cut-out of
// the same character from another scene, else NO portrait (the line is shown as text only). There is no
// box fallback of any kind.
import { processPortrait, matteStats, mattePasses } from './imaging.mjs';

/** Key + measure one generated portrait (original JPEG bytes). */
export function measureAttempt(raw) {
  const processed = processPortrait(raw);
  const matte = processed.mask === 'chroma' ? matteStats(processed.rgba, processed.key) : null;
  return { processed, matte, key: processed.mask === 'chroma' ? processed.key : null, pass: Boolean(matte && mattePasses(matte)) };
}

/** Fallback for a portrait whose attempts all failed: `siblingKey` is the asset key of a passing cut-out
 * of the same character (or null). */
export function chooseFallback(siblingKey) {
  if (siblingKey) return { mode: 'alias', of: siblingKey, reason: 'cut-out failed: passing portrait of the same character from another scene' };
  return { mode: 'none', reason: 'cut-out failed and no passing portrait of this character: no portrait (text only)' };
}

/** Asset entries that would put a box on screen (framed/navy/grey bust). Must always be empty. */
export function boxAssets(index) {
  return Object.entries(index).filter(([, e]) => e && (e.mask === 'framed' || e.framedFile || e.fill || /_(bust|navy)|framed/i.test(String(e.file || '')))).map(([k]) => k);
}
