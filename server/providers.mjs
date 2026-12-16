// OpenAI-compatible streaming providers (OpenUI/Thesys Gateway, DeepSeek) + key loading.
// Keys are read from env or ~/.config/btc-rpgmaker/*.env and are never logged.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const fileKeys = {};
const cfgDir = join(homedir(), '.config/btc-rpgmaker');
if (existsSync(cfgDir)) {
  for (const f of readdirSync(cfgDir).filter((f) => f.endsWith('.env'))) {
    for (const line of readFileSync(join(cfgDir, f), 'utf8').split('\n')) {
      const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*["']?([^"'\n]*)["']?\s*$/);
      if (m) fileKeys[m[1]] = m[2].trim();
    }
  }
}
export const key = (n) => process.env[n] || fileKeys[n] || '';

export const GATEWAY_DEFAULT_MODEL = 'google/gemini-4-hydrogen-free';

export function providerConfig(name, model) {
  if (name === 'openui') {
    return { name, url: 'https://api.thesys.dev/v1/chat/completions', key: key('THESYS_API_KEY'), model: model || key('OPENUI_MODEL') || GATEWAY_DEFAULT_MODEL };
  }
  if (name === 'deepseek') {
    const base = (key('DEEPSEEK_BASE_URL') || 'https://api.deepseek.com').replace(/\/+$/, '');
    return { name, url: `${base}/chat/completions`, key: key('DEEPSEEK_API_KEY'), model: model || key('DEEPSEEK_MODEL') || 'deepseek-chat' };
  }
  throw new Error(`unknown provider ${name}`);
}

/**
 * Stream a chat completion. Yields { t, text } per content delta (t = ms since request start).
 * Throws on HTTP errors and on in-stream error chunks (Gateway sends refusals inside the stream).
 */
export async function* streamChat(cfg, messages, { signal, timeoutMs = 60000 } = {}) {
  if (!cfg.key) throw Object.assign(new Error(`${cfg.name}: key missing`), { code: 'no_key' });
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), timeoutMs);
  signal?.addEventListener('abort', () => ctl.abort(signal.reason));
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      signal: ctl.signal,
      headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: cfg.model, stream: true, messages }),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      throw Object.assign(new Error(`${cfg.name} HTTP ${res.status}: ${safe(body)}`), { status: res.status });
    }
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        if (j.error) throw Object.assign(new Error(`${cfg.name} stream error: ${safe(j.error.message || j.error.type || '')}`), { code: j.error.type || j.error.code });
        const text = j.choices?.[0]?.delta?.content;
        if (text) yield { t: Date.now() - t0, text };
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

// Never echo anything that looks like a credential in error messages.
const safe = (s) => String(s).replace(/(sk|pk)-[A-Za-z0-9_-]{8,}/g, '[redacted]').replace(/Bearer\s+\S+/g, 'Bearer [redacted]');

/** Summarise chunk timing: TTFB, chunks/sec while streaming, chars/chunk, max gap. */
export function streamStats(timing, totalMs) {
  if (!timing.length) return { ttfbMs: null, totalMs, chunks: 0, chars: 0 };
  const sizes = timing.map(([, n]) => n).sort((a, b) => a - b);
  const first = timing[0][0], last = timing[timing.length - 1][0];
  const span = Math.max(1, last - first);
  let maxGap = 0;
  for (let i = 1; i < timing.length; i++) maxGap = Math.max(maxGap, timing[i][0] - timing[i - 1][0]);
  const chars = sizes.reduce((a, b) => a + b, 0);
  return {
    ttfbMs: first,
    streamMs: last - first,
    totalMs,
    chunks: timing.length,
    chars,
    chunksPerSec: Number(((timing.length - 1) / (span / 1000)).toFixed(1)),
    charsPerSec: Number((chars / (span / 1000)).toFixed(0)),
    charsPerChunkAvg: Number((chars / timing.length).toFixed(1)),
    charsPerChunkMedian: sizes[Math.floor(sizes.length / 2)],
    maxGapMs: maxGap,
  };
}
