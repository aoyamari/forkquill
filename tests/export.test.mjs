// MV export test: (1) the validator rejects broken event lists, (2) the demo story exports to a valid
// event list of stock commands, with pages of at most 3 lines and cut-out portraits only, (3) the exported
// project runs in RPG Maker MV (stock runtime + only the ForkquillLayout window-size plugin, no Forkquill
// runtime) in headless Chrome: title -> New Game -> autorun story -> Show Text pages -> Show Choices ->
// switch/variables set, with the lean layout (3-line message window, compact choice list).
// Usage: node tests/export.test.mjs [outScreensDir]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, readdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import assert from 'node:assert/strict';
import { validateEventList } from '../src/export-mv.mjs';
import { exportStory } from '../tools/export-mv.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('ok -', name); };

// (1) validator negative cases
const end = { code: 0, indent: 0, parameters: [] };
t('rejects 401 without 101', () => assert.ok(validateEventList([{ code: 401, indent: 0, parameters: ['x'] }, end]).length));
t('rejects wrong parameter count', () => assert.ok(validateEventList([{ code: 121, indent: 0, parameters: [1, 1] }, end]).length));
t('rejects unclosed choice branch', () => assert.ok(validateEventList([
  { code: 102, indent: 0, parameters: [['a', 'b'], -1, 0, 2, 0] }, { code: 402, indent: 0, parameters: [0, 'a'] }, { code: 402, indent: 0, parameters: [1, 'b'] }, { code: 0, indent: 1, parameters: [] }, { code: 404, indent: 0, parameters: [] }, end]).length));
t('rejects missing final 0', () => assert.ok(validateEventList([{ code: 108, indent: 0, parameters: ['c'] }]).length));
t('accepts a minimal choice block', () => assert.deepEqual(validateEventList([
  { code: 102, indent: 0, parameters: [['a'], -1, 0, 2, 0] }, { code: 402, indent: 0, parameters: [0, 'a'] }, { code: 0, indent: 1, parameters: [] }, { code: 404, indent: 0, parameters: [] }, end]), []));

// (2) export the demo story
const out = new URL('../exports/test/', import.meta.url).pathname;
const r = exportStory(undefined, out);
t('demo export is valid and has scenes + choices', () => { assert.deepEqual(r.problems, []); assert.ok(r.scenes >= 1 && r.choices >= 2); });
const codes = new Set(r.list.map((c) => c.code));
t('uses Show Text / Show Choices / Control Switches / Control Variables', () => [101, 401, 102, 402, 404, 121, 122].forEach((c) => assert.ok(codes.has(c), `code ${c}`)));
const firstChoice = r.list.find((c) => c.code === 102);
const firstSwitch = r.list.find((c) => c.code === 121);
const NAME_LINE = /^\\C\[6\](.+?)\\C\[0\]$/;
t('every Show Text page has at most 3 body lines (a speaker page adds a \\C[6]Name\\C[0] line for the name tab)', () => {
  let speakerPages = 0;
  r.list.forEach((c, i) => {
    if (c.code !== 101) return;
    const lines = []; for (let j = i + 1; r.list[j] && r.list[j].code === 401; j++) lines.push(r.list[j].parameters[0]);
    const named = lines.length > 1 && NAME_LINE.test(lines[0]); if (named) speakerPages++;
    const body = lines.length - (named ? 1 : 0);
    assert.ok(body >= 1 && body <= 3 && lines.length <= 4, `page at #${i}: ${lines.length} lines`);
  });
  assert.ok(speakerPages >= 2, `speaker pages ${speakerPages}`);
});
const BOX = /_(bust|navy)|framed/i;
t('portrait motion: Show Picture 24 px right at opacity 0, then Move Picture (12 params) to its place at 255 over 15 frames, no wait', () => {
  const shows = r.list.map((c, i) => [c, i]).filter(([c]) => c.code === 231 && [2, 3].includes(c.parameters[0]));
  assert.ok(shows.length >= 2);
  for (const [c, i] of shows) {
    assert.equal(c.parameters[4], 418 + 24); assert.equal(c.parameters[8], 0);
    const m = r.list[i + 1];
    assert.equal(m.code, 232); assert.equal(m.parameters.length, 12);
    assert.deepEqual([m.parameters[0], m.parameters[4], m.parameters[8], m.parameters[10], m.parameters[11]], [c.parameters[0], 418, 255, 15, false]);
  }
  // a speaker change fades the old portrait out on its own picture id while the new one comes in on the other
  const fades = r.list.filter((c) => c.code === 232 && c.parameters[8] === 0);
  assert.ok(fades.length >= 1 && fades.every((c) => c.parameters[10] === 10 && c.parameters[11] === false));
  assert.ok(validateEventList([{ code: 232, indent: 0, parameters: [2, 0, 0, 0, 1, 1, 100, 100, 255, 0, 15] }, end]).length, 'validator rejects an 11-param 232');
});
t('portraits are cut-outs only: no framed/_bust/_navy picture, a speaker without one gets no picture', () => {
  assert.deepEqual(r.list.filter((c) => c.code === 231 && BOX.test(c.parameters[1])).length, 0);
  assert.deepEqual(readdirSync(join(out, 'img/pictures')).filter((f) => BOX.test(f)), []);
});
t('ships the layout plugin enabled, and no Forkquill runtime', () => {
  const plugins = readFileSync(join(out, 'js/plugins.js'), 'utf8');
  assert.match(plugins, /"name":"ForkquillLayout","status":true/);
  assert.doesNotMatch(plugins, /"name":"Forkquill"[,}]/);
  assert.ok(existsSync(join(out, 'js/plugins/ForkquillLayout.js')));
  assert.ok(!existsSync(join(out, 'js/plugins/Forkquill.js')) && !existsSync(join(out, 'js/libs/forkquill-core.js')));
  assert.doesNotMatch(readFileSync(join(out, 'index.html'), 'utf8'), /<script[^>]*forkquill/i);
});

