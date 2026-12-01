# Ideas

Living brainstorm. Nothing here is decided.

## Scenarios (inside devices)

From the initial brainstorm: PCs, phones, power stations, audio interfaces, speakers, guitars, basses, fridges, microwaves, projectors... "so many things". The game's name (*Bugs in the Box*) is generic on purpose: it works for any "box".

How to compose each one from SDF primitives + noise (suggestions):

| Scenario | Terrain | Elements |
|---|---|---|
| Inside a PC (built in Phase 4 as Tower Case) | PCB as the base platform, with raised traces | heatsinks (combs of fins), capacitors (cylindrical towers), fans, cables as bridges |
| Speaker | the driver cone as a basin | resonance box, grille, terminals |
| Guitar / bass | the neck as a long bridge | frets as steps, strings as thin obstacles, pickups |
| Fridge | shelves as floors | drawers, fan, food (!) |
| Microwave | turntable plate | light, grille, waves as a hazard |
| Audio interface | panel with giant knobs | potentiometers as towers, VU meters |
| Projector | lens, fan, lamp | light beam as a danger zone |
| Phone / power station | screen as a plain, batteries as pillars | USB ports as tunnels |

## Bugs

Ants, spiders, cockroaches and made-up creatures. Technical idea: one configurable base model (length, number of legs, head size, color) to generate different species without modelling each one by hand.

Special abilities per species (for when each bug gets its proper treatment; to tune later):

- **Spider:** spins webs. A web can trap enemies, or let the spider lower itself safely from a tall drop on a thread instead of falling (no fall damage).
- **Ant, Burrow (in the game):** charged like a shot for its length (7 to 20), it digs down into the ground before it, goes along under the surface and comes up further on, the way it faces. Spoil round both holes, a heaved ridge over the tunnel, dust as it goes. Three a match, once a turn; the turn goes on.
- **Cockroach, Hard Shell (in the game):** the first blow that would kill it leaves it at 1 health, once a match, and cracks its shell. Leaving the map still kills it.
- **Cockroach, Glide:** it opens its wings in the air and glides: no fall damage, and the wind carries it.
- **Cockroach, Flatten:** it presses itself against the surface until its next turn: half damage, and blasts do not throw it.
- **Others:** to be defined, each with an ability of its own.

Special skills as attacks, each with its own attack animation (a skill is a weapon only that species has):

