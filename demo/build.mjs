// Builds demo/forkquill-demo.mp4 (1920x1080, 30 fps, ~80 s) from the three headless captures in
// demo/work/{site,monid,export}, the side panels and cards (demo/stage/*.html, rendered headless), the
// local AI voice-over (demo/work/tts, Kokoro) and demo/script.json. Writes demo/subtitles.srt and burns
// the same subtitles into the bottom strip, below the game, so they never cover the message window.
// Every cut is real footage; skipped time is labelled on screen ("cut: N s skipped").
// Usage: node demo/build.mjs
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch } from './lib/drive.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const W = `${ROOT}demo/work`, B = `${W}/build`;
const FPS = 30, GAME = { x: 20, y: 16, w: 1281, h: 980 }, PANEL = { x: 1321, y: 16, w: 579, h: 980 };
rmSync(B, { recursive: true, force: true }); mkdirSync(B, { recursive: true });
const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
const capture = (name) => {
  const d = `${W}/${name}`, frames = JSON.parse(readFileSync(`${d}/frames/frames.json`, 'utf8'));
  const { marks } = JSON.parse(readFileSync(`${d}/events.json`, 'utf8'));
  return { d, frames, mark: (n) => { const m = marks.find((x) => x.name === n); if (!m) throw new Error(`${name}: no mark ${n}`); return m.t; } };
};
const site = capture('site'), monid = capture('monid'), exp = capture('export');
const siteSum = JSON.parse(readFileSync(`${W}/site/summary.json`, 'utf8'));
const monidSum = JSON.parse(readFileSync(`${W}/monid/summary.json`, 'utf8'));
const replay = { frames: JSON.parse(readFileSync(`${W}/monid/panel-replay/frames/frames.json`, 'utf8')), offset: JSON.parse(readFileSync(`${W}/monid/panel-replay/meta.json`, 'utf8')).offset };

// frames (wall-clock timestamps) -> constant 30 fps clip of [a, a + dur)
function clip(frames, dir, a, dur, out) {
  const end = a + dur, lines = ['ffconcat version 1.0'];
  let i = frames.findLastIndex((f) => f.ts <= a); if (i < 0) i = 0;
  let last = null;
  for (let k = i; k < frames.length && frames[k].ts < end; k++) {
    const next = k + 1 < frames.length ? Math.min(frames[k + 1].ts, end) : end;
    const d = next - Math.max(frames[k].ts, a);
    if (d <= 0) continue;
    last = `${dir}/${frames[k].name}`;
    lines.push(`file '${last}'`, `duration ${d.toFixed(6)}`);
  }
  lines.push(`file '${last}'`);
  writeFileSync(`${out}.txt`, lines.join('\n'));
  ff(['-f', 'concat', '-safe', '0', '-i', `${out}.txt`, '-vf', `fps=${FPS},pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p`, '-t', dur.toFixed(3), '-c:v', 'libx264', '-crf', '10', '-preset', 'veryfast', out]);
  return out;
}
// still images with durations -> clip
function stills(list, out) {
  const lines = ['ffconcat version 1.0'];
  for (const [f, d] of list) lines.push(`file '${f}'`, `duration ${d.toFixed(6)}`);
  lines.push(`file '${list[list.length - 1][0]}'`);
  writeFileSync(`${out}.txt`, lines.join('\n'));
  const dur = list.reduce((s, x) => s + x[1], 0);
  ff(['-f', 'concat', '-safe', '0', '-i', `${out}.txt`, '-vf', `fps=${FPS},pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p`, '-t', dur.toFixed(3), '-c:v', 'libx264', '-crf', '10', '-preset', 'veryfast', out]);
  return out;
}
const join = (parts, out) => { writeFileSync(`${out}.txt`, parts.map((p) => `file '${p}'`).join('\n')); ff(['-f', 'concat', '-safe', '0', '-i', `${out}.txt`, '-c', 'copy', out]); return out; };

