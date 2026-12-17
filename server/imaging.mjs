// Turn Monid/MiniMax JPEG output into MV-ready PNGs: resized, and for portraits a soft alpha
// mask (plain-background key + elliptical vignette) so they do not show as dark squares.
import jpeg from 'jpeg-js';
import { Img } from '../tools/png.mjs';

export const PORTRAIT_H = 480;
export const BG_W = 816;
export const BG_H = 624;

export function decodeImage(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const d = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 512 });
    return { width: d.width, height: d.height, data: d.data };
  }
  throw new Error(`unsupported image format (magic ${buf.subarray(0, 4).toString('hex')})`);
}

// Area-average resize of an RGBA buffer; crop box (sx, sy, sw, sh) in source pixels.
function resize(src, w, h, crop = { sx: 0, sy: 0, sw: src.width, sh: src.height }) {
  const out = new Img(w, h);
  const fx = crop.sw / w, fy = crop.sh / h;
  for (let y = 0; y < h; y++) {
    const y0 = crop.sy + y * fy, y1 = y0 + fy;
    for (let x = 0; x < w; x++) {
      const x0 = crop.sx + x * fx, x1 = x0 + fx;
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) {
        for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
          const i = (Math.min(yy, src.height - 1) * src.width + Math.min(xx, src.width - 1)) * 4;
          r += src.data[i]; g += src.data[i + 1]; b += src.data[i + 2]; n++;
        }
      }
      const o = (y * w + x) * 4;
      out.px[o] = r / n; out.px[o + 1] = g / n; out.px[o + 2] = b / n; out.px[o + 3] = 255;
    }
  }
  return out;
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Background: cover-crop to 816x624, re-encoded as JPEG (q85). Returns { bytes, ext }. */
export function processBackground(buf) {
  const src = decodeImage(buf);
  const scale = Math.max(BG_W / src.width, BG_H / src.height);
  const sw = BG_W / scale, sh = BG_H / scale;
  const img = resize(src, BG_W, BG_H, { sx: (src.width - sw) / 2, sy: (src.height - sh) / 2, sw, sh });
  const out = jpeg.encode({ data: Buffer.from(img.px.buffer), width: BG_W, height: BG_H }, 85);
  return { bytes: out.data, ext: 'jpg' };
}

/**
 * Portrait: resize to 480 px high; flood-fill the plain background from the border (pixels close to
 * the corner colour and connected to the edge become transparent), feather the edge, add a soft
 * bottom fade. Returns { bytes, ext: 'png', keyedRatio }.
 */
export function processPortrait(buf, { tolerance = 42 } = {}) {
  const src = decodeImage(buf);
  const h = PORTRAIT_H, w = Math.round((src.width / src.height) * h);
  const img = resize(src, w, h);
  const px = img.px;
  let br = 0, bg = 0, bb = 0, n = 0;
  for (const [cx, cy] of [[0, 0], [w - 10, 0], [0, Math.floor(h / 2)], [w - 10, Math.floor(h / 2)]]) {
    for (let y = cy; y < cy + 10; y++) for (let x = cx; x < cx + 10; x++) { const i = (y * w + x) * 4; br += px[i]; bg += px[i + 1]; bb += px[i + 2]; n++; }
  }
  br /= n; bg /= n; bb /= n;
  // chroma backgrounds come back as darker "studio" greens/magentas, so detect by dominance, not purity
  const key = bg > 90 && bg - Math.max(br, bb) > 40 ? 'green' : Math.min(br, bb) > 90 && Math.min(br, bb) - bg > 40 ? 'magenta' : null;
  if (key) return chromaKey(img, [br, bg, bb], key);
  // Legacy path (portraits generated before the chroma prompt): plain-background flood fill.
  const near = (p) => Math.hypot(px[p * 4] - br, px[p * 4 + 1] - bg, px[p * 4 + 2] - bb) < tolerance;
  const alpha = new Float32Array(w * h).fill(1);
  const stack = [];
  for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
  let keyed = 0;
  while (stack.length) {
    const p = stack.pop();
    if (alpha[p] === 0 || !near(p)) continue;
    alpha[p] = 0; keyed++;
    const x = p % w, y = (p - x) / w;
    if (x > 0) stack.push(p - 1); if (x < w - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - w); if (y < h - 1) stack.push(p + w);
  }
  // Guard: if the key ate most of the frame, the background was not plain (or matched the subject).
  // Fall back to a soft oval vignette instead.
  const fallback = keyed / (w * h) > 0.75; // plain studio backgrounds key 40-60%; dark scenes merging with hair key 78%+
  if (fallback) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const r = Math.hypot((x - w / 2) / (w * 0.5), (y - h * 0.56) / (h * 0.6));
      alpha[y * w + x] = 1 - smooth(0.78, 1.0, r);
    }
  }
  // Feather: two passes of a 5x5 box blur on alpha.
  let a = alpha;
  for (let pass = 0; pass < 2; pass++) {
    const b = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s2 = 0, c = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) { s2 += a[yy * w + xx]; c++; }
      }
      b[y * w + x] = s2 / c;
    }
    a = b;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const bottom = 1 - smooth(0.9, 1.0, y / h);
    const side = smooth(0, 0.04, Math.min(x, w - 1 - x) / w);
    px[(y * w + x) * 4 + 3] = 255 * a[y * w + x] * bottom * side;
  }
  return { bytes: img.png(), ext: 'png', keyedRatio: Number((keyed / (w * h)).toFixed(3)), mask: fallback ? 'vignette' : 'key' };
}

