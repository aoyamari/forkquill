// Validate an OpenUI Lang file against the VN library with the official parser. Usage: node tools/validate-oui.mjs file...
process.env.OPENUI_TELEMETRY_DISABLED = '1';
import { createParser } from '@openuidev/lang-core';
import { readFileSync } from 'node:fs';
import { library } from '../src/library.mjs';
const parser = createParser(library.toJSONSchema(), 'Scene');
for (const f of process.argv.slice(2)) {
  const text = readFileSync(f, 'utf8');
  const r = parser.parse(text);
  const lines = text.split('\n').filter((l) => l.trim());
  const prose = lines.filter((l) => !/^\s*\$?[A-Za-z_][A-Za-z0-9_]*\s*=/.test(l));
  const beats = r.root?.props?.beats ?? [];
  const menu = beats.find((b) => b?.typeName === 'ChoiceMenu');
  console.log(JSON.stringify({ file: f.split('/').pop(), root: r.root?.typeName ?? null, statements: r.meta.statementCount, errors: r.meta.errors.map((e) => `${e.code}:${e.component ?? ''}`), unresolved: r.meta.unresolved, orphaned: r.meta.orphaned, proseLines: prose.length, beats: beats.map((b) => b?.typeName ?? null), choices: menu ? menu.props.choices.filter(Boolean).length : 0, menuStartsAtChar: text.indexOf('ChoiceMenu('), chars: text.length }));
}
