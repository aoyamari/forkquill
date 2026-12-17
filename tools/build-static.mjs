// Static build for Netlify (or any static host): the MV game + recorded real model streams + cached art.
// No keys and no server: the plugin finds no /api/health and plays in RECORDED mode. static.json also
// names the live endpoints of the optional serverless functions (netlify/functions, branch live-fn): with
// ?mode=live the game asks api/live-status and, if live generation is available, streams new branches
// from api/scene. Without the functions (or with the cap reached) it stays in RECORDED mode.
// Usage: node tools/build-static.mjs [outDir=dist]
import { readFileSync, writeFileSync, existsSync, mkdirSync, cpSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const GAME = join(ROOT, 'game'), CACHE = join(ROOT, 'cache');
const out = join(ROOT, process.argv[2] || 'dist');
const readJson = (f, d) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d);

rmSync(out, { recursive: true, force: true });
cpSync(GAME, out, { recursive: true, filter: (src) => !/img\/pictures\/(fq_|gen_)/.test(src) });
for (const d of ['forkquill/recordings', 'forkquill/stories']) mkdirSync(join(out, d), { recursive: true });

const stories = readdirSync(join(CACHE, 'stories')).filter((f) => f.endsWith('.json'));
let recordings = 0;
for (const f of stories) {
  const s = readJson(join(CACHE, 'stories', f));
  cpSync(join(CACHE, 'stories', f), join(out, 'forkquill/stories', f));
  for (const k of Object.keys(s.branches)) {
    const src = join(CACHE, 'recordings', `${k}.json`);
    if (existsSync(src)) { cpSync(src, join(out, 'forkquill/recordings', `${k}.json`)); recordings++; }
  }
}
const index = readJson(join(CACHE, 'assets.json'), {});
const pub = {};
let pictures = 0, bytes = 0;
const copied = new Set();
for (const [k, e] of Object.entries(index)) {
  // a portrait with no usable cut-out ships as name null: the game shows that line with no portrait
  if (!e.file) { if (e.kind === 'portrait') pub[k] = { name: null, kind: e.kind, tool: e.tool, mask: e.mask || 'none' }; continue; }
  const src = join(GAME, 'img/pictures', e.file);
  if (!existsSync(src)) continue;
  if (!copied.has(e.file)) { copied.add(e.file); cpSync(src, join(out, 'img/pictures', e.file)); pictures++; bytes += readFileSync(src).length; }
  pub[k] = { name: e.file, kind: e.kind, tool: e.tool, mask: e.mask || null };
}
writeFileSync(join(out, 'forkquill/assets.json'), JSON.stringify(pub));
writeFileSync(join(out, 'forkquill/static.json'), JSON.stringify({ builtAt: new Date().toISOString(), mode: 'recorded', live: { status: 'api/live-status', scene: 'api/scene' } }));
console.log(JSON.stringify({ out, stories: stories.length, recordings, pictures, pictureBytes: bytes }));
