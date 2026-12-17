// Forkquill dev/live server: serves the MV web build, streams OpenUI Lang scenes from a real model
// (with fallback chain), records every real stream with its timing, and generates art with Monid.
// Keys come from env or ~/.config/btc-rpgmaker/*.env and are never printed.
process.env.OPENUI_TELEMETRY_DISABLED = '1';
process.env.DO_NOT_TRACK = '1';
import { createServer } from 'node:http';
import { readFileSync, existsSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { systemPrompt, userMessage, exampleIndex } from '../src/prompt.mjs';
import { branchKey, storyKey, assetKey } from '../src/keys.mjs';
import { providerConfig, streamChat, key } from './providers.mjs';
import { Monid, hashOf, findImage, imageInput, IMAGE_TOOL, PORTRAIT_KEY } from './monid.mjs';
import { processBackground } from './imaging.mjs';
import { measureAttempt, chooseFallback, processPortraitFramedNavy } from './portraits.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const GAME = join(ROOT, 'game');
const CACHE = join(ROOT, 'cache');
const REC = join(CACHE, 'recordings');
const PORT = Number(process.env.PORT || 4317);
if (PORT === 4199 || PORT === 20128) throw new Error('port reserved');
for (const d of [REC, join(CACHE, 'stories'), join(CACHE, 'originals'), join(GAME, 'img/pictures')]) mkdirSync(d, { recursive: true });

// Default chain chosen from real measurements (notes/BUILD.md): fastest TTFB + highest chunk rate first.
const DEFAULT_CHAIN = ['openui:google/gemini-3.1-flash-lite-free', 'openui:google/gemini-3.6-flash-free', 'deepseek', 'openui:google/gemini-4-hydrogen-free'];
const chain = (process.env.FORKQUILL_CHAIN ? process.env.FORKQUILL_CHAIN.split(',') : DEFAULT_CHAIN)
  .map((s) => { const [p, ...m] = s.trim().split(':'); return providerConfig(p, m.join(':') || undefined); })
  .filter((c) => c.key);
const TTFB_LIMIT_MS = Number(process.env.FORKQUILL_TTFB_LIMIT_MS || 25000);

const monid = new Monid({ apiKey: process.env.FORKQUILL_MONID === 'off' ? null : key('MONID_API_KEY'), ledgerPath: join(CACHE, 'monid-ledger.json'), capUsd: Number(process.env.MONID_CAP_USD || 0.40), log: (m) => console.log('[monid]', m) });
const stats = { monidRunCalls: 0, monidCacheHits: 0, placeholders: 0, scenes: [], fallbacks: [] };
const readJson = (f, d) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d);
const writeJson = (f, v) => writeFileSync(f, JSON.stringify(v, null, 2));

// ---------------------------------------------------------------------------
// Scenes
// ---------------------------------------------------------------------------
function sceneHeaders(res, extra) {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
}

// Deterministic test fixtures (fixtures/*.oui). Labelled SIMULATED in the UI: not a model.
async function streamFixture(body, res) {
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const name = body.fixture || (body.pick ? slug(body.pick.label) : 'start');
  const file = [join(ROOT, `fixtures/${name}.oui`), join(ROOT, 'fixtures/fallback.oui')].find(existsSync);
  const text = readFileSync(file, 'utf8');
  const cps = Number(body.fixtureCharsPerSec || 160);
  sceneHeaders(res, { 'X-Source': `fixture:${name}` });
  for (let i = 0; i < text.length; i += 4) {
    if (res.destroyed) return;
    res.write(text.slice(i, i + 4));
    await new Promise((r) => setTimeout(r, 4000 / cps));
  }
  res.end();
}

