// Dev server: serves the MV web build and streams OpenUI Lang scenes + Monid assets.
// Keys come from env or ~/.config/btc-rpgmaker/*.env and are never printed.
process.env.OPENUI_TELEMETRY_DISABLED = '1';
process.env.DO_NOT_TRACK = '1';
import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { homedir } from 'node:os';
import { library } from '../src/library.mjs';
import { Monid, hashOf, findImage, imageInput, IMAGE_TOOL } from './monid.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const GAME = join(ROOT, 'game');
const CACHE = join(ROOT, 'cache');
const PORT = Number(process.env.PORT || 4317);
if (PORT === 4199 || PORT === 20128) throw new Error('port reserved');

// ---- keys (never logged) ----
const keys = {};
const cfgDir = join(homedir(), '.config/btc-rpgmaker');
if (existsSync(cfgDir)) {
  for (const f of readdirSync(cfgDir).filter((f) => f.endsWith('.env'))) {
    for (const line of readFileSync(join(cfgDir, f), 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
      if (m) keys[m[1]] = m[2];
    }
  }
}
const key = (n) => process.env[n] || keys[n] || '';
const MODEL = key('OPENUI_MODEL') || 'google/gemini-4-hydrogen-free';

const monid = new Monid({ apiKey: key('MONID_API_KEY'), ledgerPath: join(CACHE, 'monid-ledger.json'), capUsd: Number(process.env.MONID_CAP_USD || 3) });
const stats = { monidRunCalls: 0, monidCacheHits: 0, placeholders: 0, scenes: [] };

function providerFor(req, url) {
  const forced = url.searchParams.get('provider');
  if (forced) return forced;
  if (key('THESYS_API_KEY')) return 'openui';
  if (key('DEEPSEEK_API_KEY')) return 'deepseek';
  return 'replay';
}

// ---- system prompt (Rule Zero: the answer is an OpenUI Lang program, never prose) ----
const SYSTEM = library.prompt({
  preamble: 'You are the scene engine of a visual novel running inside RPG Maker. Every reply is ONE OpenUI Lang program that renders as native game windows. Never answer with plain prose.',
  additionalRules: [
    'Write root first, then statements in play order (top-down) so the scene streams in order.',
    'Put the ChoiceMenu early in the beats list only after at most 3 Narration/Speaker beats.',
    'Every Choice uses @ToAssistant("<what the player does>", {flag: "<OneWordFlag>"}).',
    'Keep every text short: Narration max 2 sentences, Speaker line max 2 sentences, Choice label max 40 characters.',
  ],
  examples: [readFileSync(join(ROOT, 'fixtures/start.oui'), 'utf8')],
});

function userMessage(body) {
  const lines = [`Premise: ${body.premise || 'A rainy night at an old lantern gate.'}`];
  for (const h of body.history || []) lines.push(`Earlier the player chose: ${h.label}`);
  if (body.pick) lines.push(`The player just chose: "${body.pick.message || body.pick.label}" ${body.pick.context ? JSON.stringify(body.pick.context) : ''}`, 'Write the next scene.');
  else lines.push('Write the opening scene.');
  return lines.join('\n');
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

async function streamReplay(body, res) {
  const name = body.pick ? slug(body.pick.label) : 'start';
  const file = [join(ROOT, `fixtures/${name}.oui`), join(ROOT, 'fixtures/fallback.oui')].find(existsSync);
  const text = readFileSync(file, 'utf8');
  const cps = Number(body.replayCharsPerSec || 160); // ~40 tokens/s at ~4 chars/token (simulated)
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Source': `replay:${name}`, 'Cache-Control': 'no-store' });
  for (let i = 0; i < text.length; i += 4) {
    if (res.destroyed) return;
    res.write(text.slice(i, i + 4));
    await new Promise((r) => setTimeout(r, 4000 / cps));
  }
  res.end();
}

// Replays a recorded real model answer with its recorded chunk timing (0 model calls).
async function streamRecorded(body, res) {
  const h = hashOf({ provider: 'openui', model: MODEL, msg: userMessage(body) });
  const f = join(CACHE, 'scenes', `${h}.oui`);
  if (!existsSync(f)) { res.writeHead(404).end(`no recording ${h}`); return; }
  const text = readFileSync(f, 'utf8');
  const meta = JSON.parse(readFileSync(join(CACHE, 'scenes', `${h}.json`), 'utf8'));
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Source': `recorded:${meta.model}:${h}`, 'Cache-Control': 'no-store' });
  let pos = 0, last = 0;
  for (const [ms, n] of meta.timing) {
    await new Promise((r) => setTimeout(r, ms - last)); last = ms;
    if (res.destroyed) return;
    res.write(text.slice(pos, pos + n)); pos += n;
  }
  res.end(text.slice(pos));
}

async function streamLLM(provider, body, res) {
  const cfg = provider === 'openui'
    ? { url: 'https://api.thesys.dev/v1/chat/completions', key: key('THESYS_API_KEY'), model: MODEL }
    : { url: 'https://api.deepseek.com/chat/completions', key: key('DEEPSEEK_API_KEY'), model: 'deepseek-chat' };
  if (!cfg.key) { res.writeHead(503).end(`${provider} key missing`); return; }
  const up = await fetch(cfg.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: cfg.model, stream: true, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: userMessage(body) }] }),
  });
  if (!up.ok) { res.writeHead(502).end(`${provider} HTTP ${up.status}`); return; }
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Source': `${provider}:${cfg.model}`, 'Cache-Control': 'no-store' });
  let buf = '', all = '';
  const t0 = Date.now(), timing = []; // [ms since request, chars] per chunk written
  const dec = new TextDecoder();
  for await (const chunk of up.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      try {
        const j = JSON.parse(data);
        if (j.error) { res.write(`\nerr = Narration("Model error: ${String(j.error.message || '').replace(/"/g, "'")}")\n`); continue; }
        const t = j.choices?.[0]?.delta?.content;
        if (t) { all += t; timing.push([Date.now() - t0, t.length]); res.write(t); }
      } catch { /* partial SSE line */ }
    }
  }
  // Record real model output so the demo can replay it without new calls.
  mkdirSync(join(CACHE, 'scenes'), { recursive: true });
  const h = hashOf({ provider, model: cfg.model, msg: userMessage(body) });
  writeFileSync(join(CACHE, 'scenes', `${h}.oui`), all);
  writeFileSync(join(CACHE, 'scenes', `${h}.json`), JSON.stringify({ provider, model: cfg.model, user: userMessage(body), ttfbMs: timing[0]?.[0] ?? null, totalMs: Date.now() - t0, chunks: timing.length, chars: all.length, timing }, null, 1));
  stats.lastLLM = { provider, model: cfg.model, hash: h, ttfbMs: timing[0]?.[0] ?? null, totalMs: Date.now() - t0, chunks: timing.length, chars: all.length };
  res.end();
}

