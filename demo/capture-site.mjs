// Capture 1 (segments b + c): the REAL site, https://forkquill.netlify.app, headless.
// Recorded opening (writing window, choices open dimmed while streaming, name tab, portrait slide-in),
// then "Ask why the ice is singing" (recorded), the cursor on the locked choice (help line), a mouse click
// on "▶ Try LIVE", and OK on that choice: ONE brand-new scene generated live by the free model.
// MV's own ?canvas renderer option is used: headless WebGL (software) renders ~13 fps, canvas 60 fps.
// Usage: node demo/capture-site.mjs [outDir=demo/work/site]
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { launch, marker, state, ok, press, playScene, installCursor, glide, buttonPoint, saveLog } from './lib/drive.mjs';
import { startCast } from './lib/screencast.mjs';

const BASE = 'https://forkquill.netlify.app';
const out = process.argv[2] || new URL('./work/site', import.meta.url).pathname;
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const status = async () => { const j = await (await fetch(`${BASE}/api/live-status?t=${Date.now()}`)).json(); return { live: j.live, remainingToday: j.remainingToday, remainingForYou: j.remainingForYou }; };
const before = await status();
const { marks, mark } = marker();
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 816, height: 624 }, deviceScaleFactor: 1 });
const api = [];
page.on('response', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/api/')) api.push({ path: p, status: r.status(), source: r.headers()['x-source'] || null, remaining: r.headers()['x-live-remaining'] || null }); });
const cast = await startCast(page, `${out}/frames`);
mark('goto');
await page.goto(`${BASE}/?canvas&t=${Date.now()}`);
await page.waitForFunction(() => window.$fq && window.$fq.log.length > 0, null, { timeout: 30000 });
mark('booted');
await installCursor(page);

// b: the recorded opening, read at a calm pace
const b1 = await playScene(page, { readMs: 2300 });
mark('b1-menu', { labels: b1.labels });
const cur = () => page.evaluate(() => { const c = SceneManager._scene._fq.choices; return ((c._fqItems || [])[c.index()] || {}).label; });
await page.waitForTimeout(1500);
await press(page, 'ArrowDown'); await page.waitForTimeout(700);
if (await cur() !== 'Ask why the ice is singing') throw new Error('cursor not on "Ask why the ice is singing": ' + await cur());
mark('pick-b2'); await ok(page);
await page.waitForFunction(() => window.$fq.depth === 1, null, { timeout: 10000 });
const b2 = await playScene(page, { readMs: 1800 });
mark('b2-menu', { labels: b2.labels });
await page.waitForTimeout(900);

// c: the locked choice, then "▶ Try LIVE", then OK on it
await press(page, 'ArrowDown'); await page.waitForTimeout(300);
if (await cur() !== 'Demand he throw the letter away') throw new Error('cursor not on the locked choice: ' + await cur());
mark('on-locked', { help: (await state(page)).help });
await page.waitForTimeout(2800);
const start = { x: 560, y: 330 }, btn = await buttonPoint(page);
await page.mouse.move(start.x, start.y); await page.waitForTimeout(250);
mark('glide');
await glide(page, start, btn, 1100);
await page.waitForTimeout(250);
mark('click-live');
await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up();
await page.waitForFunction(() => window.$fq.mode === 'live' && !window.$fq.switching, null, { timeout: 15000 });
mark('live-on', { bar: (await state(page)).bar });
await page.waitForTimeout(2600);
await glide(page, btn, { x: 770, y: 74 }, 400);   // park the pointer top right, off the characters
mark('ok-locked'); await ok(page);
await page.waitForFunction(() => window.$fq.depth === 2 || window.$fq.log.some((e) => e.type === 'live-fallback'), null, { timeout: 20000 });
const b3 = await playScene(page, { readMs: 2300, onTick: async (s) => { if (s.chunks && !marks.some((m) => m.name === 'live-first-chunk')) mark('live-first-chunk'); } });
mark('b3-menu', { labels: b3.labels, source: b3.source, bar: b3.bar });
await page.waitForTimeout(3000);
mark('end');
const frames = await cast.stop();
await saveLog(page, `${out}/events.json`, marks);
const after = await status();
const timing = await page.evaluate(() => { const L = window.$fq.log, r = L.find((e) => e.type === 'request' && e.depth === 2), f = L.find((e) => e.type === 'first-chunk' && e.depth === 2), e = L.find((x) => x.type === 'stream-end' && x.depth === 2);
  return { ttfbMs: f && r ? f.t - r.t : null, streamMs: e && f ? e.t - f.t : null, chunks: e && e.chunks, chars: e && e.chars }; });
const summary = { before, after, live: { source: b3.source, title: b3.title, labels: b3.labels, bar: b3.bar, ...timing }, api, frames: frames.length, seconds: +(frames[frames.length - 1].ts - frames[0].ts).toFixed(2) };
writeFileSync(`${out}/summary.json`, JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary, null, 1));
await browser.close();
