# Performance plan: map change and Titan Lift (round 1)

Source: `docs/PERFORMANCE_REVIEW.md` (measured at `e073a5f`). Everything here is **render-side only**. Nothing under `src/game`, `src/terrain`, `src/sim` or `src/net` changes behaviour, and `tests/golden/replays.json` must not change; `npm run golden` is never run in this round. Each work item (W0 to W6) is one commit and can be reverted on its own. Commit them in this order, and run `npm run typecheck && npm run test` before each one.

## 1. Scope

| In this round | Review item | Why |
|---|---|---|
| W0 | P1-1 (reduced): the scripts kept in the repo, and a dev-only check | We measure before and after each item. The full "every special" sweep is left out (see below). |
| W1 | P0-1 | Fixes complaint 1. |
| W2 | Infrastructure for P0-2/3/4, P1-4 (soft mode as a condition) | One way to compile instead of three (review section 4, points 2 and 3). |
| W3 | P0-2 | Fixes complaint 2 on grounds of the terrain's own material. |
| W4 | P0-3 option (b), plus P2-1 | Fixes complaint 2 on drawn parts (Desk, Car). |
| W5 | P0-4 | The hit's hitch, and no pipeline request per explosion. |
| W6 | P1-2 (worker generation, plus `setScenario` sliced; menu path only) | Removes the 0.3 to 1.0 s frame on every map change. |

