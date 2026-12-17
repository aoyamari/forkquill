// Netlify Function: live scene generation for the static Forkquill site (POST /api/scene, same path as the
// local server). All logic is in src/live-fn.mjs; this file only wires Netlify Blobs and the request IP.
// Env (names only): THESYS_API_KEY (required), FORKQUILL_LIVE=off (kill switch), FORKQUILL_CHAIN,
// FORKQUILL_LIVE_DAILY_CAP, FORKQUILL_LIVE_IP_CAP, FORKQUILL_LIVE_COMPUTE_SEC (optional overrides).
import { getStore } from '@netlify/blobs';
import { createLive, blobsStore } from '../../src/live-fn.mjs';
import demo from '../../game/forkquill/demo.json' with { type: 'json' };

process.env.OPENUI_TELEMETRY_DISABLED = '1';
process.env.DO_NOT_TRACK = '1';
let live;
const get = () => (live ||= createLive({ story: demo, store: blobsStore(getStore({ name: 'forkquill-live', consistency: 'strong' })), salt: process.env.SITE_ID || '' }));

export default (req, context) => get().scene(req, { ip: context.ip });

// Per-IP burst limit at Netlify's edge, before the function runs (max window 180 s; 2 rules on Free).
export const config = { path: '/api/scene', method: 'POST', rateLimit: { windowLimit: 6, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
