# Bugs in the Box

Turn-based 3D artillery game that runs in the browser. Teams of "bugs" (ants, spiders, cockroaches, made-up creatures) fight inside electronic devices (the insides of PCs, speakers, fridges, guitars, microwaves, projectors...). The terrain is fully destructible and procedurally generated. Genre inspiration: Worms. **It is not a clone**: the bugs, scenarios, weapons and name are our own (see "Trademark" below).

Author: Ricardo (Marinha Grande, PT). Project priority #1: **the best possible performance**, regardless of the stack.

Current goal: **a PC demo first, as a proof of concept** (desktop browser, keyboard and mouse). Phones are a later concern: keep the on-screen pad and the measurement tools working, but do not let phone limits drive decisions for now. The default map is the large one (5×3×5 chunks, 160×96×160).

## Language

- **Everything in the repo is in English**: code, comments, docs (`README`, `docs/`, this file), UI text, commit messages and pull requests.
- **Chat with Ricardo is in Portuguese** (European Portuguese, "tu").

## Commands

```bash
npm install
npm run dev         # Vite with hot reload (http://localhost:5173)
npm run dev:lan     # same, reachable from a phone on the local network
npm run test        # Vitest: mesh integrity, determinism, carve, raycast
npm run typecheck   # tsc --noEmit
npm run build       # typecheck + production build into dist/
npm run bench       # CPU benchmark of the terrain pipeline (no rendering)
npm run golden      # rewrite the golden replays (only when the game is meant to change)
npm run balance     # the computer plays itself: who wins, each weapon's use (LEVELS=3,3, SPECIALS=wing-storm)
npm run crosscheck  # the same matches in Node and in a headless Chrome, bit for bit (dev server running)
npm run perf:map -- 5174 "Desk,Tower Case" 0   # map changes in the menu: frames, long tasks, pipelines (dev server on 5174, headless Chrome, muted)
npm run perf:double -- 5174 Desk "Car Dashboard" 1500   # two map changes in quick succession
npm run perf:lift -- 5174 desk 4 0   # a Titan Lift played with real keys, twice (desk, pc-case or car)
npm run perf:steady -- 5174 menu pc-case   # 8 s of the idle menu or of a standing match (`match desk ant,spider,cockroach,bee`)
npm run server      # the room server for online play (ws://localhost:8787)
npm run play -- 2   # the room server, the dev server and a browser window a player (its own profile): the online game on this machine in one command (`--fresh`, `--page=local`, `--mute`)
npm run load:online     # the room server under load: 200 connections, 50 rooms played by the computer, the loop's stall measured (a server of its own; about 4 minutes)
npm run hostile:online  # a hostile client against a room server of its own: frames, floods, every lobby message in every state by every role (7 to 12 minutes)
```

Before any commit: `npm run typecheck && npm run test` (the golden replays included: a change that must leave the game as it was must keep them; one that changes the game rewrites them with `npm run golden` in the same commit). Every change brings its tests: unit tests for pure parts, integration tests through a `Match`, regression through the golden replays. For changes in `src/terrain/` or the mesher: also run `npm run bench` and compare against the reference numbers below.

## Structure

