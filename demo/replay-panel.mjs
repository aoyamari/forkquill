// Re-renders the Monid side panel of capture 2 from what was recorded (same request, same timings,
// same ledger entry and images), so a panel layout fix needs no new Monid run. Writes
// demo/work/monid/panel-replay/{frames,meta.json}: panel time = capture time + meta.offset.
import { readFileSync, writeFileSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { launch } from './lib/drive.mjs';
import { startCast } from './lib/screencast.mjs';
import { imageInput, IMAGE_TOOL } from '../server/monid.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const dir = new URL('./work/monid', import.meta.url).pathname, out = `${dir}/panel-replay`;
const S = JSON.parse(readFileSync(`${dir}/summary.json`, 'utf8'));
const { marks } = JSON.parse(readFileSync(`${dir}/events.json`, 'utf8'));
const m = (n) => marks.find((x) => x.name === n).t;
const character = S.prompt.split(' ')[0];
const ref = JSON.parse(readFileSync(`${ROOT}cache/characters.json`, 'utf8'))[character];
const input = imageInput('portrait', S.prompt, { referenceDataUrl: 'data:', character, costume: ref.costume });
input.subject_reference = [{ type: 'character', image_file: `data:image/jpeg;base64,… (${ref.original}, ${Math.round(readFileSync(`${ROOT}cache/originals/${ref.original}`).length / 1024)} KB)` }];
// the run's index entry (kept in work/monid/assets-entries.json once the demo index is restored)
const saved = `${dir}/assets-entries.json`;
const entry = JSON.parse(readFileSync(existsSync(saved) ? saved : `${ROOT}cache/assets.json`, 'utf8'))[`portrait|${character}|${S.prompt}`];
const att = entry.attempts[0];
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 579, height: 980 }, deviceScaleFactor: 1 });
await page.goto(`file://${ROOT}demo/stage/panel.html`);
const cast = await startCast(page, `${out}/frames`);
const C0 = m('goto'), R0 = Date.now() / 1000;
const until = async (t) => { const w = (R0 + (t - C0)) * 1000 - Date.now(); if (w > 0) await page.waitForTimeout(w); };
await page.evaluate((p) => window.panel.monid(p), { character, tool: `${IMAGE_TOOL.provider} ${IMAGE_TOOL.endpoint}`, gameBody: { kind: 'portrait', character, prompt: S.prompt }, input, refSrc: `file://${ROOT}cache/originals/${ref.original}`, capStep: 0.02 });
await until(m('request')); await page.evaluate(() => window.panel.start());
await until(m('response'));
await page.evaluate((r) => window.panel.result(r), { http: S.http, ms: S.latencyMs, ledger: S.ledger, pass: S.pass, originalSrc: `file://${ROOT}cache/originals/${att.original}`, cutSrc: `file://${ROOT}game/img/pictures/${att.file}` });
await until(m('end') + 0.5);
await cast.stop();
writeFileSync(`${out}/meta.json`, JSON.stringify({ offset: R0 - C0 }, null, 1));
await page.screenshot({ path: `${out}/final.png` });
await browser.close();
console.log('panel replay done', { offset: +(R0 - C0).toFixed(3) });
