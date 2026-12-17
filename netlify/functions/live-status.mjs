// Netlify Function: GET /api/live-status -> { live, reason, remainingToday, remainingForYou, models, limits }.
// The game asks this before it offers live mode on the static site.
import { getStore } from '@netlify/blobs';
import { createLive, blobsStore } from '../../src/live-fn.mjs';
import demo from '../../game/forkquill/demo.json' with { type: 'json' };

process.env.OPENUI_TELEMETRY_DISABLED = '1';
process.env.DO_NOT_TRACK = '1';
let live;
const get = () => (live ||= createLive({ story: demo, store: blobsStore(getStore({ name: 'forkquill-live', consistency: 'strong' })), salt: process.env.SITE_ID || '' }));

export default (req, context) => get().status(req, { ip: context.ip });

export const config = { path: '/api/live-status', method: 'GET', rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