// ---------------- panels, cards, badges (headless Chromium) ----------------
const browser = await launch();
const pp = await browser.newPage({ viewport: { width: PANEL.w, height: PANEL.h }, deviceScaleFactor: 1 });
await pp.goto(`file://${ROOT}demo/stage/panel.html`);
async function panelStills(name, p, schedule) {
  const out = [];
  for (const [on, d] of schedule) {
    await pp.evaluate((x) => window.panel.caption(x), { ...p, on });
    const f = `${B}/${name}-${on}.png`; await pp.screenshot({ path: f }); out.push([f, d]);
  }
  return out;
}
const cp = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await cp.goto(`file://${ROOT}demo/stage/card.html`);
const bgFrame = `${site.d}/frames/${site.frames.findLast((f) => f.ts <= site.mark('booted') + 7.5).name}`;
await cp.evaluate((p) => window.card.title(p), { bg: `file://${bgFrame}`, line: '— OpenUI Lang streams into native RPG Maker windows.', small: 'BURN THE CHAT · Renderer track · art by Monid' });
await cp.screenshot({ path: `${B}/title.png` });
await cp.evaluate((p) => window.card.end(p), { bg: `file://${bgFrame}`, links: [['Live', 'https://forkquill.netlify.app'], ['GitHub', 'https://github.com/aoyamari/forkquill']], small: 'Live mode: up to 200 AI scenes/day, then the recorded demo' });
await cp.screenshot({ path: `${B}/end.png` });
async function badge(text, file) {
  await cp.evaluate((t) => window.card.badge(t), text);
  await (await cp.$('#b')).screenshot({ path: file, omitBackground: true });
  return file;
}

// OpenUI Lang of the recorded opening (first lines of the real recording)
const story = JSON.parse(readFileSync(`${ROOT}cache/stories/b26dd51ab06a6627.json`, 'utf8'));
const openKey = Object.entries(story.branches).find(([, v]) => !(v.path || []).length)[0];
const openText = JSON.parse(readFileSync(`${ROOT}cache/recordings/${openKey}.json`, 'utf8')).text;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const short = (l, n = 58) => (l.length > n ? l.slice(0, n - 1) + '…' : l);
const ouiLines = openText.split('\n').filter((l) => /^(root|n1|s1|menu|c1|c2) =/.test(l)).map((l) => short(l));
const ce = JSON.parse(readFileSync(`${ROOT}exports/b26dd51ab06a6627/data/CommonEvents.json`, 'utf8')).filter(Boolean);
const list = ce[0].list, count = (c) => list.filter((x) => x.code === c).length;
const NAMES = { 101: 'Show Text', 401: '  text', 102: 'Show Choices', 402: 'When', 404: 'End', 231: 'Show Picture', 232: 'Move Picture', 235: 'Erase Picture', 121: 'Switch', 117: 'Common Event' };
const pick = [6, 9, 10, 12, 13, 15, 16, list.findIndex((c) => c.code === 102), list.findIndex((c) => c.code === 402)];
const evLines = pick.map((i) => list[i]).map((c) => `<span class="c">// ${c.code} ${NAMES[c.code] || ''}</span>\n${esc(short(JSON.stringify({ code: c.code, parameters: c.parameters }), 120))}`);