- **Egg Sac (spider, in the game):** bowled along the ground and steered as it rolls (as the Ant Column), a ball of silk that unwinds as it rolls, made standing on its hind legs; it bursts on the first enemy it meets or where its thread runs out, into six spiderlings that run over the surfaces to the enemies near it and bite, with venom.
- **Silk Swing (spider, put aside):** a thread shot up to a ceiling or a ledge; the spider swings on it, the player reels it and lets go, and it bites what it hits, by its speed. Built in full (game, computer, view, tests; `off` in `weapons.ts`, a team that names it still plays it), worked to 9/10 by a visual critic, then put aside: it needs a ceiling or a ledge over the enemy, and most maps seldom have one (spiders won 35% with it, 39% with the Web Bow). Worth another look on a map with many overhangs, or as a way to move rather than to hit.
- **Spider web bow (in the game, as Web Bow):** the spider spins a web between two points and uses it as a bow: it pulls back and shoots, like an arrow. Aimed and charged like the other shots.
- **Ant Column (in the game):** the ant calls its nest: a column of small ants charges over the terrain, steered by the player, swarms the first enemy it meets and digs the ground away under it.
- **Titan Lift (ant, in the game):** it tears a block out of the terrain, fifty times its weight, lifts it over its head and throws it. A hole where it stood, a crush where it lands. (Later: the block could stay on the map as new ground where it lands.) Seen (`render/liftView.ts`, a scene of its own like the other specials; render only, but for the hole, which the match makes as the block comes free, `LIFT_TEAR`): the grip at its side, low and close, crumbs of that ground flying; at the tear a cut to a low close shot at the hole, slowed; then a cut to the ground before it, a wide lens looking up, as it rears up on its hind legs, its middle two braced, and swings the block of that ground's colour up over its head; its knees give (its eyes screwed up), it pushes it back up with dust at its feet, and holds it there a moment, its legs shaking, the whole of it on one third of the picture. Warm key light, a cool rim on the block, the world dimmed. It aims from behind its shoulder, leaning back as it charges; at the release a cut to three-quarters behind it, a warm flash and dust, the view turning up after the block, then the game's. The block stays under the ground until the ant grips it, then comes up through a crack that opens on the drawn surface over the very hole the match makes. While it aims, a sight where a full-charge throw lands (its ring fills with the charge, as the bow's), a ring on the ground as wide as the blast, and a dotted arc from the block along the whole way there. At the release a held instant and a flash, then it goes over forward, settles back and looks up after the block. The block is of the very stuff it is torn from (`render/liftBlock.ts`): its top the face of what it came out of (the drawn part over the hole, or the terrain's own material), the rest the map's broken inside, as the hole's walls are drawn, patterns fixed to the block, a dark seam between; a slab, tipped toward the view in the hold. Its reach: full-charge speed 26. Every shot finds its own view on any map: the grip and the tear take the low view that sees the hole and its crack with nothing close in front (else a set one, 25° up from its face's side); the hold fits the ant's feet and the block's top inside the bars by where they fall on the screen, never under what is drawn; the aim tries places round the throw's line for room. Taken to 9.9/10 (the Desk 10, the Tower Case 9.8) by the same film-director critic over twenty-two rounds.
- **Acid Charge (ant, for later):** it bends its abdomen forward and shoots a jet of acid that eats the terrain for two turns and hurts whoever stands in it.
- **Lightning Mandible (ant, for later):** time stops, the mandibles open, and the ant itself is the shot: one straight dash that ends on the first bug and throws it far.
- **Blackout Swarm (cockroach, in the game):** it rubs its wings and the lights of the map fail; only eyes glow. The player marks a spot, cockroaches come from everywhere in the dark, and the light comes back on whoever they cover. Hurts every enemy in the area, hardly any crater.
- **Last Nerve (cockroach):** it runs on without its head. The body runs blind, steered only in wide turns, and bursts at the end; the head stays behind and sees it all.
- **Wing Storm (cockroach, in the game):** it opens its wings and beats up a gale: little damage, but it sweeps a whole cone of bugs away, off the map if they stand badly.
- **Fallout Charge (cockroach):** it soaks up the device's energy, glows from inside and drops head first from high up: a huge crater, and it pays with its own health (goes well with Hard Shell).
- **Queen's Flight (bee, in the game):** a ring of light becomes its crown; the player flies the swarm through the air, and every ring of pollen it takes makes the hit stronger.
- **Waggle Squadron (bee):** the dance is the order: the player marks three waypoints, and a squadron in an arrow flies that route and dives at its end.
- **Last Sting (bee):** the bee itself is the shot, a dive in slow motion onto one enemy; huge damage, and it costs the bee health.
- **Honey Fall (bee, in the game):** the bee marks a spot from above; a great comb falls there and breaks: damage in an area, and a wide puddle of honey that holds the enemies in it. Fire on honey hardens it into caramel, a solid lump of ground.
- **Honey Bomb (bee, another way of Honey Fall, kept for later):** aimed like a shot, with arc and wind; the comb bursts in the air over the target and rains drops: less damage (about 20), but several small puddles over a wider area, on walls too.
- **Dripping Comb (bee, another way of Honey Fall, kept for later):** the bee hangs a comb under a ceiling or a ledge; for three turns it drips: a little damage each turn and a puddle that grows under it. It closes a passage or a hiding place; the computer would have to learn to use it and to keep away from it.
- **Choosing skills:** each species will have several; the player picks the main one, with progress more may be active at once, and some may turn up in the boxes on the map.
- **How special skills are earned (the skill loader is in the game; the others to come):** a match should not open with them. Ways to get one, alone or together:
  - the **skill loader** (in the game): a card per team that fills by turn and by damage done and taken, and gives one special when full;
  - **items** found on the map, which unlock or charge one;
  - **levels**: bugs or squads gain experience and unlock skills;
  - **boxes** bought with what is earned by playing.
  - Balance is kept in two layers for this (`scripts/balance.ts`): the species are even with no specials at all, and the specials are even with each other. So a limit can be added without undoing the balance; the rarer they get, the stronger they may be.
- **Unlocking and choosing skills:** more than one special per species; skills are unlocked by playing, and each squad chooses which ones it brings (a limit per squad, perhaps one per bug). First step in the game: a team takes one of its species' specials into a match, picked on its setup card (`?specials=titan-lift,`).
- More of the same kind: an attack that comes from the creature's body or habits, not a borrowed weapon.

Technically these fit the existing data: a species already holds its physics numbers, so an ability would be one more field, with any new action sent as a turn event like a shot.

## Items on the map (in the game)

Boxes turn up nearly every turn: small ants carry one in, or a bee lets one fall. Whoever touches a box opens it: battery (loads the special), flux patch (heals), fuse (halves the next blow), overclock (next shot hits harder), springs, thermal paste (a trap to lay), spare crystal (more time), magnet (pulls the nearest enemy), scrap (found weapons), dud (bursts). Later: boxes as loot that stays between matches.

## More species

Bees and flies (they **fly**: a new way of moving, with a limit so the ground still matters, e.g. a fuel of wing beats per turn, and landing on walls), geckos (a large one: few bugs, much health, sticks and drops its tail), and more (scorpion, beetle, moth, mite...). Each with a trait, a special and its own balance. The bee that brings boxes is the first sketch of the model.

## Building and hiding

Bugs that make the ground theirs, as an action instead of a shot, or with a limit per match:

Every idea gets a prototype, one at a time, to be played and judged. Each has its own limit per match, and all of them together a total per team (4); boxes may give more.

In the game (the first set):

- **A wall, a bridge and a shelter of each species' own** (the first set's solder beads for all were ugly, and feet sank into them): ant Rampart, Living Bridge, Anthill; spider Silk Curtain (catches two enemy shots), Silk Span, Silk Funnel; cockroach Shield Wall, Scale Walk, Husk; bee Comb Wall, Comb Span, Wax Nest. All walls and all bridges are equally strong until tags (fire, silk, wax...) make them differ.

