// Headless Chromium screen capture through the DevTools screencast: every composited frame of the page
// is saved as a JPEG with its wall-clock timestamp (seconds since the epoch), so clips can be cut by the
// game's own event times and turned into constant 30 fps video by ffmpeg.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function startCast(page, dir, { quality = 92 } = {}) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  let n = 0;
  cdp.on('Page.screencastFrame', (f) => {
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
    const name = `f${String(n++).padStart(6, '0')}.jpg`;
    writeFileSync(join(dir, name), Buffer.from(f.data, 'base64'));
    frames.push({ name, ts: f.metadata.timestamp });
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality, everyNthFrame: 1 });
  return {
    frames,
    async stop() { await cdp.send('Page.stopScreencast').catch(() => {}); writeFileSync(join(dir, 'frames.json'), JSON.stringify(frames)); return frames; },
  };
}
