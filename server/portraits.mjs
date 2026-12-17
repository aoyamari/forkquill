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

/**
 * Identity check for a cut-out: mean luminance of the top 20 % of the opaque figure (the hair).
 * Measured on the demo cut-outs: Isolde (silver hair) 204-212, Bram (black hair) 34; the two orphan
 * takes that were removed in Dec 2026 measured 122-124 (one was labelled Bram but shows a grey-haired girl).
 */
export function hairTone(img) {
  const { width: W, height: H, data } = img;
  let y0 = H, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] > 200) { if (y < y0) y0 = y; y1 = y; }
  if (y1 < 0) return null;
  const band = y0 + Math.max(1, Math.round((y1 - y0) * 0.2));
  let sum = 0, n = 0;
  for (let y = y0; y < band; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (data[i + 3] > 200) { sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; n++; }
  }
  return n ? sum / n : null;
}
/** Expected hair tone from a locked costume: "silver/white/blonde hair" -> light (>= 170), "black/dark hair" -> dark (<= 80). */
export function hairExpectation(costume) {
  const c = String(costume || '').toLowerCase();
  if (/\b(silver|white|platinum|blonde)\b[^,]*hair/.test(c)) return { tone: 'light', ok: (v) => v >= 170 };
  if (/\b(black|dark)\b[^,]*hair/.test(c)) return { tone: 'dark', ok: (v) => v <= 80 };
  return null;
}
