// Headless end-to-end run of the Forkquill renderer in the real MV runtime.
// Checks: "Writing the scene" indicator during TTFB, choice window opens while the stream is live,
// narration auto-advances while streaming, a pick round-trips (variables + switch + next scene).
// Usage: node tests/e2e.mjs <mode: fixture|live|recorded> [baseUrl] [outDir] [prefix] [extraQuery]
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

const mode = process.argv[2] || 'fixture';
const base = process.argv[3] || 'http://127.0.0.1:4317';
const out = process.argv[4] || new URL('../notes/screens/', import.meta.url).pathname;
const prefix = process.argv[5] || `${mode}-`;
const extra = process.argv[6] || '';
const LIMIT = mode === 'fixture' ? 40000 : 120000;
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: Number(process.env.VW || 816), height: Number(process.env.VH || 624) }, deviceScaleFactor: 1, acceptDownloads: true, reducedMotion: process.env.REDUCED_MOTION || 'no-preference' });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`); });

const ok = async () => { await page.keyboard.down('Enter'); await page.waitForTimeout(60); await page.keyboard.up('Enter'); };
const state = () => page.evaluate(() => {
  const d = window.$fq, s = SceneManager._scene, mw = s && s._messageWindow, w = s && s._fq;
  return d && {
    streaming: d.streaming, done: d.done, chars: d.text.length, chunks: d.chunks, depth: d.depth, labels: d.labels.slice(), source: d.source, sourceLabel: d.sourceLabel,
    queue: d.queue.length, busy: $gameMessage.isBusy(), pause: !!(mw && mw.pause),
    menuOpen: !!(w && w.choices.isOpen()), menuActive: !!(w && w.choices.active), menuRows: w ? w.choices.maxItems() : 0,
    writingOpen: !!(w && w.writing.isOpen()), var1: $gameVariables.value(1), var2: $gameVariables.value(2),
    switchNames: $dataSystem.switches.slice(1, 8), switches: [1, 2, 3, 4, 5, 6, 7].map((i) => $gameSwitches.value(i)),
    pictures: [1, 2].map((i) => $gameScreen.picture(i) && $gameScreen.picture(i).name()),
    msgOpen: !!(mw && mw.openness > 0), hold: !!(mw && mw._fqHold), layout: layoutCheck(), lean: leanCheck(), name: nameCheck(),
    // idle breathing: picture scale / its resting scale (1.000-1.006; exactly 1 with reduced motion)
    breath: (() => { const P = window.ForkquillMotion && ForkquillMotion.Portrait, pic = $gameScreen.picture(2); return P && P.phase === 'idle' && pic && P.base ? pic.scaleX() / P.base.s : null; })(),
    // a box portrait (grey/navy bust, framed picture) must never be on screen
    box: !!($gameScreen.picture(2) && /_(bust|navy)|framed/i.test($gameScreen.picture(2).name() || '')) || !!w.frame || !!w.prompt,
  };
  // Lean layout: 32 px one-line status bar, 3-line message window (114 px) at the bottom, full width;
  // compact choice list (<= 45% of the width) on the left, directly above the message window.
  function leanCheck() {
    const L = ForkquillLayout.LAYOUT, p = [];
    if (w.status.height !== L.statusH) p.push(`status bar ${w.status.height}px`);
    if (mw && mw.height !== L.msgH()) p.push(`message window ${mw.height}px`);
    if (mw && mw.standardFontSize() !== 22) p.push(`message font ${mw.standardFontSize()}px`);
    const c = w.choices, nb = mw && mw._fqNameBox;
    if (nb && nb.isShown()) {
      if (nb.x !== L.margin || nb.y + nb.height !== L.msgTop() || nb.height !== 38) p.push(`name tab at ${nb.x},${nb.y} ${nb.width}x${nb.height}`);
      if (nb.width > Math.floor(Graphics.boxWidth * 0.45)) p.push(`name tab ${nb.width}px wide`);
    }
    if (c.isOpen()) {
      if (c.width > Math.floor(Graphics.boxWidth * 0.45)) p.push(`choices ${c.width}px wide`);
      // stacked: choices sit on the name tab while a speaker's page is shown, else on the message window
      if (c.x !== L.margin || c.y + c.height !== ForkquillLean.stackTop(mw)) p.push(`choices at ${c.x},${c.y}+${c.height} (stack top ${ForkquillLean.stackTop(mw)})`);
      if (nb && nb.isShown() && c.y + c.height > nb.y) p.push('choices overlap the name tab');
      const h = w.help;
      if (h && h.openness > 0) {
        if (h.width > Math.floor(Graphics.boxWidth * 0.45)) p.push(`help ${h.width}px wide`);
        if (h.x !== c.x || h.y + h.height !== c.y) p.push(`help at ${h.x},${h.y}+${h.height} (choices y ${c.y})`);
        if (h.textWidth(h.text()) > h.contentsWidth() - h.textPadding() * 2) p.push('help text does not fit');
      }
      if (c.height !== c.fittingHeight(c.maxItems())) p.push(`choices height ${c.height} for ${c.maxItems()} rows`);
    }
    return p;
  }
  // Name tab: a page waiting on screen shows its speaker in the tab, narration shows no tab.
  function nameCheck() {
    const nb = mw && mw._fqNameBox;
    if (!nb || !mw.isOpen() || !(mw.pause || mw._fqHold)) return null;
    const shown = nb.isShown() ? nb.name() : '';
    return { speaker: d.pageSpeaker || '', shown, ok: shown === (d.pageSpeaker || '') };
  }
  // Layout check: no window may cover the portrait's face (top 45% of the sprite); the face must sit
  // between the status bar and the message window; the status bar must not touch the portrait at all.
  function layoutCheck() {
    const pr = window.ForkquillLayout && ForkquillLayout.portraitRect();
    const pic = $gameScreen.picture(2);
    if (!pr || !pic || pic.opacity() < 1) return { portrait: false, violations: [] };
    const face = { x: pr.x, y: pr.y, width: pr.width, height: pr.height * 0.45 };
    const hit = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    const rect = (win) => ({ x: win.x, y: win.y, width: win.width, height: win.height });
    const v = [];
    const wins = { status: w.status, writing: w.writing, choices: w.choices, help: w.help, message: mw, name: mw && mw._fqNameBox };
    for (const [name, win] of Object.entries(wins)) {
      if (!win || (name !== 'status' && win.openness <= 0)) continue;
      if (hit(rect(win), face)) v.push(`${name} covers face`);
    }
    if (hit(rect(w.status), pr)) v.push('status bar overlaps portrait');
    const msgTop = ForkquillLayout.LAYOUT.msgTop();
    if (face.y + face.height > msgTop) v.push('face goes under the message window area');
    if (pr.y < w.status.y + w.status.height) v.push('head under the status bar');
    if (mw && (mw.y !== msgTop || mw.width !== Graphics.boxWidth)) v.push(`message window not at bottom/full width (y=${mw.y}, w=${mw.width})`);
    return { portrait: true, face, violations: v, rects: Object.fromEntries(Object.entries(wins).filter(([, x]) => x).map(([n, x]) => [n, [x.x, x.y, x.width, x.height, x.openness]])) };
  }
});
const layoutLog = { samples: 0, withPortrait: 0, violations: [] };
const finals = []; // state when each branch's menu takes input
const lockedProbes = [];
function noteLayout(s, label) {
  layoutLog.samples++;
  if (s.box) layoutLog.boxSamples = (layoutLog.boxSamples || 0) + 1;
  for (const v of s.lean) { layoutLog.lean = layoutLog.lean || []; if (layoutLog.lean.length < 20) layoutLog.lean.push(`${label}: ${v}`); }
  if (s.layout.portrait) layoutLog.withPortrait++;
  if (s.breath != null) { const b = layoutLog.breath = layoutLog.breath || [Infinity, -Infinity]; b[0] = Math.min(b[0], s.breath); b[1] = Math.max(b[1], s.breath); }
  if (s.name) {
    const n = layoutLog.nameTab = layoutLog.nameTab || { speakerPages: 0, narrationPages: 0, mismatches: [] };
    if (s.name.speaker) n.speakerPages++; else n.narrationPages++;
    if (!s.name.ok && n.mismatches.length < 10) n.mismatches.push(`${label}: page of "${s.name.speaker}" shows tab "${s.name.shown}"`);
  }
  for (const v of s.layout.violations) if (layoutLog.violations.length < 20) layoutLog.violations.push(`${label}: ${v} ${JSON.stringify(s.layout.rects)}`);
}
const shot = (n) => page.screenshot({ path: `${out}/${prefix}${n}.png` });
const report = { mode, branches: [], shots: [] };

const q = mode === 'fixture' ? `mode=fixture&cps=90${extra ? '&' + extra : ''}` : `mode=${mode}${extra ? '&' + extra : ''}`;
await page.goto(`${base}/?${q}`);
await page.waitForFunction(() => window.$fq && window.$fq.log.length > 0, null, { timeout: 20000 });
let ttfbShot = false;
// The writer panel and its edge toggle exist only in live mode or with ?debug=1 / ?writer=1.
const writerShown = await page.evaluate(() => !!document.getElementById('fq-writer') || !!document.getElementById('fq-toggle'));
const writerExpected = mode === 'live' || /(^|&)(debug|writer)=1/.test(extra);

// A patient reader: never presses OK while the model is still writing (auto-advance must carry the pages),
// presses OK for pages left after the stream ended, picks only once the menu is active.
async function playBranch(label) {
  const t0 = Date.now();
  let s, midShot = false, pageShots = 0;
  const shots = {};
  while (Date.now() - t0 < LIMIT) {
    s = await state();
    noteLayout(s, label);
    if (s.msgOpen && !s.layout.portrait && !s.menuOpen && !shots.narration) { shots.narration = true; await shot(`${label}-layout-narration`); }
    if (s.msgOpen && s.layout.portrait && !shots.speaker) { shots.speaker = true; await shot(`${label}-layout-speaker-portrait`); }
    if (s.menuActive && s.layout.portrait && !shots.menu) { shots.menu = true; await shot(`${label}-layout-choices-portrait`); }
    if (s.writingOpen && !ttfbShot) { ttfbShot = true; await shot(`${label}-writing-indicator`); }
    if (s.menuOpen && s.streaming && !midShot) { midShot = true; await shot(`${label}-choices-while-streaming`); }
    if (s.pause && pageShots < 2) { pageShots++; await shot(`${label}-page${pageShots}`); }
    if (s.menuActive && s.done) break;
    if (s.pause && !s.streaming) await ok();
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(400);
  // menus can become active before the portrait finishes loading: give the art a moment, then sample again
  for (let i = 0; i < 40 && !(await state()).layout.portrait; i++) await page.waitForTimeout(100);
  const fin = await state(); noteLayout(fin, label);
  finals.push({ label, hold: fin.hold, msgOpen: fin.msgOpen, menuActive: fin.menuActive });
  // Locked choice (not in the recorded set): put the cursor on it, the help line must show and fit,
  // then put the cursor back where it was.
  const locked = await page.evaluate(() => { const c = SceneManager._scene._fq.choices; return c.active ? { index: c._fqItems.findIndex((it) => it.locked), back: c.index() } : null; });
  if (locked && locked.index >= 0) {
    await page.evaluate((i) => SceneManager._scene._fq.choices.select(i), locked.index);
    await page.waitForFunction(() => SceneManager._scene._fq.help.openness === 255, null, { timeout: 3000 }).catch(() => {});
    const ls = await state(); noteLayout(ls, `${label}-locked`);
    const probe = await page.evaluate(() => { const sc = SceneManager._scene, c = sc._fq.choices, h = sc._fq.help, it = c._fqItems[c.index()];
      return { label: it && it.label, locked: !!(it && it.locked), enabled: it && it.enabled, text: h.text(), open: h.openness === 255, rect: [h.x, h.y, h.width, h.height], font: h.standardFontSize(), choices: [c.x, c.y, c.width, c.height] }; });
    await shot(`${label}-locked-choice`);
    await page.evaluate((i) => SceneManager._scene._fq.choices.select(i), locked.back);
    await page.waitForFunction(() => SceneManager._scene._fq.help.openness === 0, null, { timeout: 3000 }).catch(() => {});
    probe.closedAfter = await page.evaluate(() => SceneManager._scene._fq.help.openness === 0);
    lockedProbes.push({ branch: label, ...probe });
  }
  if (fin.menuActive && fin.layout.portrait && !shots.menu) { shots.menu = true; await shot(`${label}-layout-choices-portrait`); }
  await shot(`${label}-choices-final`);
  return s;
}

const b1 = await playBranch('b1');
report.branches.push({ label: 'b1', final: b1 });
const picks = String(process.env.PICKS || process.env.PICK || '0').split(',').map(Number);
const pickIndex = picks[0];
for (let n = 0; n < picks.length; n++) {
  for (let i = 0; i < picks[n]; i++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(80); }
  await ok();
  await page.waitForFunction((d) => window.$fq.depth === d, n + 1, { timeout: 5000 });
  if (n === 0) report.afterPick = await state();
  const b = await playBranch(`b${n + 2}`);
  report.branches.push({ label: `b${n + 2}`, final: b });
}
const afterPick = report.afterPick;
const b2 = report.branches[1].final;
// wait for assets requested in this session
await page.waitForFunction(() => { const d = window.$fq; const asked = Object.keys(d.assets).length; const got = d.log.filter((e) => e.type === 'asset' || e.type === 'asset-error').length; return got >= asked; }, null, { timeout: 150000 }).catch(() => {});
await page.waitForTimeout(1500);
await shot('final-art');
// Negative control: put the choice window on the portrait's face; the layout check must flag it.
const negative = await page.evaluate(() => {
  const w = SceneManager._scene._fq, pr = ForkquillLayout.portraitRect();
  if (!pr) return null;
  const saved = [w.choices.x, w.choices.y, w.choices.openness];
  w.choices.x = pr.x; w.choices.y = pr.y + 10; w.choices.openness = 255;
  return saved;
});
let layoutCheckDetectsOverlap = null;
if (negative) {
  const s = await state();
  layoutCheckDetectsOverlap = s.layout.violations.some((v) => v.startsWith('choices covers face'));
  await page.evaluate((saved) => { const c = SceneManager._scene._fq.choices; c.x = saved[0]; c.y = saved[1]; c.openness = saved[2]; }, negative);
}
report.log = await page.evaluate(() => window.$fq.log);
report.errors = errors;

// Derived checks (all from the event log, i.e. what really happened in the run)
const L = report.log;
const first = (t, d) => L.find((e) => e.type === t && (d === undefined || e.depth === d));
const checks = {
  writingIndicatorBeforeFirstChunk: [0, 1].every((d) => { const w = first('writing-indicator', d), c = first('first-chunk', d); return w && c && w.t <= c.t; }),
  menuOpenedWhileStreaming: L.some((e) => e.type === 'menu-open' && e.live),
  menuOpenBeforeStreamEnd: [0, 1].map((d) => { const m = first('menu-open', d), e = first('stream-end', d); return m && e ? e.t - m.t : null; }),
  autoAdvances: L.filter((e) => e.type === 'auto-advance').length,
  pickRoundTrip: afterPick.var1 === pickIndex + 1 && afterPick.var2 === 1,
  pickedFlag: L.find((e) => e.type === 'pick'),
  unknownComponents: L.filter((e) => e.type === 'unknown-component').map((e) => e.component),
  ttfbMs: [0, 1].map((d) => { const r = first('request', d), c = first('first-chunk', d); return r && c ? c.t - r.t : null; }),
  streamMs: [0, 1].map((d) => { const c = first('first-chunk', d), e = first('stream-end', d); return c && e ? e.t - c.t : null; }),
  chunks: [0, 1].map((d) => { const e = first('stream-end', d); return e ? e.chunks : null; }),
  assets: L.filter((e) => e.type === 'asset').map((e) => [e.kind, e.source, e.ms, e.ref ? 'ref' : '']),
  layout: layoutLog,
  layoutCheckDetectsOverlap,
  backgroundShown: L.some((e) => e.type === 'background-shown' && e.source !== 'placeholder'),
  source: [b1.sourceLabel, b2.sourceLabel],
  errors,
};
// no box portraits anywhere: never on screen, never delivered as an asset
checks.noBox = !layoutLog.boxSamples && !L.some((e) => e.type === 'asset' && /_(bust|navy)|framed/i.test(e.name || ''));
checks.leanLayout = !(layoutLog.lean || []).length;
// the scene's last page (the prompt, or the last line when it already asks the question) stays in the
// message window while the menu takes the pick
checks.lastPageHeldWithMenu = finals.length > 0 && finals.every((f) => f.menuActive && f.hold && f.msgOpen);
checks.prompts = L.filter((e) => e.type === 'prompt').map((e) => (e.shown ? 'shown' : e.duplicate ? 'already in last line' : 'empty'));
checks.finals = finals;
checks.writerPanel = { shown: writerShown, expected: writerExpected };
const motionCfg = await page.evaluate(() => window.ForkquillMotion && { reduced: ForkquillMotion.MOTION.reduced, slow: ForkquillMotion.MOTION.slow });
const enters = L.filter((e) => e.type === 'portrait-enter'), entered = L.filter((e) => e.type === 'portrait-entered');
checks.motion = {
  ...motionCfg, enters: enters.length, entered: entered.length, exits: L.filter((e) => e.type === 'portrait-exited').length,
  slides: [...new Set(enters.map((e) => e.slide))], enterMs: entered.map((e) => e.ms).slice(0, 6),
  breath: layoutLog.breath ? layoutLog.breath.map((x) => Number(x.toFixed(4))) : null,
};
const m = checks.motion;
// portraits enter with the slide (none with reduced motion); breathing stays within 1.000-1.006 (exactly 1 when reduced)
checks.motionOk = !layoutLog.withPortrait || (m.entered > 0 && m.slides.every((x) => x === (m.reduced ? 0 : 24))
  && (!m.breath || (m.reduced ? m.breath[0] === 1 && m.breath[1] === 1 : m.breath[0] >= 0.9999 && m.breath[1] <= 1.0061)));
checks.lockedChoices = lockedProbes;
// a locked choice can be picked (OK switches to live mode and generates it): selectable, dimmed, padlock
checks.lockedOk = lockedProbes.every((p) => p.open && p.locked && p.enabled && p.closedAfter && p.text === 'Not recorded in this demo. Press OK to generate it live.' && p.rect[2] <= Math.floor(816 * 0.45) && p.choices[2] <= Math.floor(816 * 0.45));
checks.nameTab = layoutLog.nameTab || { speakerPages: 0, narrationPages: 0, mismatches: [] };
// a speaker page must have been seen with its tab (fixture and recorded scenes all have speakers)
checks.nameTabOk = checks.nameTab.speakerPages > 0 && checks.nameTab.mismatches.length === 0;
report.checks = checks;
writeFileSync(`${out}/${prefix}report.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify(checks, null, 1));
await browser.close();
const pass = writerShown === writerExpected && checks.nameTabOk && checks.motionOk && checks.lockedOk && checks.noBox && checks.leanLayout && checks.lastPageHeldWithMenu && layoutLog.violations.length === 0 && layoutCheckDetectsOverlap !== false && checks.writingIndicatorBeforeFirstChunk && checks.menuOpenedWhileStreaming && checks.pickRoundTrip && errors.length === 0;
console.log(pass ? 'E2E PASS' : 'E2E FAIL');
process.exit(pass ? 0 : 1);
