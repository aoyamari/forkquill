// Live generation for the static site: a serverless function proxies the same provider chain as the
// local server's live mode (OpenUI Gateway, free Gemini models) and streams the OpenUI Lang text through.
// Pure handler factory, no platform imports: (Request, {ip}) -> Response, with an injectable counter store
// (Netlify Blobs in production, memory in tests), provider chain and clock. Guards, in order:
//   kill switch (FORKQUILL_LIVE=off, or {"live": false} under "config" in the store) -> key present -> request shape/size -> global daily cap (generations
//   and function seconds) -> per-IP daily cap (IP hashed with the day, never stored raw) -> provider chain
//   with a first-token deadline -> Rule Zero on the stream (every line must be an OpenUI Lang statement).
// Every refusal is JSON with fallback: "recorded" and the header X-Fallback-Recorded: 1, so the client goes
// back to the recorded demo. Premise and cast always come from the bundled demo story, never the client.
import { createHash } from 'node:crypto';
import { systemPrompt, userMessage } from './prompt.mjs';
import { storyKey, branchKey } from './keys.mjs';
import { streamChat, providerConfig } from '../server/providers.mjs';

export const DEFAULT_LIMITS = {
  dailyGenerations: 200,  // all visitors together, per UTC day
  dailyComputeSec: 900,   // function seconds per UTC day (each second is 1 GB-s of the free credits)
  perIpDaily: 30,         // per visitor IP per UTC day (Netlify's rateLimit config adds a per-minute cap)
  ttfbMs: 8000,           // no first token by then: next model in the chain
  totalMs: 30000,         // whole stream (Netlify ends streaming functions at 60 s)
  bodyBytes: 16384,
  maxDepth: 8,
};
// Free models only (the local chain also has DeepSeek, which is paid: not here).
export const DEFAULT_CHAIN = ['openui:google/gemini-3.1-flash-lite-free', 'openui:google/gemini-3.6-flash-free', 'openui:google/gemini-4-hydrogen-free'];

const STATEMENT = /^\s*[A-Za-z_][A-Za-z0-9_]*\s*=/;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);

export function memoryStore() {
  const m = new Map();
  return { get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), set: async (k, v) => { m.set(k, JSON.stringify(v)); }, keys: () => [...m.keys()] };
}
/** Netlify Blobs store (pass getStore({ name, consistency: 'strong' })). */
export function blobsStore(store) {
  return { get: (k) => store.get(k, { type: 'json' }), set: (k, v) => store.setJSON(k, v) };
}

function chainFrom(env) {
  return (env.FORKQUILL_CHAIN ? env.FORKQUILL_CHAIN.split(',') : DEFAULT_CHAIN).map((s) => {
    const [p, ...m] = s.trim().split(':');
    return providerConfig(p, m.join(':') || undefined);
  }).filter((c) => c.key && c.name === 'openui');
}

function refuse(status, reason, message, extra = {}) {
  return new Response(JSON.stringify({ error: message, reason, fallback: 'recorded', ...extra }), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Fallback-Recorded': '1' },
  });
}

/**
 * @param story   { premise, cast } the bundled demo story (the only story this endpoint writes)
 * @param store   { get(key), set(key, value) } counters
 * @param chain   provider configs ({ name, url, key, model }); default: DEFAULT_CHAIN with THESYS_API_KEY
 * @param env     environment (FORKQUILL_LIVE, FORKQUILL_LIVE_DAILY_CAP, ...); default process.env
 */
