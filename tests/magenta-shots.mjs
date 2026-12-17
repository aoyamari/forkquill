// Headless screenshots of the magenta-keyed demo portraits of Isolde and Bram (what the game uses now):
//  magenta-<name>.png / magenta-<name>-ice.png          in-game placement over the ferry deck / the ice
//  magenta-<name>[-ice]-hair.png, -scarf.png            1:1 crops (portrait at 100%, native pixels)
//  magenta-<name>-game.png                              full game frame in recorded mode: the character's
//                                                       dialogue page + the choice menu + the portrait
// Cut-outs only: there is no box fallback (a portrait without a passing cut-out is not shown).
// Usage: node tests/magenta-shots.mjs [baseUrl] [outDir]
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const base = process.argv[2] || 'http://127.0.0.1:4317';
const out = process.argv[3] || new URL('../notes/screens/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const assets = JSON.parse(readFileSync(new URL('../cache/assets.json', import.meta.url), 'utf8'));
const bgOf = (re) => Object.values(assets).find((a) => a.kind === 'background' && re.test(a.prompt));
const BACKDROPS = { '': bgOf(/^a dark ferry deck/), '-ice': bgOf(/^a dark, vast expanse of fractured ice/) };
// the most used demo portrait of each character (Isolde: 2 scenes; Bram: the opening scene)
const SUBJECTS = {
  isolde: 'portrait|Isolde|weathered ferrywoman with a grey braid and a sharp, expectant gaze',
  bram: 'portrait|Bram|a young man with a frost-bitten scarf, dark hair, nervous eyes',
};
// game frames: Bram speaks last before the menu in the opening scene (ice); Isolde in the branch
// "Ask why the ice is singing" (second choice of the opening menu)
const GAME = { bram: { pick: null, name: 'Bram' }, isolde: { pick: 1, name: 'Isolde' } };

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const report = { stills: {}, game: {} };
const errors = [];

// --- stills -----------------------------------------------------------------------------------------
{
  const page = await browser.newPage({ viewport: { width: 816, height: 624 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/?mode=recorded&autostart=0&nowriter=1&t=${Date.now()}`);
  await page.waitForFunction(() => window.SceneManager && SceneManager._scene && SceneManager._scene.constructor.name === 'Scene_Map' && SceneManager._scene._spriteset, null, { timeout: 30000 });
  for (const [name, k] of Object.entries(SUBJECTS)) {
    const e = assets[k];
    report.stills[name] = { file: e.file, mask: e.mask, aliasOf: e.aliasOf || null };
    for (const [suffix, bg] of Object.entries(BACKDROPS)) {
      const show = (scale, x, y) => page.evaluate(([bgName, f, s, px, py]) => {
        window.$fq = { mode: 'recorded', text: '', chunks: 0, credit: '', sourceLabel: '', streaming: false, done: true, update() {} };
        SceneManager._scene._fq.status.visible = false;
        $gameScreen.showPicture(1, bgName, 0, 0, 0, 100, 100, 255, 0);
        $gameScreen.showPicture(2, f, 0, px, py, s, s, 255, 0);
      }, [bg.file, e.file, scale, x, y]);
      const stem = `${out}/magenta-${name}${suffix}`;
      await show(108, 418, 104);
      await page.waitForTimeout(1200);
      await page.screenshot({ path: `${stem}.png` });
      await show(100, 440, 144); // native size: 1 screen pixel = 1 portrait pixel
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${stem}-hair.png`, clip: { x: 440, y: 144, width: 360, height: 220 } });
      await page.screenshot({ path: `${stem}-scarf.png`, clip: { x: 440, y: 330, width: 360, height: 220 } });
    }
  }
  await page.close();
}

// --- full game frames (recorded mode, real director) --------------------------------------------------
for (const [name, g] of Object.entries(GAME)) {
  const page = await browser.newPage({ viewport: { width: 816, height: 624 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(String(e)));
  const ok = async () => { await page.keyboard.down('Enter'); await page.waitForTimeout(60); await page.keyboard.up('Enter'); };
  const state = () => page.evaluate((who) => {
    const d = window.$fq, s = SceneManager._scene, mw = s && s._messageWindow, w = s && s._fq;
    // the text state is emptied once a page is fully drawn (pause), so keep the last page that was drawn
    const live = (mw && mw._textState && mw._textState.text) || '';
    if (live) window.__fqPage = live;
    const text = mw && mw.openness > 0 ? window.__fqPage || '' : '';
    const pic = $gameScreen.picture(2);
    // the speaker's name is in the name tab above the message window (narration has no tab)
    const nb = mw && mw._fqNameBox, tab = nb && nb.isShown() ? nb.name() : '';
    return d && { done: d.done, streaming: d.streaming, depth: d.depth, pause: !!(mw && mw.pause), msgOpen: !!(mw && mw.openness > 0),
      speaking: tab === who, tab, menuOpen: !!(w && w.choices.isOpen()), menuActive: !!(w && w.choices.active), menuRows: w ? w.choices.maxItems() : 0,
      portrait: pic ? pic.name() : null, portraitShown: !!(pic && pic.opacity() > 250),
      title: d.title || null };
  }, g.name);
  await page.goto(`${base}/?mode=recorded&t=${Date.now()}`);
  await page.waitForFunction(() => window.$fq && window.$fq.log.length > 0, null, { timeout: 30000 });
  // the frame we want: the character's page is on screen (waiting for OK) while the choice menu is
  // already open next to it; take it before pressing OK on that page
  const want = (s) => s.speaking && s.msgOpen && s.menuOpen && s.portraitShown;
  let captured = null;
  const play = async (capture, limit = 120000) => {
    const t0 = Date.now(); let s;
    while (Date.now() - t0 < limit) {
      s = await state();
      if (capture && !captured && want(s) && s.pause) {
        await page.waitForTimeout(500); // let the windows finish their open animation
        s = await state();
        if (want(s)) { await page.screenshot({ path: `${out}/magenta-${name}-game.png` }); captured = s; }
      }
      if (s.menuActive && s.done) break;
      if (s.pause && !s.streaming) await ok();
      await page.waitForTimeout(40);
    }
    return s;
  };
  await play(g.pick === null);
  if (g.pick !== null) {
    await page.waitForTimeout(400); // the menu ignores OK for a short grace after it activates
    for (let i = 0; i < g.pick; i++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(80); }
    await ok();
    await page.waitForFunction(() => window.$fq.depth === 1, null, { timeout: 5000 });
    await play(true);
  }
  const s = captured || await state();
  report.game[name] = s;
  await page.close();
}
await browser.close();
report.errors = errors;
const okAll = Object.values(report.game).every((s) => s && s.speaking && s.menuOpen && s.portraitShown && s.msgOpen) && errors.length === 0;
console.log(JSON.stringify(report, null, 1));
console.log(okAll ? 'magenta shots OK' : 'magenta shots: CHECK FAILED');
process.exit(okAll ? 0 : 1);
