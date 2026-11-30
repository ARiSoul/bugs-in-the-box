// What `stage.look.compile(object)` (renderer.compileAsync(object, camera, scene)) really makes:
// A: a mesh at y = -600 (where LiftBlock.warm puts it); B: the same in view; then B shown in the world for real.
// node compileprobe.mjs [port=5174]
import { open, sleep } from './cdp.mjs';
const port = process.argv[2] ?? '5174';
const c = await open(`http://localhost:${port}/?scenario=desk&play=1&seed=4&teams=ant,spider&players=human,human&nointro=1`);
for (let k = 0; k < 120; k++) { await sleep(500); if (await c.run(`!!window.__debug && !document.getElementById('loading')`)) break; }
await sleep(10000);
const made = `JSON.stringify(__pf.gpu.filter(e => e.k !== 'module').map(e => [e.k, (e.label || '').replace('renderPipeline_', ''), 'samples ' + e.samples, e.targets]))`;
const setup = `(() => {
  const s = __debug.stage;
  // any drawn mesh with a single node material: a copy of it with a material of its own (a new pipeline, as LiftBlock's clone is)
  let src = null;
  s.scene.traverse((o) => { if (!src && o.isMesh && !o.isInstancedMesh && !o.isSkinnedMesh && o.material && !Array.isArray(o.material) && o.material.isNodeMaterial && o.geometry.getAttribute('position').count < 5000) src = o; });
  window.__mk = (x, y, z) => { const m = new src.constructor(src.geometry, src.material.clone()); m.position.set(x, y, z); m.castShadow = true; return m; };
  return src.material.type + ' ' + src.material.id;
})()`;
console.log('source material:', await c.run(setup));
await c.run(`(__pf.gpu.length = 0, 1)`);
await c.run(`(async () => { window.__a = __mk(0, -600, 0); await __debug.stage.look.compile(__a); })()`);
await sleep(500);
console.log('A, at y = -600, compile():', await c.run(made));
await c.run(`(__pf.gpu.length = 0, 1)`);
await c.run(`(async () => { const t = __debug.stage.controls.target; window.__b = __mk(t.x, t.y + 2, t.z); await __debug.stage.look.compile(__b); })()`);
await sleep(500);
console.log('B, in view, compile():', await c.run(made));
await c.run(`(__pf.gpu.length = 0, __pf.frames.length = 0, __debug.stage.scene.add(__b), 1)`);
await sleep(3000);
console.log('B, then shown in the world:', await c.run(made));
console.log('   frames over 33 ms after it was shown:', await c.run(`JSON.stringify(__pf.frames.map(f => f[1]))`));
c.close();
process.exit(0);
