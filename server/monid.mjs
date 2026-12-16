// Monid client: discover() -> inspect() -> run() (+ poll), with a content-hash cache and a spend cap.
// The API key is read from env/config by the caller and is never logged.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const BASE = 'https://api.monid.ai';
const TERMINAL = ['COMPLETED', 'FAILED', 'BLOCKED', 'STOPPED', 'TIMED_OUT'];

export const hashOf = (obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 16);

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
    const costUsd = pickCost(json) ?? estimateUsd;
    this.#record({ at: new Date().toISOString(), provider, endpoint, runId: json.runId, status: json.status, costUsd, costSource: pickCost(json) == null ? 'estimate' : 'response', ms: Date.now() - t0 });
    if (json.status !== 'COMPLETED') throw new Error(`Monid run ${json.status}: ${json.reason ?? ''}`);
    return json;
  }
}

// The exact cost field name is not documented in the public pages we read; try the likely ones.
function pickCost(json) {
  for (const k of ['cost', 'costUsd', 'actualCost', 'charged', 'amount', 'price']) {
    const v = json?.[k] ?? json?.billing?.[k] ?? json?.usage?.[k];
    const n = typeof v === 'object' && v ? Number(v.amount ?? v.usd ?? v.value) : Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/** Find the first image in a run output: URL, data URL, or base64 field. Returns {url} or {b64}. */
export function findImage(output) {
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