async function streamLive(body, res, only) {
  const bk = branchKey(body), sk = storyKey(body);
  const user = userMessage(body);
  const messages = [{ role: 'system', content: systemPrompt(sk) }, { role: 'user', content: user }];
  const candidates = only ? [providerConfig(only.split(':')[0], only.split(':').slice(1).join(':') || undefined)] : chain;
  const failures = [];
  let clientGone = false;
  res.on('close', () => { clientGone = true; });
  for (const cfg of candidates) {
    const t0 = Date.now(), timing = [];
    let text = '', started = false;
    const ac = new AbortController();
    const ttfbTimer = setTimeout(() => { if (!started) ac.abort(new Error(`no first token after ${TTFB_LIMIT_MS} ms`)); }, TTFB_LIMIT_MS);
    const onClose = () => ac.abort(new Error('client closed'));
    res.on('close', onClose);
    try {
      for await (const d of streamChat(cfg, messages, { signal: ac.signal, timeoutMs: 90000 })) {
        if (!started) {
          started = true;
          sceneHeaders(res, { 'X-Source': `live:${cfg.name}:${cfg.model}`, 'X-Branch-Key': bk, 'X-Fallback': failures.map((f) => f.model).join(',') });
        }
        timing.push([d.t, d.text.length]);
        text += d.text;
        res.write(d.text);
      }
      clearTimeout(ttfbTimer);
      res.off('close', onClose);
      if (!started) throw new Error('empty response');
      res.end();
      const rec = {
        branchKey: bk, storyKey: sk, premise: body.premise || '', cast: body.cast || [], path: body.path || [],
        provider: cfg.name, model: cfg.model, exampleIndex: exampleIndex(sk), user, text, timing,
        ttfbMs: timing[0][0], totalMs: Date.now() - t0, fallbackFrom: failures, recordedAt: new Date().toISOString(),
      };
      // The first take of a branch is canonical (its children hang off its choice labels): never overwrite it.
      if (body.noRecord || existsSync(join(REC, `${bk}.json`))) { stats.scenes.push({ bk, provider: cfg.name, model: cfg.model, ttfbMs: rec.ttfbMs, totalMs: rec.totalMs, kept: 'existing' }); return; }
      writeJson(join(REC, `${bk}.json`), rec);
      const sp = join(CACHE, 'stories', `${sk}.json`);
      const story = readJson(sp, { storyKey: sk, premise: rec.premise, cast: rec.cast, branches: {} });
      story.branches[bk] = { path: rec.path, model: cfg.model, recordedAt: rec.recordedAt };
      writeJson(sp, story);
      stats.scenes.push({ bk, provider: cfg.name, model: cfg.model, ttfbMs: rec.ttfbMs, totalMs: rec.totalMs, fallbacks: failures.length });
      return;
    } catch (e) {
      clearTimeout(ttfbTimer);
      res.off('close', onClose);
      if (started) { // mid-stream failure: tell the renderer, never switch models halfway through a scene
        if (!res.destroyed) res.end(`\nfq_error = Narration("The model stopped mid-scene.")\n`);
        return;
      }
      if (clientGone) return;
      failures.push({ provider: cfg.name, model: cfg.model, error: String(e.message).slice(0, 160) });
      stats.fallbacks.push(failures.at(-1));
      console.log('[scene] fallback:', cfg.name, cfg.model, '-', String(e.message).slice(0, 120));
    }
  }
  json(res, 502, { error: 'all providers failed', failures });
}

// ---------------------------------------------------------------------------
// Assets (Monid): cached by key, deduped in flight, retried once on provider error.
// ---------------------------------------------------------------------------
const assetsPath = join(CACHE, 'assets.json');
const charsPath = join(CACHE, 'characters.json');
const inflight = new Map();
const charInflight = new Map(); // character name -> first portrait job in flight
const TOOL = `${IMAGE_TOOL.provider} ${IMAGE_TOOL.endpoint}`;
const pub = (e) => ({ name: e.file, kind: e.kind, tool: e.tool, subjectReference: e.subjectReference || null, mask: e.mask || null, framedFile: e.framedFile || null });

