// Headless screenshots + window measurements for the VN layout (recorded mode, real director):
//  <prefix>-bram-game.png     opening scene: Bram's line on screen while the choice menu is open
//  <prefix>-isolde-game.png   branch "Ask why the ice is singing": Isolde's line + open choice menu
//  <prefix>-<name>-choice.png the moment the menu takes input (what the player reads while choosing)
//  <prefix>-narration.png     a narration page of the opening scene
//  <prefix>-report.json       rects of every visible window per frame, and the share of the 816x624
//                             screen they cover (union of rects, so overlaps count once)
// Usage: node tests/lean-shots.mjs <prefix: lean|before> [baseUrl] [outDir]
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const prefix = process.argv[2] || 'lean';
const base = process.argv[3] || 'http://127.0.0.1:4317';
const out = process.argv[4] || new URL('../notes/screens/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const GAME = { bram: { pick: null, name: 'Bram' }, isolde: { pick: 1, name: 'Isolde' } };

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const report = { prefix, frames: {}, errors: [] };

// every window that is on screen (open, visible), with its rect; coverage = union area / screen area
const measure = () => {
  const sc = SceneManager._scene, w = sc._fq || {}, mw = sc._messageWindow;
  const wins = Object.assign({ message: mw, name: mw && mw._fqNameBox }, w);
  const rects = {};
  for (const [n, win] of Object.entries(wins)) {
    if (!win || !win.visible || win.openness < 255 || !win.width || !win.height) continue;
    if (n !== 'status' && typeof win.isOpen === 'function' && !win.isOpen()) continue;
    rects[n] = { x: win.x, y: win.y, w: win.width, h: win.height };
  }
  const W = Graphics.boxWidth, H = Graphics.boxHeight, m = new Uint8Array(W * H);
  for (const r of Object.values(rects)) for (let y = Math.max(0, r.y); y < Math.min(H, r.y + r.h); y++) m.fill(1, y * W + Math.max(0, r.x), y * W + Math.min(W, r.x + r.w));
  let n = 0; for (let i = 0; i < m.length; i++) n += m[i];
  const pic = $gameScreen.picture(2);
  const font = mw ? mw.standardFontSize() : null;
  return { rects, coveredPct: Number((100 * n / (W * H)).toFixed(1)), messageFontPx: font, messageRows: mw && mw.numVisibleRows ? mw.numVisibleRows() : null, portrait: pic ? pic.name() : null, layout: window.ForkquillLayout && ForkquillLayout.portraitRect() };
};

async function run(name, g) {
  const page = await browser.newPage({ viewport: { width: 816, height: 624 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => report.errors.push(String(e)));
  const ok = async () => { await page.keyboard.down('Enter'); await page.waitForTimeout(60); await page.keyboard.up('Enter'); };
  const state = () => page.evaluate((who) => {
    const d = window.$fq, s = SceneManager._scene, mw = s && s._messageWindow, w = s && s._fq;
    // the text state is emptied once a page is fully drawn, so keep the last page that was drawn
    const live = (mw && mw._textState && mw._textState.text) || '';
    if (live) window.__fqPage = live;
    const text = mw && mw.openness > 0 ? window.__fqPage || '' : '';
    const pic = $gameScreen.picture(2);
    // the speaker's name is in the name tab above the message window (narration has no tab)
    const nb = mw && mw._fqNameBox, tab = nb && nb.isShown() ? nb.name() : '';
    return d && { done: d.done, streaming: d.streaming, depth: d.depth, pause: !!(mw && mw.pause), hold: !!(mw && mw._fqHold), msgOpen: !!(mw && mw.isOpen()),
      speaking: who ? tab === who : false, anySpeaker: !!tab, tab, page: text.replace(/\x1b/g, '\\').slice(0, 160),
      menuOpen: !!(w && w.choices.isOpen()), menuActive: !!(w && w.choices.active), portraitShown: !!(pic && pic.name() && pic.opacity() > 250) };
  }, g ? g.name : null);
  await page.goto(`${base}/?mode=recorded&t=${Date.now()}`);
  await page.waitForFunction(() => window.$fq && window.$fq.log.length > 0, null, { timeout: 30000 });
  const shots = {};
  const snap = async (key, file) => { await page.waitForTimeout(500); await page.screenshot({ path: `${out}/${file}` }); shots[key] = { file, ...(await page.evaluate(measure)), state: await state() }; };
  const play = async (capture, limit = 120000) => {
    const t0 = Date.now(); let s;
    while (Date.now() - t0 < limit) {
      s = await state();
      if (!g && !shots.narration && s.pause && s.msgOpen && !s.anySpeaker) await snap('narration', `${prefix}-narration.png`);
      if (g && capture && !shots.game && s.pause && s.speaking && s.msgOpen && s.menuOpen && s.portraitShown) await snap('game', `${prefix}-${name}-game.png`);
      if (s.menuActive && s.done) break;
      if (s.pause && !s.streaming) await ok();
      await page.waitForTimeout(40);
    }
    return s;
  };
  await play(!g || g.pick === null);
  if (g && g.pick !== null) {
    await page.waitForTimeout(400); // the menu ignores OK for a short grace after it activates
    for (let i = 0; i < g.pick; i++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(80); }
    await ok();
    await page.waitForFunction(() => window.$fq.depth === 1, null, { timeout: 5000 });
    await play(true);
  }
  if (g) { for (let i = 0; i < 40 && !(await state()).portraitShown; i++) await page.waitForTimeout(100); await snap('choice', `${prefix}-${name}-choice.png`); }
  await page.close();
  return shots;
}

report.frames.narration = (await run('narration', null)).narration || null;
for (const [name, g] of Object.entries(GAME)) report.frames[name] = await run(name, g);
await browser.close();
writeFileSync(`${out}/${prefix}-report.json`, JSON.stringify(report, null, 1));
const brief = {};
for (const [k, v] of Object.entries(report.frames)) {
  for (const [kk, f] of Object.entries(v && v.file ? { [k]: v } : v || {})) brief[`${k}/${kk}`] = f && { covered: f.coveredPct + '%', rects: Object.fromEntries(Object.entries(f.rects).map(([n, r]) => [n, `${r.w}x${r.h}@${r.x},${r.y}`])), font: f.messageFontPx, rows: f.messageRows, page: f.state.page.slice(0, 70), hold: f.state.hold, menuActive: f.state.menuActive };
}
console.log(JSON.stringify(brief, null, 1));
console.log('errors', report.errors.length);