// --- chroma key ---------------------------------------------------------------------------------
/**
 * Chroma key (no flood fill, no erosion). Alpha comes from each pixel's colour distance to the key
 * along the key axis (green: G - max(R,B); magenta: min(R,B) - G), normalised by the key's own value
 * and mapped through a soft threshold. For neutral colours (silver hair, white scarf) this distance
 * is exactly the background share of a mixed edge pixel, so hair strands keep partial alpha instead
 * of being cut. Edge pixels are then un-mixed against the key colour, F = (C - (1-a)K) / a, any
 * remaining spill is suppressed (G <= max(R,B), or min(R,B) <= G), and alpha gets a 1 px feather.
 */
function chromaKey(img, K, key, { fades = true } = {}) {
  const { w, h, px } = img;
  const excess = (r, g, b) => (key === 'green' ? g - Math.max(r, b) : Math.min(r, b) - g);
  const level = (r, g, b) => (key === 'green' ? g : Math.min(r, b));
  const kEx = Math.max(40, excess(K[0], K[1], K[2])), kRatio = kEx / Math.max(1, level(K[0], K[1], K[2]));
  const lo = 0.12, hi = 0.85; // soft threshold on the normalised distance
  let a = new Float32Array(w * h), keyed = 0;
  for (let p = 0; p < w * h; p++) {
    const r = px[p * 4], g = px[p * 4 + 1], b = px[p * 4 + 2], ex = excess(r, g, b);
    // absolute distance (exact background share for neutral subjects) or relative distance (darker
    // or brighter patches of the same backdrop), whichever says "more background"
    const sNorm = Math.max(ex / kEx, ex > 0 ? (ex / Math.max(1, level(r, g, b))) / kRatio : 0);
    a[p] = 1 - Math.min(1, Math.max(0, (sNorm - lo) / (hi - lo)));
    if (a[p] < 0.5) keyed++;
  }
  // edge band: within 2 px of a mostly transparent pixel (the silhouette), so colours inside the
  // character are never despilled
  const band = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (a[p] < 0.5) { band[p] = 1; continue; }
    for (let dy = -2; dy <= 2 && !band[p]; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && a[yy * w + xx] < 0.5) { band[p] = 1; break; }
    }
  }
  for (let p = 0; p < w * h; p++) {
    if (!band[p]) continue;
    const i = p * 4;
    if (a[p] > 0.05 && a[p] < 1) for (let c = 0; c < 3; c++) px[i + c] = Math.min(255, Math.max(0, (px[i + c] - (1 - a[p]) * K[c]) / a[p]));
    if (key === 'green') { const lim = Math.max(px[i], px[i + 2]); if (px[i + 1] > lim) px[i + 1] = lim; }
    else { const ex = Math.min(px[i], px[i + 2]) - px[i + 1]; if (ex > 0) { px[i] -= ex; px[i + 2] -= ex; } }
  }
  // 1 px feather (3x3 average, only where the alpha is not already uniform)
  const f = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s2 = 0, c = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h) { s2 += a[yy * w + xx]; c++; }
    }
    f[y * w + x] = s2 / c;
  }
  a = f;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const bottom = fades ? 1 - smooth(0.9, 1.0, y / h) : 1;
    const side = fades ? smooth(0, 0.04, Math.min(x, w - 1 - x) / w) : 1;
    px[(y * w + x) * 4 + 3] = 255 * a[y * w + x] * bottom * side;
  }
  const result = { bytes: img.png(), ext: 'png', keyedRatio: Number((keyed / (w * h)).toFixed(3)), mask: 'chroma', key };
  Object.defineProperty(result, 'rgba', { value: { data: px, width: w, height: h } });
  return result;
}

