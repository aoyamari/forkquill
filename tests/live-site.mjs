// Headless check of the deployed site (static demo + live functions), run against the real URL.
//  A. recorded demo (/): the opening plays through to its choice; on the next scene the cursor goes onto a
//     locked (unrecorded) choice and the help line must show.
//  B. live mode (/?mode=live): the two recorded scenes replay, then ONE unrecorded branch is generated live
//     (exactly one POST /api/scene). Reports TTFB, chars, chunks; /api/live-status before and after.
//  C. secret check: every file of dist/ is downloaded from the site, plus the API responses (headers and
//     bodies), and searched for the key's prefix pattern. The pattern is derived in memory from the key file
//     named by KEY_ENV_FILE (KEY_NAME, default THESYS_API_KEY); neither the key nor the pattern is printed.
// Usage: node tests/live-site.mjs <base-url> [outDir] [prefix=live-site-]
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const base = (process.argv[2] || '').replace(/\/$/, '');
if (!/^https?:\/\//.test(base)) { console.error('usage: node tests/live-site.mjs <base-url> [outDir] [prefix]'); process.exit(2); }
const out = process.argv[3] || new URL('../notes/screens/', import.meta.url).pathname;
const prefix = process.argv[4] || 'live-site-';
const dist = new URL('../dist/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const report = { base, at: new Date().toISOString(), recorded: {}, live: {}, status: {}, secrets: {} };
const apiBodies = [];   // [label, text] for the secret scan
const getStatus = async (label) => {
  const r = await fetch(`${base}/api/live-status?t=${Date.now()}`);
  const t = await r.text(); apiBodies.push([`live-status ${label}`, JSON.stringify([...r.headers]) + t]);
  let j = {}; try { j = JSON.parse(t); } catch {}
  return { http: r.status, live: j.live, reason: j.reason, remainingToday: j.remainingToday, remainingForYou: j.remainingForYou, limits: j.limits };
};

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
async function newPage(tag) {
  const page = await browser.newPage({ viewport: { width: 816, height: 624 }, deviceScaleFactor: 1 });
  const errors = [], api = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('response', async (r) => {
    const p = new URL(r.url()).pathname;
    if (p.startsWith('/api/')) {
      const h = r.headers(), entry = { path: p, method: r.request().method(), status: r.status(), source: h['x-source'], remaining: h['x-live-remaining'], fallback: h['x-fallback-recorded'] };
      api.push(entry);
      try { const body = await r.text(); entry.bytes = body.length; apiBodies.push([`${tag} ${p}`, JSON.stringify(h) + body]); } catch (e) { entry.bodyError = String(e).slice(0, 80); }
    } else if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${p}`);
  });
  return { page, errors, api };
}
const ok = async (page) => { await page.keyboard.down('Enter'); await page.waitForTimeout(60); await page.keyboard.up('Enter'); };
const state = (page) => page.evaluate(() => {
  const d = window.$fq, sc = SceneManager._scene, mw = sc && sc._messageWindow, w = sc && sc._fq;
  return d && { mode: d.mode, staticLive: d.staticLive, depth: d.depth, source: d.source, title: d.title, streaming: d.streaming, done: d.done,
    pause: !!(mw && mw.pause), menuActive: !!(w && w.choices.active), labels: d.labels.slice(), locked: w ? (w.choices._fqItems || []).filter((i) => i.locked).map((i) => i.label) : [],
    portrait: $gameScreen.picture(2) && $gameScreen.picture(2).name(), bar: w && w.status._shown };
});
async function play(page, limit = 90000, onPage) {
  const t0 = Date.now(); let s;
  while (Date.now() - t0 < limit) {
    s = await state(page);
    if (onPage && s.pause) await onPage(s);
    if (s.menuActive && s.done) break;
    if (s.pause && !s.streaming) await ok(page);
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(600);
  return state(page);
}
async function pick(page, i, depth) {
  await page.waitForTimeout(400);
  for (let k = 0; k < i; k++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(80); }
  await ok(page);
  await page.waitForFunction((d) => window.$fq.depth === d || window.$fq.log.some((e) => e.type === 'live-fallback'), depth, { timeout: 15000 });
}
const brief = (s) => s && { mode: s.mode, depth: s.depth, source: s.source, title: s.title, labels: s.labels, locked: s.locked, bar: s.bar };

// ---- A. recorded demo ----
{
  const { page, errors, api } = await newPage('recorded');
  await page.goto(`${base}/?t=${Date.now()}`);
  await page.waitForFunction(() => window.$fq && window.$fq.log.length > 0, null, { timeout: 30000 });
  const b1 = await play(page);
  await page.screenshot({ path: `${out}/${prefix}recorded-choice.png` });
  await pick(page, 1, 1);                                  // "Ask why the ice is singing" (recorded)
  const b2 = await play(page);
  const li = b2.labels.indexOf('Demand he throw the letter away');
  const back = await page.evaluate(() => SceneManager._scene._fq.choices.index());
  for (let k = back; k < li; k++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(120); }
  await page.waitForFunction(() => SceneManager._scene._fq.help.openness === 255, null, { timeout: 4000 }).catch(() => {});
  const help = await page.evaluate(() => { const sc = SceneManager._scene, c = sc._fq.choices, h = sc._fq.help, it = c._fqItems[c.index()];
    return { cursorOn: it && it.label, locked: !!(it && it.locked), enabled: !!(it && it.enabled), text: h.text(), open: h.openness === 255 }; });
  await page.screenshot({ path: `${out}/${prefix}locked.png` });
  report.recorded = { b1: brief(b1), b2: brief(b2), help, api, errors };
  report.recorded.pass = b1.menuActive && b1.labels.length >= 2 && /^recorded:/.test(b1.source || '') && b2.depth === 1 && /^recorded:/.test(b2.source || '')
    && li >= 0 && help.cursorOn === 'Demand he throw the letter away' && help.locked && !help.enabled && help.open
    && help.text === 'Not recorded in this demo. Run live mode to generate it.' && !api.some((a) => a.path === '/api/scene') && errors.length === 0;
  await page.close();
}

// ---- B. one live scene ----
report.status.before = await getStatus('before');
{
  const { page, errors, api } = await newPage('live');
  await page.goto(`${base}/?mode=live&t=${Date.now()}`);
  await page.waitForFunction(() => window.$fq && window.$fq.log.length > 0, null, { timeout: 30000 });
  const start = await state(page);
  const b1 = await play(page);
  await pick(page, 1, 1);
  const b2 = await play(page);
  const unrec = b2.labels.indexOf('Demand he throw the letter away');
  await pick(page, unrec, 2);
  let shot = false;
  const b3 = await play(page, 90000, async (s) => {
    if (!shot && s.portrait && s.labels.length) { shot = true; await page.waitForTimeout(400); await page.screenshot({ path: `${out}/${prefix}live-scene.png` }); }
  });
  if (!shot) await page.screenshot({ path: `${out}/${prefix}live-scene.png` });
  await page.screenshot({ path: `${out}/${prefix}live-choice.png` });
  const timing = await page.evaluate(() => { const L = window.$fq.log, r = L.find((e) => e.type === 'request' && e.depth === 2), f = L.find((e) => e.type === 'first-chunk' && e.depth === 2), e = L.find((x) => x.type === 'stream-end' && x.depth === 2);
    return { ttfbMs: f && r ? f.t - r.t : null, streamMs: e && f ? e.t - f.t : null, chunks: e && e.chunks, chars: e && e.chars }; });
  const fallbacks = await page.evaluate(() => window.$fq.log.filter((e) => e.type === 'live-fallback').map((e) => e.reason));
  const scenes = api.filter((a) => a.path === '/api/scene');
  report.live = { start: brief(start), b1: brief(b1), b2: brief(b2), b3: brief(b3), timing, fallbacks, api, errors };
  report.live.pass = start.staticLive && /^recorded:/.test(b1.source || '') && /^recorded:/.test(b2.source || '') && /^live:openui:/.test(b3.source || '')
    && b3.depth === 2 && b3.menuActive && b3.labels.length >= 2 && scenes.length === 1 && scenes[0].status === 200 && fallbacks.length === 0
    && /^LIVE.* · \d+\/\d+ live scenes left today/.test(b3.bar || '') && errors.length === 0;
  await page.close();
}
await browser.close();
report.status.after = await getStatus('after');
report.status.pass = report.status.before.http === 200 && report.status.after.http === 200 && report.status.before.live === true
  && Number.isInteger(report.status.after.remainingToday) && report.status.after.remainingToday === report.status.before.remainingToday - 1;

// ---- C. secret scan of everything served ----
const files = [];
(function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else files.push(relative(dist, p)); } })(dist);
let bytes = 0, identical = 0; const served = [], missing = [];
for (const f of files) {
  const url = `${base}/${f.split('/').map(encodeURIComponent).join('/')}`;
  const r = await fetch(url);
  if (r.status !== 200) { missing.push(`${r.status} ${f}`); continue; }
  const buf = Buffer.from(await r.arrayBuffer()); bytes += buf.length;
  if (buf.equals(readFileSync(join(dist, f)))) identical++;
  served.push([f, buf.toString('latin1')]);
}
// one refused request too (malformed JSON: 400 before any cap or model call): its body must not leak anything either
{ const r = await fetch(`${base}/api/scene`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
  const t = await r.text(); apiBodies.push(['scene bad-request', JSON.stringify([...r.headers]) + t]); report.secrets.badRequestStatus = r.status; }
let pattern = null;
if (process.env.KEY_ENV_FILE) {
  const name = process.env.KEY_NAME || 'THESYS_API_KEY';
  const line = readFileSync(process.env.KEY_ENV_FILE, 'utf8').split('\n').find((l) => new RegExp(`^\\s*(export\\s+)?${name}\\s*=`).test(l));
  const key = line ? line.replace(/^[^=]*=\s*/, '').trim().replace(/^(['"])(.*)\1$/, '$2') : '';
  if (key) {
    const cut = Math.max(key.slice(0, 12).lastIndexOf('-'), key.slice(0, 12).lastIndexOf('_'));
    const pre = cut >= 0 ? key.slice(0, cut + 1) : key.slice(0, 4);
    const min = Math.max(8, Math.min(16, key.length - pre.length - 4));
    pattern = new RegExp(pre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + `[A-Za-z0-9_\\-]{${min},}`);
  }
}
const hits = [];
if (pattern) for (const [label, text] of [...served, ...apiBodies]) if (pattern.test(text)) hits.push(label);
report.secrets = { ...report.secrets, distFiles: files.length, served: served.length, missing, identicalToDist: identical, bytes, apiResponses: apiBodies.length,
  patternDerived: !!pattern, patternHits: hits.length, hitIn: hits };
report.secrets.pass = !!pattern && hits.length === 0 && missing.length === 0 && served.length === files.length;

const pass = report.recorded.pass && report.live.pass && report.status.pass && report.secrets.pass;
writeFileSync(`${out}/${prefix}report.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify({
  recorded: { pass: report.recorded.pass, b1: report.recorded.b1, help: report.recorded.help, apiCalls: report.recorded.api.length },
  live: { pass: report.live.pass, b3: report.live.b3, timing: report.live.timing, api: report.live.api, fallbacks: report.live.fallbacks },
  status: report.status, secrets: report.secrets,
}, null, 1));
console.log(pass ? 'LIVE SITE PASS' : 'LIVE SITE FAIL');
process.exit(pass ? 0 : 1);
