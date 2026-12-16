// Regenerate ONLY the portraits used by the recorded demo story, on a chroma-key background, with the
// character's existing first portrait as subject_reference (faces stay consistent). One Monid run per
// portrait (plus at most one automatic retry on a provider error). Spend cap for this run:
// ledger total at start + MONID_CAP_USD (default 0.06). Old entries are kept under `replaced`.
// Usage: node tools/regen-demo-portraits.mjs [--dry]
process.env.OPENUI_TELEMETRY_DISABLED = '1';
process.env.DO_NOT_TRACK = '1';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createParser } from '@openuidev/lang-core';
import { library, ROOT as ROOT_COMPONENT } from '../src/library.mjs';
import { assetKey, storyKey } from '../src/keys.mjs';
import { key } from '../server/providers.mjs';
import { Monid, hashOf, findImage, imageInput, IMAGE_TOOL, chromaKeyFor } from '../server/monid.mjs';
import { processPortrait, matteStats, mattePasses } from '../server/imaging.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const CACHE = join(ROOT, 'cache');
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const dry = process.argv.includes('--dry');

export function demoPortraits() {
  const story = readJson(join(ROOT, 'game/forkquill/demo.json'));
  const manifest = readJson(join(CACHE, 'stories', `${storyKey(story)}.json`));
  const parser = createParser(library.toJSONSchema(), ROOT_COMPONENT);
  const used = new Map();
  for (const k of Object.keys(manifest.branches)) {
    const rec = readJson(join(CACHE, 'recordings', `${k}.json`));
    for (const b of parser.parse(rec.text).root?.props?.beats || []) {
      if (b.typeName !== 'Speaker' || !b.props.portrait) continue;
      const castLook = (story.cast.find((c) => c.name === b.props.name) || {}).look || '';
      used.set(assetKey('portrait', b.props.name, b.props.portrait), { character: b.props.name, prompt: b.props.portrait, castLook });
    }
  }
  return used;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const used = demoPortraits();
  const ledgerPath = join(CACHE, 'monid-ledger.json');
  const baseline = existsSync(ledgerPath) ? readJson(ledgerPath).spentUsd : 0;
  const stepCap = Number(process.env.MONID_CAP_USD || 0.06);
  const monid = new Monid({ apiKey: key('MONID_API_KEY'), ledgerPath, capUsd: Number((baseline + stepCap).toFixed(6)), log: (m) => console.log('[monid]', m) });
  const chars = readJson(join(CACHE, 'characters.json'));
  const rows = [];
  for (const [k, { character, prompt, castLook }] of used) {
    const keyColor = chromaKeyFor(`${prompt} ${castLook}`);
    const first = chars[character];
    const ref = first ? `data:image/jpeg;base64,${readFileSync(join(CACHE, 'originals', first.original)).toString('base64')}` : undefined;
    const input = imageInput('portrait', prompt, { referenceDataUrl: ref });
    if (keyColor !== chromaKeyFor(prompt)) input.prompt = input.prompt.replace(/chroma green \(#00FF00\)[^,]*, flat, no shadows, no green on the character/, 'chroma magenta (#FF00FF) background, flat, no shadows, no magenta on the character');
    if (dry) { rows.push({ character, keyColor, ref: first?.hash, prompt: prompt.slice(0, 50) }); continue; }
    const h = hashOf({ provider: IMAGE_TOOL.provider, endpoint: IMAGE_TOOL.endpoint, input: { ...input, subject_reference: ref ? first.hash : undefined } });
    const out = await monid.runWithRetry(IMAGE_TOOL.provider, IMAGE_TOOL.endpoint, input, { estimateUsd: IMAGE_TOOL.estimateUsd });
    const img = findImage(out.output ?? out);
    if (!img) throw new Error('Monid output had no image');
    const raw = img.b64 ? Buffer.from(img.b64, 'base64') : Buffer.from(await (await fetch(img.url)).arrayBuffer());
    writeFileSync(join(CACHE, 'originals', `${h}.jpg`), raw);
    const processed = processPortrait(raw);
    const file = `fq_${h}.png`;
    writeFileSync(join(ROOT, 'game/img/pictures', file), processed.bytes);
    const stats = processed.mask === 'chroma' ? matteStats(processed.rgba, processed.key) : null;
    const idx = readJson(join(CACHE, 'assets.json'));
    const old = idx[k];
    idx[k] = {
      kind: 'portrait', character, prompt, file, tool: `${IMAGE_TOOL.provider} ${IMAGE_TOOL.endpoint}`, model: input.model,
      subjectReference: ref ? first.hash : null, runId: out.runId, costUsd: out.cost?.value ?? null, mask: processed.mask,
      chroma: processed.key ?? null, keyedRatio: processed.keyedRatio, matte: stats, mattePass: stats ? mattePasses(stats) : false,
      bytes: processed.bytes.length, at: new Date().toISOString(), replaced: old ? { file: old.file, mask: old.mask, runId: old.runId } : null,
    };
    writeFileSync(join(CACHE, 'assets.json'), JSON.stringify(idx, null, 2));
    rows.push({ character, file, mask: processed.mask, key: processed.key, cost: out.cost?.value, ...stats, pass: stats ? mattePasses(stats) : false });
    console.log(JSON.stringify(rows.at(-1)));
  }
  console.table(rows);
  const l = readJson(ledgerPath);
  console.log(`step spend: $${(l.spentUsd - baseline).toFixed(4)} (cap $${stepCap})`);
}
