// Frame sequence of the portrait enter animation (recorded mode, real director). The page runs with
// ?motionSlow=N so a 250 ms enter lasts N x 250 ms and headless Chrome can capture several frames of it.
// Writes <out>/polish-enter-01..NN.png (portrait region, 2x) and polish-enter.json (time, x offset,
// opacity per frame). Usage: node tests/motion-shots.mjs [baseUrl] [outDir] [slow]
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const base = process.argv[2] || 'http://127.0.0.1:4317';
const out = process.argv[3] || new URL('../notes/screens/', import.meta.url).pathname;
const slow = Number(process.argv[4] || 8);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 816, height: 624 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(`${base}/?mode=recorded&motionSlow=${slow}&t=${Date.now()}`);
// read on (OK on each page that waits) until the first portrait starts to enter
const t0 = Date.now();
for (;;) {
  const s = await page.evaluate(() => { const mw = SceneManager._scene && SceneManager._scene._messageWindow; return { phase: window.ForkquillMotion && ForkquillMotion.Portrait.phase, pause: !!(mw && mw.pause) }; });
  if (s.phase === 'enter') break;
  if (Date.now() - t0 > 90000) throw new Error('no portrait entered');
  if (s.pause) { await page.keyboard.down('Enter'); await page.waitForTimeout(60); await page.keyboard.up('Enter'); }
  await page.waitForTimeout(30);
}
const frames = [];
const clip = { x: 380, y: 80, width: 436, height: 544 };
for (let i = 1; i <= 40; i++) {
  const f = await page.evaluate(() => {
    const P = ForkquillMotion.Portrait, pic = $gameScreen.picture(2);
    return { t: Math.round(performance.now() - P.t0), phase: P.phase, dx: pic ? Number((pic.x() - P.base.x).toFixed(1)) : null, opacity: pic ? Math.round(pic.opacity()) : null };
  });
  const file = `polish-enter-${String(i).padStart(2, '0')}.png`;
  await page.screenshot({ path: `${out}/${file}`, clip });
  frames.push({ file, ...f });
  if (f.phase !== 'enter') break;
  await page.waitForTimeout(150);
}
const entered = await page.evaluate(() => window.$fq.log.filter((e) => e.type === 'portrait-entered').map((e) => e.ms));
writeFileSync(`${out}/polish-enter.json`, JSON.stringify({ slow, enterMsTarget: 250 * slow, measuredEnterMs: entered, frames, errors }, null, 1));
console.log(JSON.stringify({ slow, measuredEnterMs: entered, frames: frames.map((f) => `${f.file} t=${f.t} dx=${f.dx} op=${f.opacity} ${f.phase}`), errors }, null, 1));
await browser.close();
