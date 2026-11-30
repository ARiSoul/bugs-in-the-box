// Map changes in the menu: frame gaps, long tasks, pipelines (sync/async), CPU profile per change.
// node mapchange.mjs [port=5174] [maps="Desk,Mini Fridge,Desk"] [profile=1] [tag]
import { writeFileSync, mkdirSync } from 'node:fs';
import { open, sleep, summarize } from './cdp.mjs';
mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
const port = process.argv[2] ?? '5174';
const maps = (process.argv[3] ?? 'Desk,Mini Fridge,Car Dashboard,Desk,Tower Case').split(',');
const profile = (process.argv[4] ?? '1') === '1';
const tag = process.argv[5] ?? `map-${port}`;
const c = await open(`http://localhost:${port}/`);
// wait for the menu to be up and smooth
for (let k = 0; k < 120; k++) { await sleep(500); if (await c.run(`!!window.__debug && !document.getElementById('loading') && __debug.stage.menu.open.value >= 1.39`)) break; }
await sleep(6000);
const stats = (g) => {
  const by = {};
  for (const e of g) by[e.k] = (by[e.k] ?? 0) + 1;
  return by;
};
const boot = JSON.parse(await c.run(`JSON.stringify({ frames: __pf.frames.filter(f => f[1] > 50), gpu: __pf.gpu, long: __pf.long, now: performance.now() })`));
console.log('== load: ready at', boot.now.toFixed(0), 'ms; pipelines', JSON.stringify(stats(boot.gpu)), '; frames over 50 ms:', boot.frames.length, 'longest', Math.max(0, ...boot.frames.map((f) => f[1])), '; long tasks total', boot.long.reduce((a, b) => a + b[1], 0).toFixed(0), 'ms, longest', Math.max(0, ...boot.long.map((l) => l[1])));
const all = { boot, changes: [] };
for (const name of maps) {
  await c.run(`(__pf.frames.length = 0, __pf.long.length = 0, __pf.gpu.length = 0, __pf.marks.length = 0, __debug.pipelines.sync = 0, __debug.pipelines.async = 0, 1)`);
  if (profile) await c.profStart(250);
  const t0 = await c.run(`performance.now()`);
  await c.run(`(__pf.mark('click'), [...document.querySelectorAll('#setup .device')].find(d => d.textContent.includes('${name}'))?.click(), 1)`);
  let opened = -1;
  let warm = -1;
  const w0 = Date.now();
  // (poll state from the page itself, so the times are the page's)
  await c.run(`(() => { const t0 = ${t0}; window.__st = { shut: -1, hold0: -1, warm: -1, open: -1 }; const s = window.__st; const iv = setInterval(() => { const m = __debug.stage.menu; const t = performance.now() - t0; if (s.shut < 0 && m.open.value === 0) s.shut = t; if (s.shut >= 0 && s.open < 0 && m.open.value >= 1.39) { s.open = t; clearInterval(iv); } }, 4); })()`);
  for (let k = 0; k < 120; k++) { await sleep(500); if ((await c.run(`__st.open`)) >= 0) break; }
  await sleep(4000);
  const prof = profile ? await c.profStop() : null;
  const r = JSON.parse(await c.run(`JSON.stringify({ st: __st, frames: __pf.frames.map(f => [+(f[0] - ${t0}).toFixed(0), f[1]]), long: __pf.long.map(f => [+(f[0] - ${t0}).toFixed(0), f[1]]), gpu: __pf.gpu.map(e => ({ ...e, t: +(e.t - ${t0}).toFixed(0) })), caches: __renderer._pipelines.caches.size, dev: __debug.pipelines })`));
  all.changes.push({ name, ...r });
  const over50 = r.frames.filter((f) => f[1] > 50);
  console.log(`\n== ${name}: shut at ${r.st.shut.toFixed(0)} ms, open at ${r.st.open.toFixed(0)} ms; pipelines now ${r.caches}; dev check ${JSON.stringify(r.dev)}; made: ${JSON.stringify(stats(r.gpu))}`);
  console.log('   frames over 50 ms [at, long]:', JSON.stringify(over50));
  console.log('   longest frame', Math.max(0, ...r.frames.map((f) => f[1])), 'ms; sum of frames over 50 ms', over50.reduce((a, b) => a + b[1], 0).toFixed(0), 'ms');
  console.log('   long tasks [at, long]:', JSON.stringify(r.long.filter((l) => l[1] > 50)));
  const sync = r.gpu.filter((e) => e.k === 'sync');
  if (sync.length) {
    const groups = {};
    for (const e of sync) { const b = Math.floor(e.t / 100) * 100; groups[b] = (groups[b] ?? 0) + 1; }
    console.log('   sync pipelines by 100 ms bucket:', JSON.stringify(groups));
    const labels = {};
    for (const e of sync) labels[e.label ?? '?'] = (labels[e.label ?? '?'] ?? 0) + 1;
    console.log('   sync labels:', JSON.stringify(labels).slice(0, 1500));
  }
  const asyncs = r.gpu.filter((e) => e.k === 'async');
  if (asyncs.length) console.log('   async pipelines:', asyncs.length, 'first at', asyncs[0].t, 'last at', asyncs[asyncs.length - 1].t, 'slowest', Math.max(...asyncs.map((e) => e.done)), 'ms');
  if (prof) {
    writeFileSync(new URL(`./out/out-${tag}-${name.replace(/\W/g, '')}-${all.changes.length}.cpuprofile`, import.meta.url), JSON.stringify(prof));
    // the profile started just before t0: the worst frame's window
    const worst = over50.sort((a, b) => b[1] - a[1])[0];
    console.log(summarize(prof, { top: 22, topIncl: 40 }).split('\n').map((l) => '   ' + l).join('\n'));
    if (worst) {
      console.log(`   ---- inside the longest frame (${worst[1]} ms, ending at ${worst[0]} ms)`);
      console.log(summarize(prof, { from: worst[0] - worst[1], to: worst[0] + 20, top: 14, topIncl: 36 }).split('\n').map((l) => '   ' + l).join('\n'));
    }
  }
}
writeFileSync(new URL(`./out/out-${tag}.json`, import.meta.url), JSON.stringify(all));
c.close();
process.exit(0);
