// Portrait quality decisions, shared by the live server and the demo regeneration tools.
// Order: a chroma cut-out that passes the matte checks; else a framed bust with the backdrop keyed to
// message-window navy (only if the character's interior survived the key); else a passing cut-out of
// the same character from another scene; else the navy bust anyway. Never a light box.
import { processPortrait, processPortraitFramedNavy, matteStats, mattePasses, MATTE_LIMITS } from './imaging.mjs';

export const interiorOk = (m) => Boolean(m) && m.holes <= MATTE_LIMITS.holes && m.translucent <= MATTE_LIMITS.translucent;

/** Key + measure one generated portrait (original JPEG bytes). */
export function measureAttempt(raw) {
  const processed = processPortrait(raw);
  const matte = processed.mask === 'chroma' ? matteStats(processed.rgba, processed.key) : null;
  return { processed, matte, key: processed.mask === 'chroma' ? processed.key : null, pass: Boolean(matte && mattePasses(matte)) };
}

/**
 * Fallback for a portrait whose attempts all failed. `attempts` carry { matte }; `siblingKey` is the
 * asset key of a passing cut-out of the same character (or null).
 */
export function chooseFallback(attempts, siblingKey) {
  const keyed = attempts.filter((a) => a.matte).sort((x, y) => (x.matte.holes + x.matte.translucent) - (y.matte.holes + y.matte.translucent));
  const best = keyed[0];
  if (best && interiorOk(best.matte)) return { mode: 'framed', attempt: best, reason: 'cut-out failed, interior intact: navy framed bust' };
  if (siblingKey) return { mode: 'alias', of: siblingKey, reason: 'cut-out and navy bust failed: passing portrait of the same character from another scene' };
  if (best) return { mode: 'framed', attempt: best, reason: 'no passing portrait of this character: navy framed bust (interior damaged)' };
  return { mode: 'none', reason: 'no chroma backdrop: plain cut-out' };
}

export { processPortraitFramedNavy };