// (3) run it in vanilla MV
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css', '.ttf': 'font/ttf' };
const srv = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const f = join(out, p);
  if (!f.startsWith(out) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream' }).end(readFileSync(f));
}).listen(4318, '127.0.0.1');
const screens = process.argv[2] || new URL('../notes/screens/', import.meta.url).pathname;
mkdirSync(screens, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 816, height: 624 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('response', (x) => { if (x.status() >= 400) errors.push(`HTTP ${x.status()} ${new URL(x.url()).pathname}`); });
await page.goto('http://127.0.0.1:4318/');
await page.waitForFunction(() => window.SceneManager && SceneManager._scene && SceneManager._scene.constructor.name === 'Scene_Title' && SceneManager._scene._commandWindow && SceneManager._scene._commandWindow.active, null, { timeout: 30000 });
await page.evaluate(() => {
  window.$log = [];
  const add = Game_Message.prototype.add;
  Game_Message.prototype.add = function (text) { window.$log.push(['text', text]); return add.call(this, text); };
  const setChoices = Game_Message.prototype.setChoices;
  Game_Message.prototype.setChoices = function (c, d, k) { window.$log.push(['choices', c.slice()]); return setChoices.call(this, c, d, k); };
});
const press = async () => { await page.keyboard.down('Enter'); await page.waitForTimeout(50); await page.keyboard.up('Enter'); };
await press(); // New Game
let shotChoice = false, choiceLayout = null, nameTab = null;
for (let i = 0; i < 400; i++) {
  const s = await page.evaluate(() => {
    const sc = SceneManager._scene, mw = sc && sc._messageWindow;
    return { map: sc && sc.constructor.name === 'Scene_Map', choice: !!(mw && mw._choiceWindow && mw._choiceWindow.active), busy: !!(window.$gameMessage && $gameMessage.isBusy()), done: !!(window.$gameSelfSwitches && $gameSelfSwitches.value([1, 1, 'A'])) };
  });
  if (s.map && s.done && !s.busy) break;
  if (!nameTab && s.map && s.busy) {
    const n = await page.evaluate(() => {
      const mw = SceneManager._scene._messageWindow, nb = mw._fqNameBox;
      if (!nb || !nb.isShown() || !mw.isOpen() || !mw.pause) return null;
      const pics = [2, 3].map((i) => $gameScreen.picture(i)).filter((p) => p && p.name() && p.opacity() > 0).map((p) => ({ name: p.name(), x: p.x(), opacity: p.opacity() }));
      return { name: nb.name(), x: nb.x, y: nb.y, w: nb.width, h: nb.height, msgY: mw.y, rows: mw.numVisibleRows(), pics, text: (mw._textState && mw._textState.text) || '' };
    });
    if (n) { nameTab = n; await page.screenshot({ path: join(screens, 'export-lean-name.png') }); }
  }
  if (s.choice && !shotChoice) {
    shotChoice = true;
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(screens, 'export-lean-choice.png') });
    choiceLayout = await page.evaluate(() => {
      const mw = SceneManager._scene._messageWindow, cw = mw._choiceWindow, rect = (w) => ({ x: w.x, y: w.y, w: w.width, h: w.height });
      return { message: rect(mw), choices: rect(cw), rows: cw.maxItems(), fit: cw.fittingHeight(cw.maxItems()), font: mw.standardFontSize(), msgOpen: mw.isOpen() };
    });
  }
  if (!s.map || s.busy || s.choice) await press(); // title "New Game", text pages, first choice
  await page.waitForTimeout(120);
}
// every displayed line must fit the message window at its real font (drawn off-screen to measure)
const tooWide = await page.evaluate(() => {
  const mw = SceneManager._scene._messageWindow, max = mw.contentsWidth();
  return window.$log.filter((l) => l[0] === 'text').map((l) => [l[1], mw.drawTextEx(l[1], 0, mw.contents.height)]).filter(([, w]) => w > max).map(([s, w]) => `${Math.round(w)}px > ${max}px: ${s}`);
});
const result = await page.evaluate(() => ({
  log: window.$log, var1: $gameVariables.value(1), var2: $gameVariables.value(2),
  switches: $dataSystem.switches.map((n, i) => [n, $gameSwitches.value(i)]).filter(([n]) => n), done: $gameSelfSwitches.value([1, 1, 'A']),
  pictures: [1, 2].map((i) => $gameScreen.picture(i) && $gameScreen.picture(i).name()),
}));
await page.screenshot({ path: join(screens, 'export-lean-end.png') });
await browser.close();
srv.close();

