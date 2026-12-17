// Capture 3 (segment e): the story exported as stock RPG Maker MV events (npm run export), played in
// vanilla MV (no Forkquill runtime, only the ForkquillLayout.js window sizes): title -> New Game ->
// autorun -> Show Text pages with pictures -> Show Choices. Serves the export on port 4318.
// Usage: node demo/capture-export.mjs  (run `node tools/export-mv.mjs` first)
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { launch, marker, press } from './lib/drive.mjs';
import { startCast } from './lib/screencast.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const dir = join(ROOT, 'exports/b26dd51ab06a6627');
const out = new URL('./work/export', import.meta.url).pathname;
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css', '.ttf': 'font/ttf', '.woff': 'font/woff' };
const srv = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const f = join(dir, p);
  if (!f.startsWith(dir) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream' }).end(readFileSync(f));
}).listen(4318, '127.0.0.1');

const { marks, mark } = marker();
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 816, height: 624 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const cast = await startCast(page, `${out}/frames`);
mark('goto');
await page.goto('http://127.0.0.1:4318/?canvas');
await page.waitForFunction(() => window.SceneManager && SceneManager._scene && SceneManager._scene.constructor.name === 'Scene_Title' && SceneManager._scene._commandWindow && SceneManager._scene._commandWindow.active, null, { timeout: 30000 });
mark('title');
await page.waitForTimeout(1300);
mark('new-game'); await press(page, 'Enter');
await page.waitForFunction(() => SceneManager._scene.constructor.name === 'Scene_Map' && $gameMessage.hasText(), null, { timeout: 20000 });
mark('story');
const mv = () => page.evaluate(() => { const mw = SceneManager._scene._messageWindow; return { pause: !!(mw && mw.pause), choice: !!(mw && mw._choiceWindow && mw._choiceWindow.active), text: $gameMessage._texts.slice(0, 2) }; });
let since = 0; const t0 = Date.now(), pages = [];
while (Date.now() - t0 < 40000) {
  const s = await mv();
  if (s.choice) break;
  if (s.pause) {
    if (!since) { since = Date.now(); pages.push(s.text.join(' / ')); }
    else if (Date.now() - since >= 1900) { await press(page, 'Enter'); since = 0; }
  } else since = 0;
  await page.waitForTimeout(30);
}
mark('choices');
await page.waitForTimeout(3000);
mark('end');
const frames = await cast.stop();
writeFileSync(`${out}/events.json`, JSON.stringify({ marks, events: [] }, null, 1));
const summary = { pages, frames: frames.length, seconds: +(frames[frames.length - 1].ts - frames[0].ts).toFixed(2), errors };
writeFileSync(`${out}/summary.json`, JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary, null, 1));
await browser.close(); srv.close();
