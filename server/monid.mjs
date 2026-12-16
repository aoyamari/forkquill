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
// Portraits are generated on a chroma key so the cut-out works for light hair and white clothes too.
// Green by default; magenta when the character description itself mentions green.
export const chromaKeyFor = (description) => (/green/i.test(String(description)) ? 'magenta' : 'green');
export const portraitStyle = (key) => key === 'magenta'
  ? 'visual novel character portrait, upper body, centered, facing the viewer, soft painterly anime style, character on a solid pure chroma magenta (#FF00FF) background, flat, no shadows, no magenta on the character, no props, no text'
  : 'visual novel character portrait, upper body, centered, facing the viewer, soft painterly anime style, character on a solid pure chroma green (#00FF00) background, flat, no shadows, no green on the character, no props, no text';
export const PORTRAIT_STYLE = portraitStyle('green');
export const BACKGROUND_STYLE = 'visual novel background art, wide establishing shot, no people, no text, soft painterly style';
export function imageInput(kind, prompt, { referenceDataUrl } = {}) {
  const input = {
    model: 'image-01',
    prompt: `${String(prompt).slice(0, 1200)}. ${kind === 'portrait' ? portraitStyle(chromaKeyFor(prompt)) : BACKGROUND_STYLE}`,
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
