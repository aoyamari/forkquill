// Measure real streaming per provider/model: TTFB, chunks/sec, chars/chunk + Rule Zero validity.
// Usage: node tools/measure-providers.mjs [runsPerModel] [provider:model ...]
// Results: notes/measurements/<date>.json (gitignored). No key values are printed.
process.env.OPENUI_TELEMETRY_DISABLED = '1';
process.env.DO_NOT_TRACK = '1';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createParser } from '@openuidev/lang-core';
import { library } from '../src/library.mjs';
import { systemPrompt, cloudSystemPrompt, userMessage } from '../src/prompt.mjs';
import { providerConfig, streamChat, streamStats, key } from '../server/providers.mjs';

const GATEWAY_FREE = [ // from https://www.openui.com/cloud/gateway/models (ids ending in -free), read 16 Dec 2026
  'google/gemini-4-hydrogen-free', 'google/gemini-4-neon-free', 'google/gemini-4-carbon-free',
  'google/gemini-3.6-flash-free', 'google/gemini-3.5-flash-free', 'google/gemini-3.1-flash-lite-free', 'google/gemini-3.1-pro-free',
];
const runs = Number(process.argv[2] || 1);
let targets = process.argv.slice(3).map((s) => { const [p, ...m] = s.split(':'); return { provider: p, model: m.join(':') }; });
if (!targets.length) {
  targets = GATEWAY_FREE.map((model) => ({ provider: 'openui', model }));
  targets.push({ provider: 'deepseek', model: '' });
}

const parser = createParser(library.toJSONSchema(), 'Scene');
export function validate(text) {
  const r = parser.parse(text);
  const lines = text.split('\n').filter((l) => l.trim());
  const prose = lines.filter((l) => !/^\s*\$?[A-Za-z_][A-Za-z0-9_]*\s*=/.test(l));
  const beats = r.root?.props?.beats ?? [];
  const menu = beats.find((b) => b?.typeName === 'ChoiceMenu');
  return {
    root: r.root?.typeName ?? null,
    errors: r.meta.errors.filter((e) => e.severity !== 'warning').map((e) => `${e.code}:${e.component ?? ''}`),
    proseLines: prose.length,
    choices: menu ? menu.props.choices.filter(Boolean).length : 0,
    valid: r.root?.typeName === 'Scene' && prose.length === 0 && r.meta.errors.filter((e) => e.severity !== 'warning').length === 0 && !!menu,
  };
}

const premise = 'A lighthouse keeper on a foggy island finds a stranger washed up on the rocks.';
const body = { premise, cast: [{ name: 'Wren', look: 'a weathered lighthouse keeper with grey braids and a heavy wool sweater' }] };
const results = [];
for (const t of targets) {
  const cloud = t.provider === 'openui-cloud';
  const cfg = providerConfig(cloud ? 'openui' : t.provider, t.model || undefined);
  if (cloud) cfg.name = 'openui-cloud';
  for (let i = 0; i < runs; i++) {
    const row = { provider: cfg.name, model: cfg.model, run: i + 1 };
    if (!cfg.key) { row.error = 'key missing'; results.push(row); console.log(JSON.stringify(row)); break; }
    const timing = []; let text = ''; const t0 = Date.now();
    try {
      const msgs = [{ role: 'system', content: cloud ? cloudSystemPrompt(premise) : systemPrompt(premise) }, { role: 'user', content: userMessage(body) }];
      for await (const d of streamChat(cfg, msgs, { timeoutMs: 90000 })) { timing.push([d.t, d.text.length]); text += d.text; }
      Object.assign(row, streamStats(timing, Date.now() - t0), validate(text));
      row.sample = text.slice(0, 160);
    } catch (e) {
      Object.assign(row, { error: e.message, code: e.code ?? e.status ?? null, partialChars: text.length });
    }
    results.push(row);
    const { sample, ...short } = row;
    console.log(JSON.stringify(short));
    await new Promise((r) => setTimeout(r, 1500));
  }
}
const dir = new URL('../notes/measurements/', import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const file = `${dir}${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), premise, deepseekConfigured: Boolean(key('DEEPSEEK_API_KEY')), results }, null, 2));
console.log('saved', file.replace(/^.*btc-rpgmaker\//, ''));
