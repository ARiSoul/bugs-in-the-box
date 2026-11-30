// A Titan Lift played with real keys, twice in one match (first use, then a second use by the other ant team):
// every frame's length with the scene's state, pipelines made (sync/async), long tasks, a CPU profile.
// node liftperf.mjs [port=5174] [scenario=desk] [seed=4] [profile=1] [tag]
import { writeFileSync, mkdirSync } from 'node:fs';
import { PLACE } from './place.mjs';
import { open, sleep, summarize } from './cdp.mjs';
mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
const port = process.argv[2] ?? '5174';
const scenario = process.argv[3] ?? 'desk';
const seed = process.argv[4] ?? '4';
const profile = (process.argv[5] ?? '1') === '1';
const tag = process.argv[6] ?? `lift-${port}-${scenario}`;
// (the same placing the owner's capture scripts use: the active bug dropped on the flattest place, facing +x)
const place = PLACE;
const c = await open(`http://localhost:${port}/?scenario=${scenario}&play=1&seed=${seed}&teams=ant,ant&players=human,human&nointro=1`, { size: '1600,900' });
for (let k = 0; k < 120; k++) { await sleep(500); if (await c.run(`!!window.__debug && !document.getElementById('loading')`)) break; }
await sleep(12000);
const boot = JSON.parse(await c.run(`JSON.stringify({ n: __pf.gpu.filter(e => e.k !== 'module').length, sync: __pf.gpu.filter(e => e.k === 'sync').length, caches: __renderer._pipelines.caches.size })`));
console.log('== loaded:', JSON.stringify(boot));
// (what was compiled for the canvas itself, one sample, one target: where a compile outside the scene's pass lands)
console.log('   made at load for the canvas context (samples 1, rgba16float):', await c.run(`JSON.stringify(__pf.gpu.filter(e => e.k !== "module" && e.samples === 1 && e.targets === "rgba16float").map(e => [e.k, Math.round(e.t), e.label]))`));
// per frame: the match's state
await c.run(`(() => { window.__ls = []; const f = () => { const m = __debug.match(); __ls.push([+performance.now().toFixed(1), m.phase, m.specialTicks, m.stance ? 1 : 0, m.charging ? 1 : 0, m.projectiles.length]); requestAnimationFrame(f); }; requestAnimationFrame(f); })()`);
// (the dev check's warnings, with their time)
await c.run(`(window.__w = [], (() => { const w = console.warn; console.warn = (...a) => { __w.push([+performance.now().toFixed(0), a.map(String).join(' ')]); w.apply(console, a); }; })(), 1)`);
const all = { boot, lifts: [] };
for (let use = 1; use <= 2; use++) {
  console.log(`\n==== lift ${use} (${use === 1 ? 'first use in the match' : 'second use, the other team'})`);
  console.log('placed:', await c.run(place));
  await c.run(`(__debug.match().testAll(), 1)`);
  await sleep(1500);
  // a second of plain play first: the frame lengths the scene is compared with
  await c.run(`(__pf.frames.length = 0, __pf.long.length = 0, __pf.gpu.length = 0, __pf.res.length = 0, __w.length = 0, performance.clearMarks('lift:swap'), performance.clearMarks('lift:ready-late'), __ls.length = 0, __pf.keepFrames = true, 1)`);
  if (profile) await c.profStart(100);
  await sleep(1000);
  // (picking the special starts its scene at once)
  const t0 = await c.run(`(__debug.controls.selectWeapon(24), performance.now())`);
  // the scene: until it stands and aims
  for (let k = 0; k < 400; k++) { await sleep(50); if (await c.run(`(() => { const m = __debug.match(); return m.phase === 'aim' && m.stance; })()`)) break; }
  const tAim = await c.run(`performance.now()`);
  await sleep(2500);
  const tCharge = await c.run(`performance.now()`);
  await c.key('KeyQ', { up: false });
  await sleep(900);
  const tRelease = await c.run(`performance.now()`);
  await c.key('KeyQ', { down: false });
  await sleep(4000);
  const prof = profile ? await c.profStop() : null;
  const r = JSON.parse(await c.run(`JSON.stringify({ swaps: performance.getEntriesByName('lift:swap').map((e) => e.startTime), late: performance.getEntriesByName('lift:ready-late').map((e) => e.startTime), warns: __w, frames: __pf.frames, long: __pf.long, gpu: __pf.gpu, res: __pf.res, ls: __ls })`));
  await c.run(`(__pf.keepFrames = false, 1)`);
  const rel = (t) => +(t - t0).toFixed(0);
  const frames = r.frames.map((f) => [rel(f[0]), f[1]]);
  const before = frames.filter((f) => f[0] < 0).map((f) => f[1]).sort((a, b) => a - b);
  const pct = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
  console.log(`plain play before it: ${before.length} frames, median ${pct(before, 0.5)} ms, p95 ${pct(before, 0.95)} ms, max ${before[before.length - 1]} ms`);
  console.log(`marks (ms after the special is picked): aim ${rel(tAim)}, charge ${rel(tCharge)}, release ${rel(tRelease)}`);
  const state = (t) => { let s = null; for (const l of r.ls) { if (rel(l[0]) > t) break; s = l; } return s ? `${s[1]}${s[1] === 'special' ? ' ticks left ' + s[2] : ''}${s[3] ? ' stance' : ''}${s[4] ? ' charging' : ''}${s[5] ? ' flying' : ''}` : ''; };
  const windows = [['first 1.5 s', 0, 1500], ['rest of the scene', 1500, rel(tAim)], ['aim', rel(tAim), rel(tCharge)], ['charge', rel(tCharge), rel(tRelease)], ['release + flight (4 s)', rel(tRelease), rel(tRelease) + 4000]];
  for (const [name, a, b] of windows) {
    const fs = frames.filter((f) => f[0] >= a && f[0] < b);
    const d = fs.map((f) => f[1]).sort((x, y) => x - y);
    const hitches = fs.filter((f) => f[1] > 25);
    console.log(`-- ${name}: ${fs.length} frames, median ${pct(d, 0.5)}, p95 ${pct(d, 0.95)}, max ${d[d.length - 1]} ms; over 25 ms: ${hitches.length}, over 33 ms: ${fs.filter((f) => f[1] > 33.5).length}, over 50 ms: ${fs.filter((f) => f[1] > 50).length}`);
    for (const h of hitches) console.log(`     frame ending at ${h[0]} ms: ${h[1]} ms   [${state(h[0])}]`);
  }
  const gpu = r.gpu.filter((e) => e.k !== 'module').map((e) => ({ ...e, t: rel(e.t) })).filter((e) => e.t >= -50);
  console.log(`-- pipelines made from the pick on: ${gpu.length} (sync ${gpu.filter((e) => e.k === 'sync').length}, async ${gpu.filter((e) => e.k === 'async').length}); shader modules: ${r.gpu.filter((e) => e.k === 'module' && rel(e.t) >= -50).length}`);
  for (const e of gpu) console.log(`     ${e.k} at ${e.t} ms ${e.k === 'sync' ? '' : 'ready +' + e.done + ' ms'} ${(e.label || '').replace('renderPipeline_', '')} samples ${e.samples} targets ${e.targets} v${e.v} f${e.f}   [${state(e.t)}]`);
  console.log('-- textures and large buffers made, texture uploads (from the pick on):');
  for (const e of r.res) if (rel(e[0]) >= -50) console.log(`     at ${rel(e[0])} ms ${e.slice(1).join(' ')}   [${state(rel(e[0]))}]`);
  console.log('-- the block top of the drawn part swapped in at (ms after the pick):', JSON.stringify(r.swaps.map(rel)), '; compiled too late for its lift at:', JSON.stringify(r.late.map(rel)));
  for (const w of r.warns) console.log(`   [warn] at ${rel(w[0])} ms: ${w[1]}`);
  console.log('-- long tasks:', JSON.stringify(r.long.map((l) => [rel(l[0]), l[1]]).filter((l) => l[0] > -50)));
  all.lifts.push({ use, t0, tAim: rel(tAim), tCharge: rel(tCharge), tRelease: rel(tRelease), frames, gpu, long: r.long.map((l) => [rel(l[0]), l[1]]), ls: r.ls.map((l) => [rel(l[0]), ...l.slice(1)]) });
  if (prof) {
    writeFileSync(new URL(`./out/out-${tag}-${use}.cpuprofile`, import.meta.url), JSON.stringify(prof));
    // (the profile began 1 s before the pick)
    const P0 = 1000;
    console.log('-- CPU, the first 1.5 s of the scene');
    console.log(summarize(prof, { from: P0 - 20, to: P0 + 1500, top: 25, topIncl: 60 }));
    console.log('-- CPU, the aim (2.5 s)');
    console.log(summarize(prof, { from: P0 + rel(tAim), to: P0 + rel(tCharge), top: 18, topIncl: 45 }));
    console.log('-- CPU, the release (1 s)');
    console.log(summarize(prof, { from: P0 + rel(tRelease) - 20, to: P0 + rel(tRelease) + 1000, top: 15, topIncl: 40 }));
    // every lift function's inclusive time over the whole run
    const whole = summarize(prof, { top: 0, topIncl: 4000 }).split('\n').filter((l) => /liftView|liftBlock|placeSight|drawnGround|projectiles\.ts/.test(l));
    console.log('-- lift code, inclusive over the whole run (1 s before the pick to 4 s after the release)');
    console.log(whole.slice(0, 40).join('\n'));
  }
  // the next turn: the other ant team's bug
  for (let k = 0; k < 200; k++) { await sleep(250); if (await c.run(`(() => { const m = __debug.match(); return m.phase === 'aim' && !m.stance && m.projectiles.length === 0; })()`)) break; }
  await sleep(3000);
}
writeFileSync(new URL(`./out/out-${tag}.json`, import.meta.url), JSON.stringify(all));
c.close();
process.exit(0);
