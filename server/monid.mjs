// Monid client: discover() -> inspect() -> run() (+ poll), with a content-hash cache and a spend cap.
// The API key is read from env/config by the caller and is never logged.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const BASE = 'https://api.monid.ai';
const TERMINAL = ['COMPLETED', 'FAILED', 'BLOCKED', 'STOPPED', 'TIMED_OUT'];

// Input for minimax /v1/image_generation, matched to the real inspect schema (cache/monid/inspect-*.json):
// required {model, prompt<=1500}; aspect_ratio enum; response_format url|base64 (url expires in 24h,
// base64 does not, so we use base64); n 1..9 drives the per-result charge; additionalProperties: false.
// subject_reference [{type: "character", image_file: <data URL>}] keeps a character's face across scenes
// (same $0.0035 per result per inspect: "independent of mode or model").
export const IMAGE_TOOL = { provider: 'minimax', endpoint: '/v1/image_generation', estimateUsd: 0.0035 };
// Portraits are generated on a flat MAGENTA key for every character (image-01 kept putting green on
// clothes when the key was green). A character can carry a locked costume palette (cast "costume" in
// the story file, copied to cache/characters.json); the scene's portrait text then only adds the
// expression, so outfits and colours stay the same in every scene.
export const PORTRAIT_KEY = 'magenta';
const EXPRESSION = /\b(eyes?|gaze|stare|staring|glare|expression|look(ing)?|sharp|smil\w*|frown\w*|scowl\w*|grin\w*|tears?|nervous|anxious|worried|wary|determined|stern|angry|sad|tired|weary|calm|expectant|suspicious|afraid|scared|shock\w*|surprise\w*)\b/i;
/** Expression fragments of a scene portrait description, e.g. "nervous, wide eyes". */
export function expressionOf(description) {
  return String(description || '').split(/,|\band\b|\bwith\b/i)
    .map((s) => s.trim().replace(/^(a|an|his|her|their)\s+/i, ''))
    .filter((s) => s && EXPRESSION.test(s)).join(', ');
}
export function portraitPrompt(description, { character, costume, hasReference } = {}) {
  const who = costume
    ? [character, costume, expressionOf(description), 'no green, teal, sage, pink or purple anywhere on the character'].filter(Boolean).join(', ')
    : String(description || '').slice(0, 600);
  return `${who}, anime cel-shaded bust portrait, ${hasReference ? 'same art style as reference, ' : ''}on a flat solid pure magenta (#FF00FF) background, no shadows, no gradient, no magenta or pink on the character, no props, no text`;
}
export const BACKGROUND_STYLE = 'visual novel background art, wide establishing shot, no people, no text, soft painterly style';
export function imageInput(kind, prompt, { referenceDataUrl, character, costume } = {}) {
  const input = {
    model: 'image-01',
    prompt: kind === 'portrait'
      ? portraitPrompt(prompt, { character, costume, hasReference: Boolean(referenceDataUrl) })
      : `${String(prompt).slice(0, 1200)}. ${BACKGROUND_STYLE}`,
    aspect_ratio: kind === 'portrait' ? '3:4' : '4:3',
    response_format: 'base64',
    n: 1,
  };
  if (kind === 'portrait' && referenceDataUrl) input.subject_reference = [{ type: 'character', image_file: referenceDataUrl }];
  return input;
}

export const hashOf =(obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 16);

export class Monid {
  constructor({ apiKey, ledgerPath, capUsd = 3, fetchImpl = fetch, log = () => {} }) {
    this.apiKey = apiKey;
    this.ledgerPath = ledgerPath;
    this.capUsd = capUsd;
    this.fetch = fetchImpl;
    this.log = log;
    this.calls = 0; // real network run() calls in this process
  }

  get enabled() { return Boolean(this.apiKey); }

