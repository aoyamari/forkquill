// Forkquill browser bundle: official OpenUI Lang streaming parser + the Forkquill VN library,
// shared keys (to find recordings/assets without a server) and the RPG Maker MV exporter.
import { createStreamingParser, createParser, evaluateElementProps } from '@openuidev/lang-core';
import { library, ROOT } from './library.mjs';
import { branchKey, storyKey, assetKey } from './keys.mjs';
import { buildEventList, toCommonEvents, validateEventList } from './export-mv.mjs';

const schema = library.toJSONSchema();
const evalCtx = () => ({ ctx: { getState: () => undefined, resolveRef: () => undefined }, library, store: null });
const parser = createParser(schema, ROOT);
const evaluate = (el) => evaluateElementProps(el, evalCtx());

window.Forkquill = Object.assign(window.Forkquill || {}, {
  core: {
    version: '0.1.0',
    root: ROOT,
    components: Object.keys(library.components),
    createStreamingParser: () => createStreamingParser(schema, ROOT),
    parse: (text) => parser.parse(text),
    evaluate,
    branchKey, storyKey, assetKey,
    exportMV: (story, recordings, assets, switchNames) => buildEventList({ story, recordings, parse: (t) => parser.parse(t), evaluate, assets, switchNames }),
    toCommonEvents, validateEventList,
  },
});
