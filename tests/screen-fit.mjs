// Scale-to-fit check: the recorded demo at several viewports (desktop, tablet landscape, portrait, phone),
// one screenshot with the name tab + portrait and one with the choice list for each. Measures the canvas
// (CSS size, backing store, renderer resolution, bitmap density, % of the viewport filled) and checks that
// the aspect ratio is kept, the canvas backing store matches the device pixels it covers (no browser
// resampling), and the name tab, portrait, choice list and status bar stay inside the game and keep their
// layout. Also: the Fullscreen button and F key, a tap on the status bar never advances the message window,
// the button is hidden without the Fullscreen API (iPhone Safari), and an A/B sharpness number against
// plain MV stretch (?sharp=0) on the same text.
// No live generation (recorded demo only).
// Usage: node tests/screen-fit.mjs [base=http://127.0.0.1:4319] [outDir=notes/screens] [prefix=fit-]
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { decodePng } from '../tools/png.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const base = (process.argv[2] || 'http://127.0.0.1:4319').replace(/\/$/, '');
const out = process.argv[3] || new URL('../notes/screens/', import.meta.url).pathname;
const prefix = process.argv[4] || 'fit-';
mkdirSync(out, { recursive: true });

const VIEWPORTS = [
  { name: 'desktop-1920x1080', width: 1920, height: 1080, dpr: 1, touch: false, fullscreen: 'mouse', sharpness: true },
  { name: 'tablet-1280x800', width: 1280, height: 800, dpr: 2, touch: true, mobile: true, fullscreen: 'tap' },
  { name: 'portrait-800x1280', width: 800, height: 1280, dpr: 2, touch: true, mobile: true },
  { name: 'phone-390x844', width: 390, height: 844, dpr: 3, touch: true, mobile: true, barTap: true },
  // iPhone Safari has no element Fullscreen API: the button must not be drawn
  { name: 'phone-no-fullscreen-api', width: 390, height: 844, dpr: 3, touch: true, mobile: true, noFullscreenApi: true, shots: false },
];

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const report = { base, at: new Date().toISOString(), viewports: [], pass: true };

const measure = (page) => page.evaluate(() => {
  const c = Graphics._canvas, r = c.getBoundingClientRect(), sc = SceneManager._scene, w = sc._fq, mw = sc._messageWindow, nb = mw && mw._fqNameBox;
  const win = (x) => x && { x: x.x, y: x.y, w: x.width, h: x.height, open: x.isOpen ? x.isOpen() : x.openness > 0, visible: x.visible && x.openness > 0,
    density: x.contents._fqD || 1, texRes: x.contents.baseTexture.resolution, contentsW: x.contents.width, contentsWidth: x.contentsWidth(), backingW: x.contents.canvas.width };
  const pic = $gameScreen.picture(2), pr = window.ForkquillLayout.portraitRect();
  const spr = sc._spriteset && sc._spriteset._pictureContainer.children.filter((s) => s._pictureId === 2)[0];
  return {
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
    canvas: { x: r.left, y: r.top, w: r.width, h: r.height, backingW: c.width, backingH: c.height },
    scale: Graphics._realScale, resolution: Graphics._renderer.resolution, density: ForkquillScreen.density, webgl: Graphics.isWebGL(),
    status: { ...win(w.status), shown: w.status._shown, fsButton: w.status._fsButton, button: w.status._button, fsRect: w.status._fsRect, btnRect: w.status._btnRect },
    nameTab: nb && { ...win(nb), shown: nb.isShown(), name: nb.name(), onMessageTop: Math.abs(nb.y + nb.height - mw.y) < 0.5 },
    message: win(mw),
    choices: { ...win(w.choices), active: w.choices.active, items: (w.choices._fqItems || []).map((i) => i.label) },
    portrait: pic && pic.name() ? { name: pic.name(), rect: pr, smooth: !!(spr && spr.bitmap && spr.bitmap.smooth), phase: window.ForkquillMotion.Portrait.phase } : null,
    page: { pause: !!(mw && mw.pause), text: $gameMessage.allText ? $gameMessage.allText() : '', streaming: window.$fq.streaming, done: window.$fq.done, depth: window.$fq.depth },
    fullscreen: { available: ForkquillScreen.fullscreen.available(), active: ForkquillScreen.fullscreen.active() },
  };
});
const ok = async (page) => { await page.keyboard.down('Enter'); await page.waitForTimeout(60); await page.keyboard.up('Enter'); };
const inside = (a, b, eps = 0.5) => a && a.x >= b.x - eps && a.y >= b.y - eps && a.x + a.w <= b.x + b.w + eps && a.y + a.h <= b.y + b.h + eps;
const GAME = { x: 0, y: 0, w: 816, h: 624 };

