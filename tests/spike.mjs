// Spike proof in headless Chromium: (a) choices stream into native windows while tokens arrive,
// (b) a pick round-trips (variable/switch + next branch streams), (c) a portrait asset shows in-game.
// Usage: node tests/spike.mjs [baseUrl] [outDir]
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

// Usage: node tests/spike.mjs [baseUrl] [outDir] [provider=replay|openui] [prefix]
const base = process.argv[2] || 'http://127.0.0.1:4317';
const out = process.argv[3] || new URL('../notes/screens/', import.meta.url).pathname;
const provider = process.argv[4] || 'replay';
const prefix = process.argv[5] || '';
const LIMIT = provider === 'openui' ? 90000 : 40000;
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 816, height: 624 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`); });

const ok = async () => { await page.keyboard.down('Enter'); await page.waitForTimeout(60); await page.keyboard.up('Enter'); };
const state = () => page.evaluate(() => {
  const d = window.$oui; const s = SceneManager._scene; const mw = s && s._messageWindow; const cw = mw && mw._choiceWindow;
  return d && {
    streaming: d.streaming, done: d.done, chars: d.chars, depth: d.depth, labels: d.labels.slice(), source: d.source,
    queue: d.queue.length, busy: $gameMessage.isBusy(), choiceOpen: !!(cw && cw.isOpen() && cw.active), choiceRows: cw ? cw.maxItems() : 0,
    pause: !!(mw && mw.pause), menuStarted: d.menuStarted, textShowing: !!(mw && mw.isOpen() && mw._textState), var1: $gameVariables.value(1), var2: $gameVariables.value(2),
    switches: [1, 2, 3].map((i) => $gameSwitches.value(i)), pictures: [1, 2].map((i) => $gameScreen.picture(i) && $gameScreen.picture(i).name()),
  };
});
const shot = (n) => page.screenshot({ path: `${out}/${prefix}${n}.png` });
const report = { midStream: null, branches: [] };

await page.goto(provider === 'replay' ? `${base}/?provider=replay&cps=120` : `${base}/?provider=${provider}`);
await page.waitForFunction(() => window.$oui && window.$oui.chars > 0, null, { timeout: LIMIT });

// Play the first branch as a fast reader. Capture the moment the native choice list is open while streaming.
async function playBranch(label) {
  const t0 = Date.now();
  let midShot = false, s, pauses = 0;
  while (Date.now() - t0 < LIMIT) {
    s = await state();
    if (s.choiceOpen && s.streaming && s.choiceRows < 3 && !midShot) { await shot(`${label}-choices-mid-stream`); midShot = true; report.midStream ??= { branch: label, rowsOpenWhileStreaming: s.choiceRows, labels: s.labels, chars: s.chars }; }
    if (s.choiceOpen && s.done) break;
    // Fast reader: skip text and pages, but never press while the menu prompt is up (that would pick).
    if (s.pause && pauses < 2) { pauses++; await shot(`${label}-page${pauses}`); }
    if (!s.menuStarted && (s.pause || s.textShowing)) await ok();
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(300);
  await shot(`${label}-choices-final`);
  return s;
}

const b1 = await playBranch('b1');
const timeline1 = await page.evaluate(() => window.$oui.log.slice());
report.branches.push({ label: 'b1', final: b1, timeline: timeline1 });

// (b) pick choice 0 ("Take her hand") -> variable 1 = 1, switch Trust (1) = ON, next branch streams.
await ok();
await page.waitForFunction(() => window.$oui.depth === 1 && window.$oui.chars > 0, null, { timeout: LIMIT });
const afterPick = await state();
const b2 = await playBranch('b2');
report.afterPick = afterPick;
report.branches.push({ label: 'b2', final: b2 });

// (c) wait for pending Monid assets (real runs take ~20 s), then the portrait must be on screen (Sprite_Picture #2)
await page.waitForFunction(() => { const l = window.$oui.log; const asked = Object.keys(window.$oui.assets).length; const got = l.filter((e) => e.type === 'asset' || e.type === 'asset-error').length; return got >= asked; }, null, { timeout: 120000 }).catch(() => {});
await page.waitForTimeout(800);
const portrait = await page.evaluate(() => window.$oui.log.filter((e) => e.type === 'portrait-shown' || e.type === 'asset'));
report.portrait = portrait;
await shot('b2-portrait');
report.stats = await (await fetch(`${base}/api/stats`)).json();
report.errors = errors;
report.provider = provider;
report.fullLog = await page.evaluate(() => window.$oui.log);
writeFileSync(`${out}/${prefix}spike-report.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ midStream: report.midStream, afterPick: { depth: afterPick.depth, var1: afterPick.var1, var2: afterPick.var2, switches: afterPick.switches, source: afterPick.source }, b2Labels: b2.labels, portrait: portrait.map((p) => [p.type, p.kind, p.source, p.name]), monid: { run: report.stats.monidRunCalls, cache: report.stats.monidCacheHits, placeholders: report.stats.placeholders }, errors }, null, 1));
await browser.close();
