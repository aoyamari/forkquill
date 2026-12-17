// The game on a static build with the live functions (tools/live-harness.mjs): ?mode=live replays the
// recorded branches, streams an unrecorded one from /api/scene, and falls back to the recorded demo when
// the daily cap is hit (harness LIVE_DAILY_CAP=1) or live mode is off (FORKQUILL_LIVE=off).
// Usage: node tests/live-client.mjs <live|off> [base=http://127.0.0.1:4320] [outDir] [prefix=live-]
// Env: EXPECT_FALLBACK=1 (cap of 1 in the harness: the second live scene must fall back)
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const scenario = process.argv[2] || 'live';
const base = process.argv[3] || 'http://127.0.0.1:4320';
const out = process.argv[4] || new URL('../notes/screens/', import.meta.url).pathname;
const prefix = process.argv[5] || 'live-';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 816, height: 624 }, deviceScaleFactor: 1 });
const errors = [], api = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('response', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/api/')) api.push([p, r.status()]); else if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${p}`); });
const ok = async () => { await page.keyboard.down('Enter'); await page.waitForTimeout(60); await page.keyboard.up('Enter'); };
const state = () => page.evaluate(() => {
  const d = window.$fq, sc = SceneManager._scene, mw = sc && sc._messageWindow, w = sc && sc._fq;
  return d && { mode: d.mode, staticLive: d.staticLive, depth: d.depth, path: d.path.slice(), source: d.source, label: d.sourceLabel, title: d.title, streaming: d.streaming, done: d.done,
    pause: !!(mw && mw.pause), menuActive: !!(w && w.choices.active), labels: d.labels.slice(), locked: w ? (w.choices._fqItems || []).filter((i) => i.locked).map((i) => i.label) : [],
    portrait: $gameScreen.picture(2) && $gameScreen.picture(2).name(), bar: w && w.status._shown };
});
async function play(limit = 90000) {
  const t0 = Date.now(); let s;
  while (Date.now() - t0 < limit) { s = await state(); if (s.menuActive && s.done) break; if (s.pause && !s.streaming) await ok(); await page.waitForTimeout(40); }
  await page.waitForTimeout(500);
  return state();
}
async function pickIndex(i, depth) {
  await page.waitForTimeout(400);
  for (let k = 0; k < i; k++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(80); }
  await ok();
  await page.waitForFunction((d) => window.$fq.depth === d || window.$fq.log.some((e) => e.type === 'live-fallback'), depth, { timeout: 10000 });
}
const report = { scenario, steps: {} };
await page.goto(`${base}/?mode=live&t=${Date.now()}`);
await page.waitForFunction(() => window.$fq && window.$fq.log.length > 0, null, { timeout: 30000 });
let pass;
if (scenario === 'off') {
  await page.waitForTimeout(800);
  report.steps.start = await state();
  report.notice = await page.evaluate(() => window.$fq.log.filter((e) => e.type === 'notice').map((e) => e.message));
  await page.screenshot({ path: `${out}/${prefix}off.png` });
  report.steps.opening = await play();
  pass = report.steps.start.mode === 'recorded' && !report.steps.start.staticLive && /Live mode is not available/.test(report.notice[0] || '') && report.steps.opening.menuActive
    && /^RECORDED.* · live off: /.test(report.steps.opening.bar || '');
} else {
  report.steps.start = await state();
  report.steps.b1 = await play();                       // opening: recorded replay
  await pickIndex(1, 1);
  report.steps.b2 = await play();                       // "Ask why the ice is singing": recorded replay
  const unrec = report.steps.b2.labels.findIndex((l) => l === 'Demand he throw the letter away');
  await pickIndex(unrec, 2);
  // the live scene: shot once a speaker's page and the menu are on screen
  let shot = false; const t0 = Date.now(); let s;
  while (Date.now() - t0 < 90000) {
    s = await state();
    if (!shot && s.portrait && s.pause && s.labels.length) { shot = true; await page.waitForTimeout(400); await page.screenshot({ path: `${out}/${prefix}scene.png` }); }
    if (s.menuActive && s.done) break;
    if (s.pause && !s.streaming) await ok();
    await page.waitForTimeout(40);
  }
  report.steps.b3 = await play();
  if (!shot) await page.screenshot({ path: `${out}/${prefix}scene.png` });
  report.liveAssets = await page.evaluate(() => window.$fq.log.filter((e) => e.type === 'asset' && e.depth === 2).map((e) => [e.kind, e.source, e.name]));
  report.liveTiming = await page.evaluate(() => { const L = window.$fq.log, r = L.find((e) => e.type === 'request' && e.depth === 2), f = L.find((e) => e.type === 'first-chunk' && e.depth === 2), e = L.find((x) => x.type === 'stream-end' && x.depth === 2); return { ttfbMs: f && r ? f.t - r.t : null, streamMs: e && f ? e.t - f.t : null, chunks: e && e.chunks, chars: e && e.chars }; });
  const b3 = report.steps.b3;
  pass = report.steps.start.staticLive && /^recorded:/.test(report.steps.b1.source) && /^recorded:/.test(report.steps.b2.source)
    && /^live:openui:/.test(b3.source) && b3.depth === 2 && b3.menuActive && b3.labels.length >= 2 && b3.locked.length === 0
    // status bar: badge first, and the live count on every scene of live mode
    && /^RECORDED.* · \d+\/\d+ live scenes left today/.test(report.steps.b1.bar || '') && /^LIVE.* · \d+\/\d+ live scenes left today/.test(b3.bar || '');
  if (process.env.EXPECT_FALLBACK) {
    await pickIndex(0, 3);
    await page.waitForFunction(() => window.$fq.log.some((e) => e.type === 'notice'), null, { timeout: 10000 });
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${out}/${prefix}fallback.png` });
    report.fallback = await page.evaluate(() => window.$fq.log.filter((e) => e.type === 'live-fallback' || e.type === 'notice').map((e) => e.reason || e.message));
    report.steps.after = await play();
    const a = report.steps.after;
    pass = pass && report.fallback[0] === 'daily-cap' && a.mode === 'recorded' && a.depth === 1 && /^recorded:/.test(a.source) && a.locked.includes('Demand he throw the letter away')
      && /^RECORDED.* · live off: daily limit reached/.test(a.bar || '');
  }
}
report.api = api; report.errors = errors;
pass = pass && errors.length === 0;
writeFileSync(`${out}/${prefix}report.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, steps: Object.fromEntries(Object.entries(report.steps).map(([k, v]) => [k, v && { mode: v.mode, depth: v.depth, source: v.source, title: v.title, labels: v.labels, locked: v.locked, portrait: v.portrait, bar: v.bar }])) }, null, 1));
console.log(pass ? 'LIVE CLIENT PASS' : 'LIVE CLIENT FAIL');
await browser.close();
process.exit(pass ? 0 : 1);