async function asset(body) {
  const kind = body.kind === 'background' ? 'background' : 'portrait';
  const prompt = String(body.prompt || '').slice(0, 400);
  const character = kind === 'portrait' ? String(body.character || '').slice(0, 60) : '';
  const k = assetKey(kind, character, prompt);
  const hit = readJson(assetsPath, {})[k];
  if (hit && existsSync(join(GAME, 'img/pictures', hit.file))) { stats.monidCacheHits++; return { ...pub(hit), source: 'cache' }; }
  if (inflight.has(k)) { stats.monidCacheHits++; return { ...(await inflight.get(k)), source: 'cache' }; }
  if (!monid.enabled) { stats.placeholders++; return { name: kind === 'portrait' ? 'placeholder_portrait' : 'placeholder_bg', kind, source: 'placeholder', reason: 'MONID_API_KEY not set' }; }
  const job = (async () => {
    // Character consistency: the first portrait of a name becomes the subject_reference for later ones.
    // If that first portrait is still being generated, wait for it instead of racing it.
    if (kind === 'portrait' && character && charInflight.has(character)) await charInflight.get(character).catch(() => {});
    const chars = readJson(charsPath, {});
    const first = kind === 'portrait' && character ? chars[character] : null;
    const ref = first && existsSync(join(CACHE, 'originals', first.original))
      ? `data:image/jpeg;base64,${readFileSync(join(CACHE, 'originals', first.original)).toString('base64')}` : undefined;
    // Locked costume palette for this character (cache/characters.json "costume"), if any.
    const input = imageInput(kind, prompt, { referenceDataUrl: ref, character, costume: chars[character]?.costume });
    const h = hashOf({ provider: IMAGE_TOOL.provider, endpoint: IMAGE_TOOL.endpoint, input: { ...input, subject_reference: ref ? first.hash : undefined } });
    const out = await monid.runWithRetry(IMAGE_TOOL.provider, IMAGE_TOOL.endpoint, input, { estimateUsd: IMAGE_TOOL.estimateUsd });
    stats.monidRunCalls++;
    const img = findImage(out.output ?? out);
    if (!img) throw new Error('Monid output had no image');
    const raw = img.b64 ? Buffer.from(img.b64, 'base64') : Buffer.from(await (await fetch(img.url)).arrayBuffer());
    writeFileSync(join(CACHE, 'originals', `${h}.jpg`), raw);
    let processed, file, framedFile = null, matte = null, decision = null, aliasOf = null, cutKey = null, pass = false;
    if (kind === 'portrait') {
      // Magenta-key cut-out if it passes the matte checks; else the shared fallback chain (navy framed
      // bust, or a passing portrait of the same character, never a light box). No retry here: a retry
      // would double the ~25 s wait during live play.
      const m = measureAttempt(raw);
      processed = m.processed; matte = m.matte; cutKey = m.key; pass = m.pass; file = `fq_${h}.png`;
      writeFileSync(join(GAME, 'img/pictures', file), m.processed.bytes); // the cut-out, kept for comparison
      if (!m.pass) {
        const idxNow = readJson(assetsPath, {});
        const sibling = Object.keys(idxNow).find((key) => { const e = idxNow[key]; return e.kind === 'portrait' && e.character === character && e.mask === 'chroma' && !e.aliasOf && (e.attempts || []).some((a) => a.pass && a.file === e.file); });
        const fb = chooseFallback([{ matte }], sibling || null);
        decision = fb.reason;
        if (fb.mode === 'framed') {
          processed = processPortraitFramedNavy(raw);
          file = `fq_${h}_navy.png`; framedFile = `fq_${h}_navy_framed.png`;
          writeFileSync(join(GAME, 'img/pictures', framedFile), processed.framedBytes);
        } else if (fb.mode === 'alias') {
          aliasOf = sibling; file = idxNow[sibling].file; processed = { mask: 'chroma', bytes: null };
        }
      }
    } else {
      processed = processBackground(raw); file = `fq_${h}.${processed.ext}`;
    }
    if (processed.bytes) writeFileSync(join(GAME, 'img/pictures', file), processed.bytes);
    const attempts = kind === 'portrait' ? [{ key: PORTRAIT_KEY, detected: cutKey, n: 1, file: `fq_${h}.png`, original: `${h}.jpg`, runId: out.runId, costUsd: out.cost?.value ?? null, matte, pass, at: new Date().toISOString() }] : undefined;
    const entry = { kind, character, prompt, file, framedFile, aliasOf, decision, tool: TOOL, model: input.model, subjectReference: ref ? first.hash : null, runId: out.runId, costUsd: out.cost?.value ?? null, mask: processed.mask ?? null, attempts, keyedRatio: processed.keyedRatio ?? null, at: new Date().toISOString() };
    const idx = readJson(assetsPath, {});
    idx[k] = entry;
    writeJson(assetsPath, idx);
    const latest = readJson(charsPath, {}); // re-read: other portrait jobs may have finished meanwhile
    if (kind === 'portrait' && character && !latest[character]) { latest[character] = { hash: h, original: `${h}.jpg`, prompt }; writeJson(charsPath, latest); }
    return { ...pub(entry), source: 'monid' };
  })();
  inflight.set(k, job);
  const firstOfCharacter = kind === 'portrait' && character && !readJson(charsPath, {})[character] && !charInflight.has(character);
  if (firstOfCharacter) charInflight.set(character, job);
  try { return await job; } finally { inflight.delete(k); if (firstOfCharacter && charInflight.get(character) === job) charInflight.delete(character); }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.css': 'text/css', '.ttf': 'font/ttf' };
const readBody = (req) => new Promise((ok) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch { ok({}); } }); });
function json(res, code, v) { if (res.headersSent) { res.end(); return; } res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(v)); }
const safeJoin = (base, rel) => { const f = join(base, normalize(rel).replace(/^(\.\.[/\\])+/, '')); return f.startsWith(base) ? f : null; };

