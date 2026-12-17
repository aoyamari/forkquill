// Capture 2 (segment d): Best Use of Monid on the local server (port 4317, Monid on, cap = ledger + $0.02).
// The recorded opening plays to a line of CHARACTER (default Bram); the game asks its own server
// (POST /api/asset) for a NEW portrait of that character. The server sends ONE Monid run of minimax
// /v1/image_generation with the character's first portrait as subject_reference, cuts the magenta key out
// (strict matte check: a failed cut-out falls back to a passing portrait of the same character) and
// records the cost in the ledger. The side panel (demo/stage/panel.html) shows the request, a live timer,
// the ledger entry and both images; the game then slides the new cut-out in. Both pages are captured;
// demo/replay-panel.mjs can re-render the panel from the recorded values and timings.
// Usage: STEP_START_SPENT=<ledger $ before this step> node demo/capture-monid.mjs ["Bram with ..."]
import { readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { launch, marker, playScene, saveLog } from './lib/drive.mjs';
import { startCast } from './lib/screencast.mjs';
import { imageInput, IMAGE_TOOL } from '../server/monid.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const GAME = 'http://127.0.0.1:4317';
const out = new URL('./work/monid', import.meta.url).pathname;
const CHARACTER = process.env.CHARACTER || 'Bram', PROMPT = process.argv[2] || `${CHARACTER} with a relieved smile and determined eyes`;
const STEP_CAP = 0.02, start = Number(process.env.STEP_START_SPENT);
if (!(start > 0)) throw new Error('STEP_START_SPENT (ledger spentUsd before this step) is required');
const stats0 = await (await fetch(`${GAME}/api/stats`)).json();
if (!stats0.monidEnabled) throw new Error('Monid is off on the local server');
const spent0 = stats0.ledger.spentUsd;
if (spent0 + IMAGE_TOOL.estimateUsd > start + STEP_CAP + 1e-9) throw new Error(`step cap: $${(spent0 - start).toFixed(4)} spent of $${STEP_CAP}`);
const chars = JSON.parse(readFileSync(`${ROOT}cache/characters.json`, 'utf8'));
const ref = chars[CHARACTER];
// the exact Monid input the server builds (imageInput); the data URL is shown as the picture it holds
const input = imageInput('portrait', PROMPT, { referenceDataUrl: 'data:', character: CHARACTER, costume: ref.costume });
input.subject_reference = [{ type: 'character', image_file: `data:image/jpeg;base64,… (${ref.original}, ${Math.round(readFileSync(`${ROOT}cache/originals/${ref.original}`).length / 1024)} KB)` }];
const gameBody = { kind: 'portrait', character: CHARACTER, prompt: PROMPT };

rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const { marks, mark } = marker();
const browser = await launch();
const game = await browser.newPage({ viewport: { width: 816, height: 624 }, deviceScaleFactor: 1 });
const panel = await browser.newPage({ viewport: { width: 579, height: 980 }, deviceScaleFactor: 1 });
await panel.goto(`file://${ROOT}demo/stage/panel.html`);
await panel.evaluate((p) => window.panel.monid(p), { character: CHARACTER, tool: `${IMAGE_TOOL.provider} ${IMAGE_TOOL.endpoint}`, gameBody, input, refSrc: `file://${ROOT}cache/originals/${ref.original}`, capStep: STEP_CAP });
const castG = await startCast(game, `${out}/frames`), castP = await startCast(panel, `${out}/panel`);
mark('goto');
await game.goto(`${GAME}/?mode=recorded&canvas&t=${Date.now()}`);
await game.waitForFunction(() => window.$fq && window.$fq.log.length > 0, null, { timeout: 30000 });
const s = await playScene(game, { readMs: 1500, stopWhen: (x) => x.speaker === CHARACTER && x.portrait && x.pause && !x.streaming });
mark('speaker-page', { speaker: s.speaker, portrait: s.portrait });
await game.waitForTimeout(2000);
mark('request');
await panel.evaluate(() => window.panel.start());
const res = await game.evaluate(async (body) => {
  const t0 = performance.now();
  const r = await fetch('api/asset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { http: r.status, ms: Math.round(performance.now() - t0), body: await r.json() };
}, gameBody);
mark('response', { http: res.http, ms: res.ms, name: res.body.name, source: res.body.source });
const stats = await (await fetch(`${GAME}/api/stats`)).json();
const last = stats.ledger.runs[stats.ledger.runs.length - 1];
const entry = JSON.parse(readFileSync(`${ROOT}cache/assets.json`, 'utf8'))[`portrait|${CHARACTER}|${PROMPT}`] || {};
const att = (entry.attempts || [])[0] || {};
const ledger = { at: last.at, runId: last.runId, status: last.status, providerStatus: last.providerStatus, billedUnits: last.billedUnits, costUsd: last.costUsd, costSource: last.costSource, ms: last.ms };
await panel.evaluate((r) => window.panel.result(r), { http: res.http, ms: res.ms, ledger, pass: !!att.pass,
  originalSrc: `file://${ROOT}cache/originals/${att.original}`, cutSrc: `file://${ROOT}game/img/pictures/${att.file}` });
mark('result-shown');
await game.waitForTimeout(2200);
if (res.body.name) await game.evaluate((data) => { window.$fq.showPortrait({ kind: 'portrait', character: data.character, ready: true, wantShow: true, depth: window.$fq.depth, data }); }, { ...res.body, character: CHARACTER });
mark('new-portrait', { name: res.body.name });
await game.waitForTimeout(4500);
mark('end');
await castG.stop(); await castP.stop();
await saveLog(game, `${out}/events.json`, marks);
const summary = { prompt: PROMPT, http: res.http, latencyMs: res.ms, response: res.body, ledger, matte: att.matte || null, pass: !!att.pass, file: entry.file, aliasOf: entry.aliasOf || null,
  spentStep: +(stats.ledger.spentUsd - start).toFixed(4), ledgerTotal: stats.ledger.spentUsd, ledgerRuns: stats.ledger.runs.length };
writeFileSync(`${out}/summary.json`, JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary, null, 1));
await browser.close();