```
src/
  terrain/            game core, NO dependency on three.js or the DOM (so it can move to a Worker/WASM)
    Terrain.ts          density grid + sample/normal/raycast/carve + set of dirty chunks
    mesher.ts           ChunkMesher: Dual Contouring (sharp) or Surface Nets (smooth) per chunk, + AO and pbr (no allocations in hot loops)
    region.ts           copy the samples one chunk needs in/out of the grid (what the mesh workers receive)
    noise.ts            deterministic noise, seeded PRNG
    shading.ts          per-vertex color from the material id (+ grass/rock for GROUND)
    materials.ts        material ids and their colours (visual only)
    sdf.ts              SDF primitives + stamps (add/cut into a shape's bounding box)
    scenarios.ts        scenario list: generator + background/fog
    generators/         one generator per scenario: pcCase (default), speaker, fridge, microwave, desk, car; bodies.ts (hidden bodies for drawn parts); parts.ts (shared fans, cables, ribbons, placement); keyboards.ts (key layouts and their relief); carPlan.ts (the car dashboard's shape and parts, shared with the render); types.ts (TerrainGenerator, SceneLayout)
  game/               gameplay, SAME purity rule as terrain/ (no three.js, no DOM)
    bug.ts              Bug: sphere physics against the field, fixed 60 Hz tick, discrete input
    field.ts            TerrainField (what gameplay may see) + surfaceDistance
    species.ts          species as data (physics numbers + body proportions)
    sides.ts            the sides a match may have (two to four): names and colours (data)
    classes.ts          classes as data: what a bug of a species may be in its team (modifiers, its own special, its own skill, perks, its look); a team's bugs each take one
    spawn.ts            dropNear: deterministic spawn search
    match.ts            Match: teams, turn flow (aim -> flight -> settle), wind, explosions, damage, events
    brain.ts            computer opponent: gives the match a player's input, tries shots with the game's own code (seeded, deterministic)
    projectile.ts       shells and grenades (gravity, wind, bounces)
    flock.ts            the bee's swarm that a player flies (Queen's Flight): steering, rings, what ends it; how the computer steers it
    items.ts            boxes on the map: how they come, fall and what they hold
    actions.ts          everything a bug can do as data (category, text, tags); what is kept, how many slots
    reactions.ts        what comes of two tags that meet (data)
    progress.ts         levels, experience, passives (data)
    build.ts            what bugs build (thick flat pieces): where they go (wall, bridge)
    weapons.ts          weapons as data (Solder Blob, Capacitor, Short Circuit, Soldering Iron; building and hiding; Burst; the species' own: Burrow, Web Shot, Web Bow, Egg Sac, Silk Swing (put aside), Ant Column, Titan Lift, Blackout Swarm, Wing Storm, Queen's Flight, Honey Fall); which special is played to at which level
    tuning.ts           the settings: every number a match is tuned by (weapons, species, passives, rules, physics), a frozen set a match takes
    math.ts             rotate2: deterministic rotation without sin/cos
    unit.ts             Unit: a bug in a match; its states (fuse, springs, web, shell, shelter...) are effects, read through its fields
    conditions.ts       those states as effect definitions with tags (data)
    abilities.ts        every weapon as an ability (cost in a side's pools, limit a turn, target, effects); the pools' names
    engine/             the linked engine (RPG style): attributes (base + modifiers, fixed order), effects (stacks, time), triggers (when X do Y, fixed order), registry; pure
  render/             three.js: stage (Stage interface, key light), ChunkRenderer (1 mesh per chunk), MeshWorkers (worker pool), BugView, DrawnGround (where a foot rests: the drawn parts, not their hidden bodies), FollowCamera, labels, projectiles, aim, effects
    gpu/                the renderer, WebGPU (TSL): terrain material + glow, atmosphere (fog, glass, backdrop), god rays + bloom post, dust compute, heat shimmer, LEDs; buildModels (what bugs build and hide in, as pure arrays), buildViews; heroes, heroDress, heroStage (the menus' fighters); mergeStatic (a map's still parts merged by material: fewer draws)
  debug/              shared hooks for every map: ?pose, ?flythrough, ?fly, ?perf, ?res, ?hud; camera views per scenario; perf log; captures
  workers/            mesh.worker.ts (runs the mesher on a mirror grid) + message types, build.worker.ts (the models of what bugs build), generate.worker.ts + generateProtocol.ts (a scenario's ground and layout, made off the main thread for the menu's map change), ticker.worker.ts (a tick each second for the online connection's clock); no three.js, no DOM
  audio/              sound, all computed (no files): dsp.ts and sounds.ts (recipes; pure, tested), sound.worker.ts (computes them), SoundEngine (Web Audio), GameSounds (match events and state -> sounds); reads the match, never changes it; music.ts (a theme per map as data, and its instruments; pure, tested), music.worker.ts, MusicEngine (stems that follow the match)
  input/              Controls (keyboard + on-screen pad -> MatchInput), picking against the density field, placing.ts (what is built follows the pointer)
  ui/                 DOM HUD; inventory.ts (quick slots, inventory), matchChat.ts (quick chat over an online match), profile.ts and species.ts (levels); pickers/ (a side's card, the options panel, what they pick with: the local setup and the online side are made of them); screens/ (the menus' screens: router.ts, Home, the online side's gate and hub, its Play page (Quick Match, Make a Room, solo, the rooms that wait) with the small Make a Room pane, lobby.ts (a room's lobby, the hub's Room page: being alone and its ways on, quick chat, the controls, Invite friends), friendsPage.ts (the hub's Friends page), friendsPanel.ts (the Friends button's dropdown: how each friend stands, Invite, Join), people.ts (Add friend, Block, Report by a player's name), adminPage.ts (the hub's Admin page, an admin's account only: reports, players (a search, a card, a password reset), the accounts in numbers, the server, its settings, the history with undo); Home and the local setup ask the server nothing)
  data/               the client's data, offline first: DataCache (memory, read at once) over a DataStore (IndexedDB via Dexie, or memory), an outbox and SyncEngine (any server, one merge rule `newer`); never imported by game/ or terrain/
  net/                online: the protocol (JSON messages), Lockstep (one input stream, each tick's from whose turn it is; the server's feed checks it), onlineSession.ts (the online side's one connection, protocol 2: hello, requests and their answers, the room as last told, reconnecting; its socket and clock handed in), session.ts (which server the online side talks to, a build fact, and the sessions kept, one per server origin), lobby.ts (a room's lobby as a pure state machine), chat.ts (quick chat's lines and limits, data), social.ts (friends: limits, presence, what the calls give, data), admin.ts (what an admin did, as the history keeps it, which of it an undo has a meaning for, what the admin's calls give, data); shared by the game and server/
  online/             the online side's glue, out of main.ts: onlineMatch.ts (OnlineMatch: one seat's side of a room's match over the session's connection, what comes in and goes out, the words of its status line), lobbyView.ts (the lobby as its screen shows it: seats, what may be pressed, Start's reason, what changed in words), texts.ts (the words for the server's refusals), finding.ts (finding a match in words: who is online, the list's rows and filters, being alone and its ways on, what is not standard, blocks and mutes), friends.ts (the account's friends, requests, invites and recent players as the game holds them, and their words), admin.ts (the admin page as its screen shows it: what a row says, what may be pressed, which actions ask first); no DOM, no three.js; status.ts (the line over the match)
  sim/                a whole match: MatchRecord (setup + inputs where they change + checkpoints), Recorder, replay without a screen, digests; pure (game + terrain, no DOM), the same in a browser, Node or a server
  bench/              benchmark shared between the in-browser button and scripts/bench.ts
  main.ts             glue: wires terrain, render, input and UI
server/               the room server (Node + ws), protocol 2 only: MatchRun (one match of a room: a seat a team, the match simulated here too, turn order and checkpoints checked), front.ts (the WebSockets: origins, addresses), Online (connections with an identity, their limits; Quick Match over the one pool of rooms, the list of rooms pushed, quick chat), LobbyRoom (a room with a lobby: `net/lobby.ts` decides, the server builds the setup, a MatchRun a match), limits.ts; social.ts (friends, requests by name and by email, blocks, reports: what each call may say); presence and invites in Online; names.ts and words.ts (one check for the names of accounts, guests and bugs: the form, a word list, the names kept, the folded key accounts are unique on); the admin's calls in api.ts (reports, bans, another name, draining, what the server measures of itself, players searched and a player's card, the accounts in numbers, a password reset; every one that changes something, and every reading of an email, written down, a history with undo); `npm run server`
tests/                Vitest + helpers (meshIntegrity, worlds, replay); golden/replays.json (whole matches, tick for tick); architecture.test.ts (layer borders)
scripts/bench.ts      Node benchmark; scripts/balance.ts: the computer plays itself, species and weapons compared (`npm run balance`); scripts/crosscheck.ts: matches recorded in Node played in a headless Chrome and back, bit for bit (`npm run crosscheck -- [port]`, dev server running); scripts/online-load.ts and scripts/online-hostile.ts: the room server under load and against a hostile client, each on a server of its own (`npm run load:online`, `npm run hostile:online`; scripts/online/: their client over a real socket and the scratch server)
docs/                 ARCHITECTURE.md, ROADMAP.md, IDEAS.md
```

