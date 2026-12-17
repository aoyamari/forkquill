// Drives the game like a patient reader for the demo captures, and records what happened when
// (wall-clock seconds, the same clock as the screencast frames), so the edit can cut on real events.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const require = createRequire(new URL('../../package.json', import.meta.url));
export const { chromium } = require('playwright-core');

export async function launch() {
  return chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
}

export function marker() {
  const marks = [];
  const mark = (name, extra = {}) => { const m = { ...extra, name, t: Date.now() / 1000 }; marks.push(m); console.log(`[mark] ${name} ${JSON.stringify(extra)}`); return m; };
  return { marks, mark };
}

export const state = (page) => page.evaluate(() => {
  const d = window.$fq, sc = SceneManager._scene, mw = sc && sc._messageWindow, w = sc && sc._fq;
  return d && { mode: d.mode, depth: d.depth, source: d.source, title: d.title, streaming: d.streaming, done: d.done, chunks: d.chunks, chars: d.text.length,
    pause: !!(mw && mw.pause), menuActive: !!(w && w.choices.active), labels: d.labels.slice(), bar: w && w.status._shown, button: w && w.status._button,
    help: w && w.help.text(), portrait: $gameScreen.picture(2) && $gameScreen.picture(2).name(), speaker: d.pageSpeaker };
});

// MV polls input once a frame: a key must stay down across a frame or the press is lost
export async function press(page, key) { await page.keyboard.down(key); await page.waitForTimeout(80); await page.keyboard.up(key); }
export const ok = (page) => press(page, 'Enter');

// Pages that wait for OK are read for readMs first; pages shown while the model is still writing advance
// on their own (the game's auto-advance). Stops when the scene is done and its menu takes the pick.
export async function playScene(page, { readMs = 2200, limit = 90000, onTick, stopWhen } = {}) {
  let since = 0; const t0 = Date.now();
  while (Date.now() - t0 < limit) {
    const s = await state(page);
    if (onTick) await onTick(s);
    if (stopWhen && stopWhen(s)) return s;
    if (s.menuActive && s.done) break;
    if (s.pause && !s.streaming) {
      if (!since) since = Date.now();
      else if (Date.now() - since >= readMs) { await ok(page); since = 0; }
    } else since = 0;
    await page.waitForTimeout(30);
  }
  return state(page);
}

// A visible mouse pointer (headless capture draws none) and a click ring. Page overlay only; the game
// receives the real mouse events from Playwright.
export async function installCursor(page) {
  await page.evaluate(() => {
    if (document.getElementById('demo-cursor')) return;
    const d = document.createElement('div');
    d.id = 'demo-cursor';
    d.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(-80px,-80px)';
    d.innerHTML = '<svg width="20" height="28" viewBox="0 0 20 28"><path d="M1.5 1.5 L1.5 22 L6.8 16.8 L10.6 25.6 L14 24.1 L10.3 15.4 L17.8 15.4 Z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    const ring = document.createElement('div');
    ring.style.cssText = 'position:fixed;left:-18px;top:-18px;width:36px;height:36px;border-radius:50%;border:3px solid #8cff9e;opacity:0;z-index:2147483646;pointer-events:none';
    document.body.append(ring, d);
    addEventListener('mousemove', (e) => { d.style.transform = `translate(${e.clientX}px,${e.clientY}px)`; }, true);
    addEventListener('mousedown', (e) => {
      const at = `translate(${e.clientX}px,${e.clientY}px)`;
      ring.animate([{ transform: `${at} scale(0.4)`, opacity: 1 }, { transform: `${at} scale(1.5)`, opacity: 0 }], { duration: 500, fill: 'forwards' });
    }, true);
  });
}

// eased pointer movement in real time (about 60 moves a second)
export async function glide(page, from, to, ms = 800) {
  const n = Math.max(2, Math.round(ms / 16));
  for (let i = 0; i <= n; i++) {
    const p = i / n, e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    await page.mouse.move(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e);
    await page.waitForTimeout(16);
  }
}

// centre of the status bar's mode button, in page coordinates
export const buttonPoint = (page) => page.evaluate(() => {
  const r = SceneManager._scene._fq.status._btnRect, c = Graphics._canvas.getBoundingClientRect(), k = c.width / Graphics.width;
  return r && { x: c.left + (r.x + r.w / 2) * k, y: c.top + (r.y + r.h / 2) * k };
});

export async function saveLog(page, file, marks) {
  const log = await page.evaluate(() => ({ origin: performance.timeOrigin, log: window.$fq ? window.$fq.log : [] })).catch(() => ({ origin: 0, log: [] }));
  const events = log.log.map((e) => ({ ...e, epoch: (log.origin + e.t) / 1000 }));
  writeFileSync(file, JSON.stringify({ marks, events }, null, 1));
}
