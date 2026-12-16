import { build } from 'esbuild';
process.env.OPENUI_TELEMETRY_DISABLED = '1';
const r = await build({
  entryPoints: [new URL('../src/browser-entry.mjs', import.meta.url).pathname],
  outfile: new URL('../game/js/libs/forkquill-core.js', import.meta.url).pathname,
  bundle: true, format: 'iife', platform: 'browser', target: 'es2019', minify: true, legalComments: 'eof', metafile: true,
});
const bytes = Object.values(r.metafile.outputs)[0].bytes;
console.log(`parser bundle -> game/js/libs/forkquill-core.js (${bytes} bytes)`);
