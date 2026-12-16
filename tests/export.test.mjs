// MV export test: (1) the validator rejects broken event lists, (2) the demo story exports to a valid
// event list, (3) the exported project runs in VANILLA RPG Maker MV (no Forkquill plugin) in headless
// Chrome: title -> New Game -> autorun story -> Show Text pages -> Show Choices -> switch/variables set.
// Usage: node tests/export.test.mjs [outScreensDir]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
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
let shotChoice = false;
for (let i = 0; i < 400; i++) {
  const s = await page.evaluate(() => {
    const sc = SceneManager._scene, mw = sc && sc._messageWindow;
    return { map: sc && sc.constructor.name === 'Scene_Map', choice: !!(mw && mw._choiceWindow && mw._choiceWindow.active), busy: !!(window.$gameMessage && $gameMessage.isBusy()), done: !!(window.$gameSelfSwitches && $gameSelfSwitches.value([1, 1, 'A'])) };
  });
  if (s.map && s.done && !s.busy) break;
  if (s.choice && !shotChoice) { shotChoice = true; await page.screenshot({ path: join(screens, 'export-vanilla-mv-choice.png') }); }
  if (!s.map || s.busy || s.choice) await press(); // title "New Game", text pages, first choice
  await page.waitForTimeout(120);
}
const result = await page.evaluate(() => ({
  log: window.$log, var1: $gameVariables.value(1), var2: $gameVariables.value(2),
  switches: $dataSystem.switches.map((n, i) => [n, $gameSwitches.value(i)]).filter(([n]) => n), done: $gameSelfSwitches.value([1, 1, 'A']),
  pictures: [1, 2].map((i) => $gameScreen.picture(i) && $gameScreen.picture(i).name()),
}));
await page.screenshot({ path: join(screens, 'export-vanilla-mv-end.png') });
await browser.close();
srv.close();

t('vanilla MV ran the story to the end', () => assert.ok(result.done));
t('Show Text pages were displayed', () => assert.ok(result.log.filter((l) => l[0] === 'text').length >= 3));
t('Show Choices displayed the recorded labels', () => assert.deepEqual(result.log.find((l) => l[0] === 'choices')[1], firstChoice.parameters[0]));
t('choice 1 picked -> variable 1 = 1, variable 2 = depth', () => { assert.equal(result.var1, 1); assert.ok(result.var2 >= 1); });
t('flag switch of the picked branch is ON', () => assert.ok(result.switches.some(([, on]) => on) && firstSwitch));
t('no runtime errors or missing files', () => assert.deepEqual(errors, []));
console.log(JSON.stringify({ texts: result.log.filter((l) => l[0] === 'text').length, choices: result.log.filter((l) => l[0] === 'choices').map((l) => l[1]), var1: result.var1, var2: result.var2, switches: result.switches, pictures: result.pictures }));
console.log(`${pass}/${pass} export tests passed`);