// ---------------- timeline ----------------
// a 0-8 title · b 8-30 recorded demo · c 30-50 live · d 50-65 Monid · e 65-78 export · f 78-80 end
const segs = [];
segs.push({ name: 'a', card: `${B}/title.png`, dur: 8, fadeIn: true });
{ // b: the recorded opening on the real site, one continuous take
  const a = site.mark('booted') - 0.6, dur = 22;
  const g = clip(site.frames, `${site.d}/frames`, a, dur, `${B}/b-game.mp4`);
  const p = stills(await panelStills('b', { tag: 'Renderer · recorded demo · forkquill.netlify.app', title: 'OpenUI Lang → <span class="acc">native MV windows</span>',
    items: ['<b>Writing the scene…</b> window while the model thinks', 'Choice list opens <b>dimmed</b> as soon as the first Choice parses', '<b>Name tab</b> and <b>portrait slide-in</b> for every Speaker',
      'A real model stream replayed with its <b>original chunk timing</b>', 'Pick a recorded choice: the next scene streams'],
    code: ouiLines.map(esc).join('\n'), foot: 'The official @openuidev/lang-core streaming parser runs inside the RPG Maker MV runtime.' },
  [[0, 2.2], [1, 3.3], [2, 3.5], [3, 8.2], [4, 4.8]]), `${B}/b-panel.mp4`);
  segs.push({ name: 'b', game: g, panel: p, dur });
}
{ // c: locked choice -> ▶ Try LIVE -> OK -> one live scene (continuous); the recorded scene before it is cut
  const a = site.mark('on-locked') - 1.73, dur = 20;
  const skipped = a - (site.mark('booted') - 0.6 + 22);
  const g = clip(site.frames, `${site.d}/frames`, a, dur, `${B}/c-game.mp4`);
  const before = siteSum.before.remainingToday, after = siteSum.after.remainingToday;
  const p = stills(await panelStills('c', { tag: 'Live mode · free model · Netlify Function', title: 'Unrecorded branch → <span class="acc">generated live</span>',
    items: ['<b>Locked</b> choice: not in the recorded demo; the help line says OK generates it', '<b>▶ Try LIVE</b> in the status bar (or the L key): live mode, no page reload',
      `Status bar: <b>RECORDED branch · ${before}/200</b> live scenes left today`, 'OK on the locked choice → POST /api/scene → free Gemini model through the OpenUI Gateway, streamed',
      `Done: <b>LIVE · ${after}/200</b>. Caps: 200 scenes a day, 15 per visitor, then back to the recorded demo`],
    foot: `This take: TTFB ${siteSum.live.ttfbMs} ms, ${siteSum.live.chunks} chunks, ${siteSum.live.chars} chars. The key stays in the function; every streamed line must parse as OpenUI Lang.` },
  (() => { // highlights follow the take: help line, pointer glide, live on, OK, end of the live stream
    const ev = JSON.parse(readFileSync(`${site.d}/events.json`, 'utf8')).events;
    const t = [site.mark('glide'), site.mark('live-on'), site.mark('ok-locked'), ev.find((e) => e.type === 'stream-end' && e.depth === 2).epoch].map((x) => x - a);
    return [[0, t[0]], [1, t[1] - t[0]], [2, t[2] - t[1]], [3, t[3] - t[2]], [4, dur - t[3]]];
  })()), `${B}/c-panel.mp4`);
  segs.push({ name: 'c', game: g, panel: p, dur, badges: [[await badge(`cut: ${skipped.toFixed(1)} s of a recorded scene skipped`, `${B}/badge-c.png`), 0, 2.2]] });
}
{ // d: Monid on the local server; the wait for the image is cut
  const a1 = monid.mark('request') - 1.92, d1 = 7.5, a2 = monid.mark('response') - 1.5, d2 = 7.5;
  const g = join([clip(monid.frames, `${monid.d}/frames`, a1, d1, `${B}/d1-game.mp4`), clip(monid.frames, `${monid.d}/frames`, a2, d2, `${B}/d2-game.mp4`)], `${B}/d-game.mp4`);
  const rp = `${monid.d}/panel-replay/frames`;
  const p = join([clip(replay.frames, rp, a1 + replay.offset, d1, `${B}/d1-panel.mp4`), clip(replay.frames, rp, a2 + replay.offset, d2, `${B}/d2-panel.mp4`)], `${B}/d-panel.mp4`);
  const skipped = a2 - (a1 + d1);
  segs.push({ name: 'd', game: g, panel: p, dur: d1 + d2, badges: [[await badge(`cut: ${skipped.toFixed(1)} s of waiting for the image skipped`, `${B}/badge-d.png`), d1, d1 + 2.4]] });
}
{ // e: export, vanilla MV
  const a1 = exp.mark('title') + 0.63, d1 = 8, a2 = exp.mark('choices') - 2.0, d2 = 5;
  const g = join([clip(exp.frames, `${exp.d}/frames`, a1, d1, `${B}/e1-game.mp4`), clip(exp.frames, `${exp.d}/frames`, a2, d2, `${B}/e2-game.mp4`)], `${B}/e-game.mp4`);
  const p = stills(await panelStills('e', { tag: 'Export · RPG Maker MV', title: 'Same story → <span class="acc">stock MV events</span>',
    items: [`data/CommonEvents.json: <b>${list.length} commands</b>, ${count(101)} Show Text, ${count(102)} Show Choices, ${count(231)} Show Picture`, 'Vanilla MV runtime + <b>ForkquillLayout.js</b> (window sizes only), no Forkquill runtime'],
    code: evLines.join('\n'), foot: 'npm run export → a folder the RPG Maker MV editor opens (Game.rpgproject).' }, [[-1, 13]]), `${B}/e-panel.mp4`);
  segs.push({ name: 'e', game: g, panel: p, dur: d1 + d2, badges: [[await badge(`cut: ${(a2 - (a1 + d1)).toFixed(1)} s skipped`, `${B}/badge-e.png`), d1, d1 + 2.0]] });
}
segs.push({ name: 'f', card: `${B}/end.png`, dur: 2, fadeOut: true });
await browser.close();

