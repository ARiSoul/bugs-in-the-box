// Steady state: 8 s of the idle menu, or of a match standing still: frame lengths, main-thread busy time, the heaviest functions.
// node steady.mjs [port=5174] [menu|match] [scenario=desk] [teams=ant,spider,cockroach,bee]
import { open, sleep, summarize } from './cdp.mjs';
const port = process.argv[2] ?? '5174';
const mode = process.argv[3] ?? 'menu';
const scenario = process.argv[4] ?? 'desk';
const teams = process.argv[5] ?? 'ant,spider,cockroach,bee';
const url = mode === 'menu' ? `http://localhost:${port}/?scenario=${scenario}` : `http://localhost:${port}/?scenario=${scenario}&play=1&seed=4&teams=${teams}&players=${teams.split(',').map(() => 'human').join(',')}&nointro=1`;
const c = await open(url);
for (let k = 0; k < 120; k++) { await sleep(500); if (await c.run(`!!window.__debug && !document.getElementById('loading')`)) break; }
const loaded = await c.run(`performance.now()`);
await sleep(mode === 'menu' ? 14000 : 12000);
const boot = JSON.parse(await c.run(`JSON.stringify({ gaps: __pf.frames.filter(f => f[1] > 50), long: __pf.long, sync: __pf.gpu.filter(e => e.k === 'sync').length, async: __pf.gpu.filter(e => e.k === 'async').length, modules: __pf.gpu.filter(e => e.k === 'module').length })`));
console.log(`== ${mode} ${scenario} (port ${port}): 'loading' gone at ${loaded.toFixed(0)} ms; pipelines sync ${boot.sync}, async ${boot.async}; shader modules ${boot.modules}`);
console.log(`   load: frames over 50 ms: ${boot.gaps.length}, their sum ${boot.gaps.reduce((a, b) => a + b[1], 0).toFixed(0)} ms, longest ${Math.max(0, ...boot.gaps.map((g) => g[1]))} ms; long tasks: ${boot.long.length}, sum ${boot.long.reduce((a, b) => a + b[1], 0).toFixed(0)} ms, longest ${Math.max(0, ...boot.long.map((g) => g[1]))} ms`);
console.log('   load: frames over 200 ms [at, long]:', JSON.stringify(boot.gaps.filter((g) => g[1] > 200)));
await c.run(`(__pf.frames.length = 0, __pf.gpu.length = 0, __pf.keepFrames = true, 1)`);
const info0 = JSON.parse(await c.run(`JSON.stringify({ calls: __renderer.info.render.drawCalls, tris: __renderer.info.render.triangles, frame: __renderer.info.frame, heap: performance.memory?.usedJSHeapSize })`));
await c.profStart(200);
await sleep(8000);
const prof = await c.profStop();
const r = JSON.parse(await c.run(`JSON.stringify({ frames: __pf.frames.map(f => f[1]), gpu: __pf.gpu.filter(e => e.k !== 'module').length, calls: __renderer.info.render.drawCalls, tris: __renderer.info.render.triangles, frame: __renderer.info.frame, heap: performance.memory?.usedJSHeapSize, objects: (() => { let n = 0, v = 0; __debug.stage.scene.traverse(o => { n++; }); __debug.stage.scene.traverseVisible(o => { v++; }); return [n, v]; })() })`));
const d = r.frames.slice().sort((a, b) => a - b);
const pct = (p) => d[Math.min(d.length - 1, Math.floor(d.length * p))];
console.log(`   8 s: ${d.length} frames, median ${pct(0.5)} ms, p95 ${pct(0.95)}, p99 ${pct(0.99)}, max ${d[d.length - 1]} ms; pipelines made meanwhile: ${r.gpu}; draw calls (last render call) ${r.calls}, triangles ${r.tris}; scene objects ${r.objects[0]} (${r.objects[1]} visible)`);
console.log(summarize(prof, { top: 30, topIncl: 50 }));
c.close();
process.exit(0);
