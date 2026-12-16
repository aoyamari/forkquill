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