// ---- assets via Monid ----
const manifestPath = join(CACHE, 'assets.json');
const manifest = () => (existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {});
const inflight = new Map(); // hash -> promise, so one prompt never triggers two paid runs

async function asset(body) {
  const kind = body.kind === 'background' ? 'background' : 'portrait';
  const prompt = String(body.prompt || '').slice(0, 400);
  const input = imageInput(kind, prompt);
  const h = hashOf({ provider: IMAGE_TOOL.provider, endpoint: IMAGE_TOOL.endpoint, input });
  const name = `gen_${h}`;
  const dir = 'img/pictures';
  const file = join(GAME, dir, `${name}.png`);
  const tool = `${IMAGE_TOOL.provider} ${IMAGE_TOOL.endpoint}`;
  if (existsSync(file) && manifest()[h]) { stats.monidCacheHits++; return { name, kind, source: 'cache', tool, hash: h }; }
  if (inflight.has(h)) { stats.monidCacheHits++; return { ...(await inflight.get(h)), source: 'cache' }; }
  if (!monid.enabled) {
    stats.placeholders++;
    return { name: kind === 'portrait' ? 'placeholder_portrait' : 'placeholder_gate', kind, source: 'placeholder', reason: 'MONID_API_KEY not set', tool: null, hash: h };
  }
  const job = (async () => {
    const out = await monid.run(IMAGE_TOOL.provider, IMAGE_TOOL.endpoint, input, { estimateUsd: IMAGE_TOOL.estimateUsd });
    stats.monidRunCalls++;
    const img = findImage(out.output ?? out);
    if (!img) throw new Error('Monid output had no image');
    const bytes = img.b64 ? Buffer.from(img.b64, 'base64') : Buffer.from(await (await fetch(img.url)).arrayBuffer());
    mkdirSync(join(GAME, dir), { recursive: true });
    writeFileSync(file, bytes);
    const m = manifest();
    m[h] = { kind, prompt, tool, model: input.model, aspect_ratio: input.aspect_ratio, runId: out.runId, file: `${dir}/${name}.png`, bytes: bytes.length, at: new Date().toISOString() };
    mkdirSync(CACHE, { recursive: true });
    writeFileSync(manifestPath, JSON.stringify(m, null, 2));
    return { name, kind, source: 'monid', tool, hash: h };
  })();
  inflight.set(h, job);
  try { return await job; } finally { inflight.delete(h); }
}

// ---- http ----
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css', '.ttf': 'font/ttf', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4' };
const readBody = (req) => new Promise((ok) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch { ok({}); } }); });

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'POST' && url.pathname === '/api/scene') {
      const body = await readBody(req);
      const provider = providerFor(req, url);
      stats.scenes.push({ provider, pick: body.pick?.label ?? null });
      if (provider === 'replay') return await streamReplay(body, res);
      if (provider === 'recorded') return await streamRecorded(body, res);
      return await streamLLM(provider, body, res);
    }
    if (req.method === 'POST' && url.pathname === '/api/asset') {
      const r = await asset(await readBody(req));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(r));
    }
    if (url.pathname === '/api/stats') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ...stats, monidEnabled: monid.enabled, ledger: monid.ledger() }));
    }
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    if (p === '/' || p === '') p = '/index.html';
    const f = join(GAME, p);
    if (!f.startsWith(GAME) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(readFileSync(f));
  } catch (e) {
    console.error('[server]', req.url, e.message);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: e.message }));
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`btc-rpgmaker on http://127.0.0.1:${PORT}  provider=${key('THESYS_API_KEY') ? 'openui' : key('DEEPSEEK_API_KEY') ? 'deepseek' : 'replay'}  monid=${monid.enabled ? 'on' : 'off (placeholder art)'}`);
});