/**
 * Matte quality metrics on an RGBA portrait (fades at the bottom 15% and the sides excluded):
 *  halo  = mean luminance of semi-transparent edge pixels minus the solid inner ring 3-6 px inside;
 *  spill = mean key-colour excess on edge pixels (green: G - max(R,B); magenta: min(R,B) - G);
 *  holes = transparent area not connected to the frame border, as a share of the frame.
 */
export function matteStats({ data, width: w, height: h }, key = 'green') {
  const A = (p) => data[p * 4 + 3];
  const lum = (p) => 0.299 * data[p * 4] + 0.587 * data[p * 4 + 1] + 0.114 * data[p * 4 + 2];
  const spillOf = (p) => { const r = data[p * 4], g = data[p * 4 + 1], b = data[p * 4 + 2]; return Math.max(0, key === 'magenta' ? Math.min(r, b) - g : g - Math.max(r, b)); };
  // distance (chebyshev, capped 7) to the nearest mostly-transparent pixel
  const d = new Uint8Array(w * h);
  let m = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) m[p] = A(p) >= 128 ? 1 : 0;
  for (let k = 1; k <= 7; k++) {
    const o = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 1;
      for (let dy = -1; dy <= 1 && v; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h || !m[yy * w + xx]) { v = 0; break; }
      }
      o[y * w + x] = v;
      if (v) d[y * w + x] = k;
    }
    m = o;
  }
  let es = 0, en = 0, is = 0, inn = 0, sp = 0;
  for (let y = 0; y < Math.floor(h * 0.85); y++) for (let x = Math.floor(w * 0.06); x < Math.ceil(w * 0.94); x++) {
    const p = y * w + x, a = A(p);
    if (a > 25 && a < 230) { es += lum(p); sp += spillOf(p); en++; }
    else if (a >= 250 && d[p] >= 3 && d[p] <= 6) { is += lum(p); inn++; }
  }
  // holes: flood transparent pixels from the border; whatever transparent is left is enclosed
  const out = new Uint8Array(w * h), st = [];
  for (let x = 0; x < w; x++) st.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) st.push(y * w, y * w + w - 1);
  while (st.length) {
    const p = st.pop();
    if (out[p] || A(p) >= 128) continue;
    out[p] = 1;
    const x = p % w, y = (p - x) / w;
    if (x > 0) st.push(p - 1); if (x < w - 1) st.push(p + 1); if (y > 0) st.push(p - w); if (y < h - 1) st.push(p + w);
  }
  let holes = 0, inside = 0, translucent = 0;
  for (let p = 0; p < w * h; p++) {
    if (A(p) < 128 && !out[p]) holes++;
    const y = Math.floor(p / w);
    if (!out[p] && d[p] >= 3 && y < h * 0.85) { inside++; if (A(p) < 240) translucent++; }
  }
  // torso: a bust is cut by the bottom of the frame, so the lower centre must stay opaque; clothing in
  // the key colour gets keyed away there while still touching the border (so it is not counted as holes)
  let tn = 0, to = 0;
  for (let y = Math.floor(h * 0.75); y < Math.floor(h * 0.85); y++) for (let x = Math.floor(w * 0.4); x < Math.ceil(w * 0.6); x++) { tn++; if (A(y * w + x) >= 250) to++; }
  const r1 = (v) => Number(v.toFixed(1));
  return { torso: Number((tn ? to / tn : 0).toFixed(3)), halo: r1((en ? es / en : 0) - (inn ? is / inn : 0)), edgeLum: r1(en ? es / en : 0), innerLum: r1(inn ? is / inn : 0), spill: r1(en ? sp / en : 0), holes: Number((holes / (w * h)).toFixed(4)), translucent: Number((inside ? translucent / inside : 0).toFixed(4)), edgePx: en, edgeShare: Number((en / (w * h)).toFixed(4)) };
}

/** Pass/fail used by tests and the regeneration tool. */
// translucent = share of the character's interior (3+ px inside the silhouette) that the key made see-through,
// i.e. key-coloured clothing or hair: the character itself got keyed.
// edgeShare = semi-transparent pixels as a share of the frame: a clean silhouette is a thin line (~2%);
// clothing or hair near the key colour turns into large semi-transparent areas (10-20%).
// torso = opaque share of the lower centre (75-85% height, middle 20% width); key-coloured clothing -> ~0.
export const MATTE_LIMITS = { halo: 20, spill: 8, holes: 0.01, translucent: 0.02, edgeShare: 0.05, torso: 0.8 };
export const mattePasses = (s) => (s.torso ?? 1) >= MATTE_LIMITS.torso && s.halo <= MATTE_LIMITS.halo && s.spill <= MATTE_LIMITS.spill && s.holes <= MATTE_LIMITS.holes && s.translucent <= MATTE_LIMITS.translucent && s.edgeShare <= MATTE_LIMITS.edgeShare;