function serveFile(res, f) {
  if (!f || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(readFileSync(f));
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/health') return json(res, 200, { mode: 'live', chain: chain.map((c) => `${c.name}:${c.model}`), monid: monid.enabled, tool: TOOL });
    if (req.method === 'POST' && url.pathname === '/api/scene') {
      const body = await readBody(req);
      const p = url.searchParams.get('provider');
      if (p === 'fixture') return await streamFixture(body, res);
      return await streamLive(body, res, p && p !== 'live' ? p : null);
    }
    if (req.method === 'POST' && url.pathname === '/api/asset') return json(res, 200, await asset(await readBody(req)));
    if (req.method === 'POST' && url.pathname === '/api/pregen') {
      const body = await readBody(req);
      const out = [];
      for (const c of (body.cast || []).slice(0, 6)) if (c.name && c.look) out.push(await asset({ kind: 'portrait', character: c.name, prompt: c.look }).catch((e) => ({ error: e.message })));
      return json(res, 200, out);
    }
    if (url.pathname === '/api/stats') return json(res, 200, { ...stats, monidEnabled: monid.enabled, ledger: monid.ledger() });
    // Same paths as the static build: recordings, asset index, story manifests.
    if (url.pathname.startsWith('/forkquill/recordings/')) return serveFile(res, safeJoin(REC, url.pathname.slice('/forkquill/recordings/'.length)));
    if (url.pathname.startsWith('/forkquill/stories/')) {
      const f = safeJoin(join(CACHE, 'stories'), url.pathname.slice('/forkquill/stories/'.length));
      return f && existsSync(f) ? serveFile(res, f) : json(res, 200, { branches: {} }); // a story nobody played yet
    }
    if (url.pathname === '/forkquill/static.json') return json(res, 200, { mode: 'live' });
    if (url.pathname === '/forkquill/assets.json') return json(res, 200, Object.fromEntries(Object.entries(readJson(assetsPath, {})).map(([k, e]) => [k, pub(e)])));
    let p = decodeURIComponent(url.pathname);
    if (p === '/' || p === '') p = '/index.html';
    serveFile(res, safeJoin(GAME, p));
  } catch (e) {
    console.error('[server]', url.pathname, e.message);
    json(res, 500, { error: e.message });
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Forkquill on http://127.0.0.1:${PORT}  chain=${chain.map((c) => c.model).join(' > ') || 'none'}  monid=${monid.enabled ? 'on' : 'off'}  cap=$${monid.capUsd}`);
});