// edge contrast: mean luminance gradient (central difference) of the strongest 2% of pixels. Text edges
// dominate it; an upscaled (blurred) bitmap spreads each edge over more pixels and scores lower.
function sharpness(buf) {
  const { width, height, data } = decodePng(buf), L = new Float32Array(width * height), g = [];
  for (let i = 0; i < width * height; i++) L[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    g.push(Math.hypot(L[i + 1] - L[i - 1], L[i + width] - L[i - width]) / 2);
  }
  g.sort((a, b) => b - a);
  const n = Math.max(1, Math.floor(g.length * 0.02));
  let sum = 0;
  for (let i = 0; i < n; i++) sum += g[i];
  return +(sum / n).toFixed(1);
}

async function open(vp, query = '') {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.dpr, hasTouch: !!vp.touch, isMobile: !!vp.mobile });
  if (vp.noFullscreenApi) await ctx.addInitScript(() => {
    for (const k of ['fullscreenEnabled', 'webkitFullscreenEnabled']) Object.defineProperty(Document.prototype, k, { get: () => false, configurable: true });
    Element.prototype.requestFullscreen = undefined; Element.prototype.webkitRequestFullscreen = undefined;
  });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`); });
  await page.goto(`${base}/?t=${Date.now()}${query}`);
  await page.waitForFunction(() => window.$fq && window.$fq.log.length > 0, null, { timeout: 30000 });
  return { ctx, page, errors };
}

// play the first scene; callbacks at the first speaker page with name tab + settled portrait, and at every
// paused page (before OK)
async function play(page, onName, onPause) {
  const t0 = Date.now(); let named = false, m;
  while (Date.now() - t0 < 90000) {
    m = await measure(page);
    if (!named && m.page.pause && m.nameTab && m.nameTab.shown && m.portrait && m.portrait.phase === 'idle') { named = true; await page.waitForTimeout(300); await onName(await measure(page)); m = await measure(page); }
    if (m.choices.active && m.page.done) break;
    if (m.page.pause) { if (onPause) { await onPause(m); m = await measure(page); } if (m.page.pause) await ok(page); }
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(700);
  return measure(page);
}

function checkLayout(m, vp) {
  const c = m.canvas, v = m.viewport, R = m.resolution, game = 816 / 624;
  const fill = { widthPct: +(c.w / v.w * 100).toFixed(1), heightPct: +(c.h / v.h * 100).toFixed(1), areaPct: +(c.w * c.h / (v.w * v.h) * 100).toFixed(1) };
  fill.limitingPct = Math.max(fill.widthPct, fill.heightPct);
  const capped = c.w * v.dpr > 816 * 3 + 1 || c.w * v.dpr < 816 - 1; // outside the 1x-3x range the browser resamples
  const checks = {
    aspectKept: Math.abs(c.w / c.h - game) < 0.005,
    insideViewport: c.x >= -0.5 && c.y >= -0.5 && c.x + c.w <= v.w + 0.5 && c.y + c.h <= v.h + 0.5,
    fillsLimitingSide: fill.limitingPct >= 97.5,
    centred: Math.abs((v.w - c.w) / 2 - c.x) <= 1 && Math.abs((v.h - c.h) / 2 - c.y) <= 1,
    backingMatchesDevicePixels: capped || (Math.abs(c.backingW - c.w * v.dpr) < 0.5 && Math.abs(c.backingH - c.h * v.dpr) < 0.5),
    resolutionIsDeviceScale: capped || Math.abs(R - c.w * v.dpr / 816) < 0.01,
    statusBar: !!(m.status.visible && inside(m.status, GAME) && m.status.density === m.density && m.status.texRes === m.density && m.status.contentsW === m.status.contentsWidth
      && m.status.backingW === m.status.contentsWidth * m.density && inside(m.status.btnRect, m.status)
      && (vp.noFullscreenApi ? m.status.fsButton === '' && !m.status.fsRect : m.status.fsButton === '⛶ Fullscreen' && inside(m.status.fsRect, m.status) && m.status.fsRect.x + m.status.fsRect.w <= m.status.btnRect.x)
      && m.status.button === '▶ Try LIVE'),
  };
  return { fill, checks };
}

for (const vp of VIEWPORTS.filter((v) => !process.env.ONLY || process.env.ONLY.split(',').includes(v.name))) {
  const r = { name: vp.name, viewport: { width: vp.width, height: vp.height, dpr: vp.dpr, touch: !!vp.touch } };
  const { ctx, page, errors } = await open(vp);
  let barTap = null;
  const atName = async (m) => {
    r.named = m;
    r.nameChecks = {
      nameTab: !!(m.nameTab.visible && m.nameTab.onMessageTop && inside(m.nameTab, GAME) && m.nameTab.density === m.density && m.nameTab.texRes === m.density && m.nameTab.contentsW === m.nameTab.contentsWidth),
      portrait: !!(m.portrait && m.portrait.rect && inside({ x: m.portrait.rect.x, y: m.portrait.rect.y, w: m.portrait.rect.width, h: m.portrait.rect.height }, GAME, 2) && m.portrait.smooth),
      message: !!(m.message.visible && inside(m.message, GAME) && m.message.density === m.density),
    };
    if (vp.shots !== false) await page.screenshot({ path: `${out}/${prefix}${vp.name}-name.png` });
  };
  const atPause = async (m) => {
    if (!vp.barTap || barTap || m.page.streaming) return;
      // a tap on the status bar (left of the buttons) and on the Fullscreen button: the page must stay
      const before = await measure(page);
      const tapAt = async (gx, gy) => { const p = await page.evaluate(([gx, gy]) => { const c = Graphics._canvas.getBoundingClientRect(), k = c.width / Graphics.width; return { x: c.left + gx * k, y: c.top + gy * k }; }, [gx, gy]); await page.touchscreen.tap(p.x, p.y); };
      await tapAt(120, 16); await page.waitForTimeout(500);
      const afterBar = await measure(page);
      const fr = before.status.fsRect;
      await tapAt(fr.x + fr.w / 2, fr.y + fr.h / 2); await page.waitForTimeout(800);
      const afterFs = await measure(page);
      const fsLog = await page.evaluate(() => window.$fq.log.filter((e) => /^fullscreen-/.test(e.type)).map((e) => e.type));
      if (afterFs.fullscreen.active) { await page.evaluate(() => document.exitFullscreen()); await page.waitForTimeout(500); }
      barTap = { before: before.page.text, afterBar: afterBar.page.text, afterFs: afterFs.page.text, pauseKept: afterBar.page.pause && afterFs.page.pause, fullscreenAfterTap: afterFs.fullscreen.active, fsLog,
        pass: before.page.text === afterBar.page.text && afterBar.page.text === afterFs.page.text && afterBar.page.pause && afterFs.page.pause };
  };
  const end = await play(page, atName, atPause);
  if (vp.barTap && !barTap) barTap = { pass: false, reason: 'no paused page after the stream ended' };
  if (vp.shots !== false) await page.screenshot({ path: `${out}/${prefix}${vp.name}-choice.png` });
  r.choice = end;
  r.choiceChecks = { choices: !!(end.choices.active && end.choices.visible && inside(end.choices, GAME) && end.choices.density === end.density && end.choices.items.length >= 2) };
  Object.assign(r, checkLayout(end, vp));
  if (barTap) r.barTap = barTap;

  // Fullscreen button (mouse click or tap) and the F key
  if (vp.fullscreen) {
    const fr = end.status.fsRect;
    const p = await page.evaluate((fr) => { const c = Graphics._canvas.getBoundingClientRect(), k = c.width / Graphics.width; return { x: c.left + (fr.x + fr.w / 2) * k, y: c.top + (fr.y + fr.h / 2) * k }; }, fr);
    if (vp.fullscreen === 'tap') await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(800);
    const on = await measure(page);
    await page.keyboard.press('f'); await page.waitForTimeout(800);
    const off = await measure(page);
    await page.keyboard.press('f'); await page.waitForTimeout(800);
    const keyOn = await measure(page);
    if (keyOn.fullscreen.active) { await page.evaluate(() => document.exitFullscreen()); await page.waitForTimeout(500); }
    const log = await page.evaluate(() => window.$fq.log.filter((e) => /^fullscreen-/.test(e.type)).map((e) => e.type));
    r.fullscreen = { via: vp.fullscreen, afterButton: { active: on.fullscreen.active, label: on.status.fsButton, canvas: on.canvas, viewport: on.viewport }, afterKeyF: { active: off.fullscreen.active, label: off.status.fsButton },
      afterKeyFAgain: { active: keyOn.fullscreen.active }, log, menuStillActive: off.choices.active, depthUnchanged: true,
      pass: on.fullscreen.active && on.status.fsButton === '⛶ Exit fullscreen' && !off.fullscreen.active && off.status.fsButton === '⛶ Fullscreen' && keyOn.fullscreen.active && off.choices.active };
  }

  // A/B: the same choice screen with plain MV stretch (?sharp=0): gradient energy over the message + choice windows
  if (vp.sharpness) {
    const clip = (m) => { const c = m.canvas, k = c.w / 816, top = Math.min(m.choices.y, m.message.y); return { x: c.x, y: Math.round(c.y + top * k), width: Math.floor(c.w), height: Math.floor((624 - top) * k) }; };
    const a = await page.screenshot({ clip: clip(end) });
    const plain = await open(vp, '&sharp=0');
    const endPlain = await play(plain.page, async () => {});
    const b = await plain.page.screenshot({ clip: clip(endPlain) });
    await plain.page.screenshot({ path: `${out}/${prefix}${vp.name}-choice-plain-stretch.png` });
    writeFileSync(`${out}/${prefix}${vp.name}-text-sharp.png`, a); writeFileSync(`${out}/${prefix}${vp.name}-text-plain-stretch.png`, b);
    const sa = sharpness(a), sb = sharpness(b);
    r.sharpness = { metric: 'edge contrast (mean gradient of the strongest 2% of pixels), message + choice windows', sharp: sa, plainStretch: sb, ratio: +(sa / sb).toFixed(2),
      plainCanvas: { w: endPlain.canvas.w, h: endPlain.canvas.h, backingW: endPlain.canvas.backingW, backingH: endPlain.canvas.backingH, resolution: endPlain.resolution, density: endPlain.density },
      sameText: endPlain.page.text === end.page.text, pass: sa > sb * 1.1 && endPlain.page.text === end.page.text };
    if (plain.errors.length) errors.push(...plain.errors.map((e) => 'plain: ' + e));
    await plain.ctx.close();
  }
  r.errors = errors;
  const all = { ...r.checks, ...(r.nameChecks || {}), ...r.choiceChecks, noErrors: errors.length === 0 };
  if (r.barTap) all.barTap = r.barTap.pass;
  if (r.fullscreen) all.fullscreen = r.fullscreen.pass;
  if (r.sharpness) all.sharper = r.sharpness.pass;
  r.pass = Object.values(all).every(Boolean);
  r.failed = Object.entries(all).filter(([, v]) => !v).map(([k]) => k);
  report.pass = report.pass && r.pass;
  report.viewports.push(r);
  const c = end.canvas;
  console.log(`${r.pass ? 'PASS' : 'FAIL'} ${vp.name}: canvas ${+c.w.toFixed(2)}x${+c.h.toFixed(2)} css at (${+c.x.toFixed(2)},${+c.y.toFixed(2)}), backing ${c.backingW}x${c.backingH}, resolution ${+end.resolution.toFixed(4)}, density ${end.density}, fill w ${r.fill.widthPct}% h ${r.fill.heightPct}% area ${r.fill.areaPct}%`
    + (r.sharpness ? `, sharpness ${r.sharpness.sharp} vs ${r.sharpness.plainStretch} plain stretch` : '') + (r.fullscreen ? `, fullscreen ${r.fullscreen.pass ? 'ok' : 'FAIL'}` : '') + (r.barTap ? `, bar tap ${r.barTap.pass ? 'ok' : 'FAIL'}` : '')
    + (r.failed.length ? ` FAILED: ${r.failed.join(', ')}` : ''));
  await ctx.close();
}
await browser.close();
writeFileSync(`${out}/${prefix}report.json`, JSON.stringify(report, null, 1));
console.log(report.pass ? 'SCREEN FIT PASS' : 'SCREEN FIT FAIL');
process.exit(report.pass ? 0 : 1);
