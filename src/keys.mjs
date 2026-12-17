// Stable keys shared by the server (Node) and the browser bundle, so a static build can find a
// recording or an asset without any server. Pure JS (no crypto API), deterministic everywhere.

// cyrb53 (public domain) run with two seeds -> 16 hex chars. A cache key, not a security hash.
function cyrb53(str, seed) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}
export const hash16 = (s) => cyrb53(String(s), 0).slice(0, 8) + cyrb53(String(s), 1).slice(8);

// `recordedLook` (optional) is the look text a story was recorded with. It keeps the key, and so
// the recordings, stable when the visible description is corrected later to match the art.
const keyLook = (c) => String(c.recordedLook != null ? c.recordedLook : (c.look || ''));
const castList = (cast) => (cast || []).filter((c) => c && c.name).map((c) => [String(c.name), keyLook(c)]);

/** One story = premise + cast. */
export const storyKey = (b) => hash16(JSON.stringify(['story', String(b.premise || ''), castList(b.cast)]));

/** One branch = story + the labels picked so far (empty path = opening scene). */
export const branchKey = (b) => hash16(JSON.stringify(['branch', storyKey(b), (b.path || []).map(String)]));

/** One generated image request. */
export const assetKey = (kind, character, prompt) => `${kind}|${character || ''}|${prompt}`;