  async #req(method, path, body) {
    const res = await this.fetch(BASE + path, {
      method,
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 500) }; }
    if (!res.ok && res.status !== 202) {
      const err = new Error(`Monid ${path} HTTP ${res.status}: ${json.message ?? ''}`.trim());
      err.status = res.status; err.body = json; throw err;
    }
    return { status: res.status, json };
  }

  discover(query) { return this.#req('POST', '/v1/discover', { query }).then((r) => r.json); }
  inspect(provider, endpoint) { return this.#req('POST', '/v1/inspect', { provider, endpoint }).then((r) => r.json); }
  getRun(runId) { return this.#req('GET', `/v1/runs/${runId}`).then((r) => r.json); }
  balance() { return this.#req('GET', '/v1/wallet/balance').then((r) => r.json); }

  ledger() {
    if (!existsSync(this.ledgerPath)) return { spentUsd: 0, runs: [] };
    return JSON.parse(readFileSync(this.ledgerPath, 'utf8'));
  }

  #record(entry) {
    const l = this.ledger();
    l.runs.push(entry);
    l.spentUsd = Number((l.spentUsd + (entry.costUsd ?? 0)).toFixed(6));
    mkdirSync(dirname(this.ledgerPath), { recursive: true });
    writeFileSync(this.ledgerPath, JSON.stringify(l, null, 2));
  }

  /** run() and, if the upstream provider failed (HTTP >= 400 inside the run), retry once. Cap is re-checked. */
  async runWithRetry(provider, endpoint, input, opts = {}) {
    try {
      return await this.run(provider, endpoint, input, opts);
    } catch (e) {
      if (!e.providerStatus) throw e;
      this.log(`provider error ${e.providerStatus}, retrying once`);
      return await this.run(provider, endpoint, input, opts);
    }
  }

  /** run() with spend-cap guard and async polling. estimateUsd is required to enforce the cap. */
  async run(provider, endpoint, input, { estimateUsd, pollMs = 3000, timeoutMs = 180000 } = {}) {
    if (!this.enabled) throw new Error('MONID_API_KEY is not set');
    if (typeof estimateUsd !== 'number') throw new Error('estimateUsd required (spend cap)');
    const spent = this.ledger().spentUsd;
    if (spent + estimateUsd > this.capUsd) throw new Error(`Monid spend cap reached ($${spent} spent, cap $${this.capUsd})`);
    this.calls++;
    const t0 = Date.now();
    let { status, json } = await this.#req('POST', '/v1/run', { provider, endpoint, input });
    if (status === 202 || !TERMINAL.includes(json.status)) {
      const runId = json.runId;
      while (!TERMINAL.includes(json.status)) {
        if (Date.now() - t0 > timeoutMs) throw new Error(`Monid run ${runId} timed out locally`);
        await new Promise((r) => setTimeout(r, pollMs));
        json = (await this.#req('GET', `/v1/runs/${runId}`)).json;
      }
    }
    const real = pickCost(json);
    const providerStatus = json.providerResponse?.httpStatus ?? 200;
    this.#record({ at: new Date().toISOString(), provider, endpoint, runId: json.runId, status: json.status, providerStatus, billedUnits: json.billedUnits, costUsd: real ?? estimateUsd, costSource: real == null ? 'estimate' : 'response', ms: Date.now() - t0 });
    if (json.status !== 'COMPLETED') throw new Error(`Monid run ${json.status}: ${json.reason ?? ''}`);
    // A run can be COMPLETED at the Monid level while the upstream provider failed (documented check).
    if (providerStatus >= 400) {
      const msg = json.providerResponse?.error?.base_resp?.status_msg || json.providerResponse?.error?.message || '';
      const err = new Error(`Monid provider error HTTP ${providerStatus}: ${String(msg).slice(0, 160)}`);
      err.providerStatus = providerStatus; err.runId = json.runId; throw err;
    }
    return json;
  }
}

// Real run responses carry `cost: {value, currency}` (seen on run 01MA00MXS0BM1VSBSQSH92RAEV);
// `price` is the list price, not the charge. A cost of 0 is a real value (failed/blocked run).
function pickCost(json) {
  const v = json?.cost;
  const n = v && typeof v === 'object' ? Number(v.value) : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Find the first image in a run output: URL, data URL, or base64 field. Returns {url} or {b64}. */
export function findImage(output) {
  // Shape seen on real minimax runs: output.data.image_base64[] (base64 JPEG) or output.data.image_urls[].
  const d = output?.data;
  if (Array.isArray(d?.image_base64) && d.image_base64[0]) return { b64: d.image_base64[0] };
  if (Array.isArray(d?.image_urls) && d.image_urls[0]) return { url: d.image_urls[0] };
  const seen = new Set();
  const walk = (v) => {
    if (v == null || seen.has(v)) return null;
    if (typeof v === 'string') {
      if (/^data:image\//.test(v)) return { b64: v.split(',')[1] };
      if (/^https?:\/\//.test(v) && /(\.png|\.jpe?g|\.webp|image|img|oss|cdn|blob)/i.test(v)) return { url: v };
      if (v.length > 1000 && /^[A-Za-z0-9+/=\s]+$/.test(v.slice(0, 200))) return { b64: v };
      return null;
    }
    if (typeof v === 'object') {
      seen.add(v);
      for (const x of Array.isArray(v) ? v : Object.values(v)) { const r = walk(x); if (r) return r; }
    }
    return null;
  };
  return walk(output);
}