t('MV ran the story to the end (stock event commands)', () => assert.ok(result.done));
t('lean layout: 3-line message window (114 px, 22 px text) at the bottom, full width, prompt shown with the choices', () => {
  assert.ok(choiceLayout, 'choices were shown');
  assert.deepEqual(choiceLayout.message, { x: 0, y: 624 - 114, w: 816, h: 114 });
  assert.equal(choiceLayout.font, 22);
  assert.ok(choiceLayout.msgOpen, 'message window (the prompt) stays open with the choices');
});
t('compact choice list: left, directly above the message window, <= 45% wide, height fits the choices', () => {
  const c = choiceLayout.choices;
  assert.equal(c.x, 8); assert.equal(c.y + c.h, choiceLayout.message.y);
  assert.ok(c.w <= Math.floor(816 * 0.45), `width ${c.w}`);
  assert.equal(c.h, choiceLayout.fit);
});
t('name tab: a speaker page shows the name in a tab above the message window\'s left edge, body keeps 3 lines', () => {
  assert.ok(nameTab, 'a speaker page was shown with the name tab');
  assert.ok(['Isolde', 'Bram'].includes(nameTab.name), nameTab.name);
  assert.equal(nameTab.x, 8); assert.equal(nameTab.y + nameTab.h, nameTab.msgY); assert.equal(nameTab.h, 38);
  assert.ok(nameTab.w <= Math.floor(816 * 0.45));
  assert.equal(nameTab.rows, 3);
  // by the time the page waits for OK the portrait has finished moving in: at its place, fully opaque
  assert.deepEqual(nameTab.pics.map((p) => [p.x, p.opacity]), [[418, 255]]);
});
t('every displayed line fits the message window', () => assert.deepEqual(tooWide, []));
t('Show Text pages were displayed', () => assert.ok(result.log.filter((l) => l[0] === 'text').length >= 3));
t('Show Choices displayed the recorded labels', () => assert.deepEqual(result.log.find((l) => l[0] === 'choices')[1], firstChoice.parameters[0]));
t('choice 1 picked -> variable 1 = 1, variable 2 = depth', () => { assert.equal(result.var1, 1); assert.ok(result.var2 >= 1); });
t('flag switch of the picked branch is ON', () => assert.ok(result.switches.some(([, on]) => on) && firstSwitch));
t('no runtime errors or missing files', () => assert.deepEqual(errors, []));
console.log(JSON.stringify({ choiceLayout, nameTab: nameTab && { ...nameTab, text: undefined }, texts: result.log.filter((l) => l[0] === 'text').length, choices: result.log.filter((l) => l[0] === 'choices').map((l) => l[1]), var1: result.var1, var2: result.var2, switches: result.switches, pictures: result.pictures }));
console.log(`${pass}/${pass} export tests passed`);
