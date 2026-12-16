// Browser bundle: official OpenUI Lang streaming parser + the VN library schema.
import { createStreamingParser, evaluateElementProps } from '@openuidev/lang-core';
import { library, ROOT } from './library.mjs';

const schema = library.toJSONSchema();
const evalCtx = () => ({ ctx: { getState: () => undefined, resolveRef: () => undefined }, library, store: null });

window.OpenUIVN = {
  version: '0.0.1',
  root: ROOT,
  components: Object.keys(library.components),
  createStreamingParser: () => createStreamingParser(schema, ROOT),
  /** Turn a Choice element's action AST into a plain action plan ({steps:[...]}) or null. */
  evaluate: (el) => evaluateElementProps(el, evalCtx()),
};
