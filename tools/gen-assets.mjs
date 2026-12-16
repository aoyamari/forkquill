// Generates all images the MV runtime needs. Everything here is original, procedurally drawn,
// and dedicated to the public domain (CC0). No RTP art is used.
import { writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { Img } from './png.mjs';
const g = new URL('../game/', import.meta.url).pathname;
for (const d of ['img/system', 'img/pictures', 'img/parallaxes', 'img/faces', 'img/characters', 'img/tilesets', 'fonts', 'icon']) mkdirSync(g + d, { recursive: true });
const save = (p, img) => writeFileSync(g + p, img.png());

// --- Windowskin (MV layout, 192x192) ---
const ws = new Img(192, 192);
ws.fill((x, y) => (x < 96 && y < 96 ? [18 + y / 6, 22 + y / 5, 48 + y / 3, 235] : null)); // background
ws.fill((x, y) => (x < 96 && y >= 96 ? ((x + y) % 8 === 0 ? [255, 255, 255, 18] : null) : null)); // tiled pattern
// frame: 96..192 x 0..96, 2px light border with gold inner line
ws.fill((x, y) => {
  if (x < 96 || y >= 96) return null;
  const lx = x - 96, ly = y;
  const edge = Math.min(lx, ly, 95 - lx, 95 - ly);
  if (edge < 2) return [236, 226, 196, 255];
  if (edge === 3) return [190, 150, 80, 255];
  return null;
});
// arrows region (center of frame area) left transparent; cursor at 96,96 48x48
ws.fill((x, y) => {
  if (x < 96 || x >= 144 || y < 96 || y >= 144) return null;
  const lx = x - 96, ly = y - 96, edge = Math.min(lx, ly, 47 - lx, 47 - ly);
  return edge < 2 ? [255, 240, 200, 230] : [255, 230, 170, 70];
});
// pause sign 144,96 (2x2 frames, 24px)
for (let f = 0; f < 4; f++) {
  const ox = 144 + (f % 2) * 24, oy = 96 + Math.floor(f / 2) * 24;
  for (let j = 0; j < 8; j++) ws.rect(ox + 8 + j / 2, oy + 8 + j + (f % 2), 8 - j, 1, [255, 230, 170, 255]);
}
// text colors 0..31 at (96 + (n%8)*12, 144 + floor(n/8)*12)
const colors = [
  [255, 255, 255], [32, 160, 224], [255, 120, 76], [102, 204, 64], [153, 204, 255], [204, 192, 255], [255, 255, 160], [128, 128, 128],
  [192, 192, 192], [32, 112, 204], [255, 56, 16], [0, 160, 16], [62, 154, 222], [160, 152, 255], [255, 204, 32], [0, 0, 0],
  [132, 170, 255], [255, 255, 64], [255, 32, 32], [32, 32, 64], [224, 128, 64], [240, 192, 64], [64, 128, 192], [64, 192, 240],
  [128, 255, 128], [192, 128, 128], [128, 128, 255], [255, 128, 255], [0, 160, 64], [0, 224, 96], [160, 96, 224], [192, 128, 255],
];
colors.forEach((c, n) => ws.rect(96 + (n % 8) * 12, 144 + Math.floor(n / 8) * 12, 12, 12, [...c, 255]));
save('img/system/Window.png', ws);

// Other system sheets the boot scene reserves: blank transparent sheets of the expected size.
const blank = { Loading: [408, 48], IconSet: [512, 64], Balloon: [384, 720], Shadow1: [48, 48], Shadow2: [48, 48], Damage: [320, 160], States: [672, 96], Weapons1: [576, 384], Weapons2: [576, 384], Weapons3: [576, 384], ButtonSet: [480, 48] };
for (const [n, [w, h]] of Object.entries(blank)) save(`img/system/${n}.png`, new Img(w, h));

// Placeholder background (night gate) and placeholder portrait; replaced by Monid output when a key exists.
const bg = new Img(816, 624);
bg.fill((x, y) => [10 + y / 12, 14 + y / 10, 40 + y / 6, 255]);
bg.fill((x, y) => (y > 430 ? [20, 18, 30, 255] : null));
bg.fill((x, y) => (((x * 7919 + y * 104729) % 997) === 0 && y < 400 ? [255, 255, 230, 200] : null));
bg.fill((x, y) => ((x > 300 && x < 330) || (x > 486 && x < 516)) && y > 160 && y < 440 ? [60, 54, 70, 255] : null);
bg.fill((x, y) => (y > 150 && y < 175 && x > 290 && x < 526 ? [72, 64, 84, 255] : null));
bg.fill((x, y) => { const d = Math.hypot(x - 408, y - 220); return d < 60 ? [255, 190, 90, Math.max(0, 120 - d * 2)] : null; });
save('img/pictures/placeholder_gate.png', bg);

const pt = new Img(320, 400);
pt.fill((x, y) => { const d = Math.hypot(x - 160, y - 130); return d < 70 ? [214, 186, 160, 255] : null; });
pt.fill((x, y) => (y > 200 && Math.abs(x - 160) < 40 + (y - 200) * 0.9 ? [70, 52, 60, 255] : null));
pt.fill((x, y) => { const d = Math.hypot(x - 160, y - 105); return d < 78 && y < 120 ? [60, 40, 36, 255] : null; });
save('img/pictures/placeholder_portrait.png', pt);
save('icon/icon.png', new Img(32, 32));

const font = '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf';
if (existsSync(font)) copyFileSync(font, g + 'fonts/NotoSans-Regular.ttf');
writeFileSync(g + 'fonts/gamefont.css', '@font-face {\n    font-family: GameFont;\n    src: url("NotoSans-Regular.ttf");\n}\n');
console.log('assets -> game/img, game/fonts');
