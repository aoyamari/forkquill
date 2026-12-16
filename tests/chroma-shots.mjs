// Headless screenshots of the demo portraits of Isolde and Bram over the ferry background:
//  chroma-<tag>-<name>.png            in-game layout (816x624, portrait at its normal size)
//  chroma-<tag>-<name>-hair.png       1:1 crop of the head/hair edge (portrait at 100%, native pixels)
//  chroma-<tag>-<name>-scarf.png      1:1 crop of the shoulders/scarf edge
// The portraits are looked up by asset key, so every tag shows the same scene asset.
// Tags: before (committed flood-fill cut-out), keyed (the chroma-key attempt, see chromaAttempt in
// cache/assets.json), after (what the game shows now: chroma cut-out, or the framed bust fallback).
// Usage: node tests/chroma-shots.mjs <tag> [baseUrl] [outDir]
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const tag = process.argv[2] || 'now';
const base = process.argv[3] || 'http://127.0.0.1:4317';
const out = process.argv[4] || new URL('../notes/screens/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const assets = JSON.parse(readFileSync(new URL('../cache/assets.json', import.meta.url), 'utf8'));
const bg = Object.values(assets).find((a) => a.kind === 'background' && /ferry deck/.test(a.prompt));
// the most used demo portrait of each character (Isolde: 2 scenes; Bram: the opening scene)
const SUBJECTS = {
  isolde: 'portrait|Isolde|weathered ferrywoman with a grey braid and a sharp, expectant gaze',
  bram: 'portrait|Bram|a young man with a frost-bitten scarf, dark hair, nervous eyes',
};
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 816, height: 624 } });
await page.goto(`${base}/?mode=recorded&autostart=0&nowriter=1&t=${Date.now()}`);
await page.waitForFunction(() => window.SceneManager && SceneManager._scene && SceneManager._scene.constructor.name === 'Scene_Map' && SceneManager._scene._spriteset, null, { timeout: 30000 });
const report = {};
for (const [name, k] of Object.entries(SUBJECTS)) {
  const e = assets[k];
  const framed = tag === 'after' && e.mask === 'framed';
  const file = tag === 'keyed' ? e.chromaAttempt.file : e.file;
  report[name] = { file, framed };
  const show = (scale, x, y) => page.evaluate(([bgName, f, s, px, py, fr]) => {
    // minimal director stand-in so the native frame window knows which picture is a framed bust
    window.$fq = { framedName: fr ? f : null, mode: 'recorded', text: '', chunks: 0, credit: '', sourceLabel: '', streaming: false, done: true, update() {} };
    SceneManager._scene._fq.status.visible = false;
    $gameScreen.showPicture(1, bgName, 0, 0, 0, 100, 100, 255, 0);
    $gameScreen.showPicture(2, f, 0, px, py, s, s, 255, 0);
  }, [bg.file, file, scale, x, y, framed]);
  if (framed) {
    const fr = { x: 816 - 264 - 8, y: 624 - 180 - 324, w: 264, h: 324 };
    await show(100, fr.x + 4, fr.y + 4);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}/chroma-${tag}-${name}.png` });
    // 1:1 crops (the bust is shown at native size): head/hair, and shoulders/scarf
    await page.screenshot({ path: `${out}/chroma-${tag}-${name}-hair.png`, clip: { x: fr.x, y: fr.y, width: fr.w, height: 170 } });
    await page.screenshot({ path: `${out}/chroma-${tag}-${name}-scarf.png`, clip: { x: fr.x, y: fr.y + 150, width: fr.w, height: fr.h - 150 } });
    continue;
  }
  await show(108, 418, 104);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/chroma-${tag}-${name}.png` });
  await show(100, 440, 144); // native size: 1 screen pixel = 1 portrait pixel
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/chroma-${tag}-${name}-hair.png`, clip: { x: 440, y: 144, width: 360, height: 220 } });
  await page.screenshot({ path: `${out}/chroma-${tag}-${name}-scarf.png`, clip: { x: 440, y: 330, width: 360, height: 220 } });
}
await browser.close();
console.log('chroma shots', tag, JSON.stringify(report));
