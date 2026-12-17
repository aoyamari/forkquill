// The game on a static build with the live functions (tools/live-harness.mjs): ?mode=live replays the
// recorded branches, streams an unrecorded one from /api/scene, and falls back to the recorded demo when
// the daily cap is hit (harness LIVE_DAILY_CAP=1) or live mode is off (FORKQUILL_LIVE=off).
// Usage: node tests/live-client.mjs <live|off|toggle|capped> [base=http://127.0.0.1:4320] [outDir] [prefix=live-]
//   toggle: the recorded demo (/) switches to live mode and back with the status bar button (mouse) and the
//           L key, no reload; then OK on a locked choice switches to live mode and generates that branch.
//   capped: same OK on a locked choice with the harness at LIVE_DAILY_CAP=0: a notice, and the recorded
//           demo keeps running (the choice stays locked).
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
    portrait: $gameScreen.picture(2) && $gameScreen.picture(2).name(), bar: w && w.status._shown, button: w && w.status._button,
    help: w && w.help.text(), cursor: w && w.choices.active ? ((w.choices._fqItems || [])[w.choices.index()] || {}).label : null, url: location.search };
});
// the mode button, clicked with the mouse where it is drawn on the canvas
async function clickButton() {
  const p = await page.evaluate(() => { const r = SceneManager._scene._fq.status._btnRect, c = Graphics._canvas.getBoundingClientRect(), k = c.width / Graphics.width;
    return r && { x: c.left + (r.x + r.w / 2) * k, y: c.top + (r.y + r.h / 2) * k }; });
  await page.mouse.click(p.x, p.y);
}
const waitMode = (m) => page.waitForFunction((m) => window.$fq.mode === m && !window.$fq.switching, m, { timeout: 10000 }).then(() => page.waitForTimeout(150));
// cursor onto a choice with the arrow keys (from wherever it is now)
async function cursorTo(label) {
  const st = await page.evaluate(() => { const c = SceneManager._scene._fq.choices; return { at: c.index(), labels: c._fqItems.map((i) => i.label) }; });
  const to = st.labels.indexOf(label);
  for (let k = st.at; k < to; k++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(100); }
  for (let k = st.at; k > to; k--) { await page.keyboard.press('ArrowUp'); await page.waitForTimeout(100); }
  await page.waitForTimeout(250);
}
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
await page.goto(`${base}/?${scenario === 'toggle' || scenario === 'capped' ? '' : 'mode=live&'}t=${Date.now()}`);
await page.waitForFunction(() => window.$fq && window.$fq.log.length > 0, null, { timeout: 30000 });
let pass;
const LOCKED = 'Demand he throw the letter away', HELP = 'Not recorded in this demo. Press OK to generate it live.';
if (scenario === 'toggle') {
  const S = report.steps;
  S.start = await state();
  await page.waitForTimeout(1500);
  await clickButton(); await waitMode('live');            // mouse: recorded -> live, the opening keeps playing
  S.clickLive = await state();
  await page.screenshot({ path: `${out}/${prefix}toggle-live.png` });
  await page.keyboard.press('KeyL'); await waitMode('recorded');   // L: live -> recorded
  S.keyRecorded = await state();
  await page.keyboard.press('KeyL'); await waitMode('live');       // L: recorded -> live
  S.keyLive = await state();
  await clickButton(); await waitMode('recorded');        // mouse: live -> recorded
  S.clickRecorded = await state();
  S.b1 = await play();
  await pickIndex(1, 1);                                  // "Ask why the ice is singing": recorded
  S.b2 = await play();
  await cursorTo(LOCKED);
  S.onLocked = await state();
  await page.screenshot({ path: `${out}/${prefix}locked-help.png` });
  await ok();                                             // OK on the locked choice: live mode + that branch
  await page.waitForFunction(() => window.$fq.depth === 2 || window.$fq.log.some((e) => e.type === 'live-fallback' || e.type === 'live-refused'), null, { timeout: 15000 });
  S.b3 = await play();
  await page.screenshot({ path: `${out}/${prefix}locked-live.png` });
  S.path = await page.evaluate(() => window.$fq.path.slice());
  report.reloads = await page.evaluate(() => performance.getEntriesByType('navigation').length);
  report.scenePosts = api.filter((a) => a[0] === '/api/scene').length;
  const liveBar = /^RECORDED branch.* · \d+\/\d+ live scenes left today/;
  pass = S.start.mode === 'recorded' && S.start.button === '▶ Try LIVE' && !/live scenes left/.test(S.start.bar || '')
    && S.clickLive.mode === 'live' && S.clickLive.staticLive && S.clickLive.button === '◀ Recorded demo' && liveBar.test(S.clickLive.bar || '') && /mode=live/.test(S.clickLive.url)
    && S.keyRecorded.mode === 'recorded' && S.keyRecorded.button === '▶ Try LIVE' && !/mode=live/.test(S.keyRecorded.url)
    && S.keyLive.mode === 'live' && S.clickRecorded.mode === 'recorded' && S.clickRecorded.depth === 0
    && /^recorded:/.test(S.b1.source) && /^recorded:/.test(S.b2.source) && S.b2.locked.includes(LOCKED)
    && S.onLocked.cursor === LOCKED && S.onLocked.help === HELP
    && /^live:openui:/.test(S.b3.source) && S.b3.mode === 'live' && S.b3.depth === 2 && S.path[1] === LOCKED && S.b3.menuActive
    && /^LIVE.* · \d+\/\d+ live scenes left today/.test(S.b3.bar || '') && S.b3.button === '◀ Recorded demo' && report.scenePosts === 1;
} else if (scenario === 'capped') {
  const S = report.steps;
  S.b1 = await play();
  await pickIndex(1, 1);
  S.b2 = await play();
  await cursorTo(LOCKED);
  S.onLocked = await state();
  await ok();
  await page.waitForFunction(() => window.$fq.log.some((e) => e.type === 'live-refused'), null, { timeout: 10000 });
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/${prefix}capped.png` });
  report.notice = await page.evaluate(() => window.$fq.log.filter((e) => e.type === 'notice').map((e) => e.message));
  S.after = await play();
  report.scenePosts = api.filter((a) => a[0] === '/api/scene').length;
  pass = S.onLocked.help === HELP && S.after.mode === 'recorded' && S.after.depth === 1 && S.after.menuActive && S.after.locked.includes(LOCKED)
    && /^Live mode is not available: the daily limit/.test(report.notice[0] || '') && /^RECORDED.* · live off: daily limit reached/.test(S.after.bar || '')
    && S.after.button === '▶ Try LIVE' && report.scenePosts === 0;
} else if (scenario === 'off') {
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
if (scenario === 'toggle' || scenario === 'capped') console.log(JSON.stringify(Object.fromEntries(Object.entries(report.steps).map(([k, v]) => [k, v && { mode: v.mode, depth: v.depth, source: v.source, bar: v.bar, button: v.button, help: v.help, cursor: v.cursor, url: v.url }])), null, 1));
pass = pass && errors.length === 0;
writeFileSync(`${out}/${prefix}report.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, steps: Object.fromEntries(Object.entries(report.steps).map(([k, v]) => [k, v && { mode: v.mode, depth: v.depth, source: v.source, title: v.title, labels: v.labels, locked: v.locked, portrait: v.portrait, bar: v.bar }])) }, null, 1));
console.log(pass ? 'LIVE CLIENT PASS' : 'LIVE CLIENT FAIL');
await browser.close();
process.exit(pass ? 0 : 1);
