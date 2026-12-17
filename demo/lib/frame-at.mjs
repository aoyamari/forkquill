// Print the frame file nearest to a mark (+ offset seconds) of a capture: node demo/lib/frame-at.mjs <dir> <mark> [offset]
import { readFileSync } from 'node:fs';
const [dir, name, off = '0'] = process.argv.slice(2);
const frames = JSON.parse(readFileSync(`${dir}/frames/frames.json`, 'utf8'));
const { marks } = JSON.parse(readFileSync(`${dir}/events.json`, 'utf8'));
const m = marks.find((x) => x.name === name); if (!m) throw new Error('no mark ' + name);
const t = m.t + Number(off);
let best = frames[0]; for (const f of frames) if (Math.abs(f.ts - t) < Math.abs(best.ts - t)) best = f;
console.log(`${dir}/frames/${best.name}`);