// ---------------- compose each segment at 1920x1080 ----------------
const parts = [];
for (const s of segs) {
  const out = `${B}/seg-${s.name}.mp4`;
  if (s.card) {
    const fades = [s.fadeIn ? 'fade=in:0:15' : null, s.fadeOut ? `fade=out:${Math.round((s.dur - 0.5) * FPS)}:15` : null].filter(Boolean);
    ff(['-loop', '1', '-framerate', String(FPS), '-t', String(s.dur), '-i', s.card, '-vf', [...fades, 'format=yuv420p'].join(',') || 'format=yuv420p', '-r', String(FPS), '-c:v', 'libx264', '-crf', '12', '-preset', 'veryfast', out]);
  } else {
    const inputs = ['-i', s.game, '-i', s.panel];
    let f = `color=c=0x0b0f17:s=1920x1080:r=${FPS}:d=${s.dur}[bg];[0:v]scale=${GAME.w}:${GAME.h}:flags=lanczos,setsar=1[g];[1:v]format=yuv444p,crop=${PANEL.w}:${PANEL.h}:0:0,setsar=1[p];` +
      `[bg][g]overlay=${GAME.x}:${GAME.y}[x0];[x0][p]overlay=${PANEL.x}:${PANEL.y},drawbox=x=${GAME.x - 1}:y=${GAME.y - 1}:w=${GAME.w + 2}:h=${GAME.h + 2}:color=0x263149:t=1[x1]`;
    let last = 'x1';
    (s.badges || []).forEach(([png, t0, t1], i) => {
      inputs.push('-loop', '1', '-i', png);
      f += `;[${last}][${i + 2}:v]overlay=${GAME.x + 18}:${GAME.y + 62}:enable='between(t,${t0},${t1})'[b${i}]`; last = `b${i}`;
    });
    ff([...inputs, '-filter_complex', f, '-map', `[${last}]`, '-t', String(s.dur), '-r', String(FPS), '-c:v', 'libx264', '-crf', '12', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', out]);
  }
  parts.push(out);
}
const silent = join(parts, `${B}/silent.mp4`);
const total = segs.reduce((x, s) => x + s.dur, 0);

// ---------------- voice-over + subtitles ----------------
const script = JSON.parse(readFileSync(`${ROOT}demo/script.json`, 'utf8'));
const dur = Object.fromEntries(JSON.parse(readFileSync(`${W}/tts/durations.json`, 'utf8')).map((x) => [x.id, x.sec]));
let prev = 0;
const cues = script.map((c) => { const at = c.at ?? prev + 0.3; prev = at + dur[c.id]; return { ...c, start: at, end: prev }; });
const aIn = cues.flatMap((c) => ['-i', `${W}/tts/${c.id}.wav`]);
const aF = cues.map((c, i) => `[${i}:a]aresample=48000,adelay=${Math.round(c.start * 1000)}:all=1[a${i}]`).join(';') +
  `;${cues.map((_, i) => `[a${i}]`).join('')}amix=inputs=${cues.length}:normalize=0,apad,atrim=0:${total},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[out]`;
ff([...aIn, '-filter_complex', aF, '-map', '[out]', '-ac', '2', `${B}/voice.wav`]);

const ts = (t, sep) => { const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60; return `${String(h).padStart(sep === ',' ? 2 : 1, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(sep === ',' ? 3 : 2).padStart(sep === ',' ? 6 : 5, '0').replace('.', sep)}`; };
const subs = cues.map((c, i) => ({ text: c.sub, start: c.start, end: Math.min(c.end + 0.35, i + 1 < cues.length ? cues[i + 1].start - 0.05 : total) }));
writeFileSync(`${ROOT}demo/subtitles.srt`, subs.map((s, i) => `${i + 1}\n${ts(s.start, ',')} --> ${ts(s.end, ',')}\n${s.text}\n`).join('\n'));
writeFileSync(`${B}/subtitles.ass`, `[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\n` +
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n' +
  'Style: Sub,Noto Sans,30,&H00FFFFFF,&H00FFFFFF,&H00101010,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,40,40,22,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n' +
  subs.map((s) => `Dialogue: 0,${ts(s.start, '.')},${ts(s.end, '.')},Sub,,0,0,0,,${s.text}`).join('\n') + '\n');

const final = `${ROOT}demo/forkquill-demo.mp4`;
ff(['-i', silent, '-i', `${B}/voice.wav`, '-vf', `ass=${B}/subtitles.ass,format=yuv420p`, '-r', String(FPS), '-c:v', 'libx264', '-crf', '20', '-preset', 'slow', '-profile:v', 'high',
  '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-t', String(total), '-movflags', '+faststart', final]);
console.log(JSON.stringify({ final, totalSec: total, cues: cues.map((c) => [c.id, +c.start.toFixed(2), +c.end.toFixed(2)]) }));
