// Two map changes in quick succession (the second while the first map's shaders still compile).
// node doublechange.mjs [port=5174] [first=Desk] [second=Car Dashboard] [gap ms=1500]
import { open, sleep } from './cdp.mjs';
const port = process.argv[2] ?? '5174';
const first = process.argv[3] ?? 'Desk';
const second = process.argv[4] ?? 'Car Dashboard';
const gap = Number(process.argv[5] ?? 1500);
const c = await open(`http://localhost:${port}/`);
for (let k = 0; k < 120; k++) { await sleep(500); if (await c.run(`!!window.__debug && !document.getElementById('loading') && __debug.stage.menu.open.value >= 1.39`)) break; }
await sleep(6000);
await c.run(`(__pf.frames.length = 0, __pf.long.length = 0, __pf.gpu.length = 0, 1)`);
const t0 = await c.run(`performance.now()`);
const click = (name) => c.run(`([...document.querySelectorAll('#setup .device')].find(d => d.textContent.includes('${name}'))?.click(), 1)`);
await click(first);
await sleep(gap);
await click(second);
let open2 = -1;
for (let k = 0; k < 160; k++) { await sleep(500); if (k > 4 && (await c.run(`__debug.stage.menu.open.value >= 1.39`))) { open2 = await c.run(`performance.now()`) - t0; break; } }
await sleep(4000);
const r = JSON.parse(await c.run(`JSON.stringify({ frames: __pf.frames.map(f => [+(f[0] - ${t0}).toFixed(0), f[1]]), long: __pf.long.map(f => [+(f[0] - ${t0}).toFixed(0), f[1]]), gpu: __pf.gpu.filter(e => e.k !== 'module').map(e => e.k), map: __debug.match && document.querySelector('#setup .device.on')?.textContent })`));
const by = {};
for (const k of r.gpu) by[k] = (by[k] ?? 0) + 1;
console.log(`== ${first} then ${second} after ${gap} ms (port ${port}): open about ${open2.toFixed(0)} ms after the first click; map shown: ${r.map}; pipelines ${JSON.stringify(by)}`);
console.log('   frames over 50 ms [at, long]:', JSON.stringify(r.frames.filter((f) => f[1] > 50)));
console.log('   long tasks over 50 ms:', JSON.stringify(r.long.filter((f) => f[1] > 50)));
c.close();
process.exit(0);