Details and rationale in `docs/ARCHITECTURE.md`. Plan in `docs/ROADMAP.md`.

## Architecture decisions (do not revert without discussion)

1. **Density, not blocks.** The terrain is a grid of float values (negative = solid). It was designed for procedural generation and smooth visuals; blocks/voxels were ruled out.
2. **Dual Contouring / Surface Nets** for meshing, in 32³ chunks, same topology (one vertex per surface cell), so both are watertight and neighbouring chunks share boundary vertices identically (tested). Built scenarios use Dual Contouring (sharp edges, decided in Phase 4); natural terrain uses Surface Nets (smooth). Not Marching Cubes.
3. **Gameplay only talks to the terrain interface**: `sample`, `normal`, `raycast`, `carve`. Nothing outside `terrain/` knows about the mesher. This lets us swap the representation or move meshing to a Worker without touching the game.
4. **Collisions against the density field, never against the mesh.** Bugs and projectiles test `sample()`/gradient. Mesh colliders are expensive to rebuild after every explosion.
5. **Determinism by seed.** A shared map is just a number. In generation and game logic: **`Math.random()` is forbidden**, as are `Math.sin/cos` and anything else that varies between devices. Use `noise.ts` (integer hash) and `createRng`. (`Math.random` is only acceptable in the UI, e.g. the "random" button.)
6. **Turn-based multiplayer = send events** (shot, angle, power), not state; every client simulates the same. That is why the determinism above is critical.
7. **Performance first, measure before optimizing.** Planned order: Worker for meshing → (only if the benchmark demands it) WASM → (only if meshing is still the bottleneck) WebGPU compute shaders. See ROADMAP.
8. **Every map renders with WebGPU** (three's `WebGPURenderer`, TSL; it falls back to WebGL2 by itself where WebGPU is missing). There is no separate WebGL path.

## Conventions

- Strict TypeScript. Everything in English (see "Language" above).
- In hot loops (`mesher.ts`, `Terrain.carve/sample`, generators): no allocations, no per-iteration closures, no temporary arrays. Reuse buffers (see `ChunkMesher`).
- `src/terrain/` does not import three.js, the DOM, or anything from `src/render`, `src/ui`, `src/input`, `src/game`.
- `src/game/` does not import three.js, the DOM, or anything from `src/render`, `src/ui`, `src/input`. It sees the terrain only through `TerrainField` (it may use `createRng` from `terrain/noise.ts`).
- The render reads `match.events` and the game state; it never changes the game state. Randomness in effects is fine (render only).
- Gameplay runs in fixed ticks (`DT` in `game/bug.ts`), never with the frame time. Rendering interpolates between ticks.
- Allowed `Math` in `src/terrain/`, `src/game/`, `src/sim/` and `src/net/`: `floor`, `ceil`, `round`, `min`, `max`, `abs`, `sqrt`, `imul`. Not `hypot`, `sin`, `cos`, `pow`, `exp`, `log`, `random` (a test enforces this).
- Scenario parts must be at least ~2 cells thick, with gaps of at least ~2 cells: the grid has one sample per unit, and thinner parts melt into blobs.
- A new generator = one file in `terrain/generators/` that implements `TerrainGenerator`, starts with `terrain.beginGeneration()` and ends with `terrain.commitGeneration()`, plus an entry in `terrain/scenarios.ts`. It must be deterministic. Prefer SDF stamps (`sdf.ts`) for built shapes: they only touch each shape's bounding box.
- Any change to the mesher/terrain must keep the integrity tests green (zero open edges, >99% of faces facing outward, no degenerate faces).
- Anything a match can show is compiled during the map's warm-up. A view that keeps hidden meshes registers them with `stage.warmup.add(() => [...])` (the real objects, or samples with the same geometry, materials and shadow flags). Effects reuse pooled materials and never make a material per use. A material that can only be known later goes through `stage.prepare(...)` with a ready fallback until it resolves. In dev, a pipeline made in a drawn frame logs `[warm] ...` and counts in `__debug.pipelines.sync`; the console must stay clean of it.
- Do not commit `dist/` or `node_modules/`.

## Reference numbers (96×64×96, 18 chunks, ~100k triangles)

Measured on Node 22 in a cloud VM (one core). They serve as a regression baseline; re-measure on Ricardo's PC.

| | |
|---|---|
| Generate map | ~60–270 ms |
| Initial mesh (18 chunks) | ~30–80 ms |
| Explosion r=6 (carve + remesh of ~3 chunks) | mean ~5–7 ms · p95 ~9–18 ms |
| Remesh per chunk | ~2–3 ms |
| Bug step | ~0.5 µs per bug per tick |
| Tower Case (`pc-case`), 160×96×160 | generate ~70 ms · initial mesh ~220 ms (CPU, one thread) · explosion r=6 mean ~13 ms (on the workers) · GPU ~4 ms per frame at 2560×1440 (RTX 4070) |
| Studio Monitor (`speaker`), 160×96×160 | generate ~90 ms · initial mesh ~120 ms (CPU, one thread) · explosion r=6 mean ~8 ms (CPU bench); GPU ~3.5 ms per frame at 2560×1440 (RTX 4070) |
| Mini Fridge (`fridge`), 160×96×160 | generate ~55 ms · initial mesh ~200 ms (CPU, one thread) · explosion r=6 mean ~8 ms (CPU bench); GPU ~3.2 ms per frame at 2560×1440 (RTX 4070) |
| Microwave (`microwave`), 160×96×160 | generate ~30 ms · initial mesh ~150 ms (CPU, one thread) · explosion r=6 mean ~8 ms (CPU bench); a turntable quarter turn moves one grid cylinder (no interpolation); GPU ~3.6 ms per frame at 2560×1440 (RTX 4070) |
| Desk (`desk`), its own 320×96×160 (10×3×5, twice the scale) | generate ~130 ms · initial mesh ~150 ms (CPU, one thread) · explosion r=6 mean ~6 ms (CPU bench); GPU ~3.5 ms per frame at 2560×1440 (RTX 4070) |
| Car Dashboard (`car`), its own 320×128×160 (10×4×5, the desk's scale) | generate ~240 ms · initial mesh ~340 ms (CPU, one thread) · explosion r=6 mean ~7 ms (CPU bench); GPU ~4 ms per frame at 2560×1440 (RTX 4070) |
| Large map 160×96×160 (75 chunks, `?map=5x3x5`) | generate ~700–850 ms · initial mesh ~80–100 ms · explosion r=6 mean ~5 ms |

Target budget: one explosion must not exceed 1 frame (16 ms) on the main thread. Since Phase 3 meshing runs on workers: an explosion costs the main thread ~1–2 ms (region copy + geometry upload) on desktop, 1.8 ms on a Samsung S23 Ultra. Render target: 60 fps on desktop and phones (the S23 Ultra, high-end, holds it: p95 16.7 ms; a mid-range phone is still to be measured).

## Trademark

"Worms" is a registered trademark. Do not use the name, characters, iconic weapons (e.g. Holy Hand Grenade, Banana Bomb), sounds or art from the original game. Our bugs, weapons and scenarios are original.

## Current status

Phase 0 done: destructible SDF terrain prototype (click to explode, seed, benchmark). Phase 1 done: a controllable bug (ant, spider, cockroach) that walks, jumps, falls into craters and dies off the map, with a follow camera. Phase 2 done: local hot-seat matches (Red Ants vs Blue Spiders, 3 bugs each), turns, wind, 4 weapons, damage, knockback, fall damage, on-screen pad for mouse and touch. Phase 3 done for PC: meshing runs on a Web Worker pool, live performance readouts, the large map (5×3×5) is the default and runs at 60 fps on desktop; WASM and LOD not needed for now. Phone work is postponed (see ROADMAP). Phase 4 in progress: SDF stamps, materials, Tower Case (`pc-case`, the default; it replaced the first themed scenario, Inside a PC, now removed) on the new WebGPU render path with shared debug hooks and review tooling, Studio Monitor (`speaker`), a speaker opened up on a desk, Mini Fridge (`fridge`), a bar fridge with its door open, fought over on its shelves, Microwave (`microwave`), a microwave with its cover off whose glass turntable turns between turns, Desk (`desk`), the owner's real desk at twice the scale on its own larger map, and Car Dashboard (`car`), the owner's car with the ignition on and its glove box open, on its own map. The menu has a cinematic camera for every map. Spiders have their own ability (Web Shot and a thread, `render/webs.ts`; the Web Bow, a special attack with a cinematic scene, `render/gpu/bowScene.ts`), ants theirs (Burrow: charged for its length, down under the ground and up further on, `render/burrows.ts`; the Ant Column, a steered march with its own scene, `render/gpu/columnScene.ts`; the Titan Lift, a block of the ground torn out (the hole made as it comes free), held over its head and thrown, with a scene of its own, `render/liftView.ts`, the block of the very stuff it is torn from, `render/liftBlock.ts`; a team takes one special, picked on its setup card, `?specials=titan-lift,`), cockroaches theirs (Hard Shell; the Blackout Swarm, called in the dark onto a marked spot, `render/gpu/broodScene.ts`; the Wing Storm, a gale that sweeps a cone of bugs away, `render/gale.ts`). Special attacks have to load (a card per team, `ui/skillCard.ts`; `Match.skill`). The setup screen picks the map, how many teams (2 to 4), each team's species (`?teams=ant,cockroach`), who plays it, a player or the computer (`?players=human,normal`), and the rules (`?size=3&turn=30&wind=1`). Sound effects and ambience are in, all synthesized (`src/audio/`). Music too (a theme per map). A setup screen comes first (two large animated fighters over the live map; `ui/setup.ts`, `render/gpu/heroes.ts`), and an end screen last; `?play=1` goes straight to the match. Boxes with items turn up on the map (`game/items.ts`). Bees fly, and have theirs (Queen's Flight, a swarm the player flies through rings of pollen, `render/gpu/flockScene.ts`; Honey Fall, a comb dropped on a marked spot whose honey holds the enemies and which fire hardens into caramel, `render/gpu/honeyScene.ts`). Building and hiding are in (a wall, a bridge and a shelter of each species' own). Every bug has 100 health; species differ by toughness. A linked engine (`game/engine/`) carries attributes, effects, triggers, abilities, reactions between tags and settings (119 of them, on the debug menu's settings page); levels and passives go through it, and a species' second special is played to at level 3. A team's bugs each take a class of its species (`game/classes.ts`, picked on the setup card); the ant classes have their own skills (Grip, Scaffold, Scent Trail, `render/scents.ts`) and perks, and so do the spider classes (Tripwire, Pounce, Dragline; wider webs, venom, clinging) the cockroach classes (Play Dead, Bodyguard, Glide; scavenger, heavy, soft landing) and the bee classes (Nectar Share, Alarm, Hum; gatherer, last stand, quick wings). A match has two to four teams, every one on its own (`game/sides.ts`; a Teams stepper on the setup, `?teams=ant,spider,cockroach,bee`; online, a seat each). Whole matches are records (`src/sim/`), checked bit for bit across Node and Chrome; online matches run in lockstep through the room server (`server/`, `src/net/`), with a pause box, reading time and a spectator view. The player's data is kept in the browser first (`src/data/`, Dexie). The spiders' second special is the Egg Sac (bowled along the ground and steered as it rolls (as the Ant Column), a ball of silk that unwinds as it rolls, made standing on its hind legs; it bursts on the first enemy it meets or where its thread runs out, into six spiderlings that run to the enemies near it and bite, with venom; the jumper's own, `render/broodLings.ts`). Gags to laugh at: Dizzy (a hard blow swaps a bug's turn keys for 5 s of its next turn, stars round its head, `render/dizzy.ts`), the Balloon (a shot ties one to a bug, which floats up and falls when it pops, `render/balloons.ts`), the Pollen Puff (a cloud that makes bugs sneeze in their next turn, a charged shot going off as a dribble, `render/pollen.ts`) and the Decoy Box (a box like any other; a boxing glove on a spring in the face of the enemy that opens it, `render/gotcha.ts`); a gag box holds one. The Silk Swing, tried first, is put aside (`off` in `weapons.ts`: its code and tests stay, a team that names it still plays it; see IDEAS). Next: the rest of the mechanics; hosting comes last. See `docs/ROADMAP.md`.