// --- framed bust fallback ------------------------------------------------------------------------
// For a portrait whose cut-out failed the checks: a rectangular head-and-shoulders crop in a native
// MV window frame. The crop's magenta background is replaced, with the same soft key, by the dark navy
// of the message window, so the fallback never shows as a light box on a dark scene.
export const BUST = { w: 256, h: 316, pad: 4 }; // fills a 264x324 window up to its frame lines
export const NAVY = [27, 42, 68]; // #1b2a44, message-window navy

/** Key colour sampled from the left/right edges of a portrait (null if it is not a chroma backdrop). */
export function keyOf(buf) {
  const src = decodeImage(buf);
  const img = resize(src, 90, 120);
  let r = 0, g = 0, b = 0, n = 0;
  for (const [cx, cy] of [[0, 0], [86, 0], [0, 60], [86, 60]]) for (let y = cy; y < cy + 4; y++) for (let x = cx; x < cx + 4; x++) {
    const i = (y * 90 + x) * 4; r += img.px[i]; g += img.px[i + 1]; b += img.px[i + 2]; n++;
  }
  const K = [r / n, g / n, b / n];
  const key = K[1] > 90 && K[1] - Math.max(K[0], K[2]) > 40 ? 'green' : Math.min(K[0], K[2]) > 90 && Math.min(K[0], K[2]) - K[1] > 40 ? 'magenta' : null;
  return key ? { key, K } : null;
}

export function processPortraitFramedNavy(buf) {
  const k = keyOf(buf);
  if (!k) throw new Error('framed navy bust needs a chroma-key portrait');
  const src = decodeImage(buf);
  const sw = src.width * 0.76, sh = sw * (BUST.h / BUST.w);
  const crop = { sx: (src.width - sw) / 2, sy: Math.min(src.height * 0.03, src.height - sh), sw, sh: Math.min(sh, src.height) };
  const bust = resize(src, BUST.w, BUST.h, crop);
  chromaKey(bust, k.K, k.key, { fades: false });
  for (let p = 0; p < BUST.w * BUST.h; p++) {
    const i = p * 4, a = bust.px[i + 3] / 255;
    for (let c = 0; c < 3; c++) bust.px[i + c] = bust.px[i + c] * a + NAVY[c] * (1 - a);
    bust.px[i + 3] = 255;
  }
  // Export copy with the frame baked in, drawn like the game's windowskin frame (2 px light edge,
  // 1 px gold line) right around the bust, for vanilla MV where a picture cannot sit in a window.
  const W = BUST.w + BUST.pad * 2, H = BUST.h + BUST.pad * 2;
  const framed = new Img(W, H);
  framed.fill(() => [...NAVY, 255]);
  for (let y = 0; y < BUST.h; y++) for (let x = 0; x < BUST.w; x++) {
    const i = (y * BUST.w + x) * 4, o = ((y + BUST.pad) * W + x + BUST.pad) * 4;
    framed.px[o] = bust.px[i]; framed.px[o + 1] = bust.px[i + 1]; framed.px[o + 2] = bust.px[i + 2]; framed.px[o + 3] = 255;
  }
  framed.fill((x, y) => {
    const e = Math.min(x, y, W - 1 - x, H - 1 - y);
    return e < 2 ? [236, 226, 196, 255] : e === 3 ? [190, 150, 80, 255] : null;
  });
  const result = { bytes: bust.png(), framedBytes: framed.png(), ext: 'png', mask: 'framed', fill: 'navy', width: BUST.w, height: BUST.h };
  Object.defineProperty(result, 'rgba', { value: { data: bust.px, width: BUST.w, height: BUST.h } });
  return result;
}

/** Mean luminance of the two top corners (24x24) of an RGBA image: the box colour of a framed bust. */
export function cornerLuminance({ data, width: w }) {
  let s = 0, n = 0;
  for (const cx of [0, w - 24]) for (let y = 0; y < 24; y++) for (let x = cx; x < cx + 24; x++) {
    const i = (y * w + x) * 4; s += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]; n++;
  }
  return Number((s / n).toFixed(1));
}