export function createLive({ story, store, chain, env = process.env, now = () => Date.now(), limits = {}, salt = '' }) {
  const L = { ...DEFAULT_LIMITS, ...limits };
  if (env.FORKQUILL_LIVE_DAILY_CAP) L.dailyGenerations = Number(env.FORKQUILL_LIVE_DAILY_CAP);
  if (env.FORKQUILL_LIVE_IP_CAP) L.perIpDaily = Number(env.FORKQUILL_LIVE_IP_CAP);
  if (env.FORKQUILL_LIVE_COMPUTE_SEC) L.dailyComputeSec = Number(env.FORKQUILL_LIVE_COMPUTE_SEC);
  const providers = () => chain || chainFrom(env);
  const sk = storyKey(story);
  const day = () => new Date(now()).toISOString().slice(0, 10);
  const ipKey = (d, ip) => `ip/${d}/${createHash('sha256').update(`${salt}|${d}|${ip || 'unknown'}`).digest('hex').slice(0, 20)}`;

  async function usage(ip) {
    const d = day();
    const g = (await store.get(`day/${d}`)) || { gens: 0, computeMs: 0 };
    const i = (await store.get(ipKey(d, ip))) || { gens: 0 };
    const cfg = (await store.get('config')) || {};
    return { d, g, i, cfg };
  }
  function blocked(u) {
    // env changes only apply after a new deploy; the "config" entry in the store ({"live": false}) works at once
    if (env.FORKQUILL_LIVE === 'off' || u.cfg.live === false) return ['live-off', 'live mode is switched off on this site.'];
    if (!providers().length) return ['no-key', 'no model key is set for live mode on this site.'];
    if (u.g.gens >= L.dailyGenerations) return ['daily-cap', `the daily limit of live scenes (${L.dailyGenerations}) is reached.`];
    if (u.g.computeMs >= L.dailyComputeSec * 1000) return ['compute-cap', 'the daily compute budget for live scenes is used up.'];
    if (u.i.gens >= L.perIpDaily) return ['ip-daily-cap', `your daily limit of live scenes (${L.perIpDaily}) is reached.`];
    return null;
  }

  async function status(req, { ip } = {}) {
    const u = await usage(ip);
    const b = blocked(u);
    return Response.json({
      live: !b, reason: b ? b[0] : null, message: b ? b[1] : null,
      models: providers().map((c) => c.model), storyKey: sk,
      remainingToday: Math.max(0, L.dailyGenerations - u.g.gens), remainingForYou: Math.max(0, L.perIpDaily - u.i.gens),
      limits: { dailyGenerations: L.dailyGenerations, dailyComputeSec: L.dailyComputeSec, perIpDaily: L.perIpDaily, ttfbMs: L.ttfbMs, totalMs: L.totalMs },
    }, { headers: { 'Cache-Control': 'no-store' } });
  }

  async function scene(req, { ip } = {}) {
    const t0 = now();
    if (req.method !== 'POST') return refuse(405, 'method', 'POST only.');
    const raw = await req.text();
    if (raw.length > L.bodyBytes) return refuse(413, 'too-large', 'Request too large.');
    let body;
    try { body = JSON.parse(raw); } catch { return refuse(400, 'bad-json', 'Bad JSON.'); }
    const path = Array.isArray(body.path) ? body.path.map((p) => clean(p, 80)) : [];
    if (path.length > L.maxDepth) return refuse(400, 'too-deep', `At most ${L.maxDepth} choices deep.`);
    const pick = body.pick && typeof body.pick === 'object'
      ? { label: clean(body.pick.label, 80), message: clean(body.pick.message || body.pick.label, 160), context: body.pick.context && typeof body.pick.context.flag === 'string' ? { flag: clean(body.pick.context.flag, 40) } : null }
      : null;
    const summaries = (Array.isArray(body.story) ? body.story : []).slice(-L.maxDepth).map((s) => ({
      title: clean(s && s.title, 80),
      speakers: (Array.isArray(s && s.speakers) ? s.speakers : []).slice(0, 4).map((p) => ({ name: clean(p && p.name, 40), portrait: clean(p && p.portrait, 160) })),
      facts: (Array.isArray(s && s.facts) ? s.facts : []).slice(0, 3).map((f) => clean(f, 160)),
      picked: clean(s && s.picked, 80),
    }));
    // The demo story only: premise and cast come from the bundle, whatever the client sent.
    const req2 = { premise: story.premise, cast: story.cast, path, story: summaries, pick };
    const bk = branchKey(req2);

    const u = await usage(ip);
    const b = blocked(u);
    if (b) return refuse(b[0] === 'no-key' || b[0] === 'live-off' ? 503 : 429, b[0], b[1]);
    // count the attempt up front (two visitors at once can both pass; the cap is approximate by a few)
    u.g.gens++; u.i.gens++;
    await store.set(`day/${u.d}`, u.g);
    await store.set(ipKey(u.d, ip), u.i);
    const addCompute = async () => {
      const g = (await store.get(`day/${u.d}`)) || { gens: 0, computeMs: 0 };
      g.computeMs = (g.computeMs || 0) + (now() - t0);
      await store.set(`day/${u.d}`, g);
    };

    const messages = [{ role: 'system', content: systemPrompt(sk) }, { role: 'user', content: userMessage(req2) }];
    const failures = [];
    for (const cfg of providers()) {
      const ac = new AbortController();
      const ttfb = setTimeout(() => ac.abort(new Error(`no first token after ${L.ttfbMs} ms`)), L.ttfbMs);
      const it = streamChat(cfg, messages, { signal: ac.signal, timeoutMs: L.totalMs })[Symbol.asyncIterator]();
      let first;
      try {
        first = await it.next();
        clearTimeout(ttfb);
        if (first.done) throw new Error('empty response');
      } catch (e) {
        clearTimeout(ttfb);
        failures.push({ model: cfg.model, status: e.status || null, code: e.code || null, error: String(e.message).slice(0, 120) });
        continue;
      }
      const enc = new TextEncoder();
      const STOP = '\nfq_error = Narration("The model answered outside OpenUI Lang; the live scene stops here.")\n';
      // Rule Zero on the way through: a line is passed on as soon as it reads "<id> =" (so the stream stays
      // live); a completed line that is not a statement, or 200 characters of non-statement, ends the scene
      // with a narration line instead. This endpoint is not a general-purpose text proxy.
      const rz = { line: '', passing: false, stopped: false };
      const guard = (text) => {
        let out = '';
        for (const ch of text) {
          if (rz.stopped) break;
          if (rz.passing) { out += ch; if (ch === '\n') rz.passing = false; continue; }
          rz.line += ch;
          if (ch === '\n') {
            if (!rz.line.trim() || STATEMENT.test(rz.line)) out += rz.line; else { rz.stopped = true; out += STOP; }
            rz.line = '';
          } else if (STATEMENT.test(rz.line)) { out += rz.line; rz.line = ''; rz.passing = true; }
          else if (rz.line.length > 200) { rz.stopped = true; out += STOP; }
        }
        return out;
      };
      const stream = new ReadableStream({
        async start(ctl) {
          const push = (t) => { const out = guard(t); if (out) ctl.enqueue(enc.encode(out)); };
          try {
            push(first.value.text);
            while (!rz.stopped) {
              const n = await it.next();
              if (n.done) break;
              push(n.value.text);
            }
            if (rz.stopped) ac.abort(new Error('rule zero'));
            else if (rz.line.trim()) ctl.enqueue(enc.encode(STOP)); // stream ended inside a non-statement
          } catch (e) {
            if (!rz.stopped) ctl.enqueue(enc.encode('\nfq_error = Narration("The model stopped mid-scene.")\n'));
          } finally {
            await addCompute().catch(() => {});
            ctl.close();
          }
        },
        cancel() { ac.abort(new Error('client closed')); },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
          'X-Source': `live:${cfg.name}:${cfg.model}`, 'X-Branch-Key': bk, 'X-Fallback': failures.map((f) => f.model).join(','),
          'X-Live-Remaining': String(Math.max(0, L.dailyGenerations - u.g.gens)),
        },
      });
    }
    await addCompute().catch(() => {});
    // HTTP 429, or a rate-limit error inside the stream (the Gateway sends some errors as SSE chunks)
    const limited = failures.length && failures.every((f) => f.status === 429 || /rate|quota|429/i.test(`${f.code} ${f.error}`));
    return refuse(limited ? 503 : 502, limited ? 'provider-rate-limited' : 'provider-error',
      limited ? 'the free models are rate-limited right now.' : 'no model answered.', { failures: failures.map((f) => ({ model: f.model, status: f.status })) });
  }

  return { scene, status, limits: L, storyKey: sk };
}

