# Roadmap

Each phase must end with something playable or measurable. Do not move on to the next one without green tests and benchmark.

## Where it stands

A PC proof of concept: six maps, four species with their own traits, defences and specials, building and hiding, boxes, levels and passives, a computer opponent, local and online matches (a room server, lockstep, checked by the server), all synthesized sound and music. Under it: a linked engine (attributes, effects, triggers, abilities, reactions, settings), whole matches as records checked across clients, the player's data in the browser first.

**Next**, in this order: the gags are in (Dizzy, Balloon, Pollen Puff, Decoy Box; the critic at 9.5 for each: a decoy is peeked into before its glove comes, a sneeze's lost shot sits a moment before it goes off, a dizzy turn starts on a still view that shows the key pressed and the way it went); the computer plays them where they pay (a balloon by where the wind would carry its bug and how it would fall, pollen by the enemies in it, an edge behind them and a loaded special, a decoy where an enemy would walk to it; more on easy; under a balloon of its own it shoots from up there or pops it: about 0.2 balloons, 0.1 clouds and 0.7 decoys a match, the species as they were); a decoy's bite is a cockroach that leaps out at the face, bites (CHOMP!, its harm as its jaws close) and drops back in; the species are even at level 1 and at level 3 with the first special (49 to 52% each, in 360 matches: spiders were at 39% once a decoy no longer cost the others their shot, and are now tougher, 120); at level 3 with the second specials too, once the Wing Storm reaches 22, not 28 (cockroaches 58% to 53%); then the rest of the systems and mechanics (more settings, music-driven scenery). Hosting the room server is one of the last steps.

## Phase 0 · Terrain (done)
- [x] Density grid + chunked Surface Nets
- [x] Deterministic procedural generation from a seed (`floatingIslands`)
- [x] Carving with spheres, re-meshing only the affected chunks
- [x] Mesh integrity tests, CPU benchmark, HUD with timings

## Phase 1 · First bug (done)
- [x] Generic bug (an ant made of spheres/cylinders), with proportions configurable for other species (ant, spider, cockroach)
- [x] Movement against the density field: walk on the surface (normal/gradient), jump, fall
- [x] React to craters (falls if the ground disappears); dies when leaving the map
- [x] Camera that follows the active bug
- [x] Tests: bug settles on the ground, does not pass through walls, falls after `carve`

## Phase 2 · Turns and weapons (done)
- [x] Turn manager, teams, health and damage (local hot-seat: two players on one device)
- [x] Ballistic projectiles with wind; explosion = `carve` + distance-based damage and knockback; fall damage
- [x] 4 original weapons: Solder Blob, Capacitor, Short Circuit, Soldering Iron (see IDEAS.md)
- [x] Usable 3D aiming (keyboard, plus an on-screen pad for mouse and touch): camera that follows the projectile and does not get hidden behind islands, aim direction pointer
- Not done yet: turning the bug by dragging on a touch screen (the right mouse button does it on PC), a computer opponent, an editor for teams' names

## Phase 3 · Performance (done for PC)

Goal now: a PC demo first, as a proof of concept. The phone items below are postponed, not dropped.

- [x] Meshing in a Web Worker pool (removes the ~16 ms spikes): main thread ~1–2 ms per explosion
- [x] Live measurements on screen: frame time (fps, p95, worst), remesh cost on the main thread and on the workers, time until on screen; `?mesh=main` to compare; `npm run dev:lan` to open the game on a phone
- [x] Measure on a high-end phone: a Samsung S23 Ultra (Chrome) holds 60 fps (p95 16.7 ms), remesh 1.8 ms on the main thread, map generation ~150 ms once per match (numbers in ARCHITECTURE.md). Frame budget: 16.7 ms per frame, of which an explosion may use at most ~2 ms on the main thread
- [x] WASM: not now. Meshing is off the main thread and costs it < 2 ms; nothing measured points at JS as the limit. Revisit if a larger map or the mid-range phone says otherwise
- [ ] Later (phones): measure on a mid-range phone too (the S23 Ultra is high-end)
- [ ] Later (phones): find the rare frame spikes (~58 ms) seen on the phone
- [ ] Move map generation off the main thread (~350 ms on PC for the large map), if the pause at match start becomes a problem
- [x] Larger maps: 5×3×5 is now the default (`?map=3x2x3` for the small one) (75 chunks, 160×96×160, ~340k triangles). The generator scales the number of islands with the floor area. On desktop: 60 fps, explosions cost the same as on the small map, generation ~350 ms and initial mesh ~120 ms in the browser
- [ ] Later (phones): measure the large map on phones
- [ ] LOD for distant chunks: not now. Desktop draws ~340k triangles at 60 fps
- [x] Camera: when terrain hides the bug it first rises (up to ~60° above the player's angle) to look over it, and only comes closer if that is not enough

## Phase 4 · Procedural scenarios
- [x] Library of SDF primitives (sphere, box, rotated box, cylinder, capsule, torus) and boolean stamps (union, smooth union, subtraction), written only into each shape's bounding box
- [x] First themed scenario: the inside of a PC (motherboard, traces, CPU cooler and fan, RAM, graphics card, PSU, capacitors, chips, cables as bridges); later replaced by Tower Case, now the default, and removed
- [x] Palette/shading per scenario: a material id per sample, a colour per material, and a background and fog colour per scenario; scenario picker in the menu (`?scenario=`)
- [x] Visual quality, step 1: shadows, image-based light and reflections, per-material roughness/metalness, ambient occlusion from the field, ACES tone mapping; design rule of at least ~2 cells for every part and gap
- [x] Visual quality, step 2: sharp edges with Dual Contouring for built scenarios (normals from the most linear neighbouring cell), hard-edge shading; Surface Nets stays for natural terrain
- [x] Tower Case (`pc-case`): a gaming tower on its side under a glass panel (AIO cooler, vertical GPU, RGB RAM, VRM heatsinks, PCIe slots, audio corner, Wi-Fi and LAN, rear I/O, SATA drives and a drive cage on the PSU shroud, rear exhaust fan), on the new WebGPU render path (height fog, god rays, bloom, glass, dust compute, heat shimmer, RGB that cycles); shared debug hooks (`?pose`, `?flythrough`, `?fly`, `?perf`, `?res`) and visual-review tooling for every later map
- [x] Studio Monitor (`?scenario=speaker`): a speaker opened up on a desk, the woofer's back as the central hill, the port as a drop into the void, the amp plate on the desk, a screwdriver as the ramp; visual-critic loop to "none"
- [x] Mini Fridge (`?scenario=fridge`): a bar fridge in a kitchen corner, door open; levels (glass shelf, wire rack, ice box, top, door bins) joined by ramps (a chopping board, a cucumber, the ice box flap); bugs spawn on any level; visual critic to "none", detail critic to "accept"
- [x] Microwave (`?scenario=microwave`): a red retro microwave with its cover off on a marble worktop; the glass turntable turns a quarter between turns, carrying the bugs on it (lossless grid quarter turns); visual critic to "none", detail critic to "accept"
- [x] Desk (`?scenario=desk`): the owner's real desk from photos (an L-shaped standing desk, three curved monitors and two laptops with pictures on them, keyboards, vertical mice, two studio speakers, a bottle, small things, cables), at twice the scale on its own 10×3×5 map (`Scenario.mapSize`) so the bugs keep their size; visual critic to "none", detail critic (macro close-ups against the owner's photos) to "accept"
- [x] Car Dashboard (`?scenario=car`): the owner's car from photos and a video, door to door, ignition on (lit instruments, flashing hazard button, the radio behind its cracked glass, a phone with a map), the steering wheel, the open glove box with its papers, on its own map (10x4x5)
- [x] Cinematic camera in the menu, for every map (the scripted flight, with pause, skip and restart)
- [x] Pause in a match (Esc or the HUD's button): continue, restart the match, or leave it for the menu
- [x] Building and hiding: a wall, a bridge and a shelter of each species' own, limits per kind and in all, the hand in three parts; the other ideas one prototype at a time (IDEAS); boxes that give more
- [ ] Abilities per species: spider done (Web Shot, the thread, Web Bow, Egg Sac; the Silk Swing put aside, in IDEAS), the ant's done (Ant Column and Titan Lift, its own Burrow; Acid Charge and Lightning Mandible for later, in IDEAS; a team takes one special, picked on its setup card; the second unlocked by playing, at level 3); the cockroach done (Hard Shell, Blackout Swarm, Wing Storm; the other ideas in IDEAS); the bee done (flight, Queen's Flight, Honey Fall; Honey Bomb and Dripping Comb, other ways of it, in IDEAS); each team's species is picked in the menu
- [ ] Classes: several bugs of one species, of different classes, in a team, each with its own numbers, look and skills (skills by species + class). Step 1 done: `game/classes.ts` (three classes a species, the plain one first: no change), a unit's class (`Unit.cls`) puts its modifiers on its numbers, a class may bring its own special (`Match.specialOf`), the computer and the slots use it, records and replays carry each team's classes, `?classes=` for testing. Step 2 done: the setup card's squad row picks each bug's class, a computer takes a mix, a class's bug is sized and named for it. Step 3, ants done: each ant class has its own skill and perks (worker: Scaffold, builds without the works, one more item; soldier: Grip, guards its allies from blasts; scout: Scent Trail, one more Burst), the computer uses them, `CLASSES=` in the balance. Spiders done: weaver, Tripwire and wider webs; hunter, Pounce and venom; jumper, Dragline and clinging. Cockroaches done: scuttler, Play Dead and scavenger; shield, Bodyguard and heavy; flyer, Glide and soft landing. Bees done: forager, Nectar Share and gatherer; guard, Alarm and last stand; drone, Hum and quick wings.
- [ ] A model of its own for every class of every creature (twelve: three classes for each of the four), not only a size; for now a class only changes the size (`look.scale` in `game/classes.ts`)
- [ ] Customising bugs once they have models of their own: hats, backpacks, sneakers, scarves, glasses and more, as rewards (looks only)
- [x] Matches of 2, 3 or 4 teams, every one on its own (the last with bugs left wins): `game/sides.ts` (Red, Blue, Green, Gold: names and colours), a Teams stepper on the setup (three or four: compact cards, two on each side; the fighters spread across), the HUD's bars two on each side of the clock, the bugs dressed in four palettes, the end screen, the room online with a seat for each team, `FFA=1` in the balance (four species in one match), a four-team golden replay. Alliances (2 against 2) later

## Settings and admins (begun)

- [ ] One registry of settings (id, value, unit, range, what it does), by module, instead of constants spread over the code: limits, times, speeds, damage, texts (**begun**: `engine/settings.ts`, `game/tuning.ts`: 99 settings: the weapons' damage, blast and arcs, the Wing Storm's reach and push, the Honey Fall's reach, honey and rounds, the species' toughness, walk and jump, the passives' numbers, and the rules of falls, knockback, getting away, wind, specials' loading, webs, the Ant Column, the brood, the Burrow, honey (the held charge, pulling free, caramel, the comb's wind) and the boxes; and the physics of bugs and shots: 99 in all)
- [x] The client's data, offline first: IndexedDB (Dexie) under a cache, an outbox and a sync engine for any server (`src/data/`); the old `localStorage` values brought in
- [x] A match takes a frozen, numbered set of settings (as it takes a seed): every client must simulate with the same (`MatchOptions.tuning`, its hash)
- [x] A local settings page, in development (the debug menu's **settings**): every setting by group, search, changed marks, back as shipped, export and import; the set is kept in the browser and the next match takes it
- [ ] The admin page behind a server, with accounts and roles, history and undo, editing a set live (numbers of the simulation from the next match on; looks, sounds and texts at once) (**begun**: the hub's Admin page, for an account the server says is an admin: reports, players (searched by a part of a name or of an email, banned, a ban lifted, renamed, a password reset), the accounts in numbers, the server's numbers and its restart, the server's own 42 settings by group, and a history of every admin action with undo where that has a meaning. **Left**: roles (there is only "admin", named in `ADMINS` at the server's start), and the live set: editing the game's 119 simulation settings from the server, for the next match on)

## One linked engine, RPG style (begun: one list of actions with tags, quick slots, an inventory, kept items, levels and passives, the first tags that meet)

Everything that affects something else goes through the same five pieces, as data in the settings registry:

- **Attributes** of a bug: a base and modifiers (health, speed, jump, damage, defence, luck)
- **Effects**: states with a duration, stacks and rules (held, burnt, wet, sheltered, overclocked)
- **Triggers**: "when X, do Y" (hit, box opened, turn begins), in a fixed order, so every client simulates the same
- **Abilities**: attacks, specials, building and hiding in one format (cost, charge, limit, target, effects); limits become resources that items and levels change
- **Progression**: what stays between matches (experience, levels, skills chosen, items kept); it enters a match at its start, like the seed
- **Tags** (fire, electric, silk, wax, resin, metal, wet) link them: a rule looks at the tag, not at the weapon's name

Order: 1 the base, the game unchanged (whole matches compared tick by tick; **done**: `src/game/engine/`, golden replays) · 2 items, shelters, webs and shell moved over, one at a time (**done**: `conditions.ts`, `unit.ts`) · 3 every attack in the one format (**done**: `AbilityDef`, `Resources`, `abilities.ts`) · 4 tags and the first five combinations (**done**: `Reactions` in the engine, reaching bugs' effects; the first five on bugs: fire burns a web free, fire burns silk and wax shelters, blasts shatter chitin shelters, a whole shell insulates, silk tires swarms) · 5 the local settings page (**done**: `ui/tuning.ts`, the debug panel's settings) · 6 progression (**done**: passives as modifiers and triggers, their numbers in the settings, the second special unlocked at level 3, growth set for testing).

Decided: the species evolves, per player · levels give options, not strength · interactions reach one's own team too.

## Backlog (from playing)

- [x] **Burst** (every species, twice a match, once a turn, also while getting away): it throws itself along its aim, far and fast, and lands softly; the computer uses it too, and lays bridges
- [x] **Mini-map**: the ground from above, turned with the view, the bugs by team, the boxes
- [x] Perks for the mini-map, one for every class (`game/mapSight.ts`, drawn by `ui/minimap.ts`): some keep off the enemy map (a scuttler that did not shoot in its last turn, a flyer after a glide), a shield shows as two blips; some show the hidden near them (soldier 15, scout 25, drone 12, a jumper from up high) or by what they did (in a web, moved last turn, hurt an ally); and some show more (box contents and decoys, boxes on their way, webs, loaded specials). What is drawn, not a rule
- [ ] Reading time over the network: the pause is an event of the match's, with its limits
- [x] **Explosions like the builds' holes**: every crater uneven, its own shape for the place (deterministic, the same in the simulation and in what is drawn over the terrain), its walls the material's broken inside (matte), and lumps of the ground thrown out round it
- [x] **Burrow and the ground**: the tunnel keeps solid ground under it (it runs shallower under thin ground, ends short where the ground gives out, and cannot start on a thin top); hard materials (metal, marble, ferrite; `HARD` in `terrain/materials.ts`) cannot be dug, and blasts still break them; the tunnel stays a part of the map: bugs walk in at either mouth and through it by their own physics (its ways down and up gentle, their tops open cuts; a bug in it drawn gently to its middle line), seen from above with the ground over it seen through
- [x] Burrow, later: the computer using tunnels (it digs in its head eight ways at three lengths, and goes under what stands between when the far end is much better; out there it thinks again); the microwave has nothing an ant can dig (all metal and marble)

## Phase 5 · Multiplayer
- [x] Deterministic simulation validated across clients (same seed + same events = same map): a match as a record (`src/sim/`: setup, inputs where they change, checkpoints), every match recorded and kept, `npm run crosscheck` (Node and Chrome, bit for bit); Firefox and Safari still to check
- [x] Turn-based room server; map sharing by seed/link (`server/`, Node + ws: rooms by a code and a link, lockstep inputs, turn order and checkpoints checked by the server's own simulation, seats that come back; **Online** on the setup screen)
- [x] Reading time and pauses over the network: the other is told why the match stands still and for how long; online, the pause holds the match only on one's own turn, from a reserve; the limits are settings (kept by each client for now)
- [x] The server keeps the clock: the seat whose turn it is, gone for 10 s or silent for 12 s beyond what it may hold the match for (reading, pause: the match's limits, kept by the server too), is played by the computer till it comes back with its token; the others are told (`standIn`). `npm run e2e:online` checks it in real browsers (`LEAVE=40`)
- [x] Accounts: a name and a password, or Discord (once the server is given an application); sessions; a profile with the names a player gives its bugs, used in their matches, online too (the settings page's Account tab)
- [x] A player's growth the server's to check: online, an account plays with the level the server's experience gives it (the passives it brings, only as many as that allows; no carried items), and gets its experience from the matches the server played itself
- [x] Matches kept and rated by the server: ranked rooms (confirmed accounts, the rules as shipped), places, each side's numbers, Glicko-2 overall and per species by pairs, a daily limit against the same player, leavers last; the numbers are the server's settings, an admin's to change (`/api/admin/config`)
- [ ] Accounts, decided: a name and a password, and Discord, for now; the server keeps its data in SQLite (one file), behind an interface of its own so PostgreSQL can take its place later; ratings by Glicko-2 (a rating and how sure it is: a new or rare player moves fast and moves the others little; in a match of three or four, every pair counts as a game)
- [x] Rankings: ranked rooms, the Rankings page (overall, each creature, a player's page with its last matches), results on the end screen
- [x] Goals online (`server/goals.ts`, `src/ui/goalsPage.ts`): daily goals (three a UTC day, one swap) and weekly ones (three a UTC week, from Monday), a quest of five steps per creature, achievements; counted by the server from the matches it keeps (solo ones too). They give boons for some games (only in matches that are not ranked: one more use of each gag, a Flux Patch more, a second double build), titles, badges and name colours (shown on the rankings); a player level (1 to 50) from all the experience. The numbers are the server's settings
- [ ] Still to come online: a back-office page (the admin API is there); more to customise a team (hats, backpacks... once the classes have models)
- [ ] Host the room server (the owner's VPS, behind its proxy with TLS): one of the last steps, once the game's systems, engine and mechanics are done. When it goes live: a Discord application (its redirect `https://<server>/api/auth/discord/callback`; `DISCORD_ID`, `DISCORD_SECRET`, `DISCORD_CALLBACK`), the Resend key and a sending address of a domain set up there (`RESEND_API_KEY`, `MAIL_FROM`), the game's own address for links (`GAME_ORIGINS`), the accounts' file kept and backed up (`DB`); try a real sign-in by Discord and a real email
- [ ] Asynchronous mode (play when you can)
- [ ] Ready as a PWA (installable, a manifest and icons, a service worker that keeps the game for offline play against the computer)

## Phase 6 · Audio and polish
- [x] Sound effects: every weapon, the bugs, the turns, both special attacks' scenes, an ambience and an echo per map; all computed in code (no audio files)
- [x] Skill loader: special attacks load (by turn, damage done and taken) on a card per team
- [x] Computer opponent (`game/brain.ts`): easy, normal, hard; either team, or both
- [x] Music: a theme per map, computed in code, in three layers that follow the match
- [ ] Scenario elements that react to the beat (`MusicEngine.beat`)
- [x] Setup screen (map, species, specials, players, rules, online), end screen, pause box
- [x] A settings page for players outside the debug menu (`ui/settingsPage.ts`: the gear on the setup screen, Settings in the pause box): sound, keys (and the mouse aim turned round), the view (a wall in the way, its turning speed, shaking, gags up close), the picture (its resolution, full screen, frames a second); kept in the client's data (`ui/playerSettings.ts`)
- [ ] Acceptance tests on real browsers and devices

## Open questions
- Final name, art/visual style of the bugs, license.
- The room server is Node + `ws` (it runs the game's own simulation to check matches); the stack for accounts and the admin backend is still open.