To be prototyped:

- **Every bug, Tower:** the ground rises under it: a better angle, but in plain sight. **Roof:** an arch over it: against what comes from above, but in the way of its own arcs.
- **Ant, Mound:** real terrain thrown up round it, worn away by shots. **Tunnel:** it goes down a hole, and comes up at another place nearby on its next turn.
- **Spider, Cocoon:** it wraps itself up; whoever touches it sticks. **Trapdoor:** under a lid, it bites the first enemy that comes past.
- **Cockroach, Crack:** squeezed into a crack nothing reaches it, where there are cracks. **Play dead:** on its back; the computer passes it by, and the first blow hardly hurts.
- **Bee, Team Comb:** a dome that covers those beside it too. **Honey Trap:** honey round its cell holds whoever comes near.

## Modes and players

- **More players in a match:** the rules already take any number of teams (tested with four); the menu, the HUD and the camera show two. A match of many players with **one bug each**.
- **Online:** turn-based first (the simulation is deterministic: only the inputs travel), with **parties** (a group of friends that goes from match to match), invitations by link, rooms.
- **Real time, with a server behind it** (a later mode, if it proves possible): the turn-based game stays as a mode of its own. The server would run the same simulation; what is open is how to hide the delay, and the cost of carving the terrain for many at once.
- **Maps:** the menu's shelf holds six; with more, it slides sideways, as it is now.

## Music-driven mechanics

Use the project's musical DNA: parts of the scenario that pulse to the beat of a track (the speaker cone vibrating, VU meters going up and down, a fan speeding up in the chorus). Each scenario can have its own music and its own hazard rhythms.

## Weapons (original; do not copy Worms ones)

In the game since Phase 2: Solder Blob (impact shell), Capacitor (bouncing, 3 s fuse), Short Circuit (arc that jumps between bugs), Soldering Iron (tunnel). Still ideas: the slow-charging capacitor below, thermal paste, fan.

- **Short circuit:** an electric arc that jumps between nearby bugs.
- **Charged capacitor:** a bomb that builds up charge over several turns before it goes off.
- **Soldering iron:** digs a thin, directional tunnel.
- **Thermal paste:** temporary slippery terrain.
- **Fan:** pushes bugs, changes the wind.

## Names considered

*bugs-in-the-box* (chosen), segfault, kernel-panic, debug-wars, short-circuit, hotfix.
