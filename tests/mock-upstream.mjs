// SIMULATED OpenAI-compatible streaming upstream for the live-function tests and the local harness.
// POST /<mode>/v1/chat/completions, mode: ok | 429 | prose | slow | err | midfail. Never a model.
import { createServer } from 'node:http';

export const MOCK_SCENE = [
  'root = Scene("The Thrown Letter", [n1, s1, s2, menu], "the ferry deck at night, black ice, a swinging lantern")',
  'n1 = Narration("SIMULATED upstream: this scene is test text, not model output.")',
  's1 = Speaker("Isolde", "Throw it, then. The lake keeps secrets better than you do.", "young ferrywoman with a stern look")',
  's2 = Speaker("Bram", "If I let it go, nobody will ever know what she wrote.", "young man clutching a sealed letter")',
  'menu = ChoiceMenu("What do you do?", [c1, c2])',
  'c1 = Choice("Take the letter from him", @ToAssistant("Take the letter from him", {flag: "Bold"}))',
  'c2 = Choice("Let him decide", @ToAssistant("Let him decide", {flag: "Patient"}))',
].join('\n') + '\n';
const PROSE = 'Sure! Here is a story about a ferry.\nOnce upon a time...\n';

export function startMockUpstream(port = 4321, { ttfbMs = 300, chunk = 6, gapMs = 25 } = {}) {
  const requests = [];
  const sse = (res, obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const mode = req.url.split('/')[1];
    requests.push({ mode, auth: Boolean(req.headers.authorization), body: JSON.parse(raw || '{}') });
    if (mode === '429') { res.writeHead(429, { 'Content-Type': 'application/json' }).end('{"error":{"message":"rate limit exceeded"}}'); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (mode === 'slow') { const t = setTimeout(() => res.end(), 20000); res.on('close', () => clearTimeout(t)); return; }
    await new Promise((r) => setTimeout(r, ttfbMs));
    if (mode === 'err') { sse(res, { error: { message: 'upstream refused', type: 'rate_limit_exceeded' } }); res.end(); return; }
    const text = mode === 'prose' ? PROSE : MOCK_SCENE;
    for (let i = 0; i < text.length; i += chunk) {
      if (res.destroyed) return;
      if (mode === 'midfail' && i > text.length / 2) { res.destroy(); return; }
      sse(res, { choices: [{ delta: { content: text.slice(i, i + chunk) } }] });
      await new Promise((r) => setTimeout(r, gapMs));
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    server, requests, url: (mode) => `http://127.0.0.1:${port}/${mode}/v1/chat/completions`,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  })));
}
