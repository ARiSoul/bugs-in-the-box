# Performance review: the map change, the Titan Lift, and how the project handles performance

Analysis only: nothing in the source tree was changed. Measured at commit `e073a5f` (HEAD), compared with `3d08078` (the last state the owner was happy with) and with HEAD plus a one-line experiment (section 3.1). All numbers come from a headless Chrome on the owner's PC; they are not the numbers of a visible window (section 2).

## 1. Executive summary

Both complaints have the same nature: **render pipelines made synchronously, in a frame that is drawn, instead of ahead of time and in the background.** A synchronous pipeline costs the main thread almost nothing; the stall is in Chrome's GPU process, which compiles them one after the other while no frame can be presented. The main thread is idle during the freeze, which is why a CPU profile alone does not show it.

| # | Root cause | Measured cost | Confidence |
|---|---|---|---|
| 1 | **Map change.** `Stage.warm()` now sets `holding = true` *inside* the compile queue (`gpuStage.ts:492-493`), a microtask later. The frame that made the new map (`updateMenus` then `stage.render`, `main.ts:2402` and `2440`) still draws the whole new world once, so every new material is built and its pipeline made synchronously. | First visit: longest frame **14.7 s** (Desk), **12.0 s** (Car), **2.8 s** (Fridge); was 0.58 / 0.93 / 0.62 s at `3d08078`. 24 / 40 / 25 synchronous pipelines, was 3 / 1 / 2. A second change while the first compiles: one **17.6 s** frame with a 17.6 s long task. | Confirmed: setting `holding` at the call (one line, in a throwaway worktree) gives 0.64 / 0.87 / 0.56 s, the old numbers. |
| 2 | **Titan Lift, first use in a match.** Nothing the lift shows is compiled before it shows. `LiftBlock`'s warm-up (`look.compile`, `gpuStage.ts:424-436`) compiles nothing useful: its mesh is at y = -600 and is frustum-culled, and `renderer.compileAsync(object, camera, scene)` compiles for the canvas (1 sample, 1 target), not for the scene pass (4 samples, 2 targets) nor the shadow pass. `LiftView`'s own meshes (crack, haze, guide dots, ring) are never warmed. | Desk, first lift: frames of **127-140 ms** (0.17 s in), **1.9-2.1 s** and **0.5-0.7 s** (0.35 s in, the block's two materials and their shadows), then 26-77 ms stutter, **70-74 ms** at the charge, **77-90 ms** at the hit. 18 synchronous pipelines. Second lift in the same match: every frame 16.7 ms. A lift from a ground not lifted before: one **774 ms** frame (Tower Case). | Confirmed by measurement on three maps and by a probe of `look.compile`. |
| 3 | **What is left of a map change after fix 1**: the map is made in one synchronous call (`newMatch`: generator, `setScenario`, canvas textures, `mergeStatic`). | One frame of **0.35 s** (Tower Case, revisit), **0.47-0.64 s** (Desk), **0.87-1.0 s** (Car), on every change, first visit or not. Also at `3d08078`. | Confirmed (CPU profile). |
| 4 | Effects make a new material each time they are used (`ExplosionFlashes.spawn`, `LineFlashes.add`, a projectile's mesh), so a pipeline is requested synchronously on every explosion. | One synchronous pipeline per explosion and per bolt, every time; 77-134 ms frames at a first hit. | Confirmed as pipeline requests; the share of each in the hit's hitch is likely, not isolated. |

Leads that were checked and are **not** causes: `LiftView.begin()` (under 1 ms), the per-frame searches of the lift (`aimShot`, `placeGuide`, `keepAbove`, `placeSight`: about 0.15 ms a frame together), the shadow map every second frame, `softFrames`, `park`/`unpark`, `mergeStatic`, the crater texture. Steady state is healthy: the idle menu and a 12-bug match both hold 16.7 ms frames (p99 17.4 ms).

## 2. Method

- **Where.** The owner's PC, the dev server already running on port 5174 (Vite, unbundled modules), a headless Chrome driven over CDP from Node: `--headless=new --mute-audio --use-angle=d3d11 --enable-unsafe-webgpu --window-size=1600,900`. The Chrome version was not recorded.
- **Instrumentation** (`instrument_page.js`, injected before any page script, nothing in the repo): a `requestAnimationFrame` loop that records frame lengths; a `longtask` observer; wrappers on `GPUDevice.createRenderPipeline`, `createRenderPipelineAsync`, `createComputePipeline(Async)` and `createShaderModule` (time, label, sample count, target formats, shader sizes, and when an async one resolved); in the last runs also `createTexture`, large `createBuffer`, `writeTexture` and `copyExternalImageToTexture`.
- **CPU profiles**: CDP `Profiler`, sampling every 100-250 µs, summarised as self and inclusive time, also inside the window of a single long frame. File and line in the profiles are those of Vite's transformed modules, not of the sources; this report names functions and gives source lines separately.
- **Map change** (`mapchange.mjs`): the menu is loaded and left to settle, then the setup screen's device buttons are clicked: Desk, Mini Fridge, Car Dashboard (first visits), Desk again and Tower Case (revisits). "Open" is when `stage.menu.open` reaches 1.39.
- **Titan Lift** (`liftperf.mjs`): a match `?play=1&teams=ant,ant`, the active bug dropped on the flattest place (the owner's capture scripts' own placing), `match.testAll()`, then `controls.selectWeapon(24)`, which starts the scene at once. Then the scene (252 ticks), 2.5 s of aim, a 0.9 s charge with the real Q key, the release and 4 s. The next turn is the other ant team's: a **second lift in the same page**, which separates first-use costs from per-frame costs.
- **Baseline.** `git worktree` at `3d08078` with a second Vite on port 5175; and a worktree at HEAD with one line changed, on port 5176 (the experiment of section 3.1; the diff is kept as `fix-experiment.patch`). Both worktrees and servers were removed afterwards.
- **What scales, what does not.** A frame gap with an idle main thread is the GPU process compiling shaders (WGSL to HLSL to the driver). That time depends on the shader's size and on the driver's cache, not on the window. A headless page starts with an empty cache every run (a new profile directory), which is the owner's worst case: the first time after a build, a driver update or a cleared cache. With a warm cache the same stalls are shorter, not gone: the pipelines are still made in the frame that needs them. Frame-rate numbers in headless say little about GPU load (the window is small and nothing is presented to a screen); they do say the main thread fits in a frame.
- **Not measured.** A visible window on the RTX 4070 at 2560×1440; a warm shader cache; the other special attacks' first use; phones. One run per configuration for most tables (the lift on Desk was run four times; its numbers are given as ranges).

## 3. Findings

### 3.1 Changing the map in the menu

**Evidence.** Frames over 50 ms after the click, first visit to the Desk:

| | HEAD `e073a5f` | `3d08078` | HEAD + `holding` set at the call |
|---|---|---|---|
| Frames over 50 ms (ends at, length; ms) | 4868: **4446**; 19535: **14652**; 148; 246 | 1005: 584; 274; 137; 226; 67; 85; 139; 247 | 1066: 641; 128; 326; 294; 345; 234 |
| Longest frame | **14.7 s** | 0.58 s | 0.64 s |
| Map open after | 20.5 s | 7.2 s | 6.6 s |
| Pipelines made: sync / async | **24** / 12 | 3 / 33 | 3 / 33 |
| Long tasks over 50 ms (ms) | 1365, 246 | 576, 81, 139, 247 | 466, 294, 234 |

All five changes are in appendix A. In short: first visits went from 0.6-0.9 s to 2.8-14.7 s; a revisit to the Desk from 0.45 s to 0.86 s; a revisit with nothing new to compile (Tower Case) is the same in all three, 0.31-0.33 s.

The pipeline log of the HEAD run shows what happens. Between 865 and 1776 ms after the click, 23 pipelines labelled `MeshStandardNodeMaterial_*` / `MeshPhysicalNodeMaterial_*` are made with `createRenderPipeline`, for 4 samples and two `rgba16float` targets: the scene pass, drawn for real. At `3d08078` the same 23 are made with `createRenderPipelineAsync` between 2528 and 4906 ms and resolve in 0.4-3.1 s each, in parallel. In the HEAD run the async ones that follow (the background, the shadow passes) take **17.3-17.5 s** to resolve: they wait behind the synchronous ones.

The CPU profile of the HEAD run (`head-prof.txt`): the first long task (1.47 s) is `frame` → `updateMenus` → `newMatch` (0.44 s) and then, in the same frame, `stage.render` → three's `render` → `_renderObjectDirect` → `getForRender` → `build` (the node builder, 1.08 s inclusive). Inside the 12.5 s frame that follows, the main thread is busy for 278 ms in all, 199 ms of it `(program)`: it is waiting.

**Root cause.** `gpuStage.ts:492-493`:

```ts
warm: () => queue(async () => {
  holding = true;
```

`queue` runs its job with `compiling.then(job)`, so even with nothing ahead in the queue the job starts in a microtask, after the current task. The map change calls `stage.warm()` from `updateMenus` (`main.ts:1413`), in the middle of a frame; `stage.render` runs later in the same frame (`main.ts:2440`) with `holding` still false, and draws the world that `newMatch` has just rebuilt. Every material of the new map is new to the renderer, so three builds each one's shaders and asks for its pipeline at once, synchronously. `softFrames` does not help: it is 0 until a warm-up ends. `holding` turns true a moment later and the menus are drawn alone, as designed, but by then the GPU process has 24-40 large pipelines (fragment shaders of 26-40 KB of WGSL each) to compile one after the other, and nothing can be presented until it is done.

If another job is ahead in the queue (the menu's warm-up, a `look.compile`), the world is drawn for as many frames as that job takes.

**Why it regressed.** Commit `2f5f2b9` ("Titan Lift to 9.9: the block of the stuff it is torn from", the one before HEAD; found with `git log -S`) added `queue` and `look.compile` for the block, and wrapped `warm` and `menu.warm` in the queue; before, `async warm() { holding = true; ...` ran its first statements synchronously, at the call. The queue itself is sound (two `compileAsync` at once do break three's saved state); only the place of `holding = true` moved.

**Confidence: confirmed.** In a worktree at HEAD, `warm: () => ((holding = true), queue(async () => {` (nothing else) gives the third column above: 3 synchronous pipelines, longest frame 0.64 s, on all five changes the numbers of `3d08078` to within 60 ms (one run each).

**A second change while the first compiles** (`doublechange.mjs`: Desk, then Car Dashboard 1.5 s later):

| | HEAD | `3d08078` | HEAD + experiment |
|---|---|---|---|
| Longest frame | **17.6 s** (a 17.6 s long task: the main thread itself is blocked) | 1.0 s | 1.1 s |
| Open after the first click | 24.6 s | 12.0 s | 8.8 s |
| Pipelines sync / async | 30 / 53 | 4 / 108 | 4 / 51 |

At `3d08078` two warm-ups overlapped (108 async pipelines: the first map's were compiled for nothing, and `holding` was cleared by the first to finish). With the queue and `holding` set at the call, the second waits for the first and nothing is drawn between them, so the queue is the better design once the flag is right. A counter instead of a boolean would make that explicit. Nothing cancels the first map's compile when the second is asked for.

**What is left after that fix** (the experiment's profile, `fix-prof.txt`):

| Frame | Desk | Car Dashboard | Tower Case (revisit) | What runs in it |
|---|---|---|---|---|
| The frame that makes the map | 0.47-0.64 s | 0.87-1.03 s | 0.32-0.36 s | `newMatch` (`main.ts:394`), all synchronous: the generator (`desk` 170 ms, `car` 277 ms, `pcCase` 64 ms: SDF stamps, `sdf.ts` `distance`), `stage.setScenario` (Desk 161 ms, Car **492 ms**, Tower Case 136 ms: the parts' geometries, `RoundedBoxGeometry` 89-115 ms, canvas textures with `fillText` / `getImageData` 160 ms on the Car, `mergeStatic` 33-79 ms), the region copies for the mesh workers (12-51 ms) |
| While the shaders compile | 0.29-0.37 s, two or three times | 0.23-0.41 s, three times | none | three's `compileAsync` building node materials (`buildAsync` → `build`, 1.3 s in all on the Desk); it yields between materials, not inside one, and one frame of 0.37 s is all `(program)`: native work, not identified |
| The first frame of the world | 0.23-0.30 s | 0.23-0.31 s | none | five shadow materials built synchronously (`renderShadow` → `getForRender` → `build`, 113 ms); `softFrames` makes their pipelines in the background, but the node build is on this thread |

So with the regression fixed, a map change still has one frame of 0.3-1.0 s on every change and three or four of 0.25-0.4 s on a first visit. The owner's target ("no frozen interface, ever") is not met by the old state either; see P1.

### 3.2 The Titan Lift

**Evidence.** First use in a match, Desk, four runs (times from the pick of the special; the scene is slowed by its own stalls, since the match clamps its step):

| At | Frame | Pipelines made in it (all `createRenderPipeline`, synchronous) | What it is |
|---|---|---|---|
| 0.16 s (ticks left 250) | **123-140 ms** | 2 × `MeshBasicMaterial` (4 samples, 2 targets) + 1 shadow | the crack and its core, first shown (`liftView.ts:170`, `174`; `placeCrack`) |
| 0.33 s, shown until 2.2-2.4 s (ticks left 234-232) | **1857-2062 ms** | `MeshStandardNodeMaterial` (the clone of the Desk top's drawn material, fragment 28.7 KB), `MeshStandardNodeMaterial` (the block's broken inside, 24 KB), 2 shadow pipelines (14.7 KB and 7.8 KB) | the block, first shown (`projectiles.hold`) |
| right after (ticks left 216) | **494-691 ms** | `LineBasicMaterial` at its end | still the GPU process; the main thread is busy 11 ms in the 691 ms |
| the next 0.3 s | 26-77 ms, five to six frames | none | not attributed (main thread idle; an 80 KB buffer and the crater texture are written here) |
| 4.0 s | no hitch | `MeshBasicMaterial` with the haze's 128×128 canvas texture | the haze (`liftView.ts:192`) |
| the aim's first frame | 21-29 ms | 3 × `MeshBasicMaterial` | guide dots, halo, landing ring (`liftView.ts:138-153`; `placeGuide`) |
| 0.11 s into the charge | **70-74 ms** | none in that frame | not attributed: main thread idle, no pipeline, texture or buffer made; first use only |
| 0.5 s into the charge | 36-38 ms | `MeshPhysicalNodeMaterial` (fragment 17.9 KB) | something first shown while charging; not identified by name |
| the hit | **77-90 ms** | `MeshStandardNodeMaterial_117` (20.9 KB), a new `MeshBasicMaterial`, 1 shadow; 1 s later 2 more shadows | the hit's effects: debris, the explosion flash (`effects.ts:17`), the first shadow of something new |

Which mesh each `MeshBasicMaterial` is was inferred from the order they are made in `LiftView`'s constructor and from when each first shows; the labels carry only a number.

The same on the Tower Case: 146 ms, 198 ms, **573 ms**, 96 ms at the end of the scene, 45 ms at the aim, **118 ms** at the charge, 94 ms at the hit. On the Car Dashboard: 143 ms, **1899 ms**, **617 ms**, 122 ms, 84 ms at the charge, 90 ms at the hit. 18 synchronous pipelines each time, no long task over 50 ms in any run.

The second lift in the same match (the other ant team), Desk: 300 frames of scene, 150 of aim, 55 of charge, 240 of flight, **none over 21 ms** in three runs (one run: two frames of 65-72 ms 1.7 s in, not reproduced). On the Tower Case the second lift stood on another ground: one **774 ms** frame 0.87 s in, with one synchronous `MeshStandardNodeMaterial` (27.6 KB): `LiftBlock.materials` cloned a drawn part's material it had not cloned before (`liftBlock.ts:64`).

CPU, first lift, first 1.5 s (`lift-desk-prof.txt`): the main thread is busy 191 ms. Inside the 1857 ms frame it is busy 82 ms, 14 ms of it building the block's materials (`getForRender` → `build`). Over the whole lift (14 s): `LiftView.update` 22 ms inclusive, `placeSight` 31 ms, `DrawnGround.rest` 41 ms, `LiftView.begin` **0.8 ms**.

**Root cause 1: the block's warm-up does nothing useful.** `LiftBlock.warm` (`liftBlock.ts:82-87`) makes a mesh at (0, -600, 0) and hands it to `look.compile` (`gpuStage.ts:424-436`), which adds it to the world's scene and awaits `renderer.compileAsync(object, camera, scene)`. Probed in a match (`compileprobe.mjs`), with a copy of a drawn mesh and a cloned material:

| Case | Pipelines made |
|---|---|
| A: the mesh at y = -600, as `LiftBlock.warm` has it | one, async: `Background.material`, 1 sample, `rgba16float`. **Nothing for the mesh**: it is outside the camera's frustum and `frustumCulled` is true, so three's projection drops it (`StandardDrawingPipeline.isCulled`) |
| B: the same mesh in view | async: its material for **1 sample, one `rgba16float` target** (the canvas's context, never used to draw the world); and, synchronously, a shadow pipeline and its material for 4 samples and two targets: `compile` leaves the mesh in the live scene while it awaits, so the next frame draws it for real |

So three things are wrong at once: (a) the warm mesh is culled, so nothing is compiled; (b) `compileAsync` called outside the scene's pass compiles for the renderer's current target, the canvas, while the world is drawn by `scenePass` into a 4-sample target with two attachments (`pass(scene, camera, { samples: 4 })` + `mrt({ output, emissive })`, `gpuStage.ts:199-204`), and the pipeline cache is keyed by that; `Stage.warm` gets this right by calling `scenePass.compileAsync(renderer)` and then compiling the shadow pass under the shadow material by hand; (c) the shadow pass is not compiled at all. The comment "compiled now, in the background: the first lift shows no hitch" (`liftBlock.ts:46`) does not hold. The same is seen in every lift run: 12-20 ms after the pick, one async `Background.material` pipeline for 1 sample, and 0.33 s later the block's pipelines, synchronous.

Even a working warm-up at `begin()` would be late for a cloned material: the block shows 0.33 s after the pick, and a shader of this size takes 0.4-3 s to compile in the background on a cold cache.

**Root cause 2: `LiftView`'s own meshes are never warmed.** Its constructor (`liftView.ts:138-196`) adds six meshes to the scene with `visible = false`. `Stage.warm` compiles what the scene pass would draw, so hidden meshes are skipped; each is compiled in the frame it first shows. The only place in the project that handles this is `itemViews.samples()` (`itemViews.ts:89`, `main.ts:2450`): one of everything, shown far below while the shaders are made. (Its samples sit at y = -300; whether they survive the frustum test depends on the camera at that moment. Not checked.)

**Root cause 3: a new material per use.** `LineFlashes.add` (`effects.ts:73`) makes a `LineBasicMaterial` per bolt, `ExplosionFlashes.spawn` (`effects.ts:17`) a `MeshBasicMaterial` per explosion, `ProjectileViews.sync` (`projectiles.ts:49`) one per projectile, and all are disposed afterwards. Each is a new pipeline request, synchronous, on every use (seen in the second lift too: `LineBasicMaterial_482`, `MeshBasicMaterial_484`). They are cheap when the shader module is already known to the driver, which is why the second lift shows no hitch, but they can never be warmed ahead: the material that will be drawn does not exist yet.

**Why it regressed.** It did not regress; it is new. The lift's scene (`4718dfc`, `16bb0b1`) added six meshes that are never warmed, and `2f5f2b9` the block's materials and a clone per ground, with a warm-up that was never measured to work.

**Leads refuted** (measured): `begin()` and its view searches (0.8 ms); `aimShot`'s search every quarter second (3.3 ms over the whole aim); `placeGuide` (4.1 ms); `keepAbove`; `placeSight`'s 150-step path (31 ms over 3.4 s, 0.15 ms a frame); the two shared point lights and the post-process uniforms (no pipeline is made for them; the lights exist from the start). The aim and the charge hold 16.7 ms once everything is compiled.

**Confidence.** Root causes 1 and 2: confirmed (pipeline log, the probe, first use against second use). The cluster of 26-77 ms frames after the block and the 70-118 ms frame at the charge: first use only, GPU side, cause not found.

### 3.3 Steady state, loading, and the rest

**Steady state** (`steady.mjs`, 8 s, 1600×900, headless):

| | Frames | Main thread busy | Draw calls (last pass) | Heaviest |
|---|---|---|---|---|
| Idle menu, Tower Case, HEAD | median 16.7, p95 16.8, p99 16.9 ms | 3.37 s of 8 | 388 | three's per-object work (`_renderObjectDirect` 2.3 s inclusive), the shadow pass 0.53 s, `ui/marchers.ts` `draw` (2D canvas) 0.19 s, `updateMatrixWorld` 0.11 s |
| Idle menu, Tower Case, `3d08078` | median 16.7, p95 16.8, p99 17.4 ms | 3.65 s of 8 | 549 | the same |
| Match, Desk, four teams (12 bugs) | median 16.7, p95 16.8, p99 17.2 ms | 4.44 s of 8 | 774 | `stage.render` 3.56 s (shadow pass 0.75 s, `updateMatrixWorld` 0.29 s, bloom 0.15 s), `BugView.update` 0.19 s of which `bendToGround` 0.12 s (`DrawnGround.hit` 0.09 s), `beeModel.wingsTo` 0.07 s |
| Match, Tower Case, two teams | median 16.7, p95 16.8, p99 17.1 ms | 3.54 s of 8 | 397 | the same shape |

No pipeline is made in any of these windows. `6dd3559` did what it says: the menu is a little cheaper than at `3d08078`, and nothing in it relates to either complaint. The main thread spends 7-9 ms a frame with the profiler on, most of it three's per-object bookkeeping (uniform updates, bindings, cache keys): it scales with the number of draws, which is where `mergeStatic` already helped. This leaves little room on a slower CPU; on the owner's PC it fits.

**Loading** (menu, Tower Case): the "loading" sign goes after 8.0 s; 14 synchronous and 254 async pipelines, 343 shader modules; frames over 50 ms add up to 4.9 s, the longest 1.27 s; long tasks add up to 3.4 s (the longest 1.26 s). The sign covers it, so nothing looks frozen, but the tab does not answer for over a second at a time. A match loaded directly (`?play=1`, Desk, four teams): 8.8 s, long tasks 2.6 s, the longest 1.49 s.

**Other things seen.**

- `LiftBlock.drawn` (`liftBlock.ts:20`) keeps a clone for every drawn material ever lifted from, keyed by the original. After a map change the originals are gone but the clones, their pipelines and the map's entries stay. Small, but it grows with every map and lift.
- `look.compile` re-parents the object into the live scene across an `await` (`gpuStage.ts:427-434`). A frame drawn meanwhile draws it (probe B). For `LiftBlock`'s hidden-away mesh this is harmless; as a general tool it is a trap.
- The first turn after a lift on the Car made four `MeshStandardNodeMaterial` pipelines synchronously (39 ms and 134 ms frames): something first shown at a turn's start. Not followed up; it supports the point of section 4 that a match's first-time objects are not warmed.
- The console logs `THREE.WebGPUBackend: copyFramebufferToTexture: Source and destination formats do not match (bgra8unorm, rgba16float)` at load and on some map changes. Not followed up.

## 4. The performance architecture

**Done well.**

- The core costs are off the main thread or bounded: meshing on a worker pool with transferred buffers, collisions against the density field, a fixed 60 Hz tick with interpolation, sound and music computed in workers.
- A real warm-up exists for a map: `scenePass.compileAsync`, the shadow pass compiled with three's own shadow material, `softFrames` for the pipelines that are keyed apart, the menus drawn alone meanwhile (`menuOnly`).
- Draw count and uploads were brought down with measurements (`mergeStatic`, the crater texture, `park`/`unpark`, the shadow map every second frame, `castLess`), and the numbers are written down in `ARCHITECTURE.md`.
- No allocations in the terrain's hot loops; the lift's per-frame code reuses its vectors.
- Debug hooks (`__debug`, `?perf=1`, `__renderer`) make all of this measurable from outside.

**Missing.**

1. **No rule that nothing may compile in a drawn frame, and no test for it.** The warm-up covers what is visible in the scene when `Stage.warm` runs. Everything that first shows later is compiled where it shows: the six meshes of `LiftView`, the block, explosion flashes, bolts, projectiles, whatever a turn's start shows. Only `itemViews.samples()` warms hidden things. The other special scenes (`bowScene`, `columnScene`, `broodScene`, `flockScene`, `honeyScene`, `gale`, `webs`, `burrows`, `scents`) were not measured here; they follow the same pattern (hidden meshes made in a constructor), so the same first-use hitch is likely in each. This regression came in with the commit that added the queue and was not seen there, because nothing counts synchronous pipelines.
2. **Three ways to compile, one of them wrong.** `Stage.warm` (right context, shadow pass, holds the world), `menu.warm` (the menu's pass), `look.compile` (wrong context, culled, no shadow, exposes the object). There should be one: "these objects will be drawn in the world; make their scene-pass and shadow-pass pipelines in the background, tell me when", used by the map, by every view at startup and by the block's clone.
3. **Flags set across an `await`.** `holding` is the state "the world must not be drawn". It is set and cleared inside async jobs, and a boolean cannot express two jobs. The owner of the state should be the caller's side of the queue: a counter raised at the call and lowered when the job settles (also when it throws; today a rejected `scenePass.compileAsync` leaves `holding` true for ever, and the world black).
4. **A map is made in one synchronous call.** `newMatch` runs the generator, builds every render part, draws canvas textures and merges geometry in one task of 0.3-1.0 s, on every map change and at every start of a match. The generator is pure and already worker-safe by the project's own rules (`terrain/` imports no DOM, no three.js); the mesh workers already hold a mirror grid. `setScenario` is main-thread work (three.js objects) but is not sliced: it could build one family of parts a frame, behind the shut menu colours, which hide the world anyway.
5. **No budget per frame for background work.** Three's `compileAsync` yields between materials, but one node build is 25-110 ms and several land in one task (0.23-0.41 s frames while the menu animates). There is no scheduler of the project's own that says "at most 8 ms of loading work per frame"; `softFrames` is a timer (120 frames), not a condition (until no pipeline is pending).
6. **New materials per effect** (root cause 3 of section 3.2): no pooling of the flash, bolt and projectile meshes, so their pipelines can never be warmed and are requested on every use.
7. **Nothing is kept across map changes on purpose.** A revisit is fast only because three's caches still hold the pipelines; the parts themselves (`setLayout` of each `*Parts`, the canvas textures of `carTextures.ts` and `deskParts.ts`) are rebuilt from nothing every time, which is most of the 0.3-1.0 s frame of point 4. The render parts of a map depend on the layout only; they could be kept per scenario and seed.
8. **Regression numbers are prose.** `ARCHITECTURE.md` records "longest frame 0.5-0.7 s", but no script in the repo measures it. The scripts of appendix C do; a small `npm run perf:map` and `perf:lift` that fail over a threshold would have caught both problems on the day they were made.

## 5. Recommendations

**P0: the owner's two complaints.**

| # | What | Expected gain | Risk | Accept when |
|---|---|---|---|---|
| P0-1 | Set `holding` when `warm()` is called, not inside the queued job; make it a counter, lowered in a `finally`. `gpuStage.ts:492-528`. | First-visit map change back to a longest frame of 0.56-0.87 s (measured with the experiment); a double change from 17.6 s to 1.1 s. | Very low: one flag. A warm-up that throws must still lower the counter. | `mapchange.mjs`: at most 4 synchronous pipelines per change; no frame over 1.1 s on any first visit; `doublechange.mjs`: no long task over 1.2 s. |
| P0-2 | Replace `look.compile` by a warm-up that compiles the given objects **in the scene pass's context and in the shadow pass**, with culling off for the while, without leaving them drawable in a frame (the object on a layer no camera draws, or the world held). Simplest form: a list of "samples" every view registers (as `itemViews.samples()` does), shown, un-culled, during `Stage.warm`, taken away after. Register: `LiftView`'s six meshes, the block with `[plain, inside]` and `[grain, inside]`, with `castShadow`. | First lift: the 127-140 ms, 1.9-2.1 s and 0.5-0.7 s frames gone on grounds of the terrain's own material; the aim's 21-45 ms frame gone. | Low to medium: the shadow-pass warm-up depends on three's internals (as `Stage.warm` already does). Check that nothing of the samples shows in the first frame. | `liftperf.mjs` on `pc-case`: zero synchronous pipelines between the pick and the release; no frame over 33 ms in the first 2 s of the scene, first use in a match. |
| P0-3 | The block's top over a drawn part: do not clone at `begin()`. Either (a) at the map's warm-up, clone every drawn part's material that can be stood on (the parts `DrawnGround` already indexes, its private `parts`) and warm the clones with the map; or (b) show the block with a ready material (`plain`, in the ground's colour) until the clone's pipelines are ready, then swap. | The 1.9 s / 0.77 s frame gone on the Desk, the Car, and on every new ground later in a match. | (a) more pipelines per map change (one per standable drawn material: a few seconds more of background compile on a first visit; measure). (b) a visible swap of the block's top in its first second on a cold cache. | `liftperf.mjs` on `desk` and `car`: zero synchronous pipelines from the pick to the release; no frame over 33 ms in the first 2 s; the second lift on another ground the same. |
| P0-4 | Warm the hit: one flash, one bolt, one projectile of each kind, the debris, among the samples; and pool them (one shared material per kind, opacity as a per-instance or per-object uniform) so the warmed pipeline is the one that is drawn. `effects.ts:17`, `effects.ts:73`, `projectiles.ts:49`. | The 77-134 ms frame at a first hit gone; no pipeline request per explosion. | Low. Opacity per flash needs a material per live flash or a node uniform per object. | `liftperf.mjs`: zero pipelines made from the release to 4 s after it, first and second use; no frame over 33 ms there. |

**P1: no frozen interface.**

| # | What | Expected gain | Risk | Accept when |
|---|---|---|---|---|
| P1-1 | A test that counts: after the warm-up of a match, play one turn of every weapon and special on a headless page and fail on any `createRenderPipeline` call (the wrappers of `instrument_page.js`). Run it as `npm run perf:pipelines`. | Finds the first-use hitch of every other special now, and keeps new scenes honest. | Needs a headless Chrome on the machine that runs it (as `npm run crosscheck` does). | The script exists and is green; the count of synchronous pipelines in a whole scripted match is 0. |
| P1-2 | Slice `newMatch` on a map change: the generator in a worker (it is pure; send back the grid's buffers), `setScenario` one family of parts per frame, behind the shut colours. Keep `newMatch` synchronous for a restart and for the tests. | The 0.3-1.0 s frame of every map change down to under 50 ms; a match's start too. | Medium: `newMatch` is called from many places and the match reads the terrain at once (`newTeams` drops the bugs). The async form must own the order: ground first, then the teams. Determinism is untouched if the worker runs the same generator with the same seed (the crosscheck proves it). | `mapchange.mjs`, Tower Case revisit: no frame over 100 ms; Car first visit: no long task over 100 ms. |
| P1-3 | Keep a scenario's render parts between visits (per scenario and seed; the canvas textures per scenario), instead of rebuilding them in `setLayout`. | A revisit's `setScenario` from 136-492 ms to a few ms. | Memory: the parts of six maps kept (geometry and textures). Evict the oldest. | `mapchange.mjs`, a revisit: `setScenario` under 10 ms in the profile. |
| P1-4 | Make `softFrames` a condition: stay in the background mode while pipelines are pending, and build the shadow materials' nodes during the warm-up (draw the shadow pass once into its map while the world is held), so the first frame of the world builds nothing. | The 0.23-0.31 s first frame of a new map gone. | Low. | `mapchange.mjs`, first visit: no long task over 50 ms after the map opens. |
| P1-5 | A frame budget for background compiles: wrap the queue so each job checks the frame's time before starting the next material (three's `compileAsync` takes `onProgress`; compile the map in a few groups instead of one call). | The three or four 0.25-0.4 s frames while a first-visit map compiles down to under 100 ms, with the menus animating. | Medium: depends on how three schedules inside one `compileAsync`. A first visit takes a little longer in total. | `mapchange.mjs`, first visit, with P1-2: no frame over 100 ms from the click to the open. |

**P2.**

| # | What | Expected gain | Risk | Accept when |
|---|---|---|---|---|
| P2-1 | Free `LiftBlock`'s clones when the map changes (`drawn.clear()`, dispose). | No growth per map and lift. | None. | The pipeline count after ten map changes with a lift each is that of ten without. |
| P2-2 | Find the two unattributed first-use stalls of the lift (after the block, at the charge) once P0-2 to P0-4 are in: if they remain, trace the GPU process (`chrome://tracing`, categories `gpu`, `gpu.dawn`). | Up to 118 ms. | None. | `liftperf.mjs`, first use: no frame over 33 ms from the pick to 4 s after the release. |
| P2-3 | Loading: the same slicing as P1-2 for the first map, and the fighters' warm-up in groups, so no task at load is over 200 ms. | The tab answers during loading (the longest task is 1.26-1.49 s now). | Low. | `steady.mjs`: longest long task at load under 200 ms. |
| P2-4 | `ui/marchers.ts`: its 2D canvas costs 0.19 s in 8 s of menu; draw it at 30 Hz or only where it changed. `bendToGround`: skip bugs that did not move. | About 3% of the menu's main thread; 0.1 s in 8 s of a 12-bug match. | Low. | `steady.mjs` busy time. |
| P2-5 | Measure in a visible window on the RTX 4070 at 2560×1440 with a warm and a cold shader cache (`?perf=1`), and write both in `ARCHITECTURE.md` beside the headless numbers. | Knows what the owner really sees. | None. | The numbers are in the doc. |

Order: P0-1 alone fixes the first complaint. P0-2 and P0-3 together fix the second; P0-4 and P1-1 keep it fixed for the other specials.

## Appendix A: map change, all runs

Frames over 50 ms as (end, length) in ms after the click. No profiler.

**HEAD `e073a5f`** (`node mapchange.mjs 5174 "Desk,Mini Fridge,Car Dashboard,Desk,Tower Case" 0`). Load: 14 sync and 254 async pipelines.

| Change | Open at | Longest | Sum over 50 ms | Sync / async | Frames over 50 ms |
|---|---|---|---|---|---|
| Desk (first) | 20450 | 14652 | 19492 | 24 / 12 | (4868, 4446) (19535, 14652) (19683, 148) (19930, 246) |
| Mini Fridge (first) | 6967 | 2776 | 6034 | 25 / 2 | (3201, 2776) (3319, 118) (6073, 2754) (6202, 129) (6459, 257) |
| Car Dashboard (first) | 21505 | 12014 | 20512 | 40 / 8 | (8565, 8139) (20597, 12014) (20704, 108) (20956, 252) |
| Desk (revisit) | 2331 | 859 | 1032 | 3 / 1 | (1280, 859) (1454, 173) |
| Tower Case (revisit) | 1560 | 325 | 325 | 0 / 0 | (744, 325) |

**`3d08078`** (port 5175). Load: 14 sync and 253 async.

| Change | Open at | Longest | Sum over 50 ms | Sync / async | Frames over 50 ms |
|---|---|---|---|---|---|
| Desk (first) | 7169 | 584 | 1760 | 3 / 33 | (1005, 584) (1280, 274) (1437, 137) (3716, 226) (3813, 67) (3898, 85) (4113, 139) (6519, 247) |
| Mini Fridge (first) | 4997 | 621 | 1158 | 2 / 29 | (687, 267) (1334, 621) (4372, 270) |
| Car Dashboard (first) | 7378 | 927 | 1954 | 1 / 50 | (1350, 927) (1647, 297) (2074, 405) (6746, 324) |
| Desk (revisit) | 2826 | 446 | 556 | 0 / 4 | (863, 446) (2111, 110) |
| Tower Case (revisit) | 1593 | 311 | 311 | 0 / 0 | (729, 311) |

**HEAD + `holding` set at the call** (port 5176; `fix-experiment.patch`).

| Change | Open at | Longest | Sum over 50 ms | Sync / async | Frames over 50 ms |
|---|---|---|---|---|---|
| Desk (first) | 6617 | 641 | 1970 | 3 / 33 | (1066, 641) (1239, 128) (3352, 326) (3703, 294) (4074, 345) (5992, 234) |
| Mini Fridge (first) | 4478 | 561 | 1181 | 2 / 25 | (669, 249) (1229, 561) (3862, 259) (5544, 112) |
| Car Dashboard (first) | 6504 | 867 | 1762 | 1 / 46 | (1292, 867) (1525, 233) (1919, 374) (2015, 56) (5875, 233) |
| Desk (revisit) | 2430 | 360 | 433 | 0 / 4 | (781, 360) (1694, 73) |
| Tower Case (revisit) | 1582 | 321 | 321 | 0 / 0 | (745, 321) |

HEAD, Desk first visit, the pipelines in order (ms after the click): 23 × `createRenderPipeline` for 4 samples and `rgba16float,rgba16float` between 865 and 1776 (fragment shaders 25.9-39.8 KB); 7 × `createRenderPipelineAsync` (the background, shadows) between 2120 and 2343, resolved after 17.3-17.5 s; the menu-only pipeline at 4882; 5 async shadow pipelines at 19745-19914, resolved after 0.65-0.71 s.

## Appendix B: Titan Lift, all runs

Frames over 25 ms as (end, length) in ms after the pick. HEAD, 1600×900.

| Run | First 1.5 s | Rest of the scene | Aim | Charge | Release and flight |
|---|---|---|---|---|---|
| Desk, first use, run 2 | (164, 127) | (2400, 2062) (2907, 503) (2980, 28) (3041, 37) (3068, 27) (4697, 26) | (7033, 29) | (9657, 70) (10076, 38) | (12223, 86) |
| Desk, first use, profiled | (162, 123) | (2196, 1857) (2897, 691) (3003, 39) (3034, 31) (3061, 26) (3203, 77) (3280, 77) (3334, 55) | (7018, 29) | (9626, 71) (10042, 36) | (12149, 77) |
| Desk, first use, run 4 | (166, 140) (204, 28) | (2260, 1918) (2770, 494) (2866, 30) (2947, 27) (2988, 27) (3027, 26) (3068, 26) | none | (9466, 74) (9880, 38) | (11999, 90) |
| Desk, second use, runs 2 to 4 | none | none; run 2: (1665, 72) (1730, 65) | none | none | none |
| Tower Case, first use | (167, 146) (537, 198) (1110, 573) | (5305, 97) | (5350, 45) (5410, 31) | (8022, 118) (8390, 37) | (10415, 28) (10516, 94) |
| Tower Case, second use (another ground) | none | (1670, 774) | none | none | none |
| Car, first use | (168, 143) | (2242, 1899) (2875, 617) (2938, 27) (2986, 29) (3033, 29) (6321, 46) (6456, 122) | none | (10042, 84) | (12020, 28) (12122, 90) |
| Car, second use (the same place) | none | none | none | none | next turn: (11924, 39) (12069, 134) |

Pipelines, Desk first use (profiled run; all synchronous unless said): 15 ms async `Background.material` (1 sample, `rgba16float`: `look.compile`'s only product); 168-176 ms 2 × `MeshBasicMaterial` + shadow; 330-346 ms `MeshStandardNodeMaterial_471` (v 2.7 KB, f 28.7 KB), `MeshStandardNodeMaterial_147` (f 24.1 KB), 2 shadows (f 14.7 KB, 7.8 KB); 2910 ms `LineBasicMaterial`; 4032 ms `MeshBasicMaterial` (haze); 6979-6980 ms 3 × `MeshBasicMaterial`; 9995 ms `MeshPhysicalNodeMaterial_399` (f 17.9 KB); 12055-12065 ms `MeshStandardNodeMaterial_117` (f 20.9 KB), `MeshBasicMaterial`, shadow; 13047 ms 2 shadows. Second use: `LineBasicMaterial` at 863 ms, `MeshBasicMaterial` at 10060 ms.

Lift code, CPU inclusive over one whole first lift (14 s, sampled at 100 µs): `DrawnGround.hit` 102 ms (mostly `bendToGround` of every bug, not the lift), `DrawnGround.rest` 41 ms, `placeSight` 31 ms, `LiftView.update` 22 ms, `placeGuide` 4.1 ms, `aimShot` 3.3 ms, `picture` 2.7 ms, `orbit` 2.7 ms, `lift` 2.1 ms, `begin` 0.8 ms.

## Appendix C: the scripts

All in `C:\Users\rjrso\AppData\Local\Temp\claude\e8142a3af76ba1fb\50f293f6-02ba-4864-b354-3f98a6a420c2\scratchpad\perf-review\` (a temporary folder: copy them into the repo, for instance `scripts/perf/`, to keep them). Run from that folder with the dev server up; every one starts its own headless Chrome with `--mute-audio`. Outputs of this review are beside them (`*.txt`, `out-*.json`, `*.cpuprofile`, which open in Chrome's DevTools).

| Script | What it does | How to run |
|---|---|---|
| `cdp.mjs` | Starts Chrome, connects over CDP, injects the instrumentation; `summarize()` for CPU profiles | (imported) |
| `instrument_page.js` | In the page: frame lengths, long tasks, every pipeline and shader module (sync or async, context), textures, large buffers, uploads; all in `window.__pf` | (injected) |
| `mapchange.mjs` | Map changes in the menu: frames over 50 ms, long tasks, pipelines, optional CPU profile per change and inside the longest frame | `node mapchange.mjs <port> "Desk,Mini Fridge,Car Dashboard,Desk,Tower Case" <profile 0 or 1> <tag>` |
| `doublechange.mjs` | Two changes in quick succession | `node doublechange.mjs <port> Desk "Car Dashboard" 1500` |
| `liftperf.mjs` | A Titan Lift, first and second use in one match: every frame with the match's state, pipelines, resources, optional CPU profile by phase | `node liftperf.mjs <port> <desk, pc-case or car> <seed> <profile 0 or 1> <tag>` (needs `bb.mjs` one folder up, for the placing) |
| `compileprobe.mjs` | What `stage.look.compile(object)` makes: culled, in view, then shown | `node compileprobe.mjs <port>` |
| `steady.mjs` | 8 s of the idle menu or of a standing match: frames, busy time, heaviest functions, and the load before it | `node steady.mjs <port> <menu or match> <scenario> <teams>` |
| `win.mjs` | CPU inside time windows of a saved profile | `node win.mjs <file.cpuprofile> <offset ms> <from,to> ...` |
| `fix-experiment.patch` | The one-line experiment of section 3.1 (not applied to the repo) | `git apply` in a worktree |