Left out, and why:
- **P1-1 in full** (one turn of every weapon and special): needs scripting for nine scenes. W0 gives the counter and a lift plus explosion script; the sweep is the next round.
- **P1-3** (keeping render parts between visits): touches all six `*Parts` classes and adds memory policy. W6 already takes most of the frame away.
- **P1-4's shadow-node build during the warm-up**: it would only move a 0.1 to 0.25 s task from the first world frame into the held phase, where the menu still animates. The "soft mode as a condition" half is in W2.
- **P1-5** (frame budget inside compiles): depends on three's internals. Three 0.187's `compileAsync` already yields between items on a time budget (`CompileScheduler`, `Renderer.js:61`).
- **P0-3 option (a)** (cloning every standable drawn material at the map's warm-up): it lengthens every first-visit map change by up to about 40 pipelines, for a special that may never be picked.
- **P2-2 to P2-5**: after W3 to W5, the dev check names any pipeline still made in a frame, so P2-2 becomes easy next round.
- **Warming the other special scenes** (bow, column, brood, flock, honey, gale, webs, burrows, scents): the API from W2 makes it one line per view. It is not done now because none of it was measured.
- **The synchronous `newMatch` calls** other than the menu's map change (`openSetup` after a match, `KeyN`, startup, `?play=1`, `__debug.newMatch`): they stay synchronous.

### Review claims checked against the code

All the claims this plan builds on hold:
- `gpuStage.ts:492-493` (`holding = true` inside the queued job).
- `queue` = `compiling.then(job)`.
- `look.compile` re-parents the object into the live scene across an `await` (lines 424-436).
- `LiftBlock.warm` puts its mesh at y = -600 with the default `frustumCulled = true`.
- `LiftView`'s six meshes are made with `visible = false` (`liftView.ts:138-196`).
- A new material per use at `effects.ts:17`, `effects.ts:73` and `projectiles.ts:49`, disposed after use.
- `holding` is never reset if the compile throws (there is no `finally`).
- `main.ts:1413`, `2402` and `2440` are as described.

Two corrections:
- The samples file is `src/render/gpu/itemViews.ts` (not `itemViews.ts`).
- `LiftBlock`'s constructor queues its compiles (`liftBlock.ts:47`) **before** the first `stage.warm()` at startup, while `pipeline` is still null. They compile only for the canvas's context.

One reason for pooling (an inference from three's source, to be confirmed by W5's measurement): a disposed material releases its program, so the next new material needs a new pipeline. A material that is kept alive keeps its pipeline cached.

## 2. Work items

### W0. Measurement in the repo, and a dev-only check

**Goal.** The scripts survive the temporary folder, and a regression shows in the console the day it is made.

**Change.**
1. Copy into `scripts/perf/`: `cdp.mjs`, `instrument_page.js`, `mapchange.mjs`, `doublechange.mjs`, `liftperf.mjs`, `steady.mjs`, `compileprobe.mjs` and `win.mjs`, from `C:\Users\rjrso\AppData\Local\Temp\claude\e8142a3af76ba1fb\50f293f6-02ba-4864-b354-3f98a6a420c2\scratchpad\perf-review\`.
   - `liftperf.mjs` reads `../bb.mjs` (the scratchpad one level up) for its placing expression. Extract that string once into `scripts/perf/place.mjs` (`export const PLACE = "…"`) and import it.
   - Outputs go to `scripts/perf/out/`; add that folder to `.gitignore`.
2. `package.json`: add `perf:map` (`node scripts/perf/mapchange.mjs`), `perf:double`, `perf:lift` and `perf:steady`. Their first argument is the dev server's port, as `crosscheck` does.
3. `gpuStage.ts`, dev only (`import.meta.env.DEV`): wrap `renderer.backend.createRenderPipeline(renderObject, promises)`.
   - When `promises === null` and the call is not inside `allowSync(fn)`, increment `stats.sync` and `console.warn('[warm] pipeline made in a drawn frame:', material.type, material.name, object.name || object.type)`.
   - Count async ones in `stats.async`.
   - Wrap `firstPipeline()` and the creation of `menuOnly` in `allowSync`.
   - Expose `stats` as `__debug.pipelines` (`{ sync, async, pending }`; `pending` comes from W2).
   - The same method exists on `WebGLBackend`, so the check also works on the fallback.

**Must not change.** No behaviour in production builds.

**Accept.**
- `npm run perf:map -- 5174 "Desk,Tower Case" 0` reproduces the review's HEAD numbers to within about 20%.
- `__debug.pipelines.sync` is above 0 after a first-visit map change at this commit; this is the baseline.

### W1. P0-1: the world held from the call, a queue that knows what it runs

**Root cause.** `warm()` sets `holding` inside a job that starts a microtask later. The frame that built the new map draws it, and every one of its pipelines is made synchronously. A boolean also cannot represent two warm-ups at once, and a throw leaves the world black.

**New file: `src/render/compileQueue.ts`** (pure, no three.js).

```ts
export type Lane = 'urgent' | 'background';
export class CompileQueue {
  holds = 0;                       // >0: the world must not be drawn
  run(lane: Lane, job: () => Promise<void>, opts?: { stale?: () => boolean; coalesce?: string }): Promise<boolean>;
  hold(): () => void;              // holds++ now; the returned release is idempotent (holds-- once)
  idle(): Promise<void>;           // resolves when nothing runs or waits
}
```

Rules:
- Exactly one job runs at a time; three's `compileAsync` breaks if two run at once.
- When the running job settles, the runner takes the oldest `urgent` job if there is one, else the oldest `background` job.
- A `background` job whose `stale()` returns true when it is picked is skipped; its promise resolves `false`.
- `coalesce: 'warm'`: if a job with that key is queued and has not started, the new call returns the queued job's promise and adds no new job. A warm-up compiles the scene as it stands when it starts, so one queued warm-up covers both calls.
- A running job is never cancelled.
- Job errors are caught by the runner: the promise rejects, the queue goes on.

**`gpuStage.ts`.**
- Replace `compiling` and `queue` with `const jobs = new CompileQueue()`.
- `warm()`:
  ```ts
  warm: () => { const release = jobs.hold();
    return jobs.run('urgent', warmJob, { coalesce: 'warm' }).then(() => undefined).finally(release); }
  ```
  `warmJob` is today's body without `holding = true` and `holding = false`. It ends with `softFrames = SOFT_FRAMES` inside its own `try/finally`, so soft mode starts even after a throw.
  - The hold is raised **synchronously in the call**. Two calls give `holds = 2`, and each release lowers it once.
- `render()`: use `if (jobs.holds > 0)` where it now tests `holding`.
- `menu.warm()`: `jobs.run('urgent', () => menuPass.compileAsync(renderer))`. It does not hold the world, as today.
- `look.compile` becomes `jobs.run('background', …)` with today's body, for this commit only (W3 deletes it).

**`main.ts`.**
- Line 1413: `void stage.warm().catch((e) => console.error(e)).finally(() => { menus.warm = true; menus.warming = false; })`. A failed compile must still let the menu open.
- Startup (`await stage.warm()`, line 2451): wrap it in `try/catch` that logs.

**Edge cases.**
- Two quick map changes: warm #1 runs, warm #2 is queued (a third call coalesces into it), and the world stays held from the first call until the last release. Nothing is drawn in between.
- A `look.compile` queued in front: warm is `urgent`, so it starts as soon as the running job ends.
- The first frame after a warm-up: the hold is lowered in `.finally`, after `warmJob`'s own `finally` has set `softFrames`.
- WebGL2: the same code. Without `KHR_parallel_shader_compile`, compiles are synchronous inside the held phase: hitches behind the shut menu, but no world drawn.

**Tests: `tests/compileQueue.test.ts`.**
- One job at a time (a second job starts only after the first settles).
- Urgent jobs pass queued background jobs.
- Stale background jobs are skipped and resolve `false`.
- Coalescing returns the same promise.
- `hold()` counts and its release is idempotent.
- A throwing job still lets the next one run, and the hold is released through `.finally`.

**Accept.** Using `perf:map … "Desk,Mini Fridge,Car Dashboard,Desk,Tower Case" 0`:
- At most 4 synchronous pipelines per change.
- No frame over 1.1 s on any first visit (the review's experiment gave 0.56 to 0.87 s).
- `perf:double … Desk "Car Dashboard" 1500`: no long task over 1.2 s.
- In dev, no `[warm]` warning during a map change, except up to 5 shadow pipelines on the first world frame (those are made in soft mode, so they are async and should not warn).

**Rollback.** Revert the commit (restores `holding`). Nothing else depends on it until W2.

### W2. One way to compile: registry, `prepare`, `soften`

**Root cause.** Three ways to compile exist and one is wrong (review section 4, point 2). Hidden meshes are never compiled: `compileAsync` projects only visible, un-culled objects (`StandardDrawingPipeline.isCulled`). A pipeline's cache key includes the render target's sample count and formats, and `object.receiveShadow` (`RenderObject.getDynamicCacheKey`).

**New file: `src/render/warmSet.ts`** (three core only, testable in Node).

```ts
export class WarmSet {
  readonly root = new THREE.Group();                 // added to the world scene once; root.visible = false outside a warm-up
  add(source: () => readonly THREE.Object3D[]): () => void;   // returns an unregister function
  show(scene: THREE.Object3D): void;   // see below
  restore(): void;                     // undoes show() exactly, in reverse order
}
```

`show()`, for each object of every source:
- If it has no parent, it is attached to `root` and recorded as detached.
- It and every invisible ancestor up to `scene` are set `visible = true`.
- It and each of its descendants are set `frustumCulled = false`.
- Every value changed is recorded.
- `root.visible = true`, `root.userData.noGround = true`.

`restore()` puts every recorded value back and detaches what it attached.

A source returns **the real objects** where they exist (their `receiveShadow`, `castShadow`, `renderOrder` and material state must be exactly what will be drawn). Otherwise it returns dedicated sample meshes built with the same geometry, materials and shadow flags as the drawn ones.

**`gpuStage.ts`.**
1. `const warmSet = new WarmSet(); scene.add(warmSet.root);`
2. In `warmJob`:
   ```ts
   warmSet.show(scene);
   try { /* today's scene pass + shadow pass compiles */ }
   finally { warmSet.restore(); softFrames = SOFT_FRAMES; }
   ```
   The samples are hidden again before the hold is released, so no drawn frame ever contains them.
3. Render target guard: in `render()`'s world path, around `(pipeline ?? firstPipeline()).render()`, save `getRenderTarget()`, `getMRT()` and `contextNode`; set `null`, `null` and `baseContext`; restore them in `finally`. The holding branch already does this.
   - This is needed because `prepare` (below) sets the scene pass's target across an `await`, while frames are being drawn.
4. `prepare(objects, stale?): Promise<boolean>` = `jobs.run('background', …, { stale })`:
   ```ts
   if (!pipeline) return false;                         // nothing to key against yet
   const g = new THREE.Group();                         // never added to the world scene: never drawn
   for (const o of objects) { o.traverse((c) => (c.frustumCulled = false)); g.add(o); }
   const t = renderer.getRenderTarget(), m = renderer.getMRT(), c = renderer.contextNode;
   renderer.setRenderTarget(scenePass.renderTarget); renderer.setMRT(scenePass.getMRT());   // as PassNode.compileAsync does (PassNode.js:812-836)
   try { await renderer.compileAsync(g, camera, scene); } // sceneRef = the world scene: its lights, environment, fog and cache keys
   finally { renderer.setRenderTarget(t); renderer.setMRT(m); renderer.contextNode = c; g.clear(); }
   ```
   - It compiles the **scene pass only**; shadows are handled by `soften`.
   - In dev, assert `scenePass.contextNode === null`. If it is not, mirror `PassNode._getContextNode` the same way.
5. `soften(frames)`: `softFrames = Math.max(softFrames, frames)`.
6. Soft mode as a condition (P1-4, partial):
   - Every promise pushed into `softPromises` raises `pending` and lowers it when it settles.
   - Soft mode holds while `softFrames > 0 || pending > 0`.
   - The forced shadow update each frame stays tied to `softFrames > 0` only.
   - `softPromises.length = 0` stays as it is.
7. Every `setScenario` increments `epoch`. Expose `stage.epoch()` for `stale` checks.

**`stage.ts`.** Add to `Stage`:
- `warmup: { add(source: () => readonly THREE.Object3D[]): () => void; root: THREE.Object3D }`
- `prepare(objects: readonly THREE.Object3D[], stale?: () => boolean): Promise<boolean>`
- `soften(frames: number): void`
- `epoch(): number`

Keep `look.compile` in this commit.

**`main.ts`.** Add `stage.warmup.root` to the `skip` list of `ground.reset` and `ground.reindex` (lines 525 and 2136). The drawn-ground index must never take a sample as ground, because `DrawnGround.collect` reads `visible` and may run during a warm-up.

**Tests: `tests/warmSet.test.ts`** (three core in Node):
- `show` makes hidden objects and their hidden ancestors visible and un-culled, and attaches detached ones under `root`.
- `restore` gives back the exact `visible`, `frustumCulled` and parent of every object.
- Unregistering removes a source.
- Two sources sharing an ancestor are restored correctly.

**Accept.** Nothing is registered yet, so map-change numbers are unchanged from W1 (within noise). `perf:steady` for the menu and a match: p99 ≤ 17.5 ms, busy time within 5% of the review's (3.37 s of 8 s for the menu; 4.44 s for the 12-bug match).

**Rollback.** Revert. W3 to W5 depend on this item.

### W3. P0-2: everything the Titan Lift shows is compiled with the map

**Root cause.** `LiftBlock.warm` compiles nothing useful: it is culled, uses the wrong render target, and skips the shadow pass. `LiftView`'s six meshes are never compiled.

**Change.**
- **`liftView.ts`**: add `warmables(): THREE.Object3D[]`, returning `[guide, halo, landing, crack, crackCore, haze]` (the real meshes). `haze` is set with `hazeMaterial.opacity` left as is; pipelines do not depend on the value of `opacity`.
- **`liftBlock.ts`**:
  - Delete `warm()`, the constructor's `for (...) void this.warm(top)`, and the `compile` constructor parameter.
  - Add `samples(): THREE.Mesh[]`: two meshes, `new THREE.Mesh(this.geometry, [this.plain, this.inside])` and the same with `this.grain`. Each has `castShadow = true` and `receiveShadow = false` (as `ProjectileViews` makes them), and is created once and reused.
- **`projectiles.ts`**:
  - Create `held` in the constructor (hidden, `castShadow = true`) instead of lazily in `hold()`.
  - Add `samples(): THREE.Mesh[]` returning one `new THREE.Mesh(rockGeometry, rockMaterial)` with `castShadow = true` (the default block).
- **`gpuStage.ts` / `stage.ts`**: delete `look.compile` and `TerrainLook.compile`.
- **`main.ts`**:
  - Line 310: construct `new LiftBlock(insideCore, insideLine, stage.prepare, stage.epoch)`. `prepare` and `epoch` are used in W4; until then they can be passed and left unused.
  - Then: `stage.warmup.add(() => [...lift.warmables(), ...lift.block.samples(), ...projectiles.samples(), ...buildViews.liftWarmables()])`. Expose `block` on `LiftView` as `readonly`.
- **`buildViews.ts`**: add `liftWarmables()`, returning `[this.flakes]`, the crumbs' `InstancedMesh` (real object, `castShadow` true).

**Edge cases.**
- Startup: the first `stage.warm()` (main.ts:2451) now includes the samples. `firstPipeline()` runs first inside `warmJob`, so the scene pass exists.
- WebGL2: the same code path.
- `InstancedMesh` with a zero-scale matrix still compiles.

**Accept.** Using `perf:lift -- 5174 pc-case 4 0`, first use in the match:
- Zero synchronous pipelines from the pick to the end of the aim.
- No frame over 50 ms in the first 2 s of the scene (review: 146, 198 and 573 ms).
- The aim's first frame is under 25 ms.

Map change cost: `perf:map`, first visits: "open after" no more than 1.5 s longer than after W1, and no frame over 1.1 s.

**Rollback.** Revert (with W2 still in, nothing breaks).

### W4. P0-3: a drawn part's block top, never compiled in a frame

**Root cause.** `LiftBlock.materials` clones a drawn part's material at `begin()`, 0.33 s before the block shows. The clone has `maskNode = null` and `side = FrontSide`, so it is a new shader. A cold compile takes 0.4 to 3 s, so the 1.9 s and 0.77 s frames come from drawing it synchronously.

**Design (`liftBlock.ts`).**
1. Entry state: `drawn: Map<THREE.Material, { clone: THREE.Material; ready: boolean; epoch: number; sample: THREE.Mesh }>`.
2. `materials(part, id)` returns **one array object per lift**, `this.current = [top, this.inside]`. The held mesh and the thrown projectile share that array (`ProjectileViews.setBlock` / `hold` / `sync` already use `blockMaterials` by reference).
3. For a drawn part's material `was`:
   - If an entry exists and `ready`: `top = entry.clone`.
   - Otherwise build the fallback: `top = this.plain`, with `this.color` set from `(was as MeshStandardMaterial).color` when it has one (else `MATERIAL_RGB[id]`), and `rough`/`metal` from `was.roughness` and `was.metalness` (else `MATERIAL_PBR`). `plain` was compiled with the map in W3.
   - If there is no entry yet, create it:
     ```ts
     clone = was.clone(); clone.maskNode = null; clone.side = FrontSide;
     sample = new Mesh(this.geometry, [clone, this.inside]);   // castShadow true, receiveShadow false
     const e = this.prepare([sample], () => this.epoch() !== entry.epoch);
     ```
   - When `e` resolves `true` and the entry is still in `drawn` (`drawn.get(was) === entry`):
     - `entry.ready = true`.
     - If `this.current` is still this lift's array: `this.current[0] = clone`, then `this.soften(30)`. The shadow pipeline of the clone, if it is not shared with `plain`'s, is then made in the background; the block's shadow can be missing for a few frames instead of the frame stalling.
   - When it resolves `false`: leave the entry not ready; the next lift calls `prepare` again.
4. `reset()`: for every entry, if `ready` or the job settled, `clone.dispose()`; otherwise mark `entry.dead = true` and dispose when its promise settles. Then `drawn.clear()`. Call it from `newMatch` (main.ts, beside `buildViews.raze()`). This is P2-1.
5. Node builds: the swap reuses the node build made by `prepare`, because three caches builder state by the render object's cache key (material plus dynamic key). **Verify** with the dev check: if a `[warm]` warning or a frame over 33 ms appears at the swap, report it in the commit message.

**Edge cases.**
- A lift whose drawn material was never seen: the fallback is shown and swapped later, mid-lift or not at all if it is slower than the lift. In both cases there is no synchronous pipeline.
- A second lift on the same ground: `ready`, so the clone is shown at once.
- A new match or map change while the clone compiles: `epoch` changed, so the job is skipped if it has not started, and the clone is disposed after the job settles. The map's `urgent` warm-up runs right after it.
- `prepare` before the first frame (`pipeline` null): it resolves `false` and the fallback stays.
- WebGL2 without parallel compile: `prepare` compiles synchronously inside a background job, giving one hitch at the lift's start. This is accepted and noted in `ARCHITECTURE.md`.

**Tests: `tests/liftBlockCache.test.ts`.** Put the entry logic (ready, stale, dead, dispose on settle) in a small generic `PreparedCache<K, V>` in `src/render/preparedCache.ts`, without three.js, and test:
- The fallback is returned until ready.
- The swap callback fires only for the live entry.
- A stale result is ignored.
- `reset` disposes ready entries at once and pending ones on settle.

**Accept.** Using `perf:lift -- 5174 desk 4 0` and `perf:lift -- 5174 car 4 0`, first use:
- Zero synchronous pipelines from the pick to the release.
- No frame over 50 ms in the first 2 s of the scene (review: 1857 to 2062 ms and 494 to 691 ms).

Tower Case second lift (another ground): no frame over 50 ms (review: 774 ms). Report whether the swap happened during the lift and when.

**Rollback.** Revert: the code is back to synchronous clones, still with the W3 samples.

### W5. P0-4: effects use pooled, pre-warmed materials

**Root cause.** Each explosion, bolt and projectile makes a new material and disposes it afterwards, so a pipeline is requested synchronously on every use and can never be warmed.

**Change.**
- **`effects.ts`, `ExplosionFlashes`**:
  - In the constructor, a pool of `POOL = 8` `{ mesh, material }`, with one `MeshBasicMaterial` each (the same parameters as today), hidden and in the scene.
  - `spawn` takes a free entry. If none is free, it grows the pool by one; that material is new but its pipeline is already cached.
  - `update` hides the entry instead of disposing it.
  - `warmables()` returns every pooled mesh.
- **`effects.ts`, `LineFlashes`**:
  - A pool of 8 `Line`s, each with its own `LineBasicMaterial` (`transparent`, `depthTest: false`, `renderOrder = 5`) and its own `BufferGeometry` with a position attribute of 11 points (`DynamicDrawUsage`).
  - `add` writes the points, calls `setDrawRange(0, n)`, sets `material.color.setHex(color)` and `opacity = 1`.
  - `warmables()` returns the pool.
  - `arc` keeps `Math.random` (render only).
- **`projectiles.ts`**:
  - `private readonly mats = new Map<number, MeshBasicMaterial>()`, filled in the constructor for every distinct `w.color` in `WEAPONS` (importing game data into render is allowed).
  - `sync` uses `mats.get(p.weapon.color) ?? (create, store)`.
  - Remove the `dispose()` of those materials in `sync`.
  - `samples()` (from W3) also returns one sphere mesh per stored material.
- **`buildViews.ts`**: `liftWarmables()` becomes `hitWarmables()`, returning `[this.flakes, this.debris]`. The debris is the `MeshStandardNodeMaterial` seen at the hit.
- **`main.ts`**: add `...flashes.warmables(), ...lines.warmables()` to the registry source.

**Must not change.** Timing, sizes, colours and opacity curves of the effects.

**Tests: `tests/effects.test.ts`** (three core in Node):
- 20 `spawn` and `update` cycles create no material beyond the pool.
- Same for 20 bolts.
- `ProjectileViews.sync` with 10 projectiles of one weapon, then none, keeps exactly one material per colour and disposes nothing.

**Accept.** Using `perf:lift` on desk and pc-case:
- Zero pipelines (sync or async) made from the release to 4 s after it, first and second use.
- No frame over 50 ms in that window (review: 77 to 90 ms).

`__debug.pipelines.sync` stays the same after a Solder Blob and a Short Circuit fired by hand in dev.

**Rollback.** Revert; this item is independent of W4.

### W6. P1-2: the menu's map change in steps, the generator in a worker

**Root cause.** `newMatch` runs the generator (64 to 277 ms), `setScenario` (136 to 492 ms) and the region copies in one task: one frame of 0.3 to 1.0 s on every map change.

**New files.**
- **`src/workers/generateProtocol.ts`** (pure; imports `terrain/`):
  ```ts
  export interface GenRequest { id: number; scenario: string; seed: number; size: [number, number, number] }
  export interface GenReply { id: number; dens: Float32Array; material: Uint8Array; layout: SceneLayout }
  export function generateMap(r: GenRequest): GenReply;       // new Terrain(...size); scenarioById(r.scenario).generate(t, r.seed, layout)
  export function applyGenerated(t: Terrain, layout: SceneLayout, g: GenReply): void;
    // requires t's size == g's; t.dens.set(g.dens); t.material.set(g.material); t.commitGeneration(); Object.assign(layout, g.layout)
  ```
- **`src/workers/generate.worker.ts`**: `onmessage = (e) => { const r = generateMap(e.data); postMessage(r, [r.dens.buffer, r.material.buffer]); }`.

**`gpuStage.ts` / `stage.ts`.**
- `setScenarioSteps(sc, layout): (() => void)[]` returns, in order:
  1. Today's uniforms, sun, fog, `glow`, `atmosphere`, `heat`, `leds`, `craters.clear`, `overlays`.
  2. `heroes`.
  3. `speakerParts`.
  4. `microwaveParts`.
  5. `deskParts`.
  6. `carParts`.
  7. `dust` and `fitShadow`.
- `setScenario` runs them all synchronously (unchanged behaviour for every other caller).
- If the measured `carParts` or `deskParts` step is over 150 ms: turn its `setLayout` into a generator `*build(layout)` that yields after each sub-builder (`skin`, `seams`, `opening`, …, before `mergeStatic`). `setLayout` drains it, and its step entry drains one yield per call.

**`main.ts`.** Split `newMatch(s)` into:
- `startMap()`: `keepRecord('left')`.
- `groundStep(s, generated | null)`:
  - Resize if needed, then `chunks.clear()`.
  - `buildViews.raze()`, `lift.block.reset()`.
  - `applyGenerated`, or `scenario.generate` when `null`.
  - `chunks.setSharp`.
  - `workers.reset(); initialBatch = workers.request(...)`, or `chunks.sync`.
- `finishMap(s)`: `seeThrough.give/apply`, `follow.chaseElevation`, `views = viewsFor(...)`, the state fields, `made = {...}`, `newTeams(s)`.

`newMatch(s)` = `startMap(); groundStep(s, null); stage.setScenario(...); finishMap(s)`. It is the same as today, and every existing caller keeps it.

New `async function loadMap(s): Promise<void>`, used only at main.ts:1408:

```ts
const token = ++mapToken;
const g = await generateInWorker({ id: token, scenario: scenario.id, seed: s, size: mapSize(scenario) });  // null if the worker failed: generate here
if (token !== mapToken) return;                       // a newer change took over; nothing was touched
const release = stage.hold();                         // add `hold()` to Stage: jobs.hold()
mapLoading = true;
try {
  startMap(); groundStep(s, g);
  for (const step of stage.setScenarioSteps(scenario, layout)) { await nextFrame(); if (token !== mapToken) return; step(); }
  await nextFrame(); if (token !== mapToken) return;
  finishMap(s);
  menus.warm = false; menus.warming = true;
  void stage.warm().catch(console.error).finally(() => { if (token === mapToken) { menus.warm = true; menus.warming = false; } });
} finally { if (token === mapToken) mapLoading = false; release(); }
```

- `stage.warm()` raises its own hold before `release()` lowers this one, so there is no gap in which the world is drawn.
- `nextFrame()` is `new Promise((r) => requestAnimationFrame(() => r()))`.
- The generation worker is created once at startup, and requests carry their `id`. A reply whose `id` is not `mapToken` is dropped. On a worker error, fall back to `generateMap` on this thread.
- `frame()`: while `mapLoading`, after the time bookkeeping, run only `updateMenus(dt)`, `heroes`, sound and `stage.render(...)`, then return (schedule the next frame as `loop` does). The old match, its views and `ground.step` must not run on a half-built map. In the menu the match is not stepped anyway (`inMenu`).
- `menus.meshed` and the opening gate are unchanged.
- In dev, add `performance.mark('map:warm')` at the `stage.warm()` call and `performance.mark('map:open')` when `layer.open` reaches 1.4, for the scripts.

**Must not change.** The ground made for a seed. `applyGenerated` + worker must equal `scenario.generate` bit for bit.

**Edge cases.**
- A second click while the worker runs: the stale reply is dropped, and the hold was never raised.
- A second click mid-steps: the first load returns at its next `await` and releases its hold. The second load redoes every step from `groundStep`; each `setLayout` disposes what the previous one built.
- A size change (Desk is 320 wide, Tower Case 160): `groundStep` resizes first; the setScenario steps read `terrain.W` and `D` afterwards.
- `?mesh=main` (no mesh workers): `chunks.sync` in `groundStep`.
- WebGL2: unaffected.

**Tests.**
- `tests/generateWorker.test.ts`: for every scenario in `SCENARIOS`, with two seeds and its own `mapSize`: `applyGenerated(fresh terrain, generateMap(...))` gives the same `groundDigest` and a deep-equal `layout` as `scenario.generate` on another fresh terrain.
- `architecture.test.ts` still passes: `src/workers` imports no DOM in the protocol file.
- The golden replays are unchanged.

**Accept.** Using `perf:map -- 5174 "Desk,Mini Fridge,Car Dashboard,Desk,Tower Case" 1`:
- No long task from the click to `map:warm` over 150 ms on any change (review: 0.32 to 1.03 s).
- Tower Case revisit: no frame over 150 ms.
- Desk revisit: no frame over 200 ms.
- First visits: no frame over 450 ms. The remaining stalls are three's node builds inside `compileAsync`, which is P1-5, out of scope.
- `perf:double -- 5174 Desk "Car Dashboard" 1500`: no long task over 450 ms, and the second map opens.
- `npm run crosscheck` is still green.

**Rollback.** Revert. `newMatch` is back to its old shape; the worker files go with the commit.

### The rule (in W2's commit, in `CLAUDE.md` Conventions and `ARCHITECTURE.md`)

> Anything a match can show is compiled during the map's warm-up. A view that keeps hidden meshes registers them with `stage.warmup.add(() => [...])` (the real objects, or samples with the same geometry, materials and shadow flags). Effects reuse pooled materials and never make a material per use. A material that can only be known later goes through `stage.prepare(...)` with a ready fallback until it resolves. In dev, a pipeline made in a drawn frame logs `[warm] …` and counts in `__debug.pipelines.sync`; the console must stay clean of it.

## 3. Test plan

**Unit tests added** (all run by `npm run test`):
- `compileQueue.test.ts` (W1)
- `warmSet.test.ts` (W2)
- `liftBlockCache.test.ts` (W4)
- `effects.test.ts` (W5)
- `generateWorker.test.ts` (W6)

No golden replay changes. `npm run typecheck && npm run test` must pass at every commit, and `npm run crosscheck` must pass after W6.

**Measurements** (the tester runs them on the owner's PC with the dev server on 5174, headless as in the review). Run each scenario **three times** and report the worst run.

| Scenario | Script | Pass |
|---|---|---|
| First visit, Desk / Car / Fridge, menu animating | `perf:map … "Desk,Mini Fridge,Car Dashboard,Desk,Tower Case" 0` | ≤ 4 sync pipelines per change; no frame > 450 ms; no long task before `map:warm` > 150 ms; "open after" ≤ the review's experiment + 1.5 s (6.6 / 4.5 / 6.5 s) |
| Revisit Desk / Tower Case | same run | Desk: no frame > 200 ms. Tower Case: no frame > 150 ms. 0 sync pipelines. |
| Two quick map changes | `perf:double … Desk "Car Dashboard" 1500` | No long task > 450 ms; Car opens; ≤ 4 sync pipelines. |
| Titan Lift first use, Desk and pc-case (also car) | `perf:lift … desk 4 0`, `… pc-case 4 0`, `… car 4 0` | 0 sync pipelines from the pick to 4 s after the release; no frame > 50 ms in the first 2 s of the scene, nor from the release to 4 s after it. Report every frame > 33 ms with its phase (the charge's unexplained 70 to 118 ms stall is P2-2: report it, do not fail on it unless it is > 120 ms). |
| Second lift (same match; Tower Case: another ground) | same runs, `lift 2` | 0 sync pipelines; no frame > 33 ms (Tower Case: > 50 ms while a clone is prepared). |
| Explosion | `perf:lift` release window, plus a Solder Blob by hand in dev with `__debug.pipelines` | 0 pipelines made at the hit, first and second time. |
| Idle menu (Tower Case) and match steady state (Desk, 4 teams; Tower Case, 2) | `perf:steady … menu pc-case`, `… match desk ant,spider,cockroach,bee` | p99 ≤ 17.5 ms; busy time ≤ the review's + 5%; draw calls ≤ the review's (388 / 774 / 397); no pipeline made in the window. |
| Warm-up hides samples | a screenshot of the first frame after a map opens, and the dev console | No sample visible; no `[warm]` warning. |

## 4. Risks and rollback

| Item | Risk | Mitigation | Rollback |
|---|---|---|---|
| W0 | None in production | Dev-only wrapper | Revert |
| W1 | A job that never settles holds the world for ever | Holds are released in `finally`; the warm-up's errors are logged | Revert (restores `holding`) |
| W2 | The render-target guard changes what the world draws into | It mirrors the holding branch exactly; check with `steady` and a screenshot | Revert (W3 to W5 must go first) |
| W2 | A sample stays visible, or is taken as ground | `restore` in `finally`; `warmup.root` in the ground's skip list; `warmSet.test.ts` | Revert |
| W3 | A longer first-visit warm-up | Acceptance caps "open after" at +1.5 s | Revert |
| W4 | `prepare`'s pipeline does not match the scene pass (key mismatch) | The dev check warns at the swap; if it does, keep the fallback for the whole lift (do not swap mid-lift) and record why | Revert (back to synchronous clones) |
| W4 | A visible swap of the block's top | Same colour, roughness and metalness as the part; first lift on a cold cache only | Revert |
| W5 | More than 8 flashes at once | The pool grows (pipeline already cached) | Revert |
| W6 | A half-built world drawn between steps, or a stale load | Hold raised before the first change; the frame loop does only menus and render while `mapLoading`; token checks after each `await` | Revert. `newMatch` is unchanged for every other caller. |
| W6 | The worker's ground differs | `generateWorker.test.ts` plus `crosscheck`; the worker runs the same generator code | Revert |
| All | WebGL2 fallback without parallel compile | Compiles stay inside the held phase or a background job; no world is drawn mid-compile; known hitch at a lift's start on such a device, noted in `ARCHITECTURE.md` | Per item |

### Critical files for implementation
- `src/render/gpu/gpuStage.ts`
- `src/main.ts`
- `src/render/liftBlock.ts`
- `src/render/liftView.ts`
- `src/render/effects.ts` and `src/render/projectiles.ts`
