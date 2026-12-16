// Minimal static file server for checking dist/ locally (what Netlify would serve). No API routes.
// Usage: node tools/serve-static.mjs [dir=dist] [port=4319]
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
const dir = resolve(process.argv[2] || 'dist'), port = Number(process.argv[3] || 4319);
if ([4199, 20128].includes(port)) throw new Error('port reserved');
const T = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.css': 'text/css', '.ttf': 'font/ttf' };
createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = join(dir, p);
  if (!f.startsWith(dir) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'Content-Type': T[extname(f)] || 'application/octet-stream' }).end(readFileSync(f));
}).listen(port, '127.0.0.1', () => console.log(`static ${dir} on http://127.0.0.1:${port}`));
