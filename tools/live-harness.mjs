// Local harness for the live functions: serves a static build (dist/) the way Netlify would and routes
// POST /api/scene and GET /api/live-status to the same handler the Netlify Functions use
// (src/live-fn.mjs), with an in-memory counter store in place of Netlify Blobs. No Netlify CLI, no login,
// no token. Upstream: LIVE_UPSTREAM=mock (default: SIMULATED SSE server, tests/mock-upstream.mjs) or
// LIVE_UPSTREAM=real (the free Gemini models via THESYS_API_KEY from the env or ~/.config/btc-rpgmaker).
// Usage: node tools/live-harness.mjs [dir=dist] [port=4320]
// Env: MOCK_MODE=ok|429|prose|slow|err|midfail, LIVE_DAILY_CAP, LIVE_IP_CAP, LIVE_COMPUTE_SEC, FORKQUILL_LIVE=off
process.env.OPENUI_TELEMETRY_DISABLED = '1';
process.env.DO_NOT_TRACK = '1';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
import { createLive, memoryStore } from '../src/live-fn.mjs';
import { startMockUpstream } from '../tests/mock-upstream.mjs';

const dir = resolve(process.argv[2] || 'dist'), port = Number(process.argv[3] || 4320);
if ([4199, 20128].includes(port)) throw new Error('port reserved');
const demo = JSON.parse(readFileSync(new URL('../game/forkquill/demo.json', import.meta.url), 'utf8'));
let chain;
if ((process.env.LIVE_UPSTREAM || 'mock') === 'mock') {
  const mock = await startMockUpstream(Number(process.env.MOCK_PORT || 4321));
  chain = [{ name: 'openui', url: mock.url(process.env.MOCK_MODE || 'ok'), key: 'mock', model: 'SIMULATED-upstream' }];
}
const limits = {};
if (process.env.LIVE_DAILY_CAP) limits.dailyGenerations = Number(process.env.LIVE_DAILY_CAP);
if (process.env.LIVE_IP_CAP) limits.perIpDaily = Number(process.env.LIVE_IP_CAP);
if (process.env.LIVE_COMPUTE_SEC) limits.dailyComputeSec = Number(process.env.LIVE_COMPUTE_SEC);
const live = createLive({ story: demo, store: memoryStore(), chain, limits, salt: 'harness' });
const log = [];

const T = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.css': 'text/css', '.ttf': 'font/ttf' };
createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  if (url.pathname === '/api/scene' || url.pathname === '/api/live-status') {
    let body;
    if (req.method === 'POST') { const parts = []; for await (const c of req) parts.push(c); body = Buffer.concat(parts); }
    const request = new Request(url, { method: req.method, headers: req.headers, body });
    const t0 = Date.now();
    const r = url.pathname === '/api/scene' ? await live.scene(request, { ip: req.socket.remoteAddress }) : await live.status(request, { ip: req.socket.remoteAddress });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    let bytes = 0, firstAt = null;
    if (r.body) {
      const reader = r.body.getReader();
      res.on('close', () => reader.cancel().catch(() => {}));
      for (;;) { const { done, value } = await reader.read(); if (done) break; if (firstAt == null) firstAt = Date.now() - t0; bytes += value.length; res.write(value); }
    }
    res.end();
    log.push({ path: url.pathname, status: r.status, source: r.headers.get('X-Source'), reason: r.headers.get('X-Fallback-Recorded') ? 'fallback' : null, firstByteMs: firstAt, totalMs: Date.now() - t0, bytes });
    console.log('[live]', JSON.stringify(log.at(-1)));
    return;
  }
  let p = decodeURIComponent(url.pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = join(dir, p);
  if (!f.startsWith(dir) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'Content-Type': T[extname(f)] || 'application/octet-stream' }).end(readFileSync(f));
}).listen(port, '127.0.0.1', () => console.log(`live harness: ${dir} on http://127.0.0.1:${port} (upstream ${process.env.LIVE_UPSTREAM || 'mock'})`));
