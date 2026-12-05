import * as THREE from 'three';
import { GameSounds } from './audio/GameSounds';
import { MusicEngine } from './audio/MusicEngine';
import { SoundEngine } from './audio/SoundEngine';
import { runExplosionBenchmark } from './bench/explosions';
import { applyPose, CameraPath, FlyCamera } from './debug/camera';
import { captureCanvas } from './debug/capture';
import { readHooks, usesDebugCamera } from './debug/hooks';
import { PerfLog } from './debug/perf';
import { viewsFor, type ScenarioViews } from './debug/views';
import { Brain, SKILLS } from './game/brain';
import { DT, GRAVITY, KILL_Y, TICK_RATE } from './game/bug';
import { CHARGE_TICKS, DECOY_PEEK, galeDirection, GALE_SPEED, LIFT_HIGH, marked, Match, NO_INPUT, SKILL_FULL, swingHarm, type MatchEvent, type MatchInput, type TeamSpec } from './game/match';
import { ANT, BEE, COCKROACH, SPECIES, SPIDER, type BugSpecies } from './game/species';
import { ALARM, SOLDER_BLOB, WEAPONS } from './game/weapons';
import { Controls, keepKeysIn } from './input/controls';
import { openData, type Collections } from './data';
import { pickTerrain } from './input/picking';
import { AimView } from './render/aim';
import { SwingView } from './render/swingView';
import { BroodLings } from './render/broodLings';
import { BugView } from './render/BugView';
import { BowScene } from './render/gpu/bowScene';
import { BroodScene } from './render/gpu/broodScene';
import { mixedSquad, plainClass } from './game/classes';
import { HoneyScene } from './render/gpu/honeyScene';
import { FlockScene } from './render/gpu/flockScene';
import { ColumnScene } from './render/gpu/columnScene';
import { itemIndex } from './game/actions';
import { computerGrowth, LEVELS, VERSUS, worth, type Growth } from './game/progress';
import { Profile } from './ui/profile';
import { SpeciesPage } from './ui/species';
import { Minimap } from './ui/minimap';
import { Inventory } from './ui/inventory';
import { SeeThrough } from './render/gpu/seeThrough';
import { Placing } from './input/placing';
import { BuildViews } from './render/gpu/buildViews';
import { WebViews } from './render/webs';
import { DrawnGround } from './render/drawnGround';
import { ChunkRenderer } from './render/ChunkRenderer';
import { ExplosionFlashes, LineFlashes } from './render/effects';
import { MapWorker } from './render/MapWorker';
import { applyGenerated, type GenReply } from './workers/generateProtocol';
import { Pulses, ScentMarks } from './render/scents';
import { DizzyStars } from './render/dizzy';
import { Balloons } from './render/balloons';
import { PollenView } from './render/pollen';
import { BITE_AT, Gotcha } from './render/gotcha';
import { GaleView } from './render/gale';
import { CHASE_ELEVATION, FollowCamera } from './render/followCamera';
import { MeshWorkers, type MeshBatch } from './render/MeshWorkers';
import { FloatingTexts, UnitLabel } from './render/labels';
import { ProjectileViews } from './render/projectiles';
import { BurrowViews } from './render/burrows';
import { BUILT, COLLIDER, MATERIAL_RGB } from './terrain/materials';
import { castLess, dress, type Face } from './render/gpu/heroDress';
import { keyName } from './input/controls';
import { LiftBlock } from './render/liftBlock';
import { LiftView } from './render/liftView';
import { ITEM_LOOKS } from './render/gpu/itemLooks';
import { ItemViews } from './render/gpu/itemViews';
import { Heroes } from './render/gpu/heroes';
import { createGpuStage } from './render/gpu/gpuStage';
import type { Stage, StageOptions } from './render/stage';
import { createLayout } from './terrain/generators/types';
import { SCENARIOS, scenarioById, type Scenario } from './terrain/scenarios';
import { Terrain } from './terrain/Terrain';
import { HAND, Hud, type HudState } from './ui/hud';
import { EndScreen, SetupScreen, type SetupChoice } from './ui/setup';
import { canStartMatch } from './ui/menuGate';
import { controlLines, setupKeysMenu } from './ui/keys';
import { MatchChat } from './ui/matchChat';
import { SoundMenu } from './ui/sound';
import { readPlayerSettings, type PlayerSettings } from './ui/playerSettings';
import { SettingsPage } from './ui/settingsPage';
import { MapSight } from './game/mapSight';
import { AccountClient, httpOf } from './net/account';
import { AccountPane, namesBox } from './ui/accountPane';
import { PauseMenu, PauseReserve } from './ui/pause';
import { groundDigest, Recorder, type MatchRecord, type MatchSetup } from './sim';
import { beginSignIn, endSignIn, onlineServer, Sessions } from './net/session';
import { guestKey, OnlineSession, type Who } from './net/onlineSession';
import type { RoomState, ToClient2Of } from './net/protocol2';
import { GoalToasts } from './ui/goalToast';
import { isCode, type HoldWhy } from './net/protocol';
import { saidColour, saidLine, Social } from './online/finding';
import { Friends } from './online/friends';
import { personActs } from './ui/screens/people';
import { OnlineMatch, resultText, seen, teamOf, type Lost } from './online/onlineMatch';
import { OnlineStatus } from './online/status';
import { failText } from './online/texts';
import { GateScreen } from './ui/screens/gate';
import { HomeScreen, homeFocus } from './ui/screens/home';
import { Hub, type HubPage } from './ui/screens/hub';
import { Router, screenOf, type Screen } from './ui/screens/router';
import { keptOf, readKept, TuningPage } from './ui/tuning';
import { RULE, TUNING } from './game/tuning';
import { MAX_TEAMS, SIDES } from './game/sides';

/**
 * The teams, from two to MAX_TEAMS, each of one species (chosen in the menu, kept in the address as
 * `?teams=ant,spider,bee`: as many as are named). Every team is on its own.
 */
const PLURAL: Record<string, string> = { ant: 'Ants', spider: 'Spiders', cockroach: 'Cockroaches', bee: 'Bees' };
const picked: BugSpecies[] = [ANT, SPIDER, COCKROACH, BEE];
/** Which special attack each team takes (`?specials=titan-lift,`; empty: its species' first). */
const specials: string[] = ['', '', '', ''];
/** Who plays each team: a player here ('human'), or the computer (a skill's id); `?players=human,normal`. */
const players = ['human', 'normal', 'normal', 'normal'];
let brains: (Brain | null)[] = [null, null, null, null];
/** The computer whose turn it is, if any. */
const brain = (): Brain | null => brains[match.activeUnit.team];
/**
 * This side does not play the turn now: the computer does, or, online, the other player (then this side watches: the
 * other's hand, aim, previews and marks are theirs, and are not shown here).
 */
const notMine = (): boolean => brain() !== null || watching();
/** Online, and the turn is the other player's. */
const watching = (): boolean => online !== null && match.activeUnit.team !== online.seat;
/** The rules: bugs per team, seconds per turn, how strong the wind is (`?size=3&turn=30&wind=1`). */
const rules = { size: 3, seconds: 30, wind: 1, teams: 2 };
/** No levels in this match (`?equal=1`). */
let equal = false;
/** The player's data: on this device first (IndexedDB), ready to sync with a server later (see `src/data`). */
const data = await openData();
/** The sessions the player has, each kept under the server that gave it (a token goes to no other server). */
const sessions = new Sessions(data.settings);
/** The names the player gives their bugs, by species (the settings page's Names tab): kept here, and on their account. */
let teamNames: Record<string, string[]> = data.settings.get<Record<string, string[]>>('teamNames') ?? {};
// (back from signing in with Discord: the session is in the address's end; from an email's link: what it is for. Kept,
// and taken out of the address)
let cameByLink: { kind: 'confirm' | 'reset'; token: string } | null = null;
/** The page came back from a sign-in elsewhere (Discord) with a session that was kept: the online side opens. */
let cameSignedIn = false;
/** What the address's end brings (the page opened by a link, or its end changed while it was open). */
function readLinkEnd(): void {
  const m = location.hash.match(/^#(session|confirm|reset)=([A-Za-z0-9_-]+)$/);
  if (!m) return;
  // (a session is kept under the server the sign-in began with, and only there; with none remembered it is dropped)
  if (m[1] === 'session') cameSignedIn = endSignIn(sessionStorage, sessions, m[2]);
  else cameByLink = { kind: m[1] as 'confirm' | 'reset', token: m[2] };
  history.replaceState(history.state, '', location.pathname + location.search);
}
readLinkEnd();
keepKeysIn(data.settings);
const profile = new Profile(data.cache);
/** A side's level: the player's own with its species; the computer's is as high as the highest player's in the match. */
function levelFor(side: number, species: readonly BugSpecies[], who: readonly string[], count = rules.teams): number {
  if (who[side] === 'human') return profile.level(species[side].id).level;
  let most = 1;
  for (let i = 0; i < count; i++) if (who[i] === 'human') most = Math.max(most, profile.level(species[i].id).level);
  return most;
}
/** What a side brings to the match (none with no levels: then every special is open, and no passive). */
function growthFor(side: number): Growth | undefined {
  if (equal) return undefined;
  return players[side] === 'human' ? profile.growth(picked[side].id) : computerGrowth(picked[side].id, levelFor(side, picked, players));
}
/** Each team's bugs' classes (none: the plain ones). */
const members: (string[] | undefined)[] = [undefined, undefined, undefined, undefined];
/** A side's classes: as picked; a squad nobody changed takes a mix of its species' classes. */
function membersFor(side: number): string[] {
  const m = members[side];
  return m && m.length > 0 ? m : mixedSquad(picked[side].id, rules.size);
}
const teams = (): TeamSpec[] =>
  online
    ? // (online: the teams as the room has them, the same on both sides)
      online.setup.teams.map((t) => ({ name: t.name, species: SPECIES.find((q) => q.id === t.species) ?? ANT, special: t.special, members: t.members, names: t.names, color: t.color, size: t.size, growth: t.growth }))
    : // (a player's team: its bugs with the names they gave them)
      Array.from({ length: rules.teams }, (_, i) => ({ growth: growthFor(i), name: `${SIDES[i].name} ${PLURAL[picked[i].id]}`, species: picked[i], special: specials[i] || undefined, members: membersFor(i), names: players[i] === 'human' ? teamNames[picked[i].id] : undefined, color: SIDES[i].color, size: rules.size }));

const canvas = document.getElementById('c') as HTMLCanvasElement;
const params = new URLSearchParams(location.search);
const hooks = readHooks(params);
/**
 * Where the online side is, a fact of the build known with no request: `?server=` (in development, or a server the
 * build lists), else the build's own (`VITE_ONLINE_SERVER`), else in development this host on port 8787; else none.
 */
const onlineEnv = { dev: import.meta.env.DEV, server: import.meta.env.VITE_ONLINE_SERVER as string | undefined, servers: import.meta.env.VITE_ONLINE_SERVERS as string | undefined };
const server = onlineServer(params, location, onlineEnv);
// (the one session kept before sessions were by server: under the build's own server, once)
sessions.moveOld(onlineServer(new URLSearchParams(), location, onlineEnv).url);
/** The name a guest plays under ('': none chosen yet). */
const guestName = (): string => data.settings.get<string>('name') ?? '';
{
  const named = (params.get('teams') ?? '').split(',').filter((id) => id !== '');
  named.forEach((id, i) => {
    const s = SPECIES.find((q) => q.id === id);
    if (s && i < MAX_TEAMS) picked[i] = s;
  });
  if (named.length >= 2) rules.teams = Math.min(MAX_TEAMS, named.length);
}
(params.get('specials') ?? '').split(',').forEach((id, i) => {
  if (i < MAX_TEAMS) specials[i] = id;
});
// (for testing, till the setup picks them: each team's bugs' classes, in order: `?classes=soldier.scout.worker,hunter`)
(params.get('classes') ?? '').split(',').forEach((list, i) => {
  if (i < MAX_TEAMS && list) members[i] = list.split('.');
});
(params.get('players') ?? '').split(',').forEach((id, i) => {
  if (i < MAX_TEAMS && (id === 'human' || SKILLS.some((s) => s.id === id))) players[i] = id;
});
const ruleOf = (name: string, least: number, most: number, otherwise: number): number => {
  const v = params.get(name);
  return v === null || !Number.isFinite(Number(v)) ? otherwise : Math.min(most, Math.max(least, Number(v)));
};
equal = params.get('equal') === '1';
rules.size = Math.round(ruleOf('size', 1, 5, 3));
rules.seconds = ruleOf('turn', 10, 120, 30);
rules.wind = ruleOf('wind', 0, 2, 1);
// ---- online: one connection for the whole online side; a room's lobby, its match and its results inside the page (online plan, D28, D52) ----
/** In development, for the online end-to-end test: the computer plays this page's seat (`?bot=normal`), and a guest with no name has one. */
const botSkill = import.meta.env.DEV ? params.get('bot') : null;
/** The guest's key: 128 random bits this device keeps (the server knows a guest by it: its seat, a kick). */
function keptGuestKey(): string {
  let key = data.settings.get<string>('guestKey');
  if (typeof key !== 'string' || !/^[0-9a-f]{32}$/.test(key)) {
    key = guestKey(crypto.getRandomValues(new Uint8Array(16)));
    data.settings.set('guestKey', key);
  }
  return key;
}
/** Who the player is, for the connection: the session kept for this server, the guest's key and name, or both (a guest if the session has ended). */
function who(): Who {
  const token = sessions.token(server.url);
  const key = keptGuestKey();
  const name = guestName() || (botSkill !== null ? `Bot ${key.slice(0, 5)}` : '');
  return { ...(token ? { session: token } : {}), ...(name ? { guest: { key, name } } : {}) };
}
/** Someone is there for the online side: a session for its server, or a guest with a name. */
const identified = (): boolean => sessions.token(server.url) !== null || guestName() !== '' || botSkill !== null;
/** The online side's connection (null: this build has no online side). Opened with the hub, closed on the way back to the first page. */
const session = new OnlineSession(
  server.url ?? '',
  (url, on) => {
    const ws = new WebSocket(url);
    ws.addEventListener('open', () => on.open());
    ws.addEventListener('message', (e) => on.message(String(e.data)));
    ws.addEventListener('close', () => on.close());
    return { send: (text) => void (ws.readyState === WebSocket.OPEN && ws.send(text)), close: () => ws.close() };
  },
  who,
  { tuning: { version: TUNING.defaults().version, hash: TUNING.defaults().hash }, id: import.meta.env.DEV ? 'dev' : 'web' },
  sessionStorage,
);
/** Who the connection was last told the player is. */
let saidWho = '';
const whoNow = (): string => {
  const w = who();
  return w.session ? `s:${w.session}` : w.guest ? `g:${w.guest.name}` : '';
};
/** The online side is entered: its connection opens (into the room this tab was in, if the address names one). */
function goOnline(): void {
  if (server.url === null || session.link !== 'off' || whoNow() === '') return;
  saidWho = whoNow();
  session.start(pendingRoom);
}
/** The player is someone else now (signed in or out, another guest name): the connection says so, and keeps its room (D61). */
function syncWho(): void {
  if (server.url === null) return;
  const now = whoNow();
  if (session.link === 'off') return void (router.open && router.screen === 'hub' && goOnline());
  if (now === '') {
    saidWho = '';
    return session.end();
  }
  if (session.link === 'stopped') {
    saidWho = now;
    return session.retry();
  }
  if (now === saidWho) return;
  saidWho = now;
  if (session.link !== 'on') return session.retry();
  void session.identify().then((a) => {
    if (a.ok || a.code === 'lost') return;
    if (a.code === 'session') hub.signedOut();
    else hub.notice(failText(a.code, a.message));
  });
}
/** The match played online now (null: none: the menus, or a local match). */
let online: OnlineMatch | null = null;
/**
 * A room's match that was told and waits for its map (null: none). The menus' picture stays up, under the room's sign
 * if the map is not there yet; on the map, made and warm (as the lobby left it, normally: D53), the match starts.
 */
let entering: { readonly match: OnlineMatch } | null = null;
/** The setup of the room's match that is played, or about to be. */
const roomSetup = (): MatchSetup | null => (online ?? entering?.match)?.setup ?? null;
const roomCode = params.get('room');
/**
 * The room the address asks for (`?room=CODE`; none where there is no online side): entered once the connection is
 * up, through the gate if nobody is there yet.
 */
let pendingRoom: string | null = roomCode && isCode(roomCode) && server.url !== null ? roomCode : null;
/** What the local side had chosen, put aside while a room's match has its place (the teams, who plays them, the rules). */
let localKept: { picked: BugSpecies[]; specials: string[]; members: (string[] | undefined)[]; players: string[]; rules: { size: number; seconds: number; wind: number; teams: number }; equal: boolean } | null = null;
/** The room's setup takes the place of the local choice: its teams, its rules, its settings. */
function takeRoomSetup(o: OnlineMatch): void {
  localKept ??= { picked: [...picked], specials: [...specials], members: [...members], players: [...players], rules: { ...rules }, equal };
  const s = o.setup;
  s.teams.forEach((t, i) => {
    picked[i] = SPECIES.find((q) => q.id === t.species) ?? picked[i];
    specials[i] = t.special ?? '';
    members[i] = t.members ? [...t.members] : undefined;
    players[i] = 'human';
  });
  rules.teams = s.teams.length;
  rules.size = s.teams[0].size;
  rules.seconds = s.rules.turnSeconds ?? rules.seconds;
  rules.wind = s.rules.wind ?? rules.wind;
  equal = s.teams[0].growth === undefined;
  // (in development, for the online end-to-end test: the computer plays this side's seat, `?bot=normal`)
  if (botSkill && SKILLS.some((q) => q.id === botSkill)) players[o.seat] = botSkill;
  tuning = TUNING.make(s.tuning.changed, s.tuning.version);
}
/** The local choice is back as it was before the room (the settings: as they are kept). */
function giveBackLocal(): void {
  const k = localKept;
  if (!k) return;
  localKept = null;
  for (let i = 0; i < MAX_TEAMS; i++) {
    picked[i] = k.picked[i];
    specials[i] = k.specials[i];
    members[i] = k.members[i];
    players[i] = k.players[i];
  }
  Object.assign(rules, k.rules);
  equal = k.equal;
  tuning = readKept(TUNING, data.settings.get('tuning'));
}

// Map size in chunks of 32, e.g. `?map=3x2x3` for the small map. Without it, the
// scenario's own size (a scenario at a larger scale needs a larger map), else 5x3x5.
const size = (params.get('map') ?? '').match(/^(\d+)x(\d+)x(\d+)$/);
let seed = Number(params.get('seed') ?? 1234) | 0;
let scenario: Scenario = scenarioById(params.get('scenario'));
const mapSize = (sc: Scenario): [number, number, number] => {
  // (a room's map is the size its setup says)
  const room = roomSetup();
  return room && room.scenario === sc.id ? ([...room.size] as [number, number, number]) : size ? [Number(size[1]), Number(size[2]), Number(size[3])] : (sc.mapSize ?? [5, 3, 5]);
};
const terrain = new Terrain(...mapSize(scenario));
const layout = createLayout();
const stageOptions: StageOptions = { fixedSize: hooks.fixedSize, timestamps: hooks.perf, seed };
const stage: Stage = await createGpuStage(canvas, terrain, stageOptions);
const chunks = new ChunkRenderer(stage.scene, stage.look);
const ground = new DrawnGround(terrain);
const flashes = new ExplosionFlashes(stage.scene);
const lines = new LineFlashes(stage.scene);
/** The first blast of a map: its debris's shadow pipelines are keyed apart from the warm-up's (see `LiftView.onBegin`), and made in the background. */
let blastSoftened = false;
const gales = new GaleView(stage.scene);
const scents = new ScentMarks(stage.scene);
/** Bugs a hunter's venom is in: a small green drop over each. */
const venomed = new ScentMarks(stage.scene, 0x7cff5a, 0.6, false);
/** Stars round the head of a bug a hard blow left dizzy. */
const dizzyStars = new DizzyStars(stage.scene);
/** Balloons over the bugs tied to them, and the bits of those popped. */
const balloons = new Balloons(stage.scene);
/** Pollen: its clouds, the itch of those that will sneeze, the spray of a sneeze. */
const pollen = new PollenView(stage.scene);
/** A decoy box opened: the glove on its spring. */
const gotcha = new Gotcha(stage.scene);
/** What is to be done a moment later, by the frames' clock (ms; it runs with the match, paused or played by hand). */
const later: { at: number; run: () => void }[] = [];
/** A dizzy bug whose turn it is, to be told its keys are swapped once the view has come to it (-1: none); since when (ms). */
let swapSay = -1;
/** Dizzy bugs already shown which key they pressed and where they went (once a dizzy turn). */
const wrongShown = new Set<number>();
let swapFrom = 0;
/** Whether the view has come to a bug: near it, and it is near the middle of the picture. */
function swapInView(unit: number): boolean {
  const p = bugViews[unit].view.root.position;
  if (stage.camera.position.distanceTo(p) > 22) return false;
  const q = at3.copy(p).project(stage.camera);
  return q.z < 1 && Math.abs(q.x) < 0.45 && Math.abs(q.y) < 0.45;
}
function soon(ms: number, run: () => void): void {
  later.push({ at: lastFrame + ms, run });
}
/** When a dizzy bug was last told its keys were the wrong way (ms); words said before a sneeze. */
let wrongWayAt = -1e9;
const sneezeSaid = new Map<number, number>();
/** The word shown before a bug's sneeze (replaced by the next, so they do not pile up), and bugs whose balloon popped (ms). */
const sneezeWord = new Map<number, object>();
const poppedAt = new Map<number, number>();
const ohWord = new Map<number, object>();
/** Bugs a shield guards: a small blue gem over each. */
const warded = new ScentMarks(stage.scene, 0x7fc8ff, 0.7, false);
/** Bees an alarm reached: a small orange gem over each. Rings: a hum, an alarm, nectar. */
const alarmed = new ScentMarks(stage.scene, 0xff8c3a, 0.6, false);
const pulses = new Pulses(stage.scene);
/** A gale's way while it is aimed (render only). */
const galeDir = new Float64Array(3);
const texts = new FloatingTexts(stage.hud);
const projectiles = new ProjectileViews(stage.scene);
const burrows = new BurrowViews(stage.scene);
const burrowWay: number[] = [];
/** The way up out of a burrow, drawn when the ant breaks through (x, y, z twice, and the radius). */
let burrowUp: number[] = [];
burrows.puff = (x, y, z, n) => buildViews.dust(x, y, z, n);
burrows.inside = () => scenario.inside?.core;
burrows.skin = () => scenario.inside?.skin;
// (the colour of what is under a place: the first solid cell down from it)
burrows.groundColor = (x, y, z) => {
  const i = Math.round(x);
  const k = Math.round(z);
  if (i < 0 || k < 0 || i >= terrain.sx || k >= terrain.sz) return [0.3, 0.27, 0.24];
  for (let j = Math.min(terrain.sy - 1, Math.round(y) + 1); j >= 0; j--) {
    if (terrain.sample(i, j, k) >= 0) continue;
    const m = terrain.material[terrain.idx(i, j, k)];
    return m === COLLIDER || m === BUILT ? [0.2, 0.2, 0.21] : (MATERIAL_RGB[m] ?? [0.3, 0.27, 0.24]);
  }
  return [0.3, 0.27, 0.24];
};
burrows.rest = (ox, oy, oz, dx, dy, dz, maxT) => ground.rest(ox, oy, oz, dx, dy, dz, maxT);
/** The terrain's material under a place: the first solid cell down from it. */
function groundMaterial(x: number, y: number, z: number): number {
  const i = Math.round(x);
  const k = Math.round(z);
  if (i < 0 || k < 0 || i >= terrain.sx || k >= terrain.sz) return 0;
  for (let j = Math.min(terrain.sy - 1, Math.round(y) + 1); j >= 0; j--) if (terrain.sample(i, j, k) < 0) return terrain.material[terrain.idx(i, j, k)];
  return 0;
}
/**
 * A Silk Swing seen side-on: from across the plane it swings in, far enough for the whole arc (where it holds at the top,
 * its low point at the bottom), a little above; of a few ways round, the one least hidden by the map, chosen as it is shot.
 */
function swingView3(dt: number): void {
  if (!swingWay) return;
  const spider = bugViews[match.active].view.root.position;
  swingLow.copy(swingHold).setY(swingHold.y - swingRope);
  // (what it looks at: between the middle of the arc and the spider; off its thread, the spider as it falls)
  const grounded = match.activeUnit.bug.grounded;
  if (match.swing && !match.swing.free) swingAim.copy(swingHold).lerp(swingLow, 0.55).lerp(spider, 0.45);
  // (landed: a little over it, so it and the ground it is on sit in the lower part of the picture)
  else if (grounded) swingAim.lerp(at.copy(spider).setY(spider.y + 1.6), 1 - Math.exp(-dt * 8));
  else swingAim.lerp(spider, 1 - Math.exp(-dt * 5));
  // (the one it bit, till the view ends: between the two, so both stay in the picture)
  const victim = swingVictim >= 0 ? match.units[swingVictim].bug : null;
  if (victim && victim.alive) swingAim.lerp(at.copy(bugViews[swingVictim].view.root.position), 0.5 * (1 - Math.exp(-dt * 6)));
  // (down, and hidden from where the view is: the way round is chosen again, once)
  if (grounded && !swingLanded && !(match.swing && !match.swing.free)) {
    swingLanded = true;
    if (swingBlocked(stage.camera.position, spider)) {
      swingHold.copy(spider);
      swingRope = 6;
      swingEyeSet = false;
    }
  }
  swingPush = Math.max(0, swingPush - dt * 1.6);
  const far0 = Math.min(34, Math.max(14, 1.3 * swingRope + 4)) * (1 - 0.08 * swingPush);
  if (!swingEyeSet) {
    swingEyeSet = true;
    let best = -1;
    for (const side of [1, -1])
      for (const off of [0, 0.35, -0.35, 0.7, -0.7])
        for (const e of [0.21, 0.55]) {
          const nx = -swingWay[1] * side;
          const nz = swingWay[0] * side;
          const c = Math.cos(off);
          const sn = Math.sin(off);
          const dx = nx * c - nz * sn;
          const dz = nx * sn + nz * c;
          swingCam.set(dx * Math.cos(e), Math.sin(e), dz * Math.cos(e));
          const eye = at.copy(swingAim).addScaledVector(swingCam, far0);
          let clear = 0;
          for (const q of [swingHold, swingLow, spider]) {
            const d = at2.copy(q).sub(eye);
            const l = d.length();
            if (terrain.raycast(eye.x, eye.y, eye.z, d.x / l, d.y / l, d.z / l, l - 1) < 0) clear++;
          }
          // (inside the map's ground, or the ground between it and the spider near it: no view)
          if (terrain.sample(eye.x, eye.y, eye.z) < 1) clear -= 3;
          const room = terrain.raycast(swingAim.x, swingAim.y, swingAim.z, swingCam.x, swingCam.y, swingCam.z, far0);
          // (room for the view: as far out as it means to be, or the first solid on the way)
          const free = room < 0 ? 1 : room / far0;
          const score = clear * 10 + free * 18 - Math.abs(off) * 3 - (e > 0.3 ? 4 : 0);
          if (score > best) {
            best = score;
            swingEye.copy(swingCam);
          }
        }
  }
  const k = 1 - Math.exp(-dt * 6);
  // (looking down a little more in the low part of its arc, so the ground it skims is seen; and once it has landed)
  const low = (match.swing && !match.swing.free && spider.y < swingLow.y + swingRope / 3) || grounded;
  swingTilt += ((low ? 0.12 : 0) - swingTilt) * (1 - Math.exp(-dt * 4));
  swingCam.copy(swingEye).setY(swingEye.y + swingTilt).normalize();
  stage.controls.target.lerp(swingAim, 1 - Math.exp(-dt * 8));
  // (never in the ground, nor right against it: no further out than the first solid along the way, less a margin)
  const t = stage.controls.target;
  const hit = terrain.raycast(t.x, t.y, t.z, swingCam.x, swingCam.y, swingCam.z, far0 + 4);
  const far = hit >= 0 ? Math.max(5, Math.min(far0, hit - 4)) : far0;
  // (a view that must stand close sees more: a wider lens)
  swingWideTo = far < far0 * 0.8 ? 13 : 0;
  stage.camera.position.lerp(at.copy(t).addScaledVector(swingCam, far), k);
  // (and not through it on the way there)
  const c = stage.camera.position;
  if (terrain.sample(c.x, c.y, c.z) < 1.5) c.copy(t).addScaledVector(swingCam, far);
}

/**
 * An egg sac's brood seen from above: over the middle of the burst and the bugs it runs to, far enough for all of them,
 * at 40° or so; of eight ways round, the one that sees most of them, chosen as it bursts; never in or against the ground.
 */
function broodView3(dt: number): void {
  // (what it looks at: the burst, those it runs to, and the brood as it goes)
  broodAim.copy(broodAt);
  let n = 1;
  let spread = 6;
  for (const t of broodTargets) {
    const q = match.units[t];
    if (!q?.bug.alive) continue;
    broodAim.add(bugViews[t].view.root.position);
    n++;
  }
  broodAim.divideScalar(n);
  for (const t of broodTargets) {
    const q = match.units[t];
    if (q?.bug.alive) spread = Math.max(spread, bugViews[t].view.root.position.distanceTo(broodAim));
  }
  // (weighted to the brood while it runs: it, more than those it runs to, is the scene; once it bites, those it bit)
  if (broodHurt.size > 0) {
    // (every bug it runs to or has bitten, not only the bitten: none of them is left out of the picture)
    // (but one fallen far below the burst, that it does not reach, is let go: halfway to it is in the map)
    const all = new Set([...broodHurt.keys(), ...broodTargets.filter((t) => match.units[t]?.bug.alive && match.units[t].bug.y > broodAt.y - 5)]);
    broodAim.set(0, 0, 0);
    for (const unit of all) broodAim.add(bugViews[unit].view.root.position);
    broodAim.divideScalar(all.size);
  } else if (broodRuns) broodAim.lerp(broodLings.middle, 0.4);
  // (its first 0.4 s, while the ring opens: on the burst itself)
  if (match.hatch && match.hatch.ticks < 24) broodAim.copy(broodAt);
  // (never a point in the map: up out of it)
  for (let k = 0; k < 12 && terrain.sample(broodAim.x, broodAim.y, broodAim.z) < 1; k++) broodAim.y += 1;
  // (the brood at its enemy: nearer, for the swarm)
  const swarms = match.hatch?.lings.some((l) => l.on && l.target >= 0 && l.bug.grounded && Math.hypot(l.bug.x - match.units[l.target].bug.x, l.bug.y - match.units[l.target].bug.y, l.bug.z - match.units[l.target].bug.z) < 4) ?? false;
  // (only on one: with more, all of them are kept in the picture)
  // (one let go, fallen far below, does not count)
  const one = new Set(broodTargets.filter((t) => broodHurt.has(t) || (match.units[t]?.bug.alive && match.units[t].bug.y > broodAt.y - 5))).size <= 1;
  broodNear += ((one && (swarms || (broodUntil !== Number.MAX_SAFE_INTEGER && broodNear > 0.5)) ? 1 : 0) - broodNear) * (1 - Math.exp(-dt / 0.15));
  // (and wider while any bug it runs to or bit is out near an edge of the picture)
  let edge = false;
  for (const t of new Set([...broodTargets, ...broodHurt.keys()])) {
    if (!match.units[t]?.bug.alive) continue;
    const q = at3.copy(bugViews[t].view.root.position).project(stage.camera);
    // (the minimap's corner and the HUD's band at the top count as out of it)
    if (q.z < 1 && (Math.abs(q.x) > 0.8 || Math.abs(q.y) > 0.72 || (q.x < -0.62 && q.y > 0.3))) edge = true;
  }
  broodWide = edge ? Math.min(1.45, broodWide + dt * 1.5) : Math.max(1, broodWide - dt * 0.15);
  const far0 = Math.min(34, Math.max(14, spread * 1.5 + 7) * broodWide) * (1 - 0.25 * broodNear);
  // (the way it looks from, picked at the burst; picked again if the map comes between as the scene moves on, as when
  // the brood goes off an edge to those below: a lid over them would fill the picture)
  const back = terrain.raycast(broodAim.x, broodAim.y, broodAim.z, broodEye.x, broodEye.y, broodEye.z, far0);
  if (broodEyeSet && back >= 0 && back < far0 * 0.6 && lastFrame - broodEyeAt > 600) broodEyeSet = false;
  if (!broodEyeSet) {
    broodEyeSet = true;
    broodEyeAt = lastFrame;
    const looks = [broodAt, ...new Set([...broodTargets, ...broodHurt.keys()])].map((p) => (typeof p === 'number' ? bugViews[p].view.root.position : p));
    let best = -1e9;
    for (let k = 0; k < 25; k++) {
      // (from behind the shooter first, then round; and higher, where lower is hidden; but first the way the view
      // already looks from, raised to 35° at least: no jump at the burst)
      const sp = match.activeUnit.bug;
      const yaw = k % 8;
      const a = Math.atan2(sp.x - broodAt.x, sp.z - broodAt.z) + (yaw % 2 ? 1 : -1) * Math.ceil(yaw / 2) * (Math.PI / 4);
      const e = [0.7, 0.9, 1.05][Math.floor(k / 8)];
      if (k === 24) {
        const c = stage.camera.position;
        const ca = Math.atan2(c.x - broodAim.x, c.z - broodAim.z);
        const ce = Math.min(1.05, Math.max(0.62, Math.asin(Math.max(-1, Math.min(1, (c.y - broodAim.y) / Math.max(1e-3, c.distanceTo(broodAim)))))));
        swingCam.set(Math.sin(ca) * Math.cos(ce), Math.sin(ce), Math.cos(ca) * Math.cos(ce));
      } else swingCam.set(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
      const eye = at.copy(broodAim).addScaledVector(swingCam, far0);
      let seen = 0;
      for (const p of looks) {
        const d = at2.copy(p).sub(eye);
        const l = d.length();
        if (terrain.raycast(eye.x, eye.y, eye.z, d.x / l, d.y / l, d.z / l, l - 1.2) < 0) seen++;
      }
      const room = terrain.raycast(broodAim.x, broodAim.y, broodAim.z, swingCam.x, swingCam.y, swingCam.z, far0);
      // (and nothing close in front of the lens, off to its sides: a near wall fills the picture)
      let near = 0;
      const rx = swingCam.z;
      const rz = -swingCam.x;
      const rl = Math.hypot(rx, rz) || 1;
      // (a grid across the lens's cone, about 25° each way, up to 12 out)
      for (const along of [2, 4, 6, 8, 10, 12])
        for (const side of [-0.47, 0, 0.47])
          for (const lift of [-0.47, 0, 0.47]) {
            const px = eye.x - swingCam.x * along + (rx / rl) * side * along;
            const py = eye.y - swingCam.y * along + lift * along;
            const pz = eye.z - swingCam.z * along + (rz / rl) * side * along;
            if (terrain.sample(px, py, pz) < 1) near++;
          }
      const score = seen * 10 + (room < 0 ? 1 : room / far0) * 15 - near * 4 + (k === 24 ? 6 : -yaw - Math.floor(k / 8) * 2);
      if (score > best) {
        best = score;
        broodEye.copy(swingCam);
      }
    }
  }
  const t = stage.controls.target;
  t.lerp(broodAim, 1 - Math.exp(-dt * 5));
  const hit = terrain.raycast(t.x, t.y, t.z, broodEye.x, broodEye.y, broodEye.z, far0 + 4);
  const far = hit >= 0 ? Math.max(6, Math.min(far0, hit - 4)) : far0;
  stage.camera.position.lerp(at.copy(t).addScaledVector(broodEye, far), 1 - Math.exp(-dt * 4));
  const c = stage.camera.position;
  if (terrain.sample(c.x, c.y, c.z) < 1.5) c.copy(t).addScaledVector(broodEye, far);
}

/** Whether the map stands between the view at `c` and the bug at `p` (its middle or its top). */
function swingBlocked(c: THREE.Vector3, p: THREE.Vector3): boolean {
  for (const lift of [0, 0.9]) {
    const d = at2.set(p.x - c.x, p.y + lift - c.y, p.z - c.z);
    const l = d.length();
    if (l > 2 && terrain.raycast(c.x, c.y, c.z, d.x / l, d.y / l, d.z / l, l - 1.2) < 0) return false;
  }
  return true;
}

/** A camera shake left (s): an ant breaking out of the ground. */
let shake = 0;
/** After an ant is out of its burrow: how long the view still holds both holes (s), and its way. */
let burrowAfter = 0;
/** The view looked down from above (a burrow, or a bug in a tunnel) last frame. */
let overlooked = false;
let burrowPath: number[] = [];
const liftUp = new THREE.Vector3();
const aim = new AimView(stage.scene);
const swingView = new SwingView(stage.scene);
const broodLings = new BroodLings(stage.scene);
/** A Silk Swing: the way it swings (on the level), seen side-on; till when the view stays so (a tick). */
let swingWay: [number, number] | null = null;
let swingUntil = -1;
const hangPose = new THREE.Quaternion();
const hangM = new THREE.Matrix4();
const hangF = new THREE.Vector3();
const hangU = new THREE.Vector3();
const hangS = new THREE.Vector3();
/** How far the spider has turned to hang from its thread (0..1). */
let hangBlend = 0;
/** The swing's view: where the thread holds, how long it was last, the way the view looks from (chosen as it is shot), a push in at the bite. */
const swingHold = new THREE.Vector3();
let swingRope = 10;
const swingEye = new THREE.Vector3();
let swingEyeSet = false;
let swingPush = 0;
/** When the swing last bit (ms; -1: not this turn): the spider tumbles off it till it lands, and its name is hidden a moment. */
let swingBitAt = -1;
/** An egg sac's brood runs (it is looked at). */
let broodRuns = false;
/** An egg sac's view: where it burst, whom its brood runs to, the way it looks from (chosen at the burst), till when (a tick). */
const broodAt = new THREE.Vector3();
let broodTargets: number[] = [];
const broodEye = new THREE.Vector3();
let broodEyeSet = false;
/** When (ms) it was picked. */
let broodEyeAt = 0;
let broodUntil = -1;
const broodAim = new THREE.Vector3();
/** How far the brood's view has come in for the swarm (0..1). */
let broodNear = 0;
/** How much wider the brood view is drawn out, to keep every bug it is about in the picture. */
let broodWide = 1;
/** The bug a spiderling just bit (its damage, next, is the brood's); -1: none. */
let lingBit = -1;
/** When the last blast went off (ms). */
let blastAt = -1e9;
let blastLift = 0;
let blastNeed = -1;
/** An egg sac's making: where the view stands, and whether it did last frame. */
const knitEye = new THREE.Vector3();
const knitLook = new THREE.Vector3();
let knitWas = false;
const sacAt = new THREE.Vector3();
/** A bowled sac's view: which way it rolls (level), where the view would be; from how many ticks after the bowl. */
const rollWay = new THREE.Vector3(0, 0, 1);
const rollEye = new THREE.Vector3();
const ROLL_VIEW = 4;
/** A gag's payoff seen up close: on whom, till when (ms), from where; how far from it. */
let gagUnit = -1;
let gagUntil = 0;
const gagEye = new THREE.Vector3();
const GAG_BACK = 9;
/** The view goes to `unit` for `ms`, to see what a gag does to it. */
function gagLook(unit: number, ms: number, cut = false, side = 0, rise = 0, steady = false): void {
  if (debugCamera || menus.setup || !player.closeUps) return;
  gagSteady = steady;
  gagYawSet = false;
  gagUnit = unit;
  gagUntil = lastFrame + ms;
  gagRise = rise;
  gagFrom = lastFrame;
  gagCut = cut;
  gagSide = side;
}
/** How far round from behind the bug the gag view stands (radians): from its side, for a sneeze. */
let gagSide = 0;
/** How far over the bug the gag view looks at first (a balloon's pop, over its head), easing down to it; since when (ms). */
let gagRise = 0;
/** A steady gag view: further up, kept where it first stood round the bug (a dizzy bug's turn, turned the wrong way). */
let gagSteady = false;
let gagYaw = 0;
let gagYawSet = false;
let gagFrom = 0;
/** How high over the bug the gag view stands, tried in turn: a sneeze's, the others'. */
const GAG_LOW = [2.4, 3.6, 5.5, 8];
const GAG_UP = [4.5, 7, 10];
const GAG_STEADY = [6.5, 8.5, 11];
/** The next gag view starts at once, not by a glide (the moment would be gone before it got there). */
let gagCut = false;
/** Whether a gag had the view in the last frame. */
let gagWas = false;
/** Whether a gag has the view now. */
function gagViewed(): boolean {
  return gagUnit >= 0 && lastFrame < gagUntil && match.units[gagUnit]?.bug.alive === true && !inScene() && !rollViewed() && match.phase !== 'over';
}
/** Whether the map stands close before the view at `eye` looking along (dx, dy, dz), low in the picture (where a block would fill its bottom). */
function rollCramped(eye: THREE.Vector3, dx: number, dy: number, dz: number): boolean {
  // (the picture, its middle and its sides, low and a little high, out to 8 units: a cable there would be drawn as lines)
  for (const along of [2, 4, 6, 8])
    for (const side of [-0.45, 0, 0.45])
      for (const low of [-0.15, 0.12, 0.28]) {
        const x = eye.x + dx * along - dz * side * along;
        const y = eye.y + dy * along - low * along;
        const z = eye.z + dz * along + dx * side * along;
        if (terrain.sample(x, y, z) < 0.8) return true;
      }
  return false;
}
/** Whether a bowled sac has the view now. */
function rollViewed(): boolean {
  const p = match.projectiles[0];
  return p !== undefined && p.weapon.kind === 'sac' && p.age > ROLL_VIEW && !debugCamera && !menus.setup;
}
/** A bug the brood just bit to death (its number turns into the word); -1: none. */
let swarmedNow = -1;
/** What a brood took from each bug it bit, and the number shown for it. */
const broodHurt = new Map<number, { total: number; item: object; n: number }>();
/** Degrees the lens is widened by where the swing's view must stand close (eased), and what it eases to. */
let swingWide = 0;
/** How much further down the swing's view looks (eased). */
let swingTilt = 0;
/** The tick its swing ended (-1: it swings, or none). */
let swingOff = -1;
/** Who the swing bit (-1: nobody), and whether the view was chosen again once the spider was down. */
let swingVictim = -1;
let swingLanded = false;
let swingWideTo = 0;
let swingTumbles = false;
const swingAim = new THREE.Vector3();
const swingCam = new THREE.Vector3();
const swingLow = new THREE.Vector3();
const webViews = new WebViews(stage.scene);
const itemViews = new ItemViews(stage.scene);
const buildViews = new BuildViews(stage.scene);
const bow = new BowScene(stage.scene, stage.fx);
const lift = new LiftView(projectiles, stage.fx, bow.light, bow.targetLight, (x, y, z, n, r, g, b) => buildViews.crumbs(x, y, z, n, r, g, b), (x, y, z) => burrows.groundColor?.(x, y, z) ?? [0.3, 0.27, 0.24], stage.scene, new LiftBlock(stage.look.insideCore, stage.look.insideLine, stage.prepare, stage.epoch, stage.soften), groundMaterial);
// (everything a Titan Lift shows is compiled with the map; and every bug whole, un-culled: on a narrow screen a part of
// one is out of the warm-up's view, and its own material was compiled seconds later, when the view turned to it)
/**
 * A bug of every species on every side, dressed as a match dresses them and kept: whatever teams a match has, their
 * shaders are made. (A species picked after the map's warm-up, in the setup or in a room, started its match on bugs that
 * were never compiled: some thirty pipelines in the match's first frames.) They are made one at a time under a menu,
 * and compiled in the background after each map's warm-up (`stage.prepare`): neither is waited for.
 */
const bugSamples: THREE.Object3D[] = [];
let samplesMade: Promise<void> | null = null;
const makeSamples = (): Promise<void> =>
  (samplesMade ??= (async () => {
    for (const q of SPECIES)
      for (let side = 0; side < MAX_TEAMS; side++) {
        // (one at a time, and only under a menu: each takes a tenth of a second where its species was not yet dressed,
        // which a match would show as a stutter)
        do await new Promise((r) => setTimeout(r, 40));
        while (!menus.setup);
        const view = new BugView(q);
        const face = dress(view, side);
        castLess(view);
        // (what a face shows only when used is there too: a sample is never drawn)
        for (const o of face.hidden?.() ?? []) o.visible = true;
        bugSamples.push(view.root);
      }
  })());
/** A map's warm-up, and after it, not waited for, every sample bug's shaders on that map. */
const warmMap = (): Promise<void> =>
  stage.warm().finally(() => {
    const at = stage.epoch();
    void makeSamples().then(() => stage.prepare(bugSamples, () => stage.epoch() !== at));
  });
// (one name is always there, of no size: the names' pipeline is not let go between matches, when every name of the
// last one is disposed of, and made again in the next one's first frame)
{
  const keeper = new UnitLabel('', 0xffffff).sprite;
  keeper.scale.setScalar(1e-6);
  keeper.frustumCulled = false;
  stage.hud.add(keeper);
}
stage.warmup.add(() => [...lift.warmables(), ...lift.block.samples(), ...projectiles.samples(), ...buildViews.hitWarmables(), ...flashes.warmables(), ...lines.warmables(), ...bugViews.flatMap((v) => v.face.hidden?.() ?? []), ...bugViews.map((v) => v.view.root), ...itemViews.warmables(), ...aim.warmables(), ...burrows.warmables(), ...swingView.warmables(), ...broodLings.warmables(), ...venomed.warmables(), ...scents.warmables(), ...dizzyStars.warmables(), ...balloons.warmables(), ...pollen.warmables(), ...gotcha.warmables(), ...gales.warmables()]);
// (the shadow passes of what a lift shows are keyed apart from the warm-up's by three's shadow material: any that is still missing is made in the background, for two seconds)
lift.onBegin = () => stage.soften(120);
const antColumn = new ColumnScene(stage.scene, stage.fx, bow.light, bow.targetLight);
const brood = new BroodScene(stage.scene, stage.fx, bow.light);
const flock = new FlockScene(stage.scene, stage.fx, bow.light);
const honey = new HoneyScene(stage.scene, stage.fx, bow.light);
/** The special attack whose scene has the view now, if any. */
const inScene = (): BowScene | ColumnScene | BroodScene | FlockScene | HoneyScene | LiftView | null =>
  bow.camera.active ? bow : antColumn.camera.active ? antColumn : brood.camera.active ? brood : flock.camera.active ? flock : honey.camera.active ? honey : lift.camera.active ? lift : null;
/** What the player builds follows the pointer, until a click puts it down. */
/** What hides the bug is seen through; or (as it was) the camera moves out of the way. The player's choice. */
const seeThrough = new SeeThrough();
/** The setting the camera's way is kept under. */
const CAMERA = 'camera';
/** The numbers the next match is tuned by (the settings page changes them; kept on this device). */
let tuning = readKept(TUNING, data.settings.get('tuning'));
/** How far along the aim the view is kept free. */
const AHEAD = 14;
const aimAt = new Float64Array(3);
const lookAhead = new THREE.Vector3();
const placing = new Placing();
/** Time for reading: the clock stands still while the inventory is open on a player's turn; so much a turn, so much a match (the settings). */
const reading = { turn: 20, match: [90, 90], key: '', on: false };
/** Online, what this side may still hold the match for on its own turn with the pause box (the settings). */
const pauseReserve = new PauseReserve(60);
const places = (): boolean => !reading.on && !notMine() && !debugCamera && !menus.setup && !menus.over && match.phase === 'aim' && !match.going && match.activeUnit.bug.alive && Placing.takes(match.currentWeapon);
/** The view a spot is marked from (a brood's, a comb's). */
const markView = (): BroodScene | HoneyScene => (match.currentWeapon.kind === 'comb' ? honey : brood);
/** The player marks a spot for a brood, or a comb. */
const marking = (): boolean => !notMine() && match.stance && match.phase === 'aim' && marked(match.currentWeapon) && markView().camera.active;
const follow = new FollowCamera(stage.camera, stage.controls);
// (a glide back to the bug kept out of the map)
follow.obstacles = terrain;
// the right button turns the view (and the bug with it), the wheel zooms; the left button stays free
stage.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
const hud = new Hud();
const sound = new SoundEngine(data.settings);
const music = new MusicEngine(sound);
const gameSounds = new GameSounds(sound, music);

const state: HudState = {
  meshing: '',
  generateMs: 0,
  initialMeshMs: 0,
  lastExplosionMs: 0,
  lastExplosionWorkerMs: 0,
  lastExplosionLatencyMs: 0,
  lastExplosionChunks: 0,
  triangles: 0,
  bench: '',
};
const refresh = (): void => {
  state.triangles = chunks.triangles;
  hud.render(terrain, state);
};

// Meshing runs on a worker pool; `?mesh=main` keeps it on the main thread (to compare, or as a fallback).
let initialBatch = -1;
const workers = params.get('mesh') === 'main' ? null : MeshWorkers.create(onMeshBatch);
state.meshing = `${workers ? `${workers.size} worker${workers.size > 1 ? 's' : ''}` : 'main thread'} · ${stage.backend}`;

/** A batch of chunk meshes is ready: show all of them in this frame (neighbours must change together). */
function onMeshBatch(b: MeshBatch): void {
  const t0 = performance.now();
  for (const m of b.meshes) chunks.apply(m.id, m.mesh);
  const now = performance.now();
  if (b.id === initialBatch) {
    state.initialMeshMs = now - b.startedAt;
    menus.meshed = true;
  } else {
    state.lastExplosionMs = b.postMs + (now - t0);
    state.lastExplosionWorkerMs = b.workerMs;
    state.lastExplosionLatencyMs = now - b.startedAt;
    state.lastExplosionChunks = b.meshes.length;
  }
  refresh();
}

let match: Match;
/** What each side sees of the others on the mini-map (the map perks): made with the match, told of every tick. */
let mapSight: MapSight | null = null;
/** Whose mini-map it is: online, this side's; else the last side a player here played (the computer's, if none has). */
let mapViewer = -1;
/** Online, what the server said the match was worth to this side ('': not said yet, or not online). */
let resultLine = '';
/** A special attack starts: its scene is set up with the frame's bugs in place. */
let bowPending = false;
/** The turntable's turn when the drawn ground was indexed. */
let indexedTurns = 0;
let views: ScenarioViews;
let bugViews: { view: BugView; face: Face; wing: number; hover: number; blink: number; label: UnitLabel; height: number }[] = [];

/** New map and new match from one number: the seed is all two players need to share. */
function newMatch(s: number): void {
  startMap();
  groundStep(null, s);
  stage.setScenario(scenario, layout);
  finishMap(s);
}

/** When the map being made was started (for `state.generateMs`). */
let mapT0 = 0;
/**
 * A new map is made in three parts, `newMatch` running them at once and `loadMap` (the menu's map change) a few frames
 * apart: `startMap` (the last match's record), `groundStep` (the terrain and its meshes), `stage.setScenario`'s steps,
 * `finishMap` (the views and the teams).
 */
function startMap(): void {
  // (the last match's record first, while its map is as it left it)
  keepRecord('left');
  mapT0 = performance.now();
}
/** The ground of the map: made here (`made` null) or taken from the generation worker's; its meshes are asked for. */
function groundStep(made: GenReply | null, s: number): void {
  const chunksNow = mapSize(scenario);
  if (chunksNow.join() !== [terrain.cx, terrain.cy, terrain.cz].join()) {
    terrain.resize(...chunksNow);
    chunks.clear();
  }
  buildViews.raze();
  lift.block.reset();
  blastSoftened = false;
  if (made) applyGenerated(terrain, layout, made);
  else scenario.generate(terrain, s, layout);
  chunks.setSharp(scenario.sharpEdges);
  // (a batch of an older map change may still come: only this map's first batch says it is meshed)
  menus.meshed = workers === null;
  if (workers) {
    workers.reset();
    initialBatch = workers.request(terrain, chunks.sharp);
  } else {
    state.initialMeshMs = chunks.sync(terrain).ms;
  }
}
function finishMap(s: number): void {
  for (const step of finishSteps(s)) step();
}
/** The views and the teams of the new map, in steps (the ground's digest and the match are 50 ms each). */
function finishSteps(s: number): (() => void)[] {
  return [
    () => finishViews(),
    () => {
      made = { seed: s, ground: groundDigest(terrain) };
    },
    () => newTeams(s),
  ];
}
function finishViews(): void {
  seeThrough.give(stage.look.material);
  seeThrough.apply(stage.scene, bugViews.map((v) => v.view.root));
  follow.chaseElevation = scenario.chaseElevation ?? CHASE_ELEVATION;
  views = viewsFor(scenario.id, terrain, layout);
  state.generateMs = performance.now() - mapT0;
  state.lastExplosionMs = 0;
  state.lastExplosionWorkerMs = 0;
  state.lastExplosionLatencyMs = 0;
  state.lastExplosionChunks = 0;
  state.bench = '';
}

/** The map generation worker (null: the ground is made on this thread). */
const mapWorker = params.get('mapworker') === '0' ? null : new MapWorker();
/** Counts the menu's map changes: one that finds a newer number gives way. */
let mapToken = 0;
/** The menu's map change is going on: a frame draws only the menus. */
let mapLoading = false;
/** A frame of a map change goes on to the next step while it has used less than this. */
const STEP_BUDGET_MS = 4;
const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
/**
 * The menu's map change: the ground is made in a worker, then the map is built in steps, one a frame, with the world held
 * (not drawn): no frame is longer than its biggest step. A newer change takes over at any step.
 */
async function loadMap(s: number): Promise<void> {
  const token = ++mapToken;
  const sc = scenario;
  // (an older change is half way: the world stays held between its end and this one's start)
  const early = mapLoading ? stage.hold() : null;
  let g: GenReply | null = null;
  try {
    g = (await mapWorker?.generate({ id: token, scenario: sc.id, seed: s, size: mapSize(sc) })) ?? null;
  } catch {
    g = null;
  }
  if (token !== mapToken) {
    early?.();
    return;
  }
  const release = stage.hold();
  early?.();
  mapLoading = true;
  try {
    // (dev: how long each part took, in `__mapSteps`)
    const timed = (name: string, f: () => void): void => {
      const t = performance.now();
      f();
      if (import.meta.env.DEV) ((globalThis as { __mapSteps?: [string, number][] }).__mapSteps ??= []).push([name, Math.round(performance.now() - t)]);
    };
    timed('ground', () => {
      startMap();
      groundStep(g, s);
    });
    // (a frame runs steps while they are quick: a few small ones go together, a big one has a frame of its own)
    const steps = [...stage.setScenarioSteps(sc, layout), ...finishSteps(s)];
    for (let i = 0; i < steps.length; ) {
      await nextFrame();
      if (token !== mapToken) return;
      const from = performance.now();
      do {
        timed(`step ${i}`, steps[i++]);
      } while (i < steps.length && performance.now() - from < STEP_BUDGET_MS);
    }
    if (import.meta.env.DEV) performance.mark('map:warm');
    void warmMap()
      .catch((e) => console.error(e))
      .finally(() => {
        if (token === mapToken) {
          menus.warm = true;
          menus.warming = false;
        }
      });
  } catch (e) {
    // (a step failed: the map is made again here, at once, so the menu still opens)
    console.error(e);
    if (token === mapToken) {
      newMatch(s);
        void warmMap().catch((err) => console.error(err)).finally(() => {
        menus.warm = true;
        menus.warming = false;
      });
    }
  } finally {
    if (token === mapToken) mapLoading = false;
    release();
  }
}

/** The map as it was made (its seed, and its ground's digest): a match on it, unchanged, can be made again from the seed. */
let made = { seed: -1, ground: '' };
/** Records the match being played (every input), kept when it ends or is left. */
let recorder: Recorder | null = null;
/** Most matches kept as records on this device. */
const KEEP_RECORDS = 20;
/** Keep the record of the match being played (once), as it stands. */
function keepRecord(end: MatchRecord['end']): void {
  const r = recorder;
  recorder = null;
  // (a few seconds of one is not worth keeping)
  if (!r || r.length < 600) return;
  const rec = r.finish(end);
  const id = `${Date.now().toString(36)}-${rec.setup.seed}`;
  data.cache.put('replays', id, rec as unknown as Collections['replays']);
  const ids = data.cache.ids('replays').sort();
  for (const old of ids.slice(0, Math.max(0, ids.length - KEEP_RECORDS))) data.cache.remove('replays', old);
}

/** New teams on the map as it is; `turns`: how far its turntable has turned. */
function newTeams(s: number, turns = 0): void {
  keepRecord('left');
  const sides = teams();
  mapSight = null;
  match = new Match(terrain, sides, s, { tuning, turned: turns, turnSeconds: rules.seconds, wind: rules.wind, strictBounds: scenario.strictBounds, spawnLevels: scenario.spawnLevels === true, turntable: scenario.turntable?.(terrain.W, terrain.H, terrain.D), confine: scenario.confine?.(terrain.W, terrain.H, terrain.D) });
  const groundNow = (): string => groundDigest(terrain);
  const start = groundNow();
  const setup: MatchSetup = {
    scenario: scenario.id,
    size: [terrain.cx, terrain.cy, terrain.cz],
    seed: s,
    teams: sides.map((q) => ({ name: q.name, species: q.species.id, special: q.special, members: q.members, color: q.color, size: q.size, growth: q.growth })),
    rules: { turnSeconds: rules.seconds, wind: rules.wind, turned: turns },
    tuning: { version: tuning.version, changed: { ...tuning.changed }, hash: tuning.hash },
    fresh: made.seed === s && made.ground === start,
  };
  recorder = new Recorder(setup, match, groundNow, start);
  if (online) {
    // (online the room records the match; this side steps it in lockstep, first with every input it missed)
    recorder = null;
    const sight = (mapSight = new MapSight(match));
    online.attach(match, () => sight.tick());
  }

  brains = players.map((id, i) => {
    const s = SKILLS.find((q) => q.id === id);
    return s ? new Brain(s, seed * 2 + i) : null;
  });
  prevTurns = turns;
  for (const v of bugViews) {
    v.view.dispose();
    v.label.dispose();
  }
  bugViews = match.units.map((u) => {
    const view = new BugView(u.bug.species);
    const face = dress(view, u.team);
    castLess(view);
    // (its class: a little bigger or smaller, and named for it)
    if (u.cls.look?.scale) view.root.scale.setScalar(u.cls.look.scale);
    const plain = u.cls === plainClass(u.bug.species.id);
    // (the last level's name is of gold)
    const label = new UnitLabel(plain ? u.name : `${u.cls.name.toLowerCase()} ${u.name.split(' ').pop()}`, (match.teams[u.team].growth?.level ?? 1) >= LEVELS ? 0xffd45a : match.teams[u.team].color);
    stage.scene.add(view.root);
    stage.hud.add(label.sprite);
    return { view, face, wing: 0, hover: 0, blink: 1 + Math.random() * 4, label, height: u.bug.species.radius * 2.4 };
  });
  bestHit = 0;
  minimap.touch();
  reading.match = match.teams.map(() => match.tuning.get(RULE.readMatch));
  reading.key = '';
  pauseReserve.left = match.tuning.get(RULE.pauseMatch);
  webViews.clear();
  swingView.clear();
  broodLings.clear();
  balloons.clear();
  pollen.clear();
  swingBitAt = -1;
  swingWay = null;
  swingUntil = -1;
  itemViews.clear();
  buildViews.clear(match.teams.map((t) => t.species.id));
  burrows.clear();
  gales.clear();
  scents.clear();
  venomed.clear();
  warded.clear();
  alarmed.clear();
  pulses.clear();
  flung.clear();
  galeLook = -1;
  galeVictim = -1;
  galeAfter = -1;
  punch = 0;
  bow.clear();
  antColumn.clear();
  brood.clear();
  flock.clear();
  honey.clear();
  gameSounds.reset(match, scenario.id);
  indexedTurns = turns;
  ground.reset(stage.scene, [...bugViews.map((v) => v.view.root), buildViews.root, stage.warmup.root]);
  hud.setupMatch(match, WEAPONS, (i) => controls.selectWeapon(i));
  const active = bugViews[match.active];
  active.view.update(match.activeUnit.bug, 1, 0);
  startCamera();
  refresh();
}

/** Damage a special attack did, to show when its flash is over. */
const heldDamage: { unit: number; amount: number }[] = [];
function showDamage(unit: number, amount: number, long: boolean, over = false, low = false): object | null {
  const u = match.units[unit];
  // (the glove's bug: shown as it lands; the bitten one, as it is bitten)
  if (bitten.has(unit)) {
    bitten.set(unit, (bitten.get(unit) ?? 0) + amount);
    return null;
  }
  if (gloved.has(unit)) {
    gloveHurt.set(unit, (gloveHurt.get(unit) ?? 0) + amount);
    return null;
  }
  const stung = flock.camera.active;
  if (stung) texts.clear();
  // (beside it: over it is the one that stung it)
  at2.set(stung ? -2.6 : 0, 0, 0).applyQuaternion(stage.camera.quaternion);
  at.set(u.bug.x, u.bug.y + (stung ? 0.4 : bugViews[unit].height + (long ? 2.7 + (unit % 2) * 0.9 : 1.5 + (unit % 2) * 0.6)), u.bug.z).add(at2);
  // (not up in the HUD's band at the top: then beside its name instead)
  // (beside its name it goes sooner, before it rises past it)
  // (`over`: always over it, its bites one over the other)
  // (a decoy's glove: on the bug it threw, which the view is going to)
  // (a balloon's bug, landed, the view near: beside it, low, by its "splat!")
  if (poppedAt.has(unit) || low) {
    at2.set(1.2, 0, 0).applyQuaternion(stage.camera.quaternion);
    at.set(u.bug.x, u.bug.y + (low ? bugViews[unit].height + 0.6 : 1.1), u.bug.z).add(at2);
  }
  const beside = !stung && !over && !gloved.has(unit) && !poppedAt.has(unit) && at3.copy(at).project(stage.camera).y > 0.6;
  if (beside) {
    at2.set(unit % 2 ? 3.6 : -3.6, 0, 0).applyQuaternion(stage.camera.quaternion);
    at.set(u.bug.x, u.bug.y + bugViews[unit].height - 0.2, u.bug.z).add(at2);
  }
  return texts.spawn(`-${amount}`, stung ? 0xffc83a : match.teams[u.team].color, at, beside ? 1.2 : long && !stung ? 2.6 : 1.1, stung ? 1.8 : 1);
}

/** A word over a bug (what was done to it): over it, or, up in the HUD's band, beside its name (the side its damage is not). */
function wordOver(unit: number, word: string, color: number): object {
  const u = match.units[unit];
  at.set(u.bug.x, u.bug.y + bugViews[unit].height + 2.2, u.bug.z);
  if (at3.copy(at).project(stage.camera).y > 0.6) {
    at2.set(unit % 2 ? -3.8 : 3.8, 0, 0).applyQuaternion(stage.camera.quaternion);
    at.set(u.bug.x, u.bug.y + bugViews[unit].height + 0.4, u.bug.z).add(at2);
  }
  return texts.spawn(word, color, at, 1.2);
}
/** Words of the gags shown now: gone when the turn changes, so they never lie over the next turn's. */
const gagWords: object[] = [];
function gagWord(w: object): object {
  gagWords.push(w);
  if (gagWords.length > 16) gagWords.shift();
  return w;
}

/** The sight of a special attack: where its dart points, and how far the string is drawn. */
const sight = document.getElementById('sight') as unknown as SVGElement;
const sightPull = sight.querySelector('.pull') as SVGElement;
const sightAim = new Float64Array(3);
function placeSight(): void {
  const on = match.stance && match.phase === 'aim' && (bow.camera.active || lift.camera.active) && !debugCamera;
  sight.classList.toggle('on', on);
  if (!on) return;
  const b = match.activeUnit.bug;
  match.aimDirection(match.activeUnit, sightAim);
  // (where a dart at full draw would end: its drop and the wind are in it; a weaker pull falls short of it)
  const w = match.currentWeapon;
  const out = b.species.radius + 0.5;
  // (a lifted block goes from over its head)
  const high = w.kind === 'lift' ? b.species.radius + LIFT_HIGH : 0;
  at.set(b.x + sightAim[0] * out + b.nx * high, b.y + sightAim[1] * out + b.ny * high, b.z + sightAim[2] * out + b.nz * high);
  at2.set(sightAim[0], sightAim[1], sightAim[2]).multiplyScalar(w.maxSpeed);
  liftPath.length = 0;
  for (let n = 0; n < 150; n++) {
    if (n % 3 === 0) liftPath.push(at.x, at.y, at.z);
    at2.x += match.windX * w.windFactor * DT;
    at2.y -= GRAVITY * w.gravityFactor * DT;
    at2.z += match.windZ * w.windFactor * DT;
    at.addScaledVector(at2, DT);
    if (terrain.sample(at.x, at.y, at.z) < 0.3 || at.x < 0 || at.z < 0 || at.x > terrain.W || at.z > terrain.D) break;
    if (match.units.some((q) => q !== match.activeUnit && q.bug.alive && (q.bug.x - at.x) ** 2 + (q.bug.y - at.y) ** 2 + (q.bug.z - at.z) ** 2 < (q.bug.species.radius + 0.4) ** 2)) break;
  }
  liftPath.push(at.x, at.y, at.z);
  terrain.normal(at.x, at.y, at.z, liftN);
  liftNormal.set(liftN[0], liftN[1], liftN[2]);
  if (liftNormal.lengthSq() < 0.5) liftNormal.set(0, 1, 0);
  stage.camera.updateMatrixWorld();
  at.project(stage.camera);
  const box = canvas.getBoundingClientRect();
  sight.style.transform = `translate(${(box.left + ((at.x + 1) / 2) * box.width).toFixed(1)}px, ${(box.top + ((1 - at.y) / 2) * box.height).toFixed(1)}px)`;
  sightPull.setAttribute('stroke-dasharray', `${match.charging ? (match.power * 100).toFixed(0) : 0} 100`);
}

const at = new THREE.Vector3();
const at2 = new THREE.Vector3();
/** Where a full-charge throw goes, for the Titan Lift's guide (x, y, z in turn). */
/** A special attack's scene has the names and damage numbers hidden (they come back when it is over). */
let hudByScene = false;
const liftPath: number[] = [];
const liftNormal = new THREE.Vector3(0, 1, 0);
const liftN: [number, number, number] = [0, 1, 0];
const at3 = new THREE.Vector3();
function handleEvents(events: readonly MatchEvent[]): void {
  for (const e of events) {
    itemViews.on(e);
    buildViews.on(e, match);
    burrows.on(e, match);
    if (e.type === 'emerge') {
      shake = 0.32;
      burrowAfter = 1.4;
    }
    if (e.type === 'burrow') burrowPath = e.path.slice();
    if (e.type === 'explosion' || e.type === 'dig' || e.type === 'burrow' || e.type === 'built' || e.type === 'worn' || e.type === 'pieceGone' || e.type === 'regrown') minimap.touch();
    switch (e.type) {
      case 'open': {
        const look = ITEM_LOOKS[e.kind];
        // (a gag box: which joke it gave, and where to find it)
        const gag = e.kind === 'gag' ? WEAPONS[e.gain] : undefined;
        const what = e.kept ? `${look.name} kept` : e.kind === 'patch' ? `+${e.gain}` : gag ? `${gag.name}!` : look.name;
        // (a decoy's word comes when what is in it comes out)
        if (e.kind !== 'decoy') texts.spawn(what, parseInt(look.color.slice(1), 16), at.set(e.x, e.y + 2.2, e.z), 1.5, 1);
        hud.found(match, e.unit, e.kind, look, e.kept, gag ? `a ${gag.name} · inventory (I), Gags` : undefined);
        if (e.kind === 'dud') break;
        // (a decoy: the glove at whoever opened it, or a cockroach's bite)
        if (e.kind === 'decoy') {
          // (it peeks in first: "?"; then the glove, or the bite)
          decoyAt.set(e.x, e.y, e.z);
          decoyBy = e.unit;
          decoyOpened = lastFrame;
          // (at once: the peek is short)
          gagLook(e.unit, 3000, true);
          gotcha.open(decoyAt, bugViews[e.unit].view.root.position, lastFrame, e.gain === 1);
          // (a frame later, once the view is on it: a word is kept on the screen by the view it is put in)
          const who = e.unit;
          soon(1, () => {
            const u = match.units[who].bug;
            at2.set(1.3, 0, 0).applyQuaternion(stage.camera.quaternion);
            gagWord(texts.spawn('?', 0xf2f2ee, at.set(u.x, u.y + bugViews[who].height + 0.4, u.z).add(at2), 0.5, 2, false));
          });
          break;
        }
        flashes.spawn(at.set(e.x, e.y, e.z), 0.9);
        break;
      }
      case 'burning':
        texts.spawn('burning', 0xff8a2a, at.set(e.x, e.y + 2.5, e.z));
        break;
      case 'worn':
        texts.spawn(e.word, e.word === 'melting' ? 0xffc040 : 0xffb080, at.set(e.x, e.y + 2, e.z));
        break;
      case 'conducts':
        texts.spawn('conducts', 0x8fe3ff, at.set(e.x, e.y + 2, e.z));
        break;
      case 'tired':
        texts.spawn('slowed', 0xf2f2ee, at.set(e.x, e.y + 2, e.z));
        break;
      case 'burst':
        texts.spawn('burst!', 0x9fe8ff, at.set(match.units[e.unit].bug.x, match.units[e.unit].bug.y + 2.6, match.units[e.unit].bug.z));
        break;
      case 'heal':
        texts.spawn(`+${e.amount}`, 0xff7fa5, at.set(match.units[e.unit].bug.x, match.units[e.unit].bug.y + 3, match.units[e.unit].bug.z));
        break;
      case 'use': {
        const look = ITEM_LOOKS[e.kind];
        const b = match.units[e.unit].bug;
        texts.spawn(e.kind === 'patch' ? `+${e.gain}` : look.name, parseInt(look.color.slice(1), 16), at.set(b.x, b.y + 3, b.z), 1.5);
        break;
      }
      case 'fuse':
        texts.spawn('fuse blown', 0x8ccaff, at.set(match.units[e.unit].bug.x, match.units[e.unit].bug.y + 3.2, match.units[e.unit].bug.z));
        break;
      case 'reacted':
        // (set in caramel: said once, over the caramel)
        if (e.word === 'set in caramel') break;
        // (tags met on a bug: what came of it, in a word)
        // (several at once, a little apart: by the bug's place in its team, up and to the side)
        at2.set(e.unit % 2 ? 2.4 : -2.4, (e.unit % 3) * 0.7 - 0.7, 0).applyQuaternion(stage.camera.quaternion);
        texts.spawn(e.word, 0xffc98a, at.set(match.units[e.unit].bug.x, match.units[e.unit].bug.y + 2.4, match.units[e.unit].bug.z).add(at2));
        break;
      case 'noRoom':
        // (a burrow where the ground is too thin, or hard: it says so)
        if (e.why) {
          texts.spawn(e.why, 0xff8a6a, at.set(match.units[e.unit].bug.x, match.units[e.unit].bug.y + 3, match.units[e.unit].bug.z), 1.6, 0.6);
          break;
        }
        texts.spawn(match.currentWeapon.kind === 'burrow' && match.burrowPath(match.units[e.unit], 0, burrowWay).length < 12 ? 'cannot dig here' : match.built ? 'once a turn' : 'no room', 0xff8a6a, at.set(match.units[e.unit].bug.x, match.units[e.unit].bug.y + 3, match.units[e.unit].bug.z));
        break;
      case 'bared':
        if (e.broken && match.units[e.unit].bug.alive) texts.spawn('shelter broken', 0xffd9a0, at.set(match.units[e.unit].bug.x, match.units[e.unit].bug.y + 3.2, match.units[e.unit].bug.z));
        break;
      case 'caught':
        texts.spawn('caught', 0xf2f2ee, at.set(e.x, e.y + 1.4, e.z));
        break;
      case 'box':
        hud.box(match.items.list.find((q) => q.id === e.id)?.by ?? 'bee');
        break;
      case 'explosion':
        // (the view holds where it is a moment: it does not go on into the crater)
        blastAt = lastFrame;
        blastLift = 0;
        blastNeed = -1;
        if (!blastSoftened) {
          blastSoftened = true;
          stage.soften(120);
        }
        // (a blast takes the glaze off caramel it reaches)
        honey.blast(e.x, e.y, e.z, e.radius);
        // (an ant column digs: no fireball)
        if (!antColumn.camera.active && !flock.camera.active) flashes.spawn(at.set(e.x, e.y, e.z), e.radius);
        // (lumps of the ground thrown out, of its colour)
        {
          // (its outside's colour a little, mostly the broken inside, as the crater's walls)
          const c = scenario.inside?.skin ?? burrows.groundColor?.(e.x, e.y + e.radius, e.z) ?? [0.3, 0.27, 0.24];
          const k = scenario.inside?.core ?? [0.17, 0.15, 0.125];
          const l = scenario.inside?.line ?? k;
          buildViews.rubble(e.x, e.y, e.z, e.radius, [c[0] * 0.2 + k[0] * 0.8, c[1] * 0.2 + k[1] * 0.8, c[2] * 0.2 + k[2] * 0.8], c, [k[0] * 0.3 + l[0] * 0.7, k[1] * 0.3 + l[1] * 0.7, k[2] * 0.3 + l[2] * 0.7]);
        }
        // (a blast's crater is uneven: the same shape the terrain was carved to)
        stage.craters.add(e.x, e.y, e.z, e.radius, true);
        ground.addCrater(e.x, e.y, e.z, e.radius, true);
        lookAtSpot(e.x, e.y, e.z);
        ground.dropLoose(e.x, e.y, e.z, e.radius);
        break;
      case 'arc':
        lines.arc(at.set(e.x1, e.y1, e.z1), at2.set(e.x2, e.y2, e.z2));
        break;
      case 'burrow':
        // (a tunnel under the ground: no beam, the walls of it shaded as a tunnel's)
        // (its way up is not there yet: it breaks through at the end)
        for (let k = 0; k + 6 < e.path.length; k += 3) {
          const p = e.path;
          stage.craters.addTunnel(p[k], p[k + 1], p[k + 2], p[k + 3], p[k + 4], p[k + 5], e.radius);
          ground.addTunnel(p[k], p[k + 1], p[k + 2], p[k + 3], p[k + 4], p[k + 5], e.radius);
          ground.dropLoose(p[k], p[k + 1], p[k + 2], e.radius + 2);
        }
        burrowUp = [...e.path.slice(6, 12), e.radius];
        break;
      case 'emerge':
        if (burrowUp.length === 7) {
          const p = burrowUp;
          stage.craters.addTunnel(p[0], p[1], p[2], p[3], p[4], p[5], p[6]);
          ground.addTunnel(p[0], p[1], p[2], p[3], p[4], p[5], p[6]);
          ground.dropLoose(p[3], p[4], p[5], p[6] + 2);
          minimap.touch();
        }
        break;
      case 'opened':
        // (a tunnel's mouth opened to the sky: what is drawn over it opens, and what lay on it falls)
        stage.craters.addTunnel(e.x1, e.y1, e.z1, e.x2, e.y2, e.z2, e.radius);
        ground.addTunnel(e.x1, e.y1, e.z1, e.x2, e.y2, e.z2, e.radius);
        ground.dropLoose(e.x1, e.y1, e.z1, e.radius + 2);
        minimap.touch();
        break;
      case 'dig':
        lines.beam(at.set(e.x1, e.y1, e.z1), at2.set(e.x2, e.y2, e.z2));
        stage.craters.addTunnel(e.x1, e.y1, e.z1, e.x2, e.y2, e.z2, e.radius);
        ground.addTunnel(e.x1, e.y1, e.z1, e.x2, e.y2, e.z2, e.radius);
        for (let k = 0; k <= 4; k++) ground.dropLoose(e.x1 + ((e.x2 - e.x1) * k) / 4, e.y1 + ((e.y2 - e.y1) * k) / 4, e.z1 + ((e.z2 - e.z1) * k) / 4, e.radius + 2);
        break;
      case 'turn':
        for (const w of gagWords) texts.drop(w);
        gagWords.length = 0;
        // (dizzy from a blow before: said, so the player knows why its keys turn it the wrong way)
        // (once the view is on it: big, over it, a moment)
        if (match.dizzyLeft(e.unit) > 0) {
          wrongShown.delete(e.unit);
          swapSay = e.unit;
          swapFrom = lastFrame;
          // (a still view on it, in open air: it turns the wrong way against a world that keeps still)
          gagLook(e.unit, 2600, false, 0, 0, true);
        }
        aimUsed = false;
        chasePending = true;
        deathFocus = -1;
        hit.on = false;
        break;
      case 'death': {
        // a bug that fell out of the world is just gone; any other dies on screen, and the camera looks
        const u = match.units[e.unit];
        if (u.bug.y > KILL_Y && deathFocus < 0) deathFocus = e.unit;
        // (one a gale threw off the map: said where it went over)
        else if (u.bug.y <= KILL_Y && flung.has(e.unit)) texts.spawn('swept away!', 0xbfeaff, at.set(u.bug.x, Math.max(u.bug.y, 2) + 4, u.bug.z));
        break;
      }
      case 'special':
        bowPending = match.currentWeapon.kind === 'arrow';
        break;
      case 'fire':
        if (aimUsed && !notMine()) aimShots++;
        // (a gale's view, set as it went out, is kept)
        if (match.currentWeapon.kind !== 'gale') hit.on = false;
        if (match.currentWeapon.kind === 'arrow') bow.onFire();
        else if (match.currentWeapon.kind === 'column') antColumn.onFire();
        else if (match.currentWeapon.kind === 'brood') brood.onFire(match, ground);
        else if (match.currentWeapon.kind === 'flock') flock.onFire();
        else if (match.currentWeapon.kind === 'lift') lift.thrown(bugViews[e.unit].view);
        break;
      case 'ring':
        flock.onRing(e.index, e.x, e.y, e.z);
        break;
      case 'sting':
        flock.onSting(e.x, e.y, e.z, e.unit >= 0 ? bugViews[e.unit].view : null);
        break;
      case 'cover':
        brood.onCover(e.units, bugViews.map((v) => v.view));
        break;
      case 'comb':
        honey.onComb(e);
        break;
      case 'combHit':
        honey.onHit(e);
        shake = Math.max(shake, 0.65);
        break;
      case 'caramel':
        honey.setAt.length = 0;
        for (const i of e.units) honey.setAt.push(new THREE.Vector3(match.units[i].bug.x, match.units[i].bug.y, match.units[i].bug.z));
        honey.onCaramel(e);
        // (one word for it, over the caramel)
        at2.set(-3, 0, 0).applyQuaternion(stage.camera.quaternion);
        texts.spawn(e.units.length > 0 ? 'set in caramel!' : 'caramel!', 0xffb43a, at.set(e.x, e.y + e.half + 2.2, e.z).add(at2));
        break;
      case 'lights':
        brood.onLights();
        break;
      case 'shell': {
        const u = match.units[e.unit];
        texts.spawn('shell cracked!', 0xffd9a0, at.set(u.bug.x, u.bug.y + bugViews[e.unit].height + 2.2, u.bug.z));
        break;
      }
      case 'swarm':
        antColumn.onSwarm();
        break;
      case 'collapse':
        antColumn.onCollapse(e.x, e.y, e.z);
        break;
      case 'gale': {
        // (from a little before the bug, along the aim; the view shakes with it, its lens kicks wide)
        const r = match.units[e.unit].bug.species.radius;
        gales.spawn(at.set(e.x + e.dx * 0.8, e.y + e.dy * 0.8 + 0.4, e.z + e.dz * 0.8), at2.set(e.dx, e.dy, e.dz), e.reach, e.cone, r + 0.4);
        shake = Math.max(shake, 0.35);
        punch = 1;
        // (the view looks down the cone, at all it sweeps, not at each bug it throws)
        // (it goes out as the shot is fired, still in the aim: so the view is set here, not through lookAtSpot)
        // (on what lies between the bug and the cone's far end, until the front has passed)
        galeLook = match.tick + Math.ceil((e.reach * TICK_RATE) / GALE_SPEED);
        galeVictim = -1;
        hit.on = !inScene();
        hit.unit = -1;
        hit.amount = 0;
        hit.until = galeLook + (TICK_RATE >> 1);
        hit.at.set(e.x + e.dx * e.reach * 0.5, e.y, e.z + e.dz * e.reach * 0.5);
        const hl = Math.hypot(e.dx, e.dz) || 1;
        galeWay[0] = e.dx / hl;
        galeWay[1] = e.dz / hl;
        break;
      }
      case 'grip': {
        // (torn up in its jaws and thrown over its back: it tumbles as it flies, as one a gale threw)
        const u = match.units[e.target];
        gales.hit(at.set(u.bug.x, u.bug.y, u.bug.z), e.vx, e.vy + 4, e.vz);
        bugViews[e.target].view.flash = 1;
        bugViews[e.unit].view.flash = 0.5;
        if (e.vy > 0) flung.set(e.target, match.tick);
        wordOver(e.target, 'gripped!', 0xff9a6a);
        shake = Math.max(shake, 0.3);
        break;
      }
      case 'mend':
        // (soil and splinters packed back in: dust where it grew back)
        if (e.pieces > 0) buildViews.dust(e.x, e.y, e.z, 8);
        texts.spawn(e.pieces > 0 ? 'mended' : 'put out', 0xd9a85c, at.set(e.x, e.y + 3, e.z), 1.2);
        break;
      case 'scent': {
        scents.add(e.target, at.copy(bugViews[e.unit].view.root.position), at2.copy(bugViews[e.target].view.root.position), performance.now());
        wordOver(e.target, 'tracked', 0xffc94a);
        break;
      }
      case 'dragline':
        webViews.drag(e.unit, e.x, e.y, e.z, performance.now());
        break;
      case 'nectar': {
        const b = match.units[e.target].bug;
        pulses.pulse(at.set(b.x, b.y - b.species.radius * 0.6, b.z), 2.2, 0xff7fa5, performance.now(), 1100);
        wordOver(e.target, 'nectar', 0xff7fa5);
        break;
      }
      case 'alarm': {
        const b = match.units[e.unit].bug;
        pulses.pulse(at.set(b.x, b.y - b.species.radius * 0.6, b.z), ALARM.reach, 0xff8c3a, performance.now(), 1300);
        wordOver(e.unit, 'alarm!', 0xff8c3a);
        break;
      }
      case 'hum':
        pulses.pulse(at.set(e.x, e.y - 0.5, e.z), e.reach, 0xffe07a, performance.now(), 800);
        pulses.pulse(at, e.reach * 0.75, 0xffe07a, performance.now() + 110, 800);
        gales.land(at.set(e.x, e.y - 0.8, e.z));
        for (const i of e.hit) {
          const q = match.units[i].bug;
          gales.hit(at.set(q.x, q.y, q.z), q.vx, q.vy, q.vz);
          flung.set(i, match.tick);
        }
        shake = Math.max(shake, 0.2);
        break;
      case 'playDead':
        if (e.on) wordOver(e.unit, 'plays dead', 0xc9a27a);
        break;
      case 'bodyguard':
        if (e.took) {
          // (the shield took it: said over the shield, which flashes; the ally it saved flashes a little)
          bugViews[e.unit].view.flash = 1;
          bugViews[e.ward].view.flash = 0.35;
          wordOver(e.unit, 'took it!', 0x7fc8ff);
          shake = Math.max(shake, 0.2);
        } else wordOver(e.ward, 'guarded', 0x7fc8ff);
        break;
      case 'wireSnap':
        bugViews[e.unit].view.flash = 1;
        wordOver(e.unit, 'tripped!', 0xf2f2ee);
        shake = Math.max(shake, 0.15);
        break;
      case 'swing': {
        swingView.shoot(e.x, e.y, e.z, lastFrame);
        const b = match.units[e.unit].bug;
        const l = Math.hypot(e.x - b.x, e.z - b.z);
        swingWay = l > 0.5 ? [(e.x - b.x) / l, (e.z - b.z) / l] : [b.fx, b.fz];
        swingUntil = Number.MAX_SAFE_INTEGER;
        swingHold.set(e.x, e.y, e.z);
        swingRope = match.swing?.target ?? Math.max(4, e.y - b.y);
        swingEyeSet = false;
        // (the thread goes taut: a jolt)
        shake = Math.max(shake, 0.12);
        swingVictim = -1;
        swingLanded = false;
        break;
      }
      case 'hatch': {
        broodLings.burst(at.set(e.x, e.y, e.z), lastFrame);
        // (a burst of silk, a stop of a few frames and a moment slow, as a swing's bite has)
        swingView.bit(lastFrame, 0.35, at, 0, 0, 0.12);
        const n = e.targets.filter((t) => t >= 0).length;
        // (over it in the picture, seen from high or low: up the view's own up, as well as the world's)
        texts.spawn(n > 0 ? 'hatched!' : 'hatched: nobody near', 0xf0e6c8, at.set(e.x, e.y + 2.5, e.z).addScaledVector(at2.set(0, 1, 0).applyQuaternion(stage.camera.quaternion), 4.8), 1.3, 1, false);
        shake = Math.max(shake, 0.16);
        broodAt.set(e.x, e.y, e.z);
        broodTargets = e.targets.filter((t) => t >= 0);
        broodEyeSet = false;
        broodNear = 0;
        broodWide = 1;
        broodHurt.clear();
        broodUntil = Number.MAX_SAFE_INTEGER;
        break;
      }
      case 'lingBite': {
        // (its damage, that comes next, joins the brood's number)
        lingBit = e.target;
        // (a soft flash, not lit again while it is still on: bite after bite it would wash the bug out)
        // (toward its own team's colour, never white: it stays its colour)
        if (bugViews[e.target].view.flash <= 0) {
          bugViews[e.target].view.flash = 0.12;
          bugViews[e.target].view.flashTo.set(match.teams[match.units[e.target].team].color);
        }
        // (bitten to death by the brood)
        if (!match.units[e.target].bug.alive || match.units[e.target].bug.health <= 0) {
          // (its number becomes the word: one line over it)
          swarmedNow = e.target;
          // (wrapped in silk where it fell)
          broodLings.wrap(bugViews[e.target].view.root.position, match.units[e.target].bug.species.radius, lastFrame);
        }
        break;
      }
      case 'swingEnd':
        swingView.letGo(bugViews[e.unit].view.root.position, e.why === 'cut', lastFrame);
        break;
      case 'swingHit': {
        const q = match.units[e.target].bug;
        bugViews[e.target].view.flash = 1;
        bugViews[e.unit].view.flash = 0.5;
        const hard = swingHarm(e.speed);
        wordOver(e.target, 'bitten!', 0xe8f0f4);
        shake = Math.max(shake, 0.18 + 0.3 * hard);
        swingView.bit(lastFrame, hard, at.set(q.x, q.y, q.z), q.vx, q.vz);
        swingPush = 1;
        swingVictim = e.target;
        swingBitAt = lastFrame;
        break;
      }
      case 'pounceHit':
        bugViews[e.target].view.flash = 1;
        gales.hit(at.set(match.units[e.target].bug.x, match.units[e.target].bug.y, match.units[e.target].bug.z), 0, 6, 0);
        gales.hit(at, 4, 3, 4);
        gales.hit(at, -4, 3, -4);
        bugViews[e.unit].view.flash = 0.5;
        wordOver(e.target, 'pounced!', 0xc890ff);
        shake = Math.max(shake, 0.3);
        break;
      case 'gotcha': {
        // ("Gotcha!" over the box; the glove's bug flies, spinning)
        // (the bite says its own word, as its jaws close)
        if (e.glove) gagWord(texts.spawn('Gotcha!', ITEM_LOOK_DECOY, at.copy(decoyAt).setY(decoyAt.y + 3.4), 0.95, 1.7, false));
        if (e.glove) {
          flung.set(e.unit, match.tick);
          gloved.add(e.unit);
          shake = Math.max(shake, 0.2);
        } else {
          // (a cockroach leaps out at its face: its harm and "CHOMP!" as it bites)
          bitten.set(e.unit, 0);
          const who = e.unit;
          soon(Math.round(BITE_AT * 1000 - DECOY_PEEK_MS), () => {
            const hurt = bitten.get(who) ?? 0;
            bitten.delete(who);
            // (over the box, to the left: its harm is to the right of the bug)
            at2.set(-1.8, 0, 0).applyQuaternion(stage.camera.quaternion);
            gagWord(texts.spawn('CHOMP!', 0xff5a4a, at.copy(decoyAt).setY(decoyAt.y + 3).add(at2), 1, 1.5, false, true));
            const said = hurt ? showDamage(who, hurt, false, true, true) : null;
            if (said) gagWord(said);
            shake = Math.max(shake, 0.16);
          });
        }
        break;
      }
      case 'dizzy':
        // (one the glove threw: said as it lands)
        if (e.on && gloved.has(e.unit)) break;
        // (the bug the blow left dizzy, a moment, unless it is one whose turn it is, already in view)
        if (e.on && e.unit !== match.active) gagLook(e.unit, 1100);
        if (e.on) gagWord(wordOver(e.unit, 'dizzy!', 0xffe14a));
        break;
      case 'pollen':
        pollen.burst(at.set(e.x, e.y, e.z), match.currentWeapon.coverRadius || 5, lastFrame);
        for (const u of e.units) wordOver(u, 'itchy nose...', 0xffd23a);
        if (e.units.length === 0) texts.spawn('nobody sniffed it', 0xffd23a, at.set(e.x, e.y + 1.5, e.z), 1);
        break;
      case 'sneeze': {
        const b = match.units[e.unit].bug;
        const v = bugViews[e.unit];
        pollen.sneeze(at.set(v.view.root.position.x + b.fx * b.species.radius * 1.5, v.view.root.position.y + v.height * 0.5, v.view.root.position.z + b.fz * b.species.radius * 1.5), b.fx, b.fz, lastFrame);
        texts.drop(sneezeWord.get(e.unit));
        sneezeWord.delete(e.unit);
        gagWord(texts.spawn('ACHOO!', 0xffd23a, at.set(b.x, b.y + v.height + 1.8, b.z), 1.3, 2.4, false, true));
        // (a shot lost to it: it dribbles out, and sits there; said a moment later, small)
        if (e.lost)
          soon(380, () => {
            // (by the shot where it sits, if it does)
            const p = match.projectiles[0];
            gagWord(texts.spawn('pfft...', 0xc8c8c4, p ? at.set(p.x, p.y + 1.4, p.z) : at.set(b.x, b.y + v.height + 0.4, b.z), 1.1, 1.8, false, false, true));
          });
        // (snapped forward, held there a moment; a puff of dust where it stood)
        v.view.nod = 1.35;
        v.view.rear = 0;
        gales.land(at.set(b.x, b.y - b.species.radius + 0.05, b.z), 0xeae4d6);
        shake = Math.max(shake, 0.1);
        break;
      }
      case 'balloon':
        if (e.on && e.unit >= 0) {
          wordOver(e.unit, 'up you go!', 0xff7a90);
          gagLook(e.unit, 2200);
        }
        else if (e.on) texts.spawn('missed', 0xff7a90, at.set(e.x, e.y + 1.5, e.z), 1);
        else {
          balloons.pop(at.set(e.x, e.y, e.z), lastFrame);
          gagWord(texts.spawn('POP!', 0xff7a90, at.set(e.x, e.y + 1.2, e.z), 1.2, 2.4, false));
          // (it hangs there a moment...)
          const u = e.unit;
          poppedAt.set(u, lastFrame);
          // (its fall to the ground and its landing, seen)
          gagLook(u, 2600, true, 0, 1.4);
          soon(150, () => {
            const q = match.units[u]?.bug;
            if (q) ohWord.set(u, gagWord(texts.spawn('...oh.', 0xf2f2ee, at.set(q.x, q.y - 1.4, q.z), 1.8, 2.4, false)));
          });
          shake = Math.max(shake, 0.08);
        }
        break;
      case 'venom':
        wordOver(e.unit, `venom -${e.amount}`, 0x9bff5a);
        bugViews[e.unit].view.flash = 0.6;
        break;
      case 'scentGone':
        scents.remove(e.target);
        break;
      case 'galeHit': {
        const u = match.units[e.unit];
        gales.hit(at.set(u.bug.x, u.bug.y, u.bug.z), e.vx, e.vy, e.vz);
        bugViews[e.unit].view.flash = 1;
        flung.set(e.unit, match.tick);
        // (the first it gets to, the nearest, is thrown hardest: the view goes with it once the front has passed)
        if (galeVictim === -1) galeVictim = e.unit;
        shake = Math.max(shake, 0.18);
        break;
      }
      case 'arrow':
        // (a bug it hits: in the middle of it)
        if (e.unit >= 0) bow.onHit(match.units[e.unit].bug.x, match.units[e.unit].bug.y, match.units[e.unit].bug.z);
        else bow.onHit(e.x, e.y, e.z);
        break;
      case 'stuck': {
        const u = match.units[e.unit];
        // (set in caramel: that is said already)
        if (match.encased(u)) break;
        lookAtUnit(e.unit, 1);
        // (low, on what holds it: the numbers and its name are over it)
        at2.copy(stage.camera.position).sub(at.set(u.bug.x, u.bug.y, u.bug.z)).setY(0).normalize().multiplyScalar(4.2);
        texts.spawn('stuck!', 0xf2f2ee, at.set(u.bug.x, u.bug.y - 0.6, u.bug.z).add(at2), 1.6, 0.85);
        break;
      }
      case 'freed': {
        const u = match.units[e.unit];
        texts.spawn('pulled free!', 0xffd27a, at.set(u.bug.x, u.bug.y + bugViews[e.unit].height + 1.6, u.bug.z));
        break;
      }
      case 'damage':
        bestHit = Math.max(bestHit, e.amount);
        lookAtUnit(e.unit, e.amount);
        if (inScene()) {
          // (bite upon bite: one number in the end)
          const held = heldDamage.find((h) => h.unit === e.unit);
          if (held) held.amount += e.amount;
          else heldDamage.push({ unit: e.unit, amount: e.amount });
        }
        // (a brood's bites: one number over the bitten bug that grows with each bite, a little bigger each time)
        else if (lingBit === e.unit) {
          lingBit = -1;
          const was = broodHurt.get(e.unit);
          const total = (was?.total ?? 0) + e.amount;
          texts.drop(was?.item);
          const u = match.units[e.unit];
          const item = texts.spawn(`-${total}`, match.teams[u.team].color, at.set(u.bug.x, u.bug.y + bugViews[e.unit].height + 1.8, u.bug.z), 1.6, Math.min(1.6, 1 + 0.1 * ((was?.n ?? 0) + 1)), false);
          broodHurt.set(e.unit, { total, item, n: (was?.n ?? 0) + 1 });
          // (bitten to death: "swarmed!" and the total, one line, in place of the number)
          if (swarmedNow === e.unit) {
            swarmedNow = -1;
            texts.drop(item);
            const h = broodHurt.get(e.unit);
            if (h) h.item = texts.spawn(`swarmed!  -${total}`, 0xf0e6c8, at.set(u.bug.x, u.bug.y + bugViews[e.unit].height + 1.8, u.bug.z), 1.8, 1.25, false);
          }
        } else showDamage(e.unit, e.amount, false);
        break;
      default:
        break;
    }
  }
}

/** Re-mesh whatever the last ticks carved (on the workers if there are any), and time it. */
function syncTerrain(): void {
  if (terrain.dirty.size === 0) return;
  if (workers) {
    workers.request(terrain, chunks.sharp);
    return;
  }
  const res = chunks.sync(terrain);
  state.lastExplosionMs = res.ms;
  state.lastExplosionChunks = res.chunks;
  refresh();
}

// ---- controls ----
const soundMenu = new SoundMenu(sound);
const controls = new Controls(window, (code) => {
  if (code === 'KeyN') newMatch(seed);
  // (M is the map in a match; the sound is K, as it is M in the menus)
  else if (code === 'KeyM') minimap.toggle();
  else if (code === 'KeyK') soundMenu.toggle();
  else if (code === 'KeyI' || code === 'KeyP') inventory.toggle();
  else if (code === 'KeyV') setCamera(!follow.stays);
});
controls.pickSlot = (n) => hud.pick(n);
const cameraButton = document.getElementById('camMode') as HTMLButtonElement;
function setCamera(stays: boolean): void {
  follow.stays = stays;
  cameraButton.textContent = `camera: ${stays ? 'sees through walls' : 'moves out of the way'}`;
  data.settings.set(CAMERA, stays ? 'stays' : 'moves');
}
cameraButton.addEventListener('click', () => {
  setCamera(!follow.stays);
  cameraButton.blur();
});
setCamera(data.settings.get<string>(CAMERA) !== 'moves');
/** A gear (the settings). */
const GEAR = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill-rule="evenodd" d="M21 4h6l1.2 5.4a15 15 0 0 1 4 1.7l4.7-3 4.2 4.2-3 4.7a15 15 0 0 1 1.7 4L45 21v6l-5.4 1.2a15 15 0 0 1-1.7 4l3 4.7-4.2 4.2-4.7-3a15 15 0 0 1-4 1.7L27 45h-6l-1.2-5.4a15 15 0 0 1-4-1.7l-4.7 3-4.2-4.2 3-4.7a15 15 0 0 1-1.7-4L3 27v-6l5.4-1.2a15 15 0 0 1 1.7-4l-3-4.7 4.2-4.2 4.7 3a15 15 0 0 1 4-1.7zM24 17a7 7 0 1 0 0 14 7 7 0 0 0 0-14z"/></svg>';
/** The player's own settings (the settings page): kept in the client's data, put to work at once. */
let player: PlayerSettings = readPlayerSettings(data.settings.get('player'));
function usePlayer(s: PlayerSettings): void {
  player = s;
  stage.setScale(s.renderScale);
  document.body.classList.toggle('show-fps', s.showFps);
}
usePlayer(player);
/** The player's account on the room server (its session kept in the client's data). */
const account = new AccountClient(server.url ? httpOf(server.url) : '', sessions.token(server.url), (t) => sessions.keep(server.url, t));
/** The names the player gives their bugs: kept on this device. */
const keptNames = {
  get: () => teamNames,
  set: (t: Record<string, string[]>) => {
    teamNames = t;
    data.settings.set('teamNames', t);
  },
};
const accountPane = new AccountPane(
  account,
  keptNames,
  () => location.origin + location.pathname + location.search,
  (me) => {
    hub.told(me);
    gate.told(me !== null);
    syncWho();
  },
  () => {
    if (server.url) beginSignIn(sessionStorage, server.url);
  },
);
const settingsPage = new SettingsPage(player, soundMenu, controls, {
  names: (pane) => pane.replaceChildren(namesBox(keptNames)),
  changed: (s) => {
    data.settings.set('player', s);
    usePlayer(s);
  },
  seesThrough: () => follow.stays,
  setSeesThrough: (on) => setCamera(on),
});
/** The gear that opens the settings page (on the setup screen, beside the sound). */
const gear = document.createElement('button');
gear.className = 'settings-open';
gear.title = 'settings';
gear.setAttribute('aria-label', 'Settings');
gear.innerHTML = GEAR;
gear.addEventListener('click', () => {
  settingsPage.open();
  gear.blur();
});
/** A special fired from its slot is charged this much (a tap of the fire key is the least; holding it, more). */
const SLOT_CHARGE = Math.round(CHARGE_TICKS * 0.7);
const inventory = new Inventory(
  {
    weapon: (i) => {
      const w = WEAPONS[i];
      const u = match.activeUnit;
      // (a special not loaded yet: how far it is)
      if (w.sceneTicks > 0 && !match.canUse(u, i) && match.has(u, i)) {
        const b = u.bug;
        texts.spawn(`${w.name}: ${Math.floor((match.skill[u.team] / SKILL_FULL) * 100)}% loaded`, 0xffd59a, at.set(b.x, b.y + bugViews[match.active].height + 2.2, b.z));
        return;
      }
      controls.selectWeapon(i);
      // (Burst: picked, it throws at once)
      if (w.kind === 'burst' && match.phase === 'aim') controls.click();
    },
    again: (i) => {
      const w = WEAPONS[i];
      if (match.phase !== 'aim') return false;
      if (w.kind === 'burst') {
        controls.click();
        return true;
      }
      // (a special in its stance: it goes; one that is charged, charged so much)
      if (w.sceneTicks === 0 || !match.stance) return false;
      if (w.kind === 'arrow' || w.kind === 'column' || w.kind === 'lift') controls.fireFor(SLOT_CHARGE);
      else controls.click();
      return true;
    },
    item: (a) => a.item && controls.useItem(itemIndex(a.item)),
    drop: () => controls.selectWeapon(match.kept[match.activeUnit.team]),
  },
  HAND,
  data.cache,
);
hud.addInventory(inventory);
const minimap = new Minimap();
document.getElementById('hud')?.append(minimap.root);
inventory.experience = (team) => (equal || players[team] !== 'human' ? null : profile.of(picked[team].id).xp);
controls.bindButtons(hud.pad);
setupKeysMenu(controls);
if (hooks.fly) {
  // the free camera's keys, in the menu (opened below, so they show)
  (document.getElementById('hint') as HTMLElement).textContent =
    'Free camera: click the view to look round with the mouse (Esc frees the mouse) · W/S/A/D move · Q/E down / up · ' +
    'Shift faster, Ctrl slower · scroll: speed · R: back to the start · "back to the game" leaves';
}

// The menu (seed, benchmark, key help) starts closed after the setup screen, open without it.
(document.getElementById('panel') as HTMLDetailsElement).open = hooks.fly || params.get('play') === '1';
/**
 * That menu is a tool, not a player's (a new match on any seed, the free camera, the game's numbers): it is there for
 * an admin's account, and in development where the address asks for it (`?god=1`, or a debug way in: `?play=1`, the
 * free camera). A player's own settings are on the settings page.
 */
const showTools = (): void => {
  (document.getElementById('panel') as HTMLElement).hidden = !(account.admin || (import.meta.env.DEV && (params.get('god') === '1' || params.get('play') === '1' || hooks.fly)));
};
account.onAdmin = () => {
  showTools();
  hub.adminChanged();
};
showTools();
hud.seed.value = String(seed);
/** Keep the seed in the address, so a reload (the free camera's switch) shows the same map. */
const keepSeed = (): void => {
  params.set('seed', String(seed));
  history.replaceState(history.state, '', `?${params.toString()}`);
};
hud.regen.addEventListener('click', () => {
  seed = Number(hud.seed.value) | 0;
  keepSeed();
  newMatch(seed);
  hud.regen.blur();
});
hud.random.addEventListener('click', () => {
  seed = Math.floor(Math.random() * 99999); // UI only: never in generation/gameplay code
  hud.seed.value = String(seed);
  keepSeed();
  newMatch(seed);
  hud.random.blur();
});
// the free camera, to look round a map: the same map and seed, reloaded with (or without) `?fly=1`
const flyButton = document.getElementById('fly') as HTMLButtonElement;
flyButton.textContent = hooks.fly ? 'back to the game' : 'free camera';
flyButton.addEventListener('click', () => {
  params.set('seed', String(seed));
  if (hooks.fly) {
    params.delete('fly');
    params.set('play', '1');
  }
  else params.set('fly', '1');
  params.delete('flythrough');
  location.search = params.toString();
});
// the cinematic camera: the map's scripted flight, the same way (`?flythrough=1`)
const cineButton = document.getElementById('cine') as HTMLButtonElement;
/** Switch between the game and the cinematic camera: the same map and seed, reloaded. */
const setCinematic = (on: boolean): void => {
  params.set('seed', String(seed));
  params.delete('fly');
  if (on) params.set('flythrough', '1');
  else {
    params.delete('flythrough');
    params.set('play', '1');
  }
  location.search = params.toString();
};
cineButton.addEventListener('click', () => setCinematic(true));
hud.bench.addEventListener('click', () => {
  scenario.generate(terrain, seed, layout);
  chunks.sync(terrain);
  const r = runExplosionBenchmark(terrain, () => chunks.sync(terrain).chunks, 6, 60);
  newMatch(seed);
  state.bench =
    `benchmark ${r.count} explosions (radius ${r.radius}): mean ${r.meanMs.toFixed(1)} ms · ` +
    `median ${r.medianMs.toFixed(1)} · p95 ${r.p95Ms.toFixed(1)} · worst ${r.worstMs.toFixed(1)} ms (CPU, ${r.meanChunks.toFixed(1)} chunks/explosion)`;
  refresh();
  hud.bench.blur();
});

// ---- the setup screen, and the end of a match ----
/** The menu comes first, unless the address asks for something else (`?play=1`: straight into the match). */
if (usesDebugCamera(hooks) || hooks.perf) pendingRoom = null;
// (a room's link comes up on the menus, as any page: the room is entered from them)
const menuAtStart = !usesDebugCamera(hooks) && !hooks.perf && (params.get('play') !== '1' || pendingRoom !== null);
if (menuAtStart && params.get('seed') === null) seed = randomSeed();
const menus = {
  /** A map's shaders are being compiled (see `warm`). */
  warming: false,
  setup: false,
  over: false,
  time: 0,
  overFor: 0,
  starting: -1,
  /** Closing over the old map (seconds left), and waiting for the new one's chunks. */
  mapIn: -1,
  meshed: true,
  warm: true,
  /** The colours rip open over the match that starts. */
  ripping: false,
  ended: -1,
  /** A match was played on this map. */
  played: !menuAtStart,
  flare: 2.5,
};
/** The hardest blow of the match, for its end. */
let bestHit = 0;
const menuAt = new THREE.Vector3();
const heroes = new Heroes(stage.menu);
const flashEl = document.getElementById('flash') as HTMLElement;
const choice: SetupChoice = { scenario: scenario.id, teams: rules.teams, species: [...picked], specials: [...specials], members: members.map((m) => m ?? []), players: [...players], size: rules.size, seconds: rules.seconds, wind: rules.wind, seed, equal };
const setup = new SetupScreen(choice, {
  level: (i) => levelFor(i, choice.species, choice.players, choice.teams),
  onSpeciesPage: (i) => speciesPage.open(choice.species[i].id),
  onMap: () => {
    menus.mapIn = 0.42;
    setup.call();
    stage.menu.open.value = Math.min(stage.menu.open.value, 0.9);
  },
  onSpecies: (i) => {
    heroes.set(i, choice.species[i]);
  },
  onTeams: (n) => {
    menuColors(n);
    heroes.count(n);
    // (the new sides' fighters drop in; the others move apart)
    for (let i = 0; i < n; i++) if (!heroes.has(i)) heroes.set(i, choice.species[i], 0.1);
  },
  canPlay: () => canStartMatch(menus, mapLoading),
  onPlay: () => {
    menus.starting = 0;
    heroes.charge();
    sound.play('turn');
  },
  onHover: (i) => heroes.show(i),
  onReady: (on) => {
    heroes.ready = on;
  },
  onPick: (strong) => sound.play(strong ? 'select' : 'tick'),
  random: randomSeed,
  onMute: () => soundMenu.toggle(),
  onBack: () => router.back(),
});

const speciesPage = new SpeciesPage(profile, (strong) => sound.play(strong ? 'select' : 'tick'), () => setup.refresh());
setup.root.append(speciesPage.root);
// ---- the menus' screens: the first page, the local setup, the online side (its gate, its hub) ----
/** The sound's button and the gear: on the first page and on the local setup, whichever is up. */
const soundPanel = soundMenu.panel();
const home = new HomeScreen(server.url !== null, {
  onLocal: () => {
    data.settings.set('home', 'local');
    sound.play('select');
    router.go('local');
  },
  onOnline: () => {
    data.settings.set('home', 'online');
    sound.play('select');
    // (the gate only for a visitor with no session and no guest name: signed in, no name is ever asked)
    router.go(identified() ? 'hub' : 'gate');
  },
  onMute: () => soundMenu.toggle(),
});
const gate = new GateScreen(account, accountPane, {
  // (a room's link that brought them here is entered once the connection is up)
  onIn: () => router.go('hub', true),
  onBack: () => router.back(),
  setGuest: (name) => data.settings.set('name', name),
  dev: import.meta.env.DEV,
});
/** Whom this player blocks by name for this visit, and mutes (the server is told that block list on every connection). */
const social = new Social(data.settings, (names) => session.setBlocks(names));
session.setBlocks(social.blocks);
/** The account's friends, requests, blocks and invites (§7); the players met in the last online matches. */
const friends = new Friends(account, data.settings, social);
/** The match whose players were last kept as recent ones (its room and seed). */
let metKey = '';
/** The id of the room's last match, as its result said (a report names it; null: none yet). */
let lastMatchId: number | null = null;
/** The end screen's line for each other player of the room: Add friend, Block, Report (§3.8). */
function endPeople(): void {
  const room = session.room;
  if (!online || !room) return ending.players([]);
  ending.players(
    room.state.members
      .filter((m) => m.id !== room.me)
      .map((m) => {
        const row = document.createElement('div');
        const name = document.createElement('b');
        name.textContent = m.name;
        const said = document.createElement('span');
        row.append(
          name,
          ...personActs(m.name, m.guest, 'person-act', {
            friends,
            signedIn: () => account.signedIn,
            say: (text) => (said.textContent = text),
            redraw: () => {
              const text = said.textContent;
              endPeople();
              const again = ending.root.querySelector('.people span.said');
              if (again && text) again.textContent = text;
            },
            where: () => ({ room: room.state.code, match: lastMatchId }),
            onPick: () => sound.play('tick'),
          }),
        );
        said.className = 'said';
        said.setAttribute('role', 'status');
        row.append(said);
        return row;
      }),
  );
}
/** Quick chat over an online match. */
const matchChat = new MatchChat((line) => {
  void session.request({ t: 'say', line }).then((a) => {
    if (!a.ok) matchChat.heard(failText(a.code, a.message));
  });
});
/** Which page the hub opens on next, and a line for its Play page (why a join failed). */
const hubNext: { page: HubPage; note: string } = { page: 'play', note: '' };
/** A link of an email is being answered: the hub's Account page is open to anyone. */
let linked = false;
let saidOtherServer = false;
const hub = new Hub(
  account,
  accountPane,
  {
    // (a room is made with the server's defaults: its map, its teams and its rules are chosen in its lobby)
    create: (visibility, solo, ranked) => session.request({ t: 'room.create', options: {}, visibility, ranked, ...(solo ? { solo: 'normal' as const } : {}) }).then((a) => (a.ok ? '' : failText(a.code, a.message))),
    quick: (ranked) => session.request({ t: 'room.quick', ranked }).then((a) => (a.ok ? '' : failText(a.code, a.message))),
    join: (code) => session.request({ t: 'room.join', code }).then((a) => (a.ok ? '' : failText(a.code, a.message))),
    social,
    friends,
    controls: () => controlLines(controls),
    mapName: (id) => scenarioById(id).name,
    onPick: (strong) => sound.play(strong ? 'select' : 'tick'),
    guestName,
    setGuest: (name) => {
      data.settings.set('name', name);
      syncWho();
    },
    link: roomLink,
    names: (species) => teamNames[species],
    result: () => resultLine,
    onLeave: () => leaveRoom(),
    onBack: () => leaveOnline(),
    onReload: () => location.reload(),
    dev: import.meta.env.DEV,
  },
  session,
);
/** A room's link, to send to someone (the address of this page, with the room in it). */
function roomLink(code: string): string {
  return `${location.origin}${location.pathname}?room=${code}${params.get('server') ? `&server=${encodeURIComponent(params.get('server') as string)}` : ''}`;
}
/** Back from the online side to the first page: it asks first in a room, as leaving the online side leaves the room. */
function leaveOnline(): void {
  if (session.room && !window.confirm(`Leave room ${session.room.state.code}? Going back to the first page leaves it.`)) return;
  router.back();
}
const router = new Router(
  'home',
  history,
  (screen, from) => {
    if (screen !== 'home') home.hide();
    if (screen !== 'local') setup.hide();
    if (screen !== 'gate') gate.hide();
    if (screen !== 'hub') hub.hide();
    // (the connection is the online side's: back on the first page or in the local setup, it is closed, and its room left)
    if (screen === 'home' || screen === 'local') session.end();
    if (screen === 'home') {
      home.root.append(soundPanel, gear);
      home.show(homeFocus(data.settings.get('home'), server.url !== null));
    } else if (screen === 'local') {
      setup.root.append(soundPanel, gear);
      setup.show();
    } else if (screen === 'gate') gate.show();
    else {
      goOnline();
      // (the hub shown again as it stands, the menus making their entrance: on the page it is on, which may be the
      // Account page an email's link opened, with its form to set a new password)
      const stands = from === 'hub' && hubNext.note === '' ? hub.onPage : null;
      hub.show(session.room && hubNext.note === '' ? 'room' : (stands ?? hubNext.page), hubNext.note);
      hubNext.page = 'play';
      hubNext.note = '';
      if (server.ignored && !saidOtherServer) {
        saidOtherServer = true;
        hub.notice('This link names another server. It was not used.');
      }
    }
  },
  // (the online side needs a server; its hub, someone to be there)
  (screen) => screen === 'home' || screen === 'local' || (server.url !== null && (screen === 'gate' ? !identified() : identified() || linked)),
);
window.addEventListener('popstate', (e) => router.popped(e.state));
/** The screen the menus first come up on (the first page, unless the page was brought here for something else). */
function firstScreen(): Screen {
  if (server.url === null) return params.get('menu') === 'local' ? 'local' : 'home';
  const online = (): Screen => (identified() ? 'hub' : 'gate');
  // (a room's link: the hub, whose connection enters it; opened by nobody yet: through the gate)
  if (pendingRoom) return online();
  if (cameSignedIn) return online();
  if (params.get('menu') === 'local') return 'local';
  if (params.get('menu') === 'online') return online();
  // (the page loaded again on the hub: the hub)
  if (screenOf(history.state) === 'hub' && identified()) return 'hub';
  return 'home';
}
// (an email's link: the hub's Account page, to confirm, or to set a new password; also when it comes to a page already open)
function openByLink(): void {
  if (!cameByLink || server.url === null) return;
  accountPane.fromLink(cameByLink.kind, cameByLink.token);
  cameByLink = null;
  linked = true;
  hubNext.page = 'account';
  if (!router.open) return;
  if (router.screen === 'hub') hub.show(hubNext.page);
  else router.go('hub');
}
window.addEventListener('hashchange', () => {
  readLinkEnd();
  openByLink();
  if (cameSignedIn && router.open) router.go(identified() ? 'hub' : 'gate');
});
const ending = new EndScreen(
  () => {
    // (online, a match is one room's: the next one is started from its lobby)
    if (online) return backToLobby();
    closeEnding();
    if (ending.keeps) newTeams(randomSeed(), match.turntableTurns);
    else {
      seed = randomSeed();
      keepSeed();
      newMatch(seed);
    }
    flash();
  },
  () => {
    if (online) return leaveRoom();
    closeEnding();
    openSetup('local');
  },
  () => {
    // (after "Play the computer now": the room is listed again, with its seat open, and its lobby comes, §3.8)
    resultLine = '';
    void session.request({ t: 'lobby.again' }).then((a) => {
      if (!a.ok) hub.notice(failText(a.code, a.message));
    });
    abandonMatch('', 'room');
  },
);
function randomSeed(): number {
  return Math.floor(Math.random() * 99999); // UI only: never in generation/gameplay code
}
function flash(): void {
  flashEl.classList.remove('on');
  void flashEl.offsetWidth;
  flashEl.classList.add('on');
}
/** The menu's view of the map: the whole device, swayed round slowly, higher in the picture than the board in front. */
function menuView(t: number): void {
  const { p, t: to } = views.start;
  menuAt.set(p[0] - to[0], p[1] - to[1], p[2] - to[2]);
  const a = Math.sin(t * 0.13) * 0.3 + heroes.pointer.x * 0.015;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const far = 0.84 + 0.07 * Math.cos(t * 0.11);
  stage.camera.position.set(to[0] + (menuAt.x * c + menuAt.z * s) * far, to[1] + menuAt.y * far * (0.94 + 0.05 * Math.sin(t * 0.17)), to[2] + (menuAt.z * c - menuAt.x * s) * far);
  const drop = menuAt.length() * far * 0.17;
  stage.camera.lookAt(to[0], to[1] - drop, to[2]);
}
/** The menus come up, on screen `to` (`shown` false: their picture only, no screen: a room's box is put over it). */
function openSetup(to?: Screen, shown = true): void {
  params.delete('play');
  // (the last match's craters are gone: a new setup starts on a whole map)
  if (menus.played) {
    menus.played = false;
    menus.meshed = workers === null;
    newMatch(seed);
    // (the map made again lets go of the old one's pipelines with its parts, and its own ask for them anew: they are
    // made in the background, under the menu, not in its first frames)
    stage.soften(120);
  }
  Object.assign(choice, { scenario: scenario.id, teams: rules.teams, species: [...picked], specials: [...specials], members: members.map((m) => m ?? []), players: [...players], size: rules.size, seconds: rules.seconds, wind: rules.wind, seed, equal });
  menus.setup = true;
  menus.starting = -1;
  menus.mapIn = -1;
  introT = -1;
  controls.enabled = false;
  document.body.classList.add('menu');
  stage.hud.visible = false;
  stage.menu.seam.value = 0;
  stage.menu.open.value = 0;
  stage.menu.amount.value = 1;
  stage.menu.show(true);
  menus.ripping = false;
  music.choose('menu');
  menus.time = 0;
  heroes.stage.setMap(scenario.id);
  heroes.clear();
  heroes.count(rules.teams);
  menuColors(rules.teams);
  for (let i = 0; i < rules.teams; i++) heroes.set(i, picked[i], 0.25 + i * 0.22);
  // (in a room, the picture is the room's: its seats' fighters, not the local choice's, which would show a hidden pick's place taken)
  roomHeroes = '';
  if (session.room) roomPicture(session.room.state);
  if (shown) router.enter(to);
}
/** The menu's two colours over the picture: the first team's on the left, the last's on the right. */
function menuColors(n: number): void {
  stage.menu.left.value.setHex(SIDES[0].color);
  stage.menu.right.value.setHex(SIDES[Math.max(1, n - 1)].color);
}
/** The choice becomes the match. */
function startMatch(): void {
  for (let i = 0; i < MAX_TEAMS; i++) {
    picked[i] = choice.species[i];
    specials[i] = choice.specials[i];
    members[i] = choice.members[i];
    players[i] = choice.players[i];
  }
  rules.teams = choice.teams;
  rules.size = choice.size;
  rules.seconds = choice.seconds;
  rules.wind = choice.wind;
  equal = choice.equal;
  params.set('teams', picked.slice(0, rules.teams).map((q) => q.id).join());
  if (specials.some((s) => s)) params.set('specials', specials.join());
  else params.delete('specials');
  params.set('players', players.join());
  params.set('size', String(rules.size));
  params.set('turn', String(rules.seconds));
  params.set('wind', String(rules.wind));
  if (equal) params.set('equal', '1');
  else params.delete('equal');
  params.set('scenario', scenario.id);
  hud.seed.value = String(seed);
  keepSeed();
  beginMatch();
}
/** The menus give way to the match, on the map as it is under them (made, meshed and warm). */
function beginMatch(): void {
  setup.hide();
  router.leave();
  heroes.clear();
  // (the colours shut for an instant, then rip open over the match)
  heroes.stage.root.visible = false;
  stage.menu.amount.value = 0;
  stage.menu.open.value = 0;
  stage.menu.glow.value = 2;
  menus.ripping = true;
  controls.enabled = true;
  menus.setup = false;
  menus.played = true;
  menus.starting = -1;
  accumulator = 0;
  music.choose(scenario.id);
  newTeams(seed);
  // (the flash gave way to the map: no long hold)
  introT = INTRO_HOLD * 0.35;
  flash();
}
/** The colours are open: the match has the picture. */
function endRip(): void {
  menus.ripping = false;
  stage.menu.glow.value = 0;
  stage.menu.open.value = 1.4;
  stage.menu.show(false);
  heroes.stage.root.visible = true;
  document.body.classList.remove('menu');
  stage.hud.visible = true;
}
function closeEnding(): void {
  if (!menus.over) return;
  menus.over = false;
  ending.hide();
  heroes.clear();
  stage.menu.amount.value = stage.menu.glow.value = 0;
  stage.menu.show(false);
  document.body.classList.remove('menu');
  stage.hud.visible = true;
  controls.enabled = true;
}
/**
 * A ranked match the server ended by a leave (D64): the team that won by it (-1: nobody), while the game on this side
 * is not over (null: the match ended by the game, or has not ended).
 */
let leftEnd: number | null = null;
/** Who won the match that ended: the game's word, or the server's when a leave ended it. */
const wonBy = (): number => leftEnd ?? match.winner;
function openEnding(): void {
  const winner = wonBy();
  menus.over = true;
  menus.ended = 0;
  controls.enabled = false;
  document.body.classList.add('menu');
  stage.hud.visible = false;
  stage.menu.open.value = 1.4;
  stage.menu.seam.value = winner < 0 ? 0 : winner % 2 ? -0.75 : 0.75;
  // (more than two teams: the winner's colour, all over)
  menuColors(match.teams.length);
  if (match.teams.length > 2 && winner >= 0) {
    stage.menu.left.value.setHex(SIDES[winner].color);
    stage.menu.right.value.setHex(SIDES[winner].color);
  }
  stage.menu.show(true);
  heroes.stage.setMap(scenario.id);
  heroes.clear();
  heroes.count(match.teams.length);
  for (let i = 0; i < match.teams.length; i++) heroes.set(i, picked[i]);
  if (winner >= 0) heroes.celebrate(winner);
}
function showEnding(): void {
  const w = wonBy();
  const left = w >= 0 ? match.teamAlive(w) : 0;
  const numbers: [number, string][] = [[left, left === 1 ? 'survivor' : 'survivors'], [match.turnNumber, match.turnNumber === 1 ? 'turn' : 'turns'], [bestHit, 'best hit']];
  // ---- what it was worth
  const gains = match.teams
    .map((_, i) => i)
    // (online, this page's own seat only: the others' are theirs)
    .filter((i) => players[i] === 'human' && (!online || i === online.seat))
    .map((side) => {
      // (who it played against: another player, if there was one; else the strongest computer)
      const others = match.teams.map((_, i) => players[i]).filter((_, i) => i !== side);
      const versus = others.includes('human') ? 'human' : others.reduce((a, b) => ((VERSUS[b] ?? 1) > (VERSUS[a] ?? 1) ? b : a), others[0] ?? 'normal');
      const got = worth(match.tally[side], w === side, versus);
      const { before, after } = profile.gain(picked[side].id, got.xp, equal ? null : match.bag[side]);
      const k = VERSUS[versus] ?? 1;
      return { side, species: picked[side].id, xp: got.xp, lines: got.lines, note: k < 1 ? `against the computer: ×${k}` : '', before, after };
    });
  if (w >= 0) ending.show(`${match.teams[w].name.replace('Cockroaches', 'Roaches')} win`, SIDES[w]?.css ?? '#ffb547', numbers, gains);
  else ending.show('Nobody left', '#ffb547', numbers, gains);
  ending.rated(resultLine);
}
// ---- online: a room's lobby, its match and its results inside the page (online plan, D52, D53, D57) ----
/** Over the menus' picture while a room's match is about to be played: its map is made (when the lobby did not leave it there). */
const roomBox = document.createElement('div');
roomBox.id = 'room';
roomBox.hidden = true;
roomBox.setAttribute('role', 'dialog');
roomBox.setAttribute('aria-label', 'Online room');
const roomSign = document.createElement('span');
roomSign.setAttribute('role', 'status');
const roomLeave = document.createElement('button');
roomLeave.type = 'button';
roomLeave.textContent = 'Leave';
roomLeave.addEventListener('click', () => leaveRoom());
roomBox.append(document.createElement('i'), roomSign, roomLeave);
document.body.append(roomBox);
function roomSay(text: string): void {
  roomSign.textContent = text;
  roomBox.hidden = false;
}
/** `code` in the address while its room is the player's (the address is the room's link, and a reload comes back to it); null: out of it. */
function roomInAddress(code: string | null): void {
  if ((params.get('room') ?? null) === code) return;
  if (code) params.set('room', code);
  else params.delete('room');
  history.replaceState(history.state, '', `?${params.toString()}`);
}
/** The hub's Play page says `note` (why a room could not be entered, or was lost): now if the hub is up, else when it comes. */
function sayOnPlay(note: string): void {
  hubNext.page = 'play';
  hubNext.note = note;
  if (router.open && router.screen === 'hub') {
    hub.show('play', note);
    hubNext.note = '';
  }
}
/** The room as the page last saw it (what changed is said, and heard). */
let roomWas: RoomState | null = null;
/** The fighters the menus' picture shows for the room's seats. */
let roomHeroes = '';
/** The room's map as it was last wanted, and since when (a host that steps through the maps does not have each made). */
const roomMap = { key: '', since: 0 };
/** When this side last said its map is made (ms). */
let warmSaid = 0;
/** The tab's own title (a room that needs the player is said in it while the tab is hidden). */
const pageTitle = document.title;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  document.title = pageTitle;
  session.wake();
});
window.addEventListener('online', () => session.wake());
// (the connection's clock: a worker's, which a hidden tab does not slow down as it does the page's own timers)
if (server.url !== null) {
  const ticker = new Worker(new URL('./workers/ticker.worker.ts', import.meta.url), { type: 'module' });
  ticker.onmessage = () => session.tick();
}
/** Something of the room wants the player, who may be looking elsewhere: a sound, and the tab's title while it is hidden. */
function callBack(text: string): void {
  sound.play('select');
  if (document.hidden) document.title = `${text} · ${pageTitle}`;
}
/** The fighters of the room's seats stand in the menus' picture, in the seats' colours. */
function roomPicture(state: RoomState): void {
  if (!menus.setup || entering || online) return;
  const seats = state.slots.filter((q) => q.state !== 'closed');
  // (a pick that is hidden from this side, in a ranked room: '?', and a dark shape for it, D62)
  const key = seats.map((q) => (q.state === 'open' ? '' : q.species || '?')).join();
  if (key === roomHeroes) return;
  const fresh = roomHeroes === '' || roomHeroes.split(',').length !== seats.length;
  roomHeroes = key;
  if (fresh) heroes.clear();
  heroes.count(Math.max(2, seats.length));
  menuColors(Math.max(2, seats.length));
  seats.forEach((q, i) => {
    const species = SPECIES.find((s) => s.id === q.species);
    if (q.state !== 'open' && species) heroes.set(i, species, fresh ? 0.1 + i * 0.12 : 0);
    else if (q.state !== 'open' && q.species === '') heroes.hide(i, fresh ? 0.1 + i * 0.12 : 0);
  });
}
/** The connection, the room or its countdown changed. */
session.watch(() => {
  const room = session.room;
  const was = roomWas;
  roomWas = room?.state ?? null;
  // (a match cannot go on with no server: back to the hub, which says how the connection stands)
  if ((online || entering) && (session.link === 'unreachable' || session.link === 'stopped' || session.link === 'off')) abandonMatch('');
  if (!room) {
    if (was) {
      roomInAddress(null);
      roomHeroes = '';
      document.title = pageTitle;
    }
    return;
  }
  const s = room.state;
  roomInAddress(s.code);
  roomPicture(s);
  online?.seen(seen(s, online.names));
  entering?.match.seen(seen(s, entering.match.names));
  if (!was || was.code !== s.code) return;
  // (what wants the player back: someone came in, the match is about to start)
  if (s.members.length > was.members.length) callBack('A player joined');
  if (s.state === 'countdown' && was.state !== 'countdown') {
    callBack('The match starts');
    if (router.open && router.screen === 'hub') hub.show('room');
  }
});
session.on((m) => {
  // (a friend's presence, an invite, how a sent one stands, a nudge to ask for the friends again)
  if (friends.hear(m)) return;
  if (m.t === 'welcome') {
    const code = pendingRoom;
    pendingRoom = null;
    // (a room's link: into its lobby, as anyone joins)
    if (code && !m.room) {
      void session.request({ t: 'room.join', code }).then((a) => {
        if (a.ok) return;
        roomInAddress(null);
        sayOnPlay(failText(a.code, a.message));
      });
    }
    // (back on the server, and the room's match is over, or this side is not in it: what is on the screen of it is put away)
    if (m.room && m.room.state.state !== 'match' && (entering || (online && match.phase !== 'over' && leftEnd === null))) abandonMatch('', 'room');
  } else if (m.t === 'start') matchTold(m);
  else if (m.t === 'result') {
    // (the account's level and goals moved: the hub asks for them anew)
    hub.played();
    const state = session.room?.state;
    const seat = online?.seat ?? (state && session.room ? teamOf(state, session.room.me) : -1);
    resultLine = resultText(m, seat, online?.names) ?? '';
    lastMatchId = m.id;
    if (online) endPeople();
    if (online) ending.rated(resultLine);
    if (online) ending.looking((state?.soloed ?? false) && state?.host === session.room?.me);
    // (a ranked match ended by a leave, D64: the game on this side is not over, and the end screen comes on the server's word)
    if (online && m.ended === 'left' && match.phase !== 'over' && !menus.over) {
      leftEnd = m.players.find((q) => q.place === 1 && m.players.some((o) => o.place !== 1))?.seat ?? -1;
      if (pauseMenu.open) pauseMenu.close();
      openEnding();
    }
  } else if (m.t === 'away') {
    hub.away(m.ask);
    callBack('Still there?');
  } else if (m.t === 'claimed') hub.claimed(m.xp);
  else if (m.t === 'said') {
    // (in the match: over it; in the lobby, the lobby's own log has it)
    const state = session.room?.state;
    const who = state?.members.find((q) => q.id === m.member);
    if (online && state && session.room && (m.member === session.room.me || !who || social.hears(who.name))) matchChat.heard(saidLine(state, m.member, m.line, session.room.me), saidColour(state, m.member));
  } else if (m.t === 'closed') outOfRoom(failText(`closed-${m.code}`));
  else if (m.t === 'kicked') outOfRoom(failText('kicked'));
  else if (m.t === 'notice') {
    if (m.code === 'room-left') outOfRoom(failText('room-left'));
    else if (m.code === 'session') hub.signedOut();
    // (an admin gave the account another name)
    else if (m.code === 'renamed') hub.renamed(failText('renamed', m.message));
    else if (m.code === 'broken') {
      // (the match could not be made: the room is back in its lobby)
      if (entering) abandonMatch('', 'room');
    }
  } else if (m.t === 'fault') hub.notice(failText('fault'));
});
/**
 * The room's match is told (it starts; or this side came back to it, and has it again from the room's own inputs): its
 * setup takes the place of the local choice, the screens step aside, and on its map, made and warm (as the lobby left
 * it, normally), the match starts (`startOnline`, from `updateMenus`).
 */
function matchTold(m: ToClient2Of<'start'>): void {
  const room = session.room;
  if (!room) return;
  // (one that is played or waited for already: this is the same match again, from its inputs)
  if (entering) {
    entering.match.close();
    entering = null;
    giveBackLocal();
  }
  if (online) {
    putAwayOnline();
    closeEnding();
    if (pauseMenu.open) pauseMenu.close();
  }
  // (a member with no seat in the match waits for it in the room's page)
  if (m.seat < 0) {
    if (!menus.setup) openSetup('hub');
    return;
  }
  // (the menus' picture, on a whole map; the room's sign over it till the map is there)
  if (!menus.setup) openSetup(undefined, false);
  router.leave();
  home.hide();
  setup.hide();
  gate.hide();
  hub.hide();
  const o = new OnlineMatch(room.state.code, m.seat, session, m.setup, { inputs: m.inputs, known: m.known }, seen(room.state), undefined, () => session.serverNow());
  o.onLost = (why) => roomLost(o, why);
  entering = { match: o };
  takeRoomSetup(o);
  // (what was hidden shows now, each team in the seat it drew: the dark shapes leap out, the fighters drop in)
  if (room.state.ranked) {
    heroes.count(Math.max(2, m.setup.teams.length));
    m.setup.teams.forEach((_, i) => {
      if (heroes.showing(i) !== picked[i].id) heroes.set(i, picked[i], 0.1 + i * 0.12);
    });
  }
  // (a ranked match: the seats were drawn and the other's team shows only now, D37, D62; said while the map comes)
  const other = m.setup.teams.findIndex((_, i) => i !== m.seat);
  roomSay(room.state.ranked && m.setup.teams.length === 2 ? `You are ${SIDES[m.seat].name}. ${o.names[other] || 'The other player'} plays ${PLURAL[m.setup.teams[other].species] ?? 'the other team'}. Warming up the box` : 'warming up the box');
}
/** The room's map is made, meshed and warm under the menus: its match starts, as a local one does, in lockstep. */
function startOnline(o: OnlineMatch): void {
  entering = null;
  online = o;
  roomBox.hidden = true;
  roomHeroes = '';
  resultLine = '';
  leftEnd = null;
  ending.rated('');
  ending.online(true);
  // (the accounts met in this match are kept as recent players, once a match: §7.6; the end screen has a line for each)
  const room = session.room;
  const key = `${o.code}:${seed}`;
  if (room && key !== metKey) {
    metKey = key;
    lastMatchId = null;
    if (account.signedIn) friends.met(room.state.members.filter((m) => m.id !== room.me && !m.guest).map((m) => m.name));
  }
  endPeople();
  o.onGoal = (goal) => goalToasts.show(goal);
  onlineStatus.show(`Room ${o.code}`);
  onlineStatus.root.hidden = false;
  matchChat.show(true);
  // (online, a match is not played again from its start: it is the room's)
  pauseMenu.withRestart(false);
  hud.seed.value = String(seed);
  beginMatch();
}
/** The online match is put away: nothing more of it is heard, the local choice is back, nothing of it is left on the screen. */
function putAwayOnline(): void {
  online?.close();
  online = null;
  leftEnd = null;
  giveBackLocal();
  onlineStatus.root.hidden = true;
  matchChat.show(false);
  pauseMenu.withRestart(true);
  pauseMenu.note('');
  ending.rated('');
  ending.online(false);
}
/** What is on the screen of the room's match (played, or waited for) is put away, and the hub comes back, on `page`. */
function abandonMatch(note: string, page: HubPage = 'play'): void {
  if (entering) {
    entering.match.close();
    entering = null;
    giveBackLocal();
  }
  const played = online !== null;
  if (played) {
    putAwayOnline();
    closeEnding();
    if (pauseMenu.open) pauseMenu.close();
  }
  roomBox.hidden = true;
  roomHeroes = '';
  hubNext.page = page;
  hubNext.note = note;
  if (!menus.setup) openSetup(identified() ? 'hub' : 'home');
  else if (!router.open) router.enter(identified() ? 'hub' : 'home');
  else if (router.screen === 'hub') {
    hub.show(page, note);
    hubNext.page = 'play';
    hubNext.note = '';
  }
}
/** Out of the room, by the player's hand (in a match: out of the match): the server is told, and the hub's Play page comes. */
function leaveRoom(): void {
  // (a ranked match that is left is lost at once, D64: said where the player lands)
  const lost = online !== null && (session.room?.state.ranked ?? false) && match.phase !== 'over' && leftEnd === null;
  resultLine = '';
  void session.leave();
  abandonMatch(lost ? 'You left the ranked match: it is a loss, and the other player won.' : '');
}
/** The end screen's way back: this player is back in the room's lobby (the others may still read their results). */
function backToLobby(): void {
  resultLine = '';
  void session.request({ t: 'lobby.back' });
  abandonMatch('', 'room');
}
/** The room is not the player's any more (it closed, the host removed them, they were away too long): the Play page says why. */
function outOfRoom(note: string): void {
  resultLine = '';
  abandonMatch(note);
}
/**
 * This seat cannot go on as it is (its place lost, or the server plays it: it took it for gone): the connection is
 * opened again, and on it the room tells the match anew, from its own inputs (`matchTold`).
 */
function roomLost(o: OnlineMatch, _why: Lost): void {
  // (never from inside the step that found it out: the match being made, or a message being read)
  setTimeout(() => {
    if (online === o || entering?.match === o) session.again();
  }, 0);
}
heroes.onLand = () => sound.play('land');
heroes.onShow = () => sound.play('tick');
heroes.onMeet = () => {
  sound.play('impact');
  startMatch();
};
function updateMenus(dt: number): void {
  const layer = stage.menu;
  if (menus.ripping) {
    layer.time.value += dt;
    layer.open.value += dt * (0.5 + layer.open.value * 4.5);
    layer.glow.value = Math.max(0, 2 * (1 - layer.open.value * 1.1));
    if (layer.open.value > 1.2) endRip();
    return;
  }
  if (!menus.setup && !menus.over) {
    if (match.phase !== 'over' || debugCamera) menus.overFor = 0;
    else if ((menus.overFor += dt) > 2.6 && !inScene()) openEnding();
    return;
  }
  const ease = 1 - Math.exp(-dt * 4);
  menus.time += dt;
  layer.time.value += dt;
  menus.flare -= dt;
  if (menus.flare < 0) menus.flare = 2 + Math.random() * 2.2;
  layer.flare.value = menus.flare < 0.35 || menus.starting >= 0 ? 1 : layer.flare.value * Math.exp(-dt * 5);
  if (menus.setup) {
    layer.amount.value += (1 - layer.amount.value) * ease;
    layer.glow.value += ((menus.starting >= 0 ? 2.6 : 1) - layer.glow.value) * ease;
    // (a room's map, its lobby's or its told match's, is asked for as a map change is: made and warm in the lobby (D53),
    // the match starts on it at once; the server is told when it is there)
    const told = entering?.match ?? null;
    const lobby = !told && !online && session.room && session.room.state.state !== 'match' ? session.room : null;
    const room = told ? told.setup : lobby ? lobby.state.options : null;
    if (room && menus.mapIn < 0) {
      const there = scenario.id === room.scenario && seed === room.seed && made.seed === seed;
      const key = `${room.scenario}:${room.seed}`;
      const at = performance.now();
      if (key !== roomMap.key) Object.assign(roomMap, { key, since: at });
      if (!there) {
        // (a host that steps through the maps: only the one it stops on is made)
        if (canStartMatch(menus, mapLoading) && (told || at - roomMap.since > 400)) {
          menus.mapIn = told ? 0.2 : 0.42;
          layer.open.value = Math.min(layer.open.value, 0.9);
        }
      } else if (canStartMatch(menus, mapLoading)) {
        // (whatever teams the room's match has, the map's warm-up made their shaders: `bugSamples`)
        if (told) return startOnline(told);
        const mine = lobby?.state.slots.find((q) => q.state === 'player' && q.member === lobby.me);
        if (lobby && mine && !mine.warm && at - warmSaid > 1500) {
          warmSaid = at;
          session.send({ t: 'lobby.warm', rev: lobby.rev });
        }
      }
    }
    // another map: the colours shut over the old one, the map is made, they open on the new one
    if (menus.mapIn >= 0) {
      layer.open.value = Math.max(0, layer.open.value - dt * 4.2);
      if ((menus.mapIn -= dt) <= 0) {
        menus.mapIn = -1;
        menus.meshed = workers === null;
        // (a room's map: its setup's; the local choice follows it, so the setup shows the map that is there)
        if (room) [choice.scenario, choice.seed] = [room.scenario, room.seed];
        scenario = scenarioById(choice.scenario);
        seed = choice.seed;
        hud.seed.value = String(seed);
        // (the menu stays shut until the map is made, meshed and its shaders compiled)
        menus.warm = false;
        menus.warming = true;
        void loadMap(seed);
        music.choose('menu');
        // (the map's own floor and things in the menu are made now, and drawn at once: their pipelines come in the background)
        stage.soften(3);
        heroes.stage.setMap(scenario.id);
        introT = -1;
        menus.time = 0;
      }
    } else if (menus.meshed && menus.warm && layer.open.value < 1.4 && !told) {
      if (layer.open.value === 0) setup.uncall();
      layer.open.value += dt * (0.35 + layer.open.value * 3.4);
      if (import.meta.env.DEV && layer.open.value >= 1.4) performance.mark('map:open');
    }
  } else {
    layer.amount.value += (1 - layer.amount.value) * ease;
    if (menus.ended >= 0 && (menus.ended += dt) > 1) {
      menus.ended = -1;
      showEnding();
    }
  }
  heroes.update(dt);
}
window.addEventListener('pointermove', (e) => {
  heroes.pointer.set((e.clientX / window.innerWidth) * 2 - 1, 1 - (e.clientY / window.innerHeight) * 2);
});
(document.getElementById('toSetup') as HTMLButtonElement).addEventListener('click', () => {
  pauseMenu.close();
  openSetup('local');
});

// ---- the settings page (development): the numbers the next match is tuned by ----
const tuningPage = new TuningPage(
  TUNING,
  tuning,
  (s) => {
    tuning = s;
    data.settings.set('tuning', keptOf(s));
  },
  () => match.tuning,
  // (for testing: each species' level with this player, or the species as never played)
  (into) => {
    into.innerHTML = '<h3>Your growth (testing)</h3>';
    for (const s of SPECIES) {
      const row = document.createElement('div');
      row.className = 'tuning-row';
      const name = document.createElement('span');
      name.textContent = PLURAL[s.id];
      const pick = document.createElement('select');
      const now = profile.level(s.id).level;
      for (let l = 1; l <= LEVELS; l++) pick.add(new Option(`Level ${l}`, String(l), false, l === now));
      pick.addEventListener('change', () => {
        profile.setLevel(s.id, Number(pick.value));
        grown();
      });
      const xp = document.createElement('small');
      xp.textContent = `${profile.of(s.id).xp} xp`;
      const back = document.createElement('button');
      back.className = 'tuning-back';
      back.textContent = '↺';
      back.title = 'as never played';
      back.addEventListener('click', () => {
        profile.reset(s.id);
        grown();
      });
      row.append(name, pick, xp, document.createElement('span'), back);
      into.append(row);
    }
    // (for testing: both teams' specials loaded now, in this match; not online, where it would put the two out of step)
    if (online) return;
    const load = document.createElement('button');
    load.textContent = 'Load both specials now';
    load.title = 'fill both teams\' special cards in this match (for testing; also: Specials → Load a turn at 1000 loads them every turn)';
    load.addEventListener('click', () => {
      match.skill.fill(SKILL_FULL);
      if (recorder) recorder.touched = true;
      load.textContent = 'Loaded';
      setTimeout(() => (load.textContent = 'Load both specials now'), 1200);
    });
    const all = document.createElement('button');
    all.textContent = 'Everything, for testing';
    all.title = "in this match, from now on: every special of every team's species, always loaded, and Burst, Burrow, building and hiding as often as one likes (not online)";
    all.addEventListener('click', () => {
      match.testAll();
      if (recorder) recorder.touched = true;
      all.textContent = 'On: every special and skill';
    });
    const row = document.createElement('div');
    row.className = 'tuning-tools';
    row.append(load, all);
    into.append(row);
  },
);
/** The player's growth changed (from the settings page): what shows it, anew. */
function grown(): void {
  tuningPage.refresh();
  if (menus.setup) setup.refresh();
}
(document.getElementById('tuningOpen') as HTMLButtonElement).addEventListener('click', (e) => {
  tuningPage.toggle();
  (e.currentTarget as HTMLButtonElement).blur();
});

// ---- the pause box: Esc or its button; Continue, Restart (the same match anew), Leave match (to the setup) ----
/** When the mouse was last given back by a flight (the same Esc must not pause too). */
let mouseFreedAt = -1e9;
document.addEventListener('pointerlockchange', () => {
  if (!document.pointerLockElement) mouseFreedAt = performance.now();
  // (the leap some browsers report as the mouse is taken or given back is no turn of the swarm)
  swarmAim.quiet = performance.now() + 200;
  swarmAim.hold = 0;
});
/** Controls were on when it opened (they come back on with it closing). */
let controlsWere = false;
const pauseMenu = new PauseMenu(
  // (only in a match being played: not while the box warms up, in the menus, its intro's rip, the end, nor a camera of its own)
  () => !document.getElementById('loading') && !menus.setup && !menus.over && !menus.ripping && !debugCamera && !document.body.classList.contains('cinematic'),
  {
    open: () => {
      controlsWere = controls.enabled;
      controls.enabled = false;
      if (document.pointerLockElement) document.exitPointerLock();
      sound.hold(true);
      // (the cinematic camera: where the match stands still under the box, which an online one does not)
      cineEntry.hidden = online !== null;
    },
    close: () => {
      cineView.leave();
      if (controlsWere) controls.enabled = true;
      controlsWere = false;
      sound.hold(false);
    },
    // (the same map, teams, rules and seed, from the start; nobody gains from the match left)
    restart: () => {
      accumulator = 0;
      newMatch(seed);
      flash();
    },
    // (back to the setup: nobody gains from the match left; online, the room is left)
    leave: () => (online ? leaveRoom() : openSetup('local')),
  },
  () => ({
    place: scenario.name,
    turn: match.turnNumber + 1,
    teams: match.teams.map((q, i) => ({ name: q.name.replace('Cockroaches', 'Roaches'), color: SIDES[i]?.css ?? '#ffb547', health: match.teamHealth(i), alive: match.teamAlive(i) })),
  }),
);
document.getElementById('hud')?.append(pauseMenu.button);

pauseMenu.addButton('Settings', GEAR, () => settingsPage.open());

/**
 * The cinematic camera, a player's: from the pause box of a local match, the map's scripted flight over the match as it
 * stands. It only draws: the match is stopped by the box (which stays open, out of sight), no tick is played, nothing
 * of the game is read or changed, and the view is put back as it was when the flight is left. (Not in an online match:
 * that one goes on under the box, and its frames are the game's. The tools' own flight, `?flythrough=1`, is a page of
 * its own, for reviews and measurements.)
 */
const cineView = {
  on: false,
  path: null as CameraPath | null,
  /** The map the path was made for. */
  of: '',
  start: 0,
  frozenAt: null as number | null,
  quiet: 0,
  was: { p: new THREE.Vector3(), q: new THREE.Quaternion(), up: new THREE.Vector3(), t: new THREE.Vector3(), fov: 0, hud: true },
  flown(now: number): number {
    return this.frozenAt ?? (now - this.start) / 1000;
  },
  enter(): void {
    if (this.on || online !== null || !pauseMenu.open) return;
    const key = `${scenario.id} ${seed}`;
    if (!this.path || this.of !== key) {
      const top = layout.glassY > 0 ? layout.glassY - 2 : terrain.H;
      this.path = new CameraPath(views.path, views.duration, { sample: (x, y, z) => (y > top ? 99 : terrain.sample(x, y, z)) });
      this.of = key;
    }
    const c = stage.camera;
    this.was.p.copy(c.position);
    this.was.q.copy(c.quaternion);
    this.was.up.copy(c.up);
    this.was.t.copy(stage.controls.target);
    this.was.fov = c.fov;
    this.was.hud = stage.hud.visible;
    this.on = true;
    this.frozenAt = null;
    this.start = performance.now();
    // (just the map and its bugs: no names over them, no HUD)
    stage.hud.visible = false;
    document.body.classList.add('cinematic');
    cineLeaveButton.textContent = 'back';
    cinePauseButton.textContent = 'pause';
    pauseMenu.veil(true);
    this.wake();
  },
  /** Out of the flight: the view as it was, drawn once, under the pause box again. */
  leave(): void {
    if (!this.on) return;
    this.on = false;
    clearTimeout(this.quiet);
    document.body.classList.remove('cinematic', 'quiet');
    const c = stage.camera;
    c.position.copy(this.was.p);
    c.quaternion.copy(this.was.q);
    c.up.copy(this.was.up);
    c.fov = this.was.fov;
    c.updateProjectionMatrix();
    stage.controls.target.copy(this.was.t);
    stage.hud.visible = this.was.hud;
    if (pauseMenu.open) {
      placeLabels();
      stage.render(renderSeconds(performance.now()), 0);
      pauseMenu.veil(false);
    }
  },
  /** A frame of the flight: the camera along its path, and the picture. Nothing else. */
  frame(now: number): void {
    const dt = Math.min(0.25, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    this.path?.at(this.flown(now), stage.camera, pathTarget);
    stage.render(renderSeconds(now), renderStep(dt));
  },
  jump(t: number): void {
    const at = ((t % views.duration) + views.duration) % views.duration;
    if (this.frozenAt !== null) this.frozenAt = at;
    else this.start = performance.now() - at * 1000;
  },
  toggle(): void {
    const at = this.flown(performance.now());
    if (this.frozenAt === null) this.frozenAt = at;
    else {
      this.frozenAt = null;
      this.start = performance.now() - at * 1000;
    }
    cinePauseButton.textContent = this.frozenAt === null ? 'pause' : 'resume';
  },
  /** The bar hides while the mouse rests. */
  wake(): void {
    document.body.classList.remove('quiet');
    clearTimeout(this.quiet);
    this.quiet = window.setTimeout(() => document.body.classList.add('quiet'), 3000);
  },
};
const cinePauseButton = document.getElementById('cinePause') as HTMLButtonElement;
const cineLeaveButton = document.getElementById('cineLeave') as HTMLButtonElement;
const CAMERA_ICON = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M6 14h24v20H6z"/><path d="M30 21l12-6v18l-12-6"/></svg>';
const cineEntry = pauseMenu.addButton('Cinematic camera', CAMERA_ICON, () => cineView.enter());
cineEntry.title = 'a film-like flight over the map while the match is paused';
if (!hooks.flythrough) {
  // (the tools' flight, a page of its own, has these buttons for itself)
  cinePauseButton.addEventListener('click', () => {
    if (cineView.on) cineView.toggle();
    cinePauseButton.blur();
  });
  cineLeaveButton.addEventListener('click', () => cineView.leave());
  window.addEventListener('mousemove', () => {
    if (cineView.on) cineView.wake();
  });
  window.addEventListener('keydown', (e) => {
    if (!cineView.on || e.repeat) return;
    const now = performance.now();
    if (e.code === 'Escape') cineView.leave();
    else if (e.code === 'Space') cineView.toggle();
    else if (e.code === 'ArrowLeft') cineView.jump(cineView.flown(now) - 3);
    else if (e.code === 'ArrowRight') cineView.jump(cineView.flown(now) + 3);
    else if (e.code === 'KeyR') cineView.jump(0);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Escape' || e.repeat || e.defaultPrevented) return;
  // (the Esc that gives the mouse back from a flight is that, not a pause)
  if (document.pointerLockElement || performance.now() - mouseFreedAt < 400) return;
  if (!pauseMenu.open) {
    // (what is open over the match closes first)
    if (inventory.isOpen) return inventory.toggle(false);
    if (minimap.big) return minimap.toggle(false);
  }
  if (pauseMenu.toggle()) e.preventDefault();
});

// Dev only, and only asked for (`?boom=1`): shift+click blows up the terrain under the pointer (handy to test falls and
// damage). (Shift is also the run key: never on in a match by itself.)
if (import.meta.env.DEV && new URLSearchParams(location.search).get('boom') === '1') {
  canvas.addEventListener('pointerup', (e) => {
    if (!e.shiftKey || e.button !== 0) return;
    const p = pickTerrain(e, canvas, stage.camera, terrain);
    if (!p) return;
    match.explode(p.x, p.y, p.z, SOLDER_BLOB);
    if (recorder) recorder.touched = true;
    handleEvents(match.events);
    gameSounds.tick(match, false);
    syncTerrain();
  });
}

// ---- cameras: the game's orbit/follow camera, or a debug camera (pose, fly-through, free) ----
/** The game camera starts on the scenario's start pose, holds it, then glides to the first bug. */
const INTRO_HOLD = 2.2;
const INTRO_GLIDE = 1.6;
let introT = -1;
/** A turn started: glide to the chase view of the new active bug. */
let chasePending = false;
/** A bug dying at the end of a turn: the camera looks at it until the next turn (-1: none). */
let deathFocus = -1;
/** What the shot hit: the camera stays on it (the bug it hurt most, or the spot) after the shot is gone. */
const hit = { on: false, unit: -1, amount: 0, until: 0, at: new THREE.Vector3() };
/** A gale went out: the view keeps to its cone until this tick, not cutting to the bugs it throws. */
let galeLook = -1;
/** That gale's way (horizontal, unit): the view looks across it from above, not along it from behind. */
const galeWay = [0, 1];
/** The bug a gale threw that the view goes with once its front has passed (-1: none yet; -2: done), and till when. */
let galeVictim = -1;
let galeAfter = -1;
/** Bugs a gale threw: the tick it got to each (they tumble while they fly). */
const flung = new Map<number, number>();
/** Bugs a decoy's glove threw, till they land (their stars come then); where the last decoy was opened. */
const gloved = new Set<number>();
const gloveHurt = new Map<number, number>();
/** Bugs a decoy's cockroach is about to bite: their harm, held till its jaws close. */
const bitten = new Map<number, number>();
const decoyAt = new THREE.Vector3();
/** Who opened the last decoy, when (ms): it is drawn a little back from the box as it peeks in, leaning to the lid. */
let decoyBy = -1;
let decoyOpened = -1e9;
const DECOY_PEEK_MS = (DECOY_PEEK / TICK_RATE) * 1000;
const ITEM_LOOK_DECOY = parseInt(ITEM_LOOKS.decoy.color.slice(1), 16);
/** A gale's release kicks the lens wide (1), easing back. */
let punch = 0;
/** The computer's hits stay in view until the next turn; a player gets back to the shooter sooner, or at once by walking. */
const HIT_TICKS = Math.round(1.6 * TICK_RATE);
function lookAtSpot(x: number, y: number, z: number): void {
  if (match.phase !== 'flight' || inScene() || (hit.on && hit.unit >= 0)) return;
  hit.on = true;
  hit.unit = -1;
  hit.amount = 0;
  hit.until = match.tick + TICK_RATE;
  hit.at.set(x, y, z);
}
function lookAtUnit(unit: number, amount: number): void {
  if ((match.phase !== 'flight' && match.phase !== 'settle') || inScene()) return;
  // (a gale's sweep is looked at whole while its front goes out)
  if (match.tick < galeLook) return;
  if (!hit.on) hit.unit = -1;
  if (hit.unit < 0) hit.amount = 0;
  hit.on = true;
  hit.until = match.tick + HIT_TICKS;
  // (the shooter hurts itself as well: the one it shot at is what to look at)
  const own = unit === match.active && hit.unit >= 0 && hit.unit !== unit;
  const other = unit !== match.active && hit.unit === match.active;
  if (own || (!other && hit.unit !== unit && amount <= hit.amount)) return;
  hit.amount = hit.unit === unit ? hit.amount + amount : amount;
  hit.unit = unit;
  const b = match.units[unit].bug;
  hit.at.set(b.x, b.y, b.z);
}
function looksAtHit(): boolean {
  if (!hit.on || (match.phase !== 'flight' && match.phase !== 'settle' && match.phase !== 'spin')) return false;
  if (deathFocus >= 0) return false;
  if (!notMine() && match.phase === 'flight' && (match.tick > hit.until || (match.retreatTicks > 0 && controls.moveHeld !== 0))) {
    hit.on = false;
    return false;
  }
  if (hit.unit >= 0) {
    // (one knocked off the map: the camera stays where it went)
    const b = match.units[hit.unit].bug;
    if (b.alive && b.y > 0) hit.at.copy(bugViews[hit.unit].view.root.position);
  }
  return true;
}
/** The player is turning the view with the right button: the active bug faces where the view looks. */
let orbiting = false;
/** Seconds the bug keeps facing the view after the button is released (the orbit damping still turns it). */
const ORBIT_TAIL = 0.6;
let orbitTail = 0;
/** How long the turn keys have been held while the view is held (seconds), and which way. */
let turnHold = 0;
let turnDir = 0;
// (the right button turns the view or the aim: no browser menu over the game. The orbit controls only
// block it while they are enabled, and a special attack turns them off. Text fields keep theirs, to paste a seed)
window.addEventListener('contextmenu', (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
});
canvas.addEventListener('pointerdown', (e) => {
  // (marking a spot: the left button calls the swarm, the right one turns the view over it)
  if (marking()) {
    if (e.button === 0) controls.click();
    return;
  }
  // (a click sends the swarm off)
  if (flockAims()) {
    if (e.button === 0 && !match.flock) controls.click();
    return;
  }
  if (places() && e.button === 0) {
    const p = placing.click();
    if (p) {
      controls.placeAt(p);
      placing.clear();
    } else if (placing.shown && placing.shown.why !== '') texts.spawn(placing.shown.why, 0xff8a6a, at.set(placing.shown.place[0], placing.shown.place[1] + 2, placing.shown.place[2]));
  }
  if (e.button === 2) {
    // (a charge is called off with it: nothing is fired)
    if (!notMine() && match.charging) controls.cancel();
    orbiting = true;
    rightFrom.x = e.clientX;
    rightFrom.y = e.clientY;
  }
  // (the left button on the map: aim with the mouse while it is held; the pointer is kept, and hidden)
  if (e.button === 0 && !e.shiftKey && aimsFree()) {
    aimHeld = true;
    aimUsed = true;
    aimDownAt = performance.now();
    aimMoved = 0;
    canvas.style.cursor = 'none';
    try {
      // (the pointer is kept, not locked: the right button still turns the view while this one is held)
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // (no capture: the aim still follows the mouse over the map)
    }
  }
});
/** Where the right button went down: let go there, it drops what is being placed. */
const rightFrom = { x: 0, y: 0 };
window.addEventListener('pointerup', (e) => {
  if (e.button !== 2 || !orbiting) return;
  if (places() && Math.hypot(e.clientX - rightFrom.x, e.clientY - rightFrom.y) < 6 && !placing.back()) {
    placing.clear();
    controls.selectWeapon(match.kept[match.activeUnit.team]);
  }
  orbiting = false;
  orbitTail = ORBIT_TAIL;
});
/** In a stance the mouse aims (the right button held): turns the bug and raises its aim. */
const SIGHT_SPEED = 0.0022;
/**
 * Outside a stance the left button aims: held on the map, the mouse turns the bug and raises its aim, and the guide
 * shows. Letting go fires nothing: the shot is the fire key's.
 */
let aimHeld = false;
/** Seconds the guide stays after the player stops aiming. */
const AIM_LINGER = 0.7;
let aimShow = 0;
/** The left button may aim now: this player's own aim, with a weapon that is aimed, and nothing else that takes the click. */
const aimsFree = (): boolean => !notMine() && !debugCamera && !menus.setup && !menus.over && !reading.on && match.phase === 'aim' && !match.stance && !match.going && match.activeUnit.bug.alive && !marking() && !flockAims() && !places();
/** This turn's aim was set with the mouse; shots fired after aiming so (the hint goes after two). */
let aimUsed = false;
let aimShots = 0;
let aimDownAt = 0;
let aimMoved = 0;
/** Seconds the keys' hint flashes (a click that expected a shot). */
let aimFlash = 0;
/** The right button is held with the aim button: the view is turned by hand (see the pointer's moves). */
let chord = false;
const chordArm = new THREE.Vector3();
const chordSide = new THREE.Vector3();
const endAim = (): void => {
  if (chord) {
    chord = false;
    orbiting = false;
    orbitTail = ORBIT_TAIL;
  }
  aimHeld = false;
  canvas.style.cursor = '';
};
window.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !aimHeld) return;
  // (a short click with no drag: the player expected a shot; the keys are pointed out)
  if (performance.now() - aimDownAt < 180 && aimMoved < 4) aimFlash = 0.5;
  endAim();
});
window.addEventListener('blur', endAim);
/** Where the pointer is, for the spot it marks. */
const pointer = { clientX: -1, clientY: -1 };
/** The pointer is on the cards, not on the map. */
let overHud = false;
window.addEventListener('pointermove', (e) => {
  overHud = e.target !== canvas;
});
canvas.addEventListener(
  'wheel',
  (e) => {
    if (marking()) markView().camera.zoomBy(Math.exp(e.deltaY * 0.001));
    else if (places()) placing.turn(Math.sign(e.deltaY));
  },
  { passive: true },
);
canvas.addEventListener('pointermove', (e) => {
  pointer.clientX = e.clientX;
  pointer.clientY = e.clientY;
  if (marking()) {
    if ((e.buttons & 2) !== 0) markView().camera.turn(-e.movementX * 0.005, e.movementY * 0.004);
    return;
  }
  // (a swarm: the mouse alone turns its bee, then flies it)
  if (flockAims()) {
    const f = match.flock;
    const u = match.activeUnit;
    // (as the mouse is taken, and just after the swarm sets out, the browser may report a leap: not a turn)
    if (performance.now() < swarmAim.quiet) return;
    if (swarmAim.hold <= 0) {
      swarmAim.yaw = f ? Math.atan2(f.fx, f.fz) : Math.atan2(u.bug.fx, u.bug.fz);
      swarmAim.pitch = f ? Math.asin(f.v) : Math.atan2(u.aimV, u.aimH);
    }
    // (some browsers report a leap now and then)
    const most = (v: number): number => Math.max(-160, Math.min(160, v));
    // (seen from the front as it sets out: to the sides only once the view is behind it)
    if (!f || f.age > 36) swarmAim.yaw -= most(e.movementX) * SWARM_SPEED;
    swarmAim.pitch = Math.max(-0.8, Math.min(0.8, swarmAim.pitch - most(e.movementY) * SWARM_SPEED * SWARM_RISE));
    swarmAim.hold = SWARM_HOLD;
    return;
  }
  // (in a stance either button aims; outside one, the left button held)
  if (aimHeld && (!aimsFree() || (e.buttons & 1) === 0)) endAim();
  if (aimHeld) aimMoved += Math.abs(e.movementX) + Math.abs(e.movementY);
  // (the right button held as well: the mouse turns the view, as ever, and the aim waits. A second button pressed while
  // one is down is no new press to the browser, so the view's own controls never hear of it: it is turned here)
  if (!match.stance && aimHeld && (e.buttons & 2) !== 0) {
    chord = true;
    orbiting = true;
    follow.turnWith(-e.movementX * 0.005 * player.cameraSpeed);
    const tg = stage.controls.target;
    chordArm.copy(stage.camera.position).sub(tg);
    const far = chordArm.length();
    // (up and down: about the view's own side, kept off straight down and off the level)
    const polar = Math.acos(Math.max(-1, Math.min(1, chordArm.y / (far || 1))));
    const to = Math.max(0.12, Math.min(1.5, polar - e.movementY * 0.004 * player.cameraSpeed));
    chordSide.set(chordArm.z, 0, -chordArm.x).normalize();
    chordArm.applyAxisAngle(chordSide, to - polar);
    stage.camera.position.copy(tg).add(chordArm);
    stage.camera.lookAt(tg);
    return;
  }
  if (chord) {
    chord = false;
    orbiting = false;
    orbitTail = ORBIT_TAIL;
  }
  if (!match.stance && (e.buttons & 2) !== 0) return;
  if (notMine() || match.phase !== 'aim' || (match.stance ? (e.buttons & 3) === 0 : !aimHeld)) return;
  const slow = SIGHT_SPEED * (match.charging ? 0.6 : 1);
  const b = match.activeUnit.bug;
  const a = -e.movementX * slow;
  // (from where the last movement of this frame left it)
  if (stanceFace.tick !== match.tick) {
    stanceFace.x = b.fx;
    stanceFace.z = b.fz;
    stanceFace.tick = match.tick;
  }
  const c = Math.cos(a);
  const s = Math.sin(a);
  const x = stanceFace.x * c + stanceFace.z * s;
  stanceFace.z = stanceFace.z * c - stanceFace.x * s;
  stanceFace.x = x;
  controls.face(stanceFace.x, stanceFace.z);
  controls.tilt(-e.movementY * slow * (player.invertAim ? -1 : 1));
});
/** Where the mouse points the swarm (radians), and the ticks left in which it still turns there. */
const swarmAim = { yaw: 0, pitch: 0, hold: 0, quiet: 0, flying: false };
const SWARM_SPEED = 0.0026;
/** Up and down the mouse turns it less than to the sides: a climb is hard to come back from. */
const SWARM_RISE = 0.6;
const SWARM_HOLD = 40;
/** It points no further off its way than this. */
const SWARM_LEAD = 0.7;
/** The player aims, or flies, a swarm. */
function flockAims(): boolean {
  return !notMine() && !debugCamera && (match.flock !== null || (match.stance && match.phase === 'aim' && match.currentWeapon.kind === 'flock'));
}
/** The next tick's input turns the swarm (or its bee) towards where the mouse points. */
function steerSwarm(): void {
  // (it sets out the way the bee faces: what the mouse did before does not carry over)
  if ((match.flock !== null) !== swarmAim.flying) {
    swarmAim.flying = match.flock !== null;
    swarmAim.hold = 0;
    swarmAim.quiet = performance.now() + 250;
  }
  if (swarmAim.hold <= 0) return;
  if (!flockAims() || controls.turnHeld !== 0 || (match.flock && controls.moveHeld !== 0)) {
    swarmAim.hold = 0;
    return;
  }
  swarmAim.hold--;
  const f = match.flock;
  const u = match.activeUnit;
  const yaw = f ? Math.atan2(f.fx, f.fz) : Math.atan2(u.bug.fx, u.bug.fz);
  const pitch = f ? Math.asin(f.v) : Math.atan2(u.aimV, u.aimH);
  const most = (v: number): number => Math.max(-SWARM_LEAD, Math.min(SWARM_LEAD, v));
  const off = most(Math.atan2(Math.sin(swarmAim.yaw - yaw), Math.cos(swarmAim.yaw - yaw)));
  swarmAim.yaw = yaw + off;
  swarmAim.pitch = pitch + most(swarmAim.pitch - pitch);
  // (softly into it)
  controls.face(Math.sin(yaw + off * 0.4), Math.cos(yaw + off * 0.4));
  controls.tilt(Math.max(-0.05, Math.min(0.05, (swarmAim.pitch - pitch) * 0.4)));
}
/** As long as a player flies, the mouse is the game's (Escape gives it back). */
function holdMouse(): void {
  const locked = document.pointerLockElement === canvas;
  const want = match.flock !== null && flockAims();
  if (want && !mouseAsked && !locked) void Promise.resolve(canvas.requestPointerLock?.()).catch(() => undefined);
  else if (!want && mouseAsked && locked) document.exitPointerLock();
  mouseAsked = want;
}
let mouseAsked = false;
const stanceFace = { x: 0, z: 1, tick: -1 };
window.addEventListener('blur', () => {
  orbiting = false;
  orbitTail = 0;
});
/** Whose facing the camera turns with, and that facing last frame (radians, render only). */
let chaseUnit = -1;
let chaseYaw = 0;
let introReady = false;
const introFrom = new THREE.Vector3();
const introFromTarget = new THREE.Vector3();
const introTo = new THREE.Vector3();
const introToTarget = new THREE.Vector3();
const debugCamera = usesDebugCamera(hooks);
let fly: FlyCamera | null = null;
let path: CameraPath | null = null;
/** Fly-through time; null: follows the clock, a number: frozen there (`__debug.seek`). */
let pathFrozenAt: number | null = null;
let pathStart = performance.now();

function startCamera(): void {
  const k = views.start;
  stage.camera.position.set(...k.p);
  stage.controls.target.set(...k.t);
  stage.camera.lookAt(stage.controls.target);
  if (debugCamera) {
    stage.controls.enabled = false;
    if (hooks.pose > 0) applyPose(stage.camera, views.poses[Math.min(hooks.pose, views.poses.length) - 1]);
    // the path keeps clear of the terrain inside the map; above the top layers (over the walls, the glass)
    // it may pass freely
    const top = layout.glassY > 0 ? layout.glassY - 2 : terrain.H;
    if (hooks.flythrough) path = new CameraPath(views.path, views.duration, { sample: (x, y, z) => (y > top ? 99 : terrain.sample(x, y, z)) });
    if (hooks.fly && !fly) fly = new FlyCamera(stage.camera, canvas, views.start);
    pathStart = performance.now();
    return;
  }
  stage.controls.update();
  introT = 0;
  introReady = false;
}

/** Hold the start pose, then glide from it to where the follow camera will be. True while it runs. */
function updateIntro(dt: number): boolean {
  if (introT < 0) return false;
  introT += dt;
  if (introT < INTRO_HOLD) return true;
  if (!introReady) {
    introReady = true;
    introFrom.copy(stage.camera.position);
    introFromTarget.copy(stage.controls.target);
    const first = match.activeUnit.bug;
    introToTarget.copy(bugViews[match.active].view.root.position);
    follow.chasePose(terrain, introToTarget, first.fx, first.fz, introTo);
  }
  const u = Math.min(1, (introT - INTRO_HOLD) / INTRO_GLIDE);
  const e = u * u * (3 - 2 * u);
  stage.camera.position.lerpVectors(introFrom, introTo, e);
  stage.controls.target.lerpVectors(introFromTarget, introToTarget, e);
  stage.camera.lookAt(stage.controls.target);
  if (u < 1) return true;
  introT = -1;
  follow.focus(stage.controls.target, stage.camera.position.distanceTo(stage.controls.target));
  chasePending = false;
  hit.on = false;
  chaseUnit = match.active;
  chaseYaw = Math.atan2(match.activeUnit.bug.fx, match.activeUnit.bug.fz);
  return false;
}

const perf = hooks.perf
  ? new PerfLog(stage.gpuTimer, () => ({
      scenario: scenario.id,
      map: `${terrain.cx}x${terrain.cy}x${terrain.cz}`,
      backend: stage.backend,
      resolution: `${canvas.width}x${canvas.height}`,
    }))
  : null;
const pathTarget = new THREE.Vector3();

/**
 * Render-only time (RGB hue, LEDs, dust, shimmer). On a fixed pose it runs at a fixed 60 Hz step for
 * POSE_SETTLE seconds and then stops, so a pose renders the same image on every run.
 */
const POSE_SETTLE = 6;
let renderFrames = 0;
function renderSeconds(now: number): number {
  if (hooks.pose > 0) return Math.min(renderFrames, POSE_SETTLE * 60) / 60;
  return now / 1000;
}
function renderStep(dt: number): number {
  if (hooks.pose > 0) return renderFrames++ < POSE_SETTLE * 60 ? 1 / 60 : 0;
  return dt;
}

/** True if terrain lies between the camera and `p` (the density field, as gameplay sees it). */
/** Half the game's own view, as a tangent. */
const LENS = Math.tan((55 * Math.PI) / 360);
const toBug = new THREE.Vector3();
function occluded(p: THREE.Vector3, dist: number): boolean {
  const c = stage.camera.position;
  toBug.copy(p).sub(c).divideScalar(dist || 1);
  const hit = terrain.raycast(c.x, c.y, c.z, toBug.x, toBug.y, toBug.z, dist - 1.5);
  return hit >= 0;
}

// ---- loop: fixed-step simulation, interpolated rendering ----
window.addEventListener('resize', stage.resize);
const target = new THREE.Vector3();
const camDir = new THREE.Vector3();
const frameMs = new Float32Array(120);
let frameCount = 0;
let lastFps = performance.now();
let lastFrame = performance.now();
let accumulator = 0;
/** One tick of the match, recorded. */
/** One tick of the match, recorded (online: in lockstep). False: online, and the other's input for it has not come. */
function step(input: Readonly<MatchInput>): boolean {
  mapSight ??= new MapSight(match);
  if (online?.lock) {
    // (no connection: the match stands still till it is back)
    if (session.link !== 'on') return false;
    const ok = online.step(input);
    if (ok) mapSight.tick();
    return ok;
  }
  if (recorder) recorder.step(input);
  else match.step(input);
  mapSight.tick();
  if (match.phase === 'over') keepRecord('over');
  return true;
}
/** The turntable's turns before the last tick (render interpolates the plate between ticks). */
let prevTurns = 0;

// ---- online, while a match is played: what comes in, what goes out, and the line that says how it stands ----
const onlineStatus = new OnlineStatus();
const goalToasts = new GoalToasts();
onlineStatus.root.hidden = true;
document.getElementById('hud')?.append(onlineStatus.root, goalToasts.root);
/** After the frame's ticks: catch up with what came, send this side's inputs and checkpoints, say how it stands. */
function playOnline(): void {
  const o = online;
  if (!o?.lock || !o.live) return;
  // (well behind the other: catch up, a little faster than the clock)
  for (let n = 0; n < 30 && o.behind; n++) {
    if (!step(NO_INPUT)) break;
    handleEvents(match.events);
    gameSounds.tick(match, inScene() !== null);
  }
  o.flush();
  const s = o.status(pauseMenu.open ? pauseReserve.left : null, tuning.hash);
  onlineStatus.show(s.text, s.warn);
}
/** Online, with the connection gone: the line over the match says so (the session is opening it again). */
function sayLost(): void {
  if ((online || entering) && session.link !== 'on') {
    onlineStatus.show(failText('lost'), true);
    if (entering) roomSay(failText('lost'));
  }
}
/** Time per frame for indexing the drawn ground of a new map (ms). */
const INDEX_MS = 3;
let paused = false;
/** Paused, and played on by hand (`__debug.advance`): the clock is its own. */
let advancing = false;
/** The last frame's view belonged to a special attack's scene. */
let wasSpecial = false;
function loop(now: number): void {
  requestAnimationFrame(loop);
  // (a flight over a paused local match: its frames only draw)
  if (cineView.on && !paused) return cineView.frame(now);
  // (online, the pause box holds the match only on this side's own turn, and only from its reserve)
  if (paused || (pauseMenu.open && (!online || pauseHolds(now)))) {
    if (!advancing) lastFrame = now;
    return;
  }
  frame(now);
}
/** Online, with the pause box open: whether it holds the match now (this side's turn, reserve left); it spends it. */
function pauseHolds(now: number): boolean {
  const l = online?.lock;
  const dt = Math.min(0.25, Math.max(0, (now - lastFrame) / 1000));
  const holds = !!l && pauseReserve.hold(l.own, dt);
  if (holds) tellHold('paused', pauseReserve.left);
  pauseMenu.note(
    (!l ? '' : !l.own ? 'The match goes on: it is not your turn.' : holds ? `The match waits for you: ${Math.ceil(pauseReserve.left)} s of pause left.` : 'No pause left: your turn goes on.') +
      // (a ranked match has no stand-in, D64: what Leave match costs is said beside it)
      (session.room?.state.ranked ? ' Ranked: if you leave the match, you lose it and rating, and the other player wins at once.' : ''),
  );
  return holds;
}
/** Tell the other why the match stands still on this side's turn (when that changes, and every second of it). */
function tellHold(why: HoldWhy | null, left: number): void {
  online?.hold(why, left);
}

/** The player hears from where the view is. */
const hearUp = new THREE.Vector3();
function hear(): void {
  const c = stage.camera;
  c.getWorldDirection(camDir);
  hearUp.set(0, 1, 0).applyQuaternion(c.quaternion);
  sound.listen(c.position.x, c.position.y, c.position.z, camDir.x, camDir.y, camDir.z, hearUp.x, hearUp.y, hearUp.z);
}
const bowState = { active: false, hitFor: -1, time: -1 };
const flockState = { active: false, hitFor: -1, time: -1 };
const columnState = { active: false, hitFor: -1, time: -1 };
const broodState = { active: false, hitFor: -1, time: -1 };

function frame(now: number): void {
  // after a stall, drop time instead of spiralling; never negative (the first frame's timestamp can be
  // older than `lastFrame`, which would end the intro before it starts)
  const dt = Math.min(0.25, Math.max(0, (now - lastFrame) / 1000));
  const interval = now - lastFrame;
  frameMs[frameCount++ % frameMs.length] = interval;
  lastFrame = now;
  for (let i = later.length - 1; i >= 0; i--)
    if (later[i].at <= now) {
      const l = later[i];
      later.splice(i, 1);
      l.run();
    }

  if (mapLoading) {
    // (the map is being made in steps: the old match, its views and its ground are not touched; the menus go on)
    updateMenus(dt);
    stage.render(renderSeconds(now), renderStep(dt));
    return;
  }
  const inMenu = menus.setup;
  const intro = !debugCamera && !inMenu && updateIntro(dt);
  // while the player turns the view, the bug faces where it looks (aiming, or walking away after a shot)
  const steering = match.phase === 'aim' || (match.phase === 'flight' && match.retreatTicks > 0);
  const viewTurns = orbiting || orbitTail > 0;
  orbitTail = Math.max(0, orbitTail - dt);
  stage.controls.enabled = !inScene() && !debugCamera && !inMenu && !menus.over;
  if (viewTurns && !inScene() && !debugCamera && !intro && !follow.gliding && steering && !notMine() && match.activeUnit.bug.alive) {
    // the turn keys still turn the bug while the view is held: they turn the view (at the bug's turn
    // rate, with the same slow start for fine steps), and the bug faces where it looks
    const turn = controls.turnHeld;
    turnHold = turn !== 0 && turn === turnDir ? turnHold + dt : 0;
    turnDir = turn;
    if (turn !== 0) follow.turnWith(-turn * match.activeUnit.bug.species.turnRate * Math.min(1, 0.15 + (0.85 * turnHold) / 0.6) * dt);
    const c = stage.camera.position;
    const t = stage.controls.target;
    controls.face(t.x - c.x, t.z - c.z);
  }
  if (marking()) {
    // (no pointer yet: the middle of the view)
    if (pointer.clientX < 0) {
      const box = canvas.getBoundingClientRect();
      pointer.clientX = box.left + box.width / 2;
      pointer.clientY = box.top + box.height / 2;
    }
    const p = pickTerrain(pointer, canvas, stage.camera, terrain);
    // (a bug under the pointer: where it stands, not what lies behind it)
    if (p) {
      const eye = stage.camera.position;
      at.copy(p).sub(eye);
      let far = at.length();
      at.divideScalar(far);
      for (const u of match.units) {
        if (!u.bug.alive || u === match.activeUnit) continue;
        const b = u.bug;
        const t = at2.set(b.x, b.y, b.z).sub(eye).dot(at);
        if (t < 0 || t > far || at2.addScaledVector(at, -t).length() > b.species.radius + 0.3) continue;
        far = t;
        p.set(b.x, b.y, b.z);
        if (b.grounded) p.addScaledVector(at2.set(b.nx, b.ny, b.nz), -b.species.radius);
      }
    }
    if (p) controls.markAt(p.x, p.y, p.z);
  }
  brood.pan = honey.pan = marking() ? controls.moveHeld : 0;
  // (the wheel turns what is placed, not the view)
  stage.controls.enableZoom = !places();
  if (!places() || inMenu) placing.clear();
  else placing.update(match, match.activeUnit, match.currentWeapon, pointer.clientX < 0 || overHud ? null : pickTerrain(pointer, canvas, stage.camera, terrain, seeThrough.on ? Math.max(0, stage.camera.position.distanceTo(stage.controls.target) - 4) : 0));
  let faced = false;
  // (a special attack slows the match for a moment: the same ticks, later)
  const scaled = dt * Math.min(bow.timeScale, antColumn.timeScale, brood.timeScale, flock.timeScale, honey.timeScale, lift.timeScale, swingView.timeScale(now));
  // (reading: time stands still)
  const readKey = `${match.turnNumber}|${match.active}`;
  if (reading.key !== readKey) {
    reading.key = readKey;
    reading.turn = match.tuning.get(RULE.readTurn);
  }
  const team = match.activeUnit.team;
  if (minimap.big && (brain() || match.phase === 'over' || inMenu || menus.over)) minimap.toggle(false);
  reading.on = (inventory.isOpen || minimap.big) && !notMine() && !inMenu && !menus.over && match.phase === 'aim' && !inScene() && reading.turn > 0 && reading.match[team] > 0;
  if (reading.on) {
    reading.turn -= dt;
    reading.match[team] -= dt;
  }
  controls.frozen = inventory.locked = reading.on;
  // (online: the other is told this side reads, or no longer holds the match)
  if (online?.lock?.own) tellHold(reading.on ? 'reading' : null, Math.min(reading.turn, reading.match[team]));
  hud.reading(reading.on ? Math.min(reading.turn, reading.match[team]) : -1, (inventory.isOpen || minimap.big) && match.phase === 'aim' && !notMine() && !reading.on);
  if (!inMenu && !reading.on) accumulator += scaled;
  while (accumulator >= DT) {
    prevTurns = match.turntableTurns;
    // a debug camera (or the intro) owns the view: the match keeps running without input
    let stepped: boolean;
    if (debugCamera || intro || menus.over) stepped = step(NO_INPUT);
    else {
      // (while the computer plays, the player's keys go nowhere)
      steerSwarm();
      const typed = controls.next();
      const b = brain();
      stepped = step(b ? b.next(match) : typed);
      faced ||= !b && controls.faced;
    }
    if (!stepped) {
      // (online, the other's input has not come: wait for it, without saving the time up)
      accumulator = Math.min(accumulator, DT);
      break;
    }
    handleEvents(match.events);
    gameSounds.tick(match, inScene() !== null);
    accumulator -= DT;
  }
  if (online) playOnline();
  sayLost();
  syncTerrain();
  const alpha = accumulator / DT;
  holdMouse();
  stage.setTurntable(prevTurns + (match.turntableTurns - prevTurns) * alpha);

  // the turntable rests at a new place: so do the things on it
  if (match.turntableTurns !== indexedTurns && match.turntableTurns === prevTurns && match.phase !== 'spin') {
    indexedTurns = match.turntableTurns;
    ground.reindex(stage.scene, [...bugViews.map((v) => v.view.root), buildViews.root, stage.warmup.root]);
  }
  ground.step(INDEX_MS);
  // (the special attack's scene first: it sets the pose the bug is then drawn in)
  if (bowPending) {
    bowPending = false;
    const u = match.activeUnit;
    bow.prepare(bugViews[match.active].view, at.set(u.bug.nx, u.bug.ny, u.bug.nz).clone(), ground);
  }
  bow.update({ match, view: bugViews[match.active].view, views: bugViews.map((v) => v.view), ground, camera: stage.camera, alpha, dt: scaled });
  antColumn.update({ match, view: bugViews[match.active].view, views: bugViews.map((v) => v.view), ground, camera: stage.camera, alpha, dt: scaled });
  brood.update({ match, view: bugViews[match.active].view, views: bugViews.map((v) => v.view), ground, camera: stage.camera, alpha, dt: scaled });
  flock.update({ match, view: bugViews[match.active].view, views: bugViews.map((v) => v.view), ground, camera: stage.camera, alpha, dt: scaled });
  honey.update({ match, view: bugViews[match.active].view, views: bugViews.map((v) => v.view), ground, camera: stage.camera, alpha, dt: scaled });
  const sceneNow = inScene();
  buildViews.pose(match, bugViews.map((v) => v.view));
  match.units.forEach((u, i) => {
    const v = bugViews[i];
    v.view.held = u.web >= 0 ? 1 : 0;
    // (in honey that hardened: in caramel)
    v.view.venom = u.bug.alive && u.bug.health > 0 && match.venoms.some((q) => q.unit === i) ? 1 : 0;
    v.view.amber = u.web >= 0 && u.bug.alive && match.webs.some((w) => w.id === u.web && w.hardened === true) ? 1 : 0;
    v.view.cracked = u.bug.species.shell === true && !u.shell;
    v.view.update(u.bug, alpha, scaled, ground);
    // (an ant under the ground: head down on its way in, up on its way out)
    const under = match.underground;
    if (under && under.unit === i) {
      const p = under.path;
      const k = under.s < Math.hypot(p[3] - p[0], p[4] - p[1], p[5] - p[2]) ? 0 : under.s > under.end - Math.hypot(p[9] - p[6], p[10] - p[7], p[11] - p[8]) ? 6 : 3;
      const dy = (p[k + 4] - p[k + 1]) / (Math.hypot(p[k + 3] - p[k], p[k + 4] - p[k + 1], p[k + 5] - p[k + 2]) || 1);
      v.view.root.rotateX(-Math.asin(Math.max(-1, Math.min(1, dy))) * 0.85);
    }
    // (a bug walking through a tunnel: head down or up as the way goes)
    const tun = match.inTunnel;
    if (tun && tun.unit === i) {
      const p = tun.path;
      const a = Math.hypot(p[3] - p[0], p[4] - p[1], p[5] - p[2]);
      const k = tun.s < a ? 0 : tun.s > tun.end - Math.hypot(p[9] - p[6], p[10] - p[7], p[11] - p[8]) ? 6 : 3;
      const dy = ((p[k + 4] - p[k + 1]) / (Math.hypot(p[k + 3] - p[k], p[k + 4] - p[k + 1], p[k + 5] - p[k + 2]) || 1)) * tun.dir;
      v.view.root.rotateX(-Math.asin(Math.max(-1, Math.min(1, dy))) * 0.85);
    }
    // (it blinks; dead, its lids are shut; about to shoot, its jaws open)
    v.blink -= scaled;
    if (v.blink < -0.16) v.blink = 1.5 + Math.random() * 4;
    const queen = sceneNow === flock && i === match.active;
    if (queen && !flock.glad) v.blink = Math.max(v.blink, 0.4);
    v.face.blink(!u.bug.alive || (queen && flock.glad) || (sceneNow === flock && flock.hurts(v.view)) || v.blink < 0 ? 1 : 0);
    // (in a Titan Lift its eyes are its strain's: open, but screwed up as it heaves)
    if (i === match.active && lift.camera.active) v.face.blink(lift.squint * 0.7);
    // (a Wing Storm: its wings open wide as it winds up, and beat while it holds its stance)
    // (and a bee's, as it calls a Honey Fall and marks its spot)
    const beating = i === match.active && u.bug.alive && (match.currentWeapon.kind === 'gale' || match.currentWeapon.kind === 'comb') && (match.phase === 'special' || match.stance);
    v.wing += (Math.max(queen ? flock.wing : 0, beating ? 1 : 0, u.bug.alive && !u.bug.grounded ? (u.bug.flying ? 1 : 0.5) : 0) - v.wing) * (1 - Math.exp(-scaled * 14));
    v.face.wingsTo?.(v.wing, u.bug.flying || beating || (queen && flock.wing > 0) ? 1 : 0, now / 1000);
    // (a bee calling a Honey Fall rises off the ground a little, and hangs there)
    const hover = i === match.active && beating && match.currentWeapon.kind === 'comb' && match.phase === 'special' ? Math.min(1, (match.currentWeapon.sceneTicks - match.specialTicks) / 30) : 0;
    v.hover += (hover - v.hover) * (1 - Math.exp(-scaled * 6));
    if (v.hover > 0.001) v.view.root.position.addScaledVector(liftUp.set(u.bug.nx, u.bug.ny, u.bug.nz), v.hover * (1.7 + 0.18 * Math.sin(now * 0.008)));
    v.face.jaws(!u.bug.alive ? 0.3 : i === match.active && match.charging ? match.power : 0.12 + 0.1 * Math.sin(now * 0.002 + i * 2));
  });
  // (an egg sac's brood, as it runs)
  broodLings.lens.copy(stage.camera.position);
  broodLings.steers = !notMine();
  broodRuns = broodLings.update(match, alpha, now, (i) => (match.units[i]?.bug.alive ? bugViews[i].view.root.position : null));
  broodLings.hideHeld = false;
  // (the spider up on its hind legs with the sac, and bowling it)
  broodLings.poseSpider(bugViews[match.active].view, match, now, scaled);
  broodLings.aim(match, match.activeUnit.bug.alive && !inMenu && !menus.over ? bugViews[match.active].view.root.position : null, !notMine(), scaled, now, stage.camera.position);
  {
    // (an egg sac being made: at its end a flash, as a bite's)
    if (broodLings.flash) {
      broodLings.flash = false;
      swingView.bit(lastFrame, 0.5, at.copy(broodLings.knitAt), 0, 0, 0.1);
      shake = Math.max(shake, 0.12);
    }
  }
  // (the brood done: its view holds on what came of it a moment)
  if (broodUntil === Number.MAX_SAFE_INTEGER && !match.hatch) broodUntil = Number.MAX_SAFE_INTEGER - 1;
  // (the moment after the brood over, the shooter gets away or the turn goes on: the usual view)
  if (broodUntil === Number.MAX_SAFE_INTEGER - 1 && (match.phase !== 'flight' || match.lingerTicks === 0)) broodUntil = -1;
  // (it bit nobody: half a second after the last of it is gone)
  if (broodUntil === Number.MAX_SAFE_INTEGER - 1 && broodHurt.size === 0) broodUntil = match.tick + (TICK_RATE >> 1);
  // (a Silk Swing: its sight while it is aimed, its thread; on it, the spider hangs from it, back to where it holds)
  {
    const u = match.activeUnit;
    const aimsSwing = !notMine() && match.phase === 'aim' && match.stance && match.currentWeapon.kind === 'swing' && u.bug.alive && !inMenu && !menus.over;
    const hang = swingView.update(match, bugViews[match.active].view.root.position, aimsSwing, now, stage.camera.position);
    const view = bugViews[match.active].view;
    hangBlend = hang && u.bug.alive ? Math.min(1, hangBlend + scaled / 0.15) : Math.max(0, hangBlend - scaled / 0.25);
    view.splay = hangBlend;
    // (in the swing's view, a faint glow on it: its red holds in a dark map)
    if (swingWay !== null && match.tick < swingUntil && u.bug.alive) view.flash = Math.max(view.flash, 0.05);
    if (hang && u.bug.alive && swingWay) {
      // (it hangs from its spinnerets: its body along the thread, its head away from where it holds, its belly the way it swings)
      hangF.copy(hang).negate();
      hangU.set(-swingWay[0], 0, -swingWay[1]).addScaledVector(hangF, hangF.x * swingWay[0] + hangF.z * swingWay[1]);
      if (hangU.lengthSq() < 1e-4) hangU.set(0, 1, 0).addScaledVector(hangF, -hangF.y);
      hangU.normalize();
      hangS.crossVectors(hangU, hangF);
      hangPose.setFromRotationMatrix(hangM.makeBasis(hangS, hangU, hangF));
      view.root.quaternion.slerp(hangPose, hangBlend);
    }
    if (match.swing) swingRope = match.swing.rope;
    // (thrown off its bite: it tumbles till it lands)
    if (!hang && swingBitAt >= 0 && u.bug.alive && !u.bug.grounded && now - swingBitAt < 1500) {
      view.tumble = 1;
      swingTumbles = true;
    } else if (swingTumbles) {
      view.tumble = 0;
      swingTumbles = false;
    }
    // (the swing's view stays till the spider is down, and a moment after; at most 4 s after its swing)
    if (match.swing) swingOff = -1;
    else if (swingUntil === Number.MAX_SAFE_INTEGER) {
      if (swingOff < 0) swingOff = match.tick;
      if (u.bug.grounded || !u.bug.alive || match.tick - swingOff > 4 * TICK_RATE) swingUntil = match.tick + Math.round(0.9 * TICK_RATE);
    }
  }
  // (stung: it cries out)
  for (const v of bugViews) v.face.cry?.(sceneNow === flock && flock.cries(v.view));
  // (the small ants go on bugs posed for this frame)
  antColumn.late();
  brood.late();
  flock.late();
  projectiles.sync(match.projectiles, alpha, ground);
  // (a Titan Lift: its own scene, the ant and the block it tears out and throws)
  lift.update({ match, view: bugViews[match.active].view, ground, camera: stage.camera, dt: scaled, seconds: now / 1000, path: liftPath, landNormal: liftNormal, realDt: dt });

  // (the bars of a film, and no names: while it stands and aims, and once the hit is seen, the names are back)
  // (a Titan Lift's throw is a cut: the bars and the HUD at once)
  document.body.classList.toggle('snap', sceneNow === lift && lift.releasing);
  document.body.classList.toggle('special', ((sceneNow !== null && (!match.stance || sceneNow === flock)) || broodLings.spinning > 0) && !debugCamera);
  // (the names and the damage numbers: a scene may hide them; once no scene has the view they are back. The scene is
  // asked again here: one that ended earlier in this frame, as the lift's does, must not keep them hidden)
  const sceneHud = inScene();
  if (sceneHud) {
    stage.hud.visible = (match.stance && sceneHud !== brood) || (sceneHud.hitFor > 0.5 && sceneHud.names) || (sceneHud === antColumn && antColumn.swarming && antColumn.names) || (sceneHud === flock && flock.flies);
    hudByScene = true;
  } else if (hudByScene) {
    stage.hud.visible = true;
    hudByScene = false;
  }
  if (!sceneNow || sceneNow.hitFor > (sceneNow === flock ? 1.35 : 0.8)) {
    // (the damage of a special attack shows when its flash is over)
    // (one after the other, a little apart)
    heldDamage.forEach((e, k) => (k === 0 ? showDamage(e.unit, e.amount, true) : setTimeout(() => showDamage(e.unit, e.amount, true), k * 120)));
    heldDamage.length = 0;
  }
  placeSight();
  // (a burst leaves a trail)
  for (const u of match.units) if (u.bug.floating > 0 && u.bug.alive) buildViews.trail(bugViews[u.id].view.root.position);
  itemViews.reveal = !notMine() && match.phase === 'aim' && match.passive(match.activeUnit.team, 'scent') > 0;
  itemViews.update(match, scaled, now / 1000);
  buildViews.lens = stage.camera.position;
  buildViews.update(match, bugViews.map((v) => v.view), !notMine() && !debugCamera && !inMenu && !menus.over ? placing : null, scaled, now / 1000);
  webViews.update(match, ground, (i, out) => out.copy(bugViews[i].view.root.position), now);
  const active = bugViews[match.active];
  // (the guide shows while the player aims: the aim button held, the aim keys, or a charge; and a moment after)
  if (aimHeld || match.charging || controls.aimsNow) aimShow = AIM_LINGER;
  else aimShow = Math.max(0, aimShow - dt);
  aimFlash = Math.max(0, aimFlash - dt);
  {
    const fire = keyName(controls.keysOf('fire')[0]);
    hud.aimHint = notMine()
      ? ''
      : match.charging
        ? `<kbd>${fire}</kbd>let go: fire<kbd>RMB</kbd>cancel`
        : aimShots < 2 || aimFlash > 0
          ? `<span class="${aimFlash > 0 ? 'flash' : aimShots === 0 ? 'first' : ''}"><kbd>LMB</kbd>hold: aim<kbd>${fire}</kbd>hold: charge</span>`
          : '';
  }
  aim.update(match, active.view.root.position, active.height, now, stage.camera.position.distanceTo(active.view.root.position), aimShow > 0, stage.camera);
  // (the other player's aim, online, is theirs: this side sees the bug turn, and the shot)
  if (watching()) aim.hide();
  // (a gale being aimed: the cone it would sweep, from the bug as it is drawn)
  const aimsGale = !notMine() && match.phase === 'aim' && match.stance && match.currentWeapon.kind === 'gale' && match.activeUnit.bug.alive;
  const groundBelow = match.activeUnit.bug.species.radius;
  if (aimsGale) {
    const g = galeDirection(match.activeUnit.bug, match.activeUnit.aimH, match.activeUnit.aimV, galeDir);
    gales.preview(at.copy(active.view.root.position), at2.set(g[0], g[1], g[2]), match.currentWeapon.reach, match.currentWeapon.cone ?? 1, now, groundBelow);
  } else gales.preview(null);
  // (winding up, and held in its stance: dust drawn in to the bug)
  const windsUp = (match.phase === 'special' || (match.phase === 'aim' && match.stance)) && match.currentWeapon.kind === 'gale' && match.activeUnit.bug.alive && !inMenu && !menus.over;
  gales.inhale(windsUp ? active.view.root.position : null, groundBelow);
  // (a bug a gale threw tumbles while it flies, and rights itself when it lands)
  for (const [i, t0] of flung) {
    const b = match.units[i].bug;
    const flying = b.alive && !b.grounded && match.tick - t0 < 4 * TICK_RATE;
    const v = bugViews[i].view;
    v.tumble = flying ? Math.min(1, (match.tick - t0) / 6) : 0;
    if (flying) buildViews.trail(v.root.position);
    if (!flying && match.tick - t0 > 6) {
      // (the glove's bug: flat as it lands, and then, only then, dizzy)
      if (gloved.delete(i) && b.alive) {
        v.squash = 1;
        const hurt = gloveHurt.get(i);
        gloveHurt.delete(i);
        const said = hurt ? showDamage(i, hurt, false, true, true) : null;
        if (said) gagWord(said);
        // (stacked on it: the "-7", and "dizzy!" just over it)
        if (match.dizzy.has(i))
          soon(220, () => {
            const q = match.units[i].bug;
            at2.set(1.2, 0, 0).applyQuaternion(stage.camera.quaternion);
            gagWord(texts.spawn('dizzy!', 0xffe14a, at.set(q.x, q.y + bugViews[i].height + 1.6, q.z).add(at2), 1.2, 1.5, false, true));
          });
      }
      // (where it comes down: a ring of dust, and the view jolts)
      if (b.alive && b.grounded) {
        gales.land(at.set(b.x, b.y - b.species.radius + 0.05, b.z));
        shake = Math.max(shake, 0.15);
      }
      flung.delete(i);
    }
  }
  // (the front has passed: the view goes with the bug it threw hardest, if it is still in the world)
  if (galeVictim >= 0 && match.tick >= galeLook + 6) {
    const b = match.units[galeVictim].bug;
    if (hit.on && hit.unit < 0 && b.alive && b.y > KILL_Y) {
      hit.unit = galeVictim;
      hit.until = match.tick + Math.round(1.4 * TICK_RATE);
      galeAfter = hit.until;
    }
    galeVictim = -2;
  }
  brood.hideMark = honey.hideMark = watching();
  if (inMenu || menus.over) {
    aim.hide();
    for (const v of bugViews) v.view.root.visible = false;
  }

  // each turn starts behind the active bug, looking where it walks; while it aims, the view turns with it
  if (!debugCamera && !intro && !inMenu && match.activeUnit.bug.alive) {
    const b = match.activeUnit.bug;
    const yaw = Math.atan2(b.fx, b.fz);
    if (chasePending && match.phase === 'aim' && !inScene()) {
      chasePending = false;
      follow.chase(terrain, active.view.root.position, b.fx, b.fz, 0.9);
    } else if (chaseUnit === match.active && match.phase === 'aim' && !follow.gliding && (!faced || aimHeld) && !viewTurns && !inScene()) {
      // (when the view turned the bug, the view is already where it should be)
      let d = yaw - chaseYaw;
      if (d > Math.PI) d -= Math.PI * 2;
      else if (d < -Math.PI) d += Math.PI * 2;
      if (d !== 0) follow.turnWith(d);
    }
    chaseUnit = match.active;
    chaseYaw = yaw;
  }

  // follow the shot while it flies, then a bug that dies, otherwise the bug whose turn it is
  if (!debugCamera && !intro && !inMenu && !inScene()) {
    let tracking = true;
    if (match.projectiles.length > 0 && projectiles.first(target)) {
      // the shot
    } else if (broodRuns) {
      // (an egg sac's brood: where it runs)
      target.copy(broodLings.middle);
    } else if (looksAtHit()) target.copy(hit.at);
    else if (deathFocus >= 0 && match.phase === 'settle') target.copy(bugViews[deathFocus].view.root.position);
    else if (match.activeUnit.bug.alive) {
      target.copy(active.view.root.position);
      // (under a balloon: the view on the bug and its balloon both)
      if (match.activeUnit.bug.buoyant) target.y += 1.8;
    } else tracking = false;
    // (a burrow being aimed: the view between the ant and where it comes up, from above)
    const under = match.underground;
    if (burrowAfter > 0) burrowAfter = Math.max(0, burrowAfter - dt);
    const holding = under !== null || (burrowAfter > 0 && burrowPath.length === 12);
    const sweeping = tracking && hit.on && hit.unit < 0 && match.tick < hit.until && match.tick < galeLook + 6;
    // (a Silk Swing: from aside, so its arc runs across the view, a little above it)
    const swinging = tracking && swingWay !== null && match.tick < swingUntil && match.activeUnit.bug.alive;
    const burrowing = tracking && ((match.phase === 'aim' && match.currentWeapon.kind === 'burrow') || holding) && match.activeUnit.bug.alive;
    if (burrowing) {
      const p = under ? under.path : holding ? burrowPath : match.burrowPath(match.activeUnit, match.charging ? match.power : 0, burrowWay);
      // (between where it went in and where it comes out)
      // (a little towards the way out and up the screen: the cards cover its foot)
      // (no way where the ground is too thin, or hard: the view stays on the ant)
      if (p.length >= 12) {
        if (holding) target.set(p[0] * 0.42 + p[9] * 0.58, p[1] * 0.42 + p[10] * 0.58 - 1.2, p[2] * 0.42 + p[11] * 0.58);
        else target.lerp(at.set(p[9], p[10], p[11]), 0.45);
      }
    }
    // (an egg sac's brood: from above, over the clutter, the burst and those it runs to in the picture)
    const brooding = tracking && broodUntil > match.tick && match.projectiles.length === 0;
    // (just after a blast: the view holds still, as it was, and rises out of the map if the blast left it inside)
    const held = lastFrame - blastAt < 500;
    // (an egg sac being made: close, before it and aside, looking up at where it weaves)
    const knitting = broodLings.spinning > 0 && match.activeUnit.bug.alive;
    if (knitting) {
      const b = match.activeUnit.bug;
      const fl = Math.hypot(b.fx, b.fz) || 1;
      const a = Math.atan2(b.fx / fl, b.fz / fl) + 1.2 + 0.25 * broodLings.spinning;
      const sp = bugViews[match.active].view.root.position;
      knitEye.set(sp.x + Math.sin(a) * 7.2, sp.y + 2.2, sp.z + Math.cos(a) * 7.2);
      // (not in the map: higher, or nearer)
      for (let k = 0; k < 10 && terrain.sample(knitEye.x, knitEye.y, knitEye.z) < 1.5; k++) knitEye.y += 0.8;
      const kk = 1 - Math.exp(-dt * 5);
      stage.camera.position.lerp(knitEye, kk);
      // (between the spider and the sac it spins, so both are in the picture)
      stage.controls.target.lerp(knitLook.copy(broodLings.knitAt).lerp(sp, 0.45), kk);
      knitWas = true;
    } else if (knitWas) {
      // (made: back behind it, to aim)
      knitWas = false;
      const b = match.activeUnit.bug;
      // (it looks at the spider at once, then goes behind it)
      stage.controls.target.copy(bugViews[match.active].view.root.position);
      follow.chase(terrain, bugViews[match.active].view.root.position, b.fx, b.fz, 0.7);
    }
    // (a gag's view over while the turn's glide was on: the glide starts again from where the view is now, not from the
    // last bug, which it would go back to first)
    const gagNow = gagViewed();
    if (gagWas && !gagNow && tracking && follow.gliding && match.activeUnit.bug.alive) {
      const b = match.activeUnit.bug;
      follow.chase(terrain, target, b.fx, b.fz, 0.7);
    }
    gagWas = gagNow;
    if (tracking && !swinging && !brooding && !held && !knitting && !rollViewed() && !gagNow) follow.update(target, dt);
    else if (tracking && held && !swinging && !brooding) {
      const c = stage.camera.position;
      // (and lifts as it holds, as high as what lies between it and the bug the view goes to next (4 to 8), so the way on starts from above it)
      if (blastNeed < 0) {
        const b = match.activeUnit.bug;
        blastNeed = 4;
        for (let k = 1; k <= 8; k++) {
          const f = k / 9;
          const px = c.x + (b.x - c.x) * f;
          const pz = c.z + (b.z - c.z) * f;
          let py = c.y + (b.y - c.y) * f;
          let up = 0;
          while (up < 8 && terrain.sample(px, py, pz) < 2) {
            py += 1;
            up++;
          }
          blastNeed = Math.max(blastNeed, up);
        }
      }
      const lift = Math.min(dt * 12, Math.max(0, blastNeed - blastLift));
      // (only into clear air: not up into what hangs over it)
      if (terrain.sample(c.x, c.y + lift + 1, c.z) > 1.2) {
        c.y += lift;
        blastLift += lift;
      } else blastLift = blastNeed;
      for (let k = 0; k < 24 && terrain.sample(c.x, c.y, c.z) < 0.3; k++) c.y += 1;
    }
    // (under the ground: from high above, so little stands between the view and the bug)
    // (aiming it: the view does not turn after the ant, which turns with the view; digging: it turns to the way it digs)
    if (burrowing) follow.overlook(holding ? 1.25 : 0.85, holding ? 29 : 21, dt, holding ? match.activeUnit.bug.hx : 0, holding ? match.activeUnit.bug.hz : 0);
    // (a bug walking through a tunnel: seen from above, not followed from behind)
    // (turned to the tunnel's way, not the bug's: the bug faces where the view looks, and the two would chase each other)
    else if (tracking && match.inTunnel) follow.overlook(1.25, 21, dt, match.inTunnel.ax * match.inTunnel.dir, match.inTunnel.az * match.inTunnel.dir);
    // (a gale going out: from above and aside, so it runs across the view and all it throws is seen)
    else if (sweeping) follow.overlook(0.5, 32, dt, galeWay[0], galeWay[1], 1.35);
    else if (swinging && swingWay) swingView3(dt);
    // (out of the ground again, out of the tunnel, or the gale gone: back behind the bug, looking where it walks)
    // (and while the view goes with the bug the gale threw, it stays where it was, not behind the shooter)
    if (brooding && !burrowing && !swinging) broodView3(dt);
    const above = burrowing || (tracking && match.inTunnel !== null) || sweeping || swinging || brooding || (hit.on && match.tick < galeAfter);
    if (overlooked && !above && tracking && match.activeUnit.bug.alive && !follow.gliding) {
      const b = match.activeUnit.bug;
      follow.chase(terrain, bugViews[match.active].view.root.position, b.fx, b.fz, 1.1);
    }
    overlooked = above;
  }

  // wind arrow in screen space: project the wind onto the camera's ground-plane axes
  stage.camera.getWorldDirection(camDir);
  const fl = Math.hypot(camDir.x, camDir.z) || 1;
  const fx = camDir.x / fl;
  const fz = camDir.z / fl;
  const right = match.windX * -fz + match.windZ * fx;
  const away = match.windX * fx + match.windZ * fz;
  hud.renderMatch(match, Math.atan2(-away, right), notMine(), watching() ? online?.names[match.activeUnit.team] || match.teams[match.activeUnit.team].name : '');
  if (online) mapViewer = online.seat;
  else if (!notMine() || mapViewer < 0 || mapViewer >= match.teams.length) mapViewer = match.activeUnit.team;
  minimap.viewer = mapViewer;
  minimap.sight = mapSight;
  minimap.update(terrain, match, Math.atan2(fx, fz), stage.camera.position, dt, !inMenu && !menus.over && !inScene() && !debugCamera);

  if (debugCamera) {
    if (path) path.at(pathFrozenAt ?? (now - pathStart) / 1000, stage.camera, pathTarget);
    if (fly) fly.update(dt);
  } else if (inMenu) menuView(menus.time);
  else if (!intro && !inScene()) {
    if (menus.over) follow.turnWith(dt * 0.12);
    if (wasSpecial) {
      // out of a special attack's scene: the game's lens, and a glide back to the active bug
      stage.camera.fov = bow.camera.fov;
      stage.camera.up.set(0, 1, 0);
      stage.camera.updateProjectionMatrix();
      const b = match.activeUnit.bug;
      stage.controls.target.copy(active.view.root.position);
      follow.chase(terrain, active.view.root.position, b.fx, b.fz, 1.1);
    }
    stage.controls.update();
    if (!(swingWay !== null && match.tick < swingUntil) && !(broodUntil > match.tick && match.projectiles.length === 0) && !rollViewed() && !gagViewed()) follow.avoid(terrain, dt);
    // (a gag's payoff: the view on the bug it got, in open air, a moment)
    if (gagViewed()) {
      const p = bugViews[gagUnit].view.root.position;
      const c = stage.camera.position;
      const l = Math.hypot(c.x - p.x, c.z - p.z) || 1;
      const ux = (c.x - p.x) / l;
      const uz = (c.z - p.z) / l;
      // (from its side, for a sneeze: from the way it faces, a quarter round)
      const b0 = match.units[gagUnit].bug;
      if (!gagSteady || !gagYawSet) {
        gagYawSet = true;
        gagYaw = gagSide !== 0 ? Math.atan2(-b0.fx, -b0.fz) + gagSide : Math.atan2(ux, uz);
      }
      const ya = gagYaw;
      // (a sneeze nearer and lower, so the body's rear and snap read; the others from a little above)
      const back = gagSide !== 0 || gagSteady ? 7 : GAG_BACK;
      search: for (const up of gagSide !== 0 ? GAG_LOW : gagSteady ? GAG_STEADY : GAG_UP)
        for (const turn of [0, 0.7, -0.7, 1.4, -1.4]) {
          gagEye.set(p.x + Math.sin(ya + turn) * back, p.y + up, p.z + Math.cos(ya + turn) * back);
          const d = at2.copy(gagEye).sub(p);
          const dl = d.length();
          if (terrain.raycast(p.x, p.y + 0.5, p.z, d.x / dl, d.y / dl, d.z / dl, dl) < 0 && terrain.sample(gagEye.x, gagEye.y, gagEye.z) > 3) break search;
        }
      const k = gagCut ? 1 : 1 - Math.exp(-dt * 5);
      c.lerp(gagEye, k);
      if (gagCut) stage.controls.target.copy(p).setY(p.y + 0.6 + gagRise);
      gagCut = false;
      for (let n = 0; n < 10 && terrain.sample(c.x, c.y, c.z) < 1.5; n++) c.y += 1;
      const rise = gagRise * Math.max(0, 1 - (lastFrame - gagFrom) / 700);
      stage.controls.target.lerp(at2.copy(p).setY(p.y + 0.6 + rise), 1 - Math.exp(-dt * 7));
      stage.camera.lookAt(stage.controls.target);
    }
    // (never out past the map's sides: outside a device there is nothing to see, only black)
    {
      const c = stage.camera.position;
      const m = 1.5;
      const x = Math.max(m, Math.min(match.field.W - m, c.x));
      const z = Math.max(m, Math.min(match.field.D - m, c.z));
      const t = stage.controls.target;
      const out = x !== c.x || z !== c.z;
      c.x = x;
      c.z = z;
      // (pushed in, or a floating bug's view carried into a side wall: in towards what it looks at, till it is in the air)
      const walled = !match.underground && !match.inTunnel && terrain.sample(c.x, c.y, c.z) < 0.5;
      // (up first, as high as it takes; only then in towards what it looks at, and never nearer than 7)
      if (walled) {
        const y0 = c.y;
        for (let n = 0; n < 16 && terrain.sample(c.x, c.y, c.z) < 1.5; n++) c.y += 1;
        if (terrain.sample(c.x, c.y, c.z) < 1.5) {
          c.y = y0;
          for (let n = 0; n < 40 && terrain.sample(c.x, c.y, c.z) < 1.5 && c.distanceTo(t) > 7; n++) c.lerp(t, 0.05);
        }
      }
      if (out || walled) stage.camera.lookAt(t);
    }
    // (an egg sac bowled: once it is away, the view goes behind it, low, the way it rolls; dropping off an edge, it
    // stays where it is and looks down after it)
    const bowled = match.projectiles.length > 0 && match.projectiles[0].weapon.kind === 'sac' && match.projectiles[0].age > ROLL_VIEW && !debugCamera && !inMenu ? match.projectiles[0] : null;
    if (bowled && projectiles.first(sacAt)) {
      // (at the release: from where the view is, then it swings round behind the way it rolls)
      if (bowled.age <= ROLL_VIEW + 1) {
        const c = stage.camera.position;
        const l = Math.hypot(sacAt.x - c.x, sacAt.z - c.z) || 1;
        rollWay.set((sacAt.x - c.x) / l, 0, (sacAt.z - c.z) / l);
      }
      if (bowled.vx * bowled.vx + bowled.vz * bowled.vz > 0.5) {
        const l = Math.hypot(bowled.vx, bowled.vz);
        // (a little behind the way it turns: the view swings after it, not with it)
        rollWay.lerp(at3.set(bowled.vx / l, 0, bowled.vz / l), 1 - Math.exp(-dt * 3.2)).normalize();
      }
      // (behind it; where that is in the map or behind something, a little to a side, then higher)
      const eye = rollEye;
      const ya = Math.atan2(rollWay.x, rollWay.z);
      // (nearer once it is small; never so low that what stands about is between)
      const back = bowled.rolled > (bowled.weapon.thread ?? 44) * 0.6 ? 7 : 8;
      const fx = sacAt.x + rollWay.x * 3;
      const fz = sacAt.z + rollWay.z * 3;
      search: for (const up of [5.5, 7.5, 10, 13])
        for (const turn of [0, 0.6, -0.6, 1.1, -1.1]) {
          // (higher, nearer: the ball as big in the picture)
          const near = up >= 13 ? 4 : up >= 10 ? 4.5 : up >= 7.5 ? 5.5 : back - 1.5;
          eye.set(sacAt.x - Math.sin(ya + turn) * near, sacAt.y + up, sacAt.z - Math.cos(ya + turn) * near);
          const d = at2.copy(eye).sub(sacAt);
          const l = d.length();
          // (it sees the ball, and the ground a little before it: what it rolls into is in the picture too)
          const g = at3.set(fx - eye.x, sacAt.y - eye.y, fz - eye.z);
          const gl = g.length();
          if (terrain.raycast(sacAt.x, sacAt.y, sacAt.z, d.x / l, d.y / l, d.z / l, l) < 0 && terrain.sample(eye.x, eye.y, eye.z) > 3.5 && terrain.raycast(eye.x, eye.y, eye.z, g.x / gl, g.y / gl, g.z / gl, gl - 0.5) < 0 && !rollCramped(eye, d.x / -l, d.y / -l, d.z / -l)) break search;
        }
      // (dropping off an edge: it goes down after it, slower, from higher, so it looks over the edge, not through it)
      const falls = bowled.vy < -5;
      if (falls) eye.y += 3;
      stage.camera.position.lerp(eye, 1 - Math.exp(-dt * 4));
      // (on its way there, never in the map: over what it meets)
      const cp = stage.camera.position;
      for (let k = 0; k < 12 && terrain.sample(cp.x, cp.y, cp.z) < 1.5; k++) cp.y += 1;
      stage.controls.target.lerp(sacAt, 1 - Math.exp(-dt * (falls ? 8 : 6)));
      stage.camera.lookAt(stage.controls.target);
    } else if (match.projectiles.length > 0 && match.projectiles[0].weapon.kind === 'sac' && match.projectiles[0].age > 12) {
      const c = stage.camera.position;
      const t = stage.controls.target;
      const d = at2.copy(c).sub(t);
      const l = d.length();
      if (l > 1) {
        d.divideScalar(l);
        // (raised till it sees the sac over what is in the way; only if that is not enough, nearer)
        let clear = terrain.raycast(t.x, t.y, t.z, d.x, d.y, d.z, l) < 0;
        for (let up = 2; up <= 16 && !clear; up += 2) {
          const e = at.copy(c).setY(c.y + up);
          const q = at3.copy(e).sub(t);
          const ql = q.length();
          if (terrain.raycast(t.x, t.y, t.z, q.x / ql, q.y / ql, q.z / ql, ql) < 0 && terrain.sample(e.x, e.y, e.z) > 2) {
            c.lerp(e, 0.35);
            clear = true;
          }
        }
        const hit = clear ? -1 : terrain.raycast(t.x, t.y, t.z, d.x, d.y, d.z, l);
        if (hit >= 0) c.copy(t).addScaledVector(d, Math.max(6, hit - 2.5));
      }
    }
  }
  {
    // (the way to where the aim goes is kept free too, and all of it is wider looking up)
    const u = match.activeUnit;
    match.aimDirection(u, aimAt);
    const t = stage.controls.target;
    lookAhead.set(t.x + aimAt[0] * AHEAD, t.y + aimAt[1] * AHEAD, t.z + aimAt[2] * AHEAD);
    // (a Burrow is not aimed up: no way is kept free ahead of it)
    if (u.bug.alive && match.currentWeapon.kind === 'burrow') lookAhead.copy(t);
    const c = stage.camera.position;
    const d = c.distanceTo(t) || 1;
    const up = Math.max(0, (t.y - c.y) / d + Math.max(0, aimAt[1]) * 0.5);
    const playing = follow.stays && !debugCamera && !inMenu && !intro && !inScene() && !menus.over;
    const aheadHidden = playing && match.phase === 'aim' && terrain.raycast(c.x, c.y, c.z, lookAhead.x - c.x, lookAhead.y - c.y, lookAhead.z - c.z, c.distanceTo(lookAhead) - 1) >= 0 && terrain.sample(c.x, c.y, c.z) < 3;
    // (a bug under the ground is always seen through it: what is drawn over a broken roof hides it too)
    const underGround = match.underground !== null || match.inTunnel !== null;
    // (and round the bug itself there, not round where the view looks)
    // (a Silk Swing's view, with the spider behind something: seen through it, round the spider)
    const sp = active.view.root.position;
    const swingHides = swingWay !== null && match.tick < swingUntil && !debugCamera && !inMenu && match.activeUnit.bug.alive && swingBlocked(c, sp);
    // (an egg sac in flight behind the map: seen through it, round the sac)
    const sac = match.projectiles.length > 0 && match.projectiles[0].weapon.kind === 'sac' && !debugCamera && !inMenu ? projectiles.first(sacAt) : false;
    const sacHides = sac && swingBlocked(c, sacAt);
    // (the map right against the lens seen through in play; not in the menus or a debug view)
    seeThrough.nearOn.value = inMenu || debugCamera || intro ? 0 : 1;
    // (at once as a glide starts, out of a special's view too; back slowly)
    if (follow.gliding) seeThrough.nearFrom.value = 8;
    else seeThrough.nearFrom.value += (4.5 - seeThrough.nearFrom.value) * (1 - Math.exp(-dt * 3));
    seeThrough.update(underGround || swingHides ? sp : sacHides ? sacAt : t, lookAhead, up, (playing && (follow.hides(terrain) || aheadHidden || underGround)) || swingHides || sacHides, dt, underGround);
  }
  wasSpecial = inScene() !== null;
  bowState.active = bow.camera.active;
  bowState.hitFor = bow.hitFor;
  columnState.active = antColumn.camera.active;
  columnState.hitFor = antColumn.hitFor;
  bowState.time = bow.sceneTime;
  columnState.time = antColumn.sceneTime;
  broodState.active = brood.camera.active;
  broodState.hitFor = brood.hitFor;
  broodState.time = brood.sceneTime;
  flockState.active = flock.camera.active;
  flockState.hitFor = flock.hitFor;
  flockState.time = flock.sceneTime;
  gameSounds.frame(match, dt, Math.min(bow.timeScale, antColumn.timeScale, brood.timeScale, flock.timeScale, honey.timeScale), bowState, columnState, broodState, flockState);
  hear();
  updateMenus(dt);
  flashes.update(now);
  lines.update(now);
  gales.update(now);
  scents.update(now, (i) => (match.units[i]?.bug.alive ? bugViews[i].view.root.position : null), stage.camera.position);
  // (venom: a drop over each bug it is in, while it is)
  // (venom shows as a blot on its back, see BroodLings; the old marks over it go)
  for (const i of venomed.units()) if (!match.venoms.some((v) => v.unit === i)) venomed.remove(i);
  venomed.update(now, (i) => (match.units[i]?.bug.alive ? bugViews[i].view.root.position : null), stage.camera.position);
  gotcha.update(now);
  // (a bug about to sneeze: "ah..." and "ah-", growing, as its sneeze comes)
  for (const [unit, ticks] of match.sneezy) {
    if (ticks.length === 0 || unit !== match.active) continue;
    const left = ticks[0] - match.tick;
    const said = sneezeSaid.get(unit) ?? -1;
    const step = left <= 14 ? 2 : left <= 34 ? 1 : 0;
    if (step > 0 && said !== ticks[0] * 10 + step) {
      sneezeSaid.set(unit, ticks[0] * 10 + step);
      const b = match.units[unit].bug;
      // (the view to its side as it comes, for the wind-up and the sneeze)
      if (step === 1) gagLook(unit, 1700, false, 1.5);
      texts.drop(sneezeWord.get(unit));
      sneezeWord.set(unit, texts.spawn(step === 1 ? 'ah...' : 'ah- ah-', 0xffd23a, at.set(b.x, b.y + bugViews[unit].height + 1.8, b.z), 0.9, step === 1 ? 1.3 : 1.7, false));
    }
  }
  // (a dizzy bug sways; its player, turning it, is told it goes the wrong way)
  for (let i = 0; i < bugViews.length; i++) {
    const v = bugViews[i].view;
    const q = match.units[i]?.bug;
    // (under a balloon its legs paddle; landed after it popped, squashed; a sneeze coming draws it back, and it snaps forward)
    v.paddle += ((q?.buoyant ? 1 : 0) - v.paddle) * (1 - Math.exp(-scaled * 5));
    const pop = poppedAt.get(i);
    // (its "...oh." stays where it hung: gone as it falls)
    // (its "...oh." goes down with it, under it, till it lands)
    if (q && ohWord.has(i)) texts.move(ohWord.get(i), at.set(v.root.position.x, v.root.position.y - 1.4, v.root.position.z));
    // (hanging after its pop: it looks down)
    v.peer += ((pop !== undefined && pop > 0 && q?.hang ? 1 : 0) - v.peer) * (1 - Math.exp(-scaled * 14));
    if (pop !== undefined && pop > 0 && q?.grounded && lastFrame - pop > 150) {
      // (kept till the next frame, so the fall's damage is shown over it)
      poppedAt.set(i, -1e9);
      v.squash = 1;
      // (flat, in a puff of dust: splat)
      // (its "...oh." is left up where it hung: gone as it lands)
      texts.drop(ohWord.get(i));
      ohWord.delete(i);
      if (q.alive) {
        gales.land(at.set(q.x, q.y - q.species.radius + 0.05, q.z));
        at2.set(1.2, 0, 0).applyQuaternion(stage.camera.quaternion);
        gagWord(texts.spawn('splat!', 0xf2f2ee, at.set(q.x, q.y + 0.3, q.z).add(at2), 0.8, 1.5, false));
        shake = Math.max(shake, 0.12);
      }
    } else if (pop !== undefined && lastFrame - pop > 5000) poppedAt.delete(i);
    v.squash = Math.max(0, v.squash - scaled / 0.55);
    if (v.squash > 0.01) v.splay = Math.max(v.splay, Math.min(1, v.squash * 3));
    else if (i !== match.active && v.splay > 0 && v.squash === 0) v.splay = 0;
    v.nod = Math.max(0, v.nod - scaled / 0.35);
    // (a sneeze's snap is held a moment before it eases back: over 1 it stays at 1)
    const sn = match.sneezy.get(i);
    if (sn && sn.length > 0 && i === match.active && broodLings.spinning === 0) {
      const left = sn[0] - match.tick;
      // (up on its back legs fast, and held there, front legs off the ground, till it comes)
      v.rear = left <= 34 && left >= 0 ? 1.2 * Math.min(1, (34 - left) / 14) : v.rear * Math.exp(-scaled * 6);
    }
    const want = match.dizzy.has(i) ? (match.dizzyLeft(i) > 0 ? 1 : 0.5) : 0;
    v.wobble += (want - v.wobble) * (1 - Math.exp(-scaled * 4));
  }
  if (swapSay >= 0 && (swapSay !== match.active || match.phase !== 'aim' || lastFrame - swapFrom > 4000)) swapSay = -1;
  else if (swapSay >= 0 && lastFrame - swapFrom > 500 && swapInView(swapSay)) {
    const q = match.units[swapSay].bug;
    gagWord(texts.spawn('← keys swapped! →', 0xffe14a, at.set(q.x, q.y + bugViews[swapSay].height + 0.9, q.z), 1.3, 2.2, false, true));
    swapSay = -1;
    wrongWayAt = lastFrame;
  }
  if (match.dizzyLeft(match.active) > 0 && controls.turnHeld !== 0 && !notMine() && lastFrame - wrongWayAt > 1400) {
    wrongWayAt = lastFrame;
    const q = match.activeUnit.bug;
    gagWord(texts.spawn('wrong way!', 0xffe14a, at.set(q.x, q.y + bugViews[match.active].height + 1.0, q.z), 1, 1.8, false, true));
    // (the first time: the key pressed, under it, and the way it went)
    if (!wrongShown.has(match.active)) {
      wrongShown.add(match.active);
      const right = controls.turnHeld > 0;
      gagWord(texts.spawn(right ? 'pressed →   went ←' : 'pressed ←   went →', 0xf2f2ee, at.set(q.x, q.y - 1.7, q.z), 1.3, 1.4, false));
    }
    // (it stumbles as it goes the wrong way)
    bugViews[match.active].view.nod = 0.7;
  }
  pollen.update(match, now, (i) => (match.units[i]?.bug.alive && bugViews[i].view.root.visible ? bugViews[i].view.root.position : null), (i) => bugViews[i].height);
  // (guarded by a shield: a blue gem over it while it is)
  const wards = [...match.wards.values()];
  for (const i of wards) if (!warded.has(i)) warded.add(i, bugViews[i].view.root.position, bugViews[i].view.root.position, now);
  for (const i of warded.units()) if (!wards.includes(i)) warded.remove(i);
  warded.update(now, (i) => (match.units[i]?.bug.alive ? bugViews[i].view.root.position : null), stage.camera.position);
  // (an alarm on it: an orange gem till its blow)
  for (const i of match.alarmed.keys()) if (!alarmed.has(i)) alarmed.add(i, bugViews[i].view.root.position, bugViews[i].view.root.position, now);
  for (const i of alarmed.units()) if (!match.alarmed.has(i)) alarmed.remove(i);
  alarmed.update(now, (i) => (match.units[i]?.bug.alive ? bugViews[i].view.root.position : null), stage.camera.position);
  pulses.update(now);
  // (playing dead: on its back; gliding: a trail behind it)
  for (const u of match.units) bugViews[u.id].view.onBack = u.bug.alive && match.playingDead(u) ? 1 : 0;
  if (match.gliding) buildViews.trail(bugViews[match.gliding.unit].view.root.position);
  texts.update(now);
  placeLabels();
  // (after the labels: each bug as it is drawn now, its size far from the view and whether it is drawn at all)
  balloons.update(match, now, (i) => (match.units[i]?.bug.alive && bugViews[i].view.root.visible ? bugViews[i].view.root : null));
  dizzyStars.dim = brood.dark;
  dizzyStars.update(match, now, (i) => (match.units[i]?.bug.alive && bugViews[i].view.root.visible && !gloved.has(i) ? bugViews[i].view.root : null), (i) => bugViews[i].height, stage.camera.quaternion);
  burrows.update(match, scaled);
  // (a gale's release: the lens kicks wide and eases back)
  // (the Silk Swing's wider lens where its view stands close, eased in and out)
  if (!(swingWay !== null && match.tick < swingUntil)) swingWideTo = 0;
  // (a bowled sac's view, high over a cramped spot: the lens narrows, so the ball keeps its size in the picture)
  if (rollViewed() && projectiles.first(sacAt)) swingWideTo = -16 * Math.max(0, Math.min(1, (stage.camera.position.distanceTo(sacAt) - 8) / 7));
  if (Math.abs(swingWide - swingWideTo) > 0.01 || swingWide > 0.01) {
    swingWide += (swingWideTo - swingWide) * (1 - Math.exp(-dt * 5));
    if (swingWide < 0.02 && swingWideTo === 0) swingWide = 0;
    if (!inScene() && !debugCamera && punch <= 0) {
      stage.camera.fov = bow.camera.fov + swingWide;
      stage.camera.updateProjectionMatrix();
    }
  }
  if (punch > 0 && !inScene() && !debugCamera) {
    punch = Math.max(0, punch - dt * 2.2);
    stage.camera.fov = bow.camera.fov + 7 * punch * punch;
    stage.camera.updateProjectionMatrix();
  }
  // (the player may have the view keep still)
  if (!player.shake) shake = 0;
  if (shake > 0) {
    const k = shake * shake * 1.6;
    stage.camera.position.x += (Math.random() - 0.5) * k;
    stage.camera.position.y += (Math.random() - 0.5) * k;
    stage.camera.position.z += (Math.random() - 0.5) * k;
    shake = Math.max(0, shake - dt);
  }
  stage.render(renderSeconds(now), renderStep(dt));
  perf?.record(interval);
  if (now - lastFps > 500) {
    hud.setFrames(frameMs, Math.min(frameCount, frameMs.length));
    lastFps = now;
  }
}

newMatch(seed);
// (the map's shaders, side by side on the GPU's own threads, before anything is drawn)
const takeAway = itemViews.samples();
try {
  await warmMap();
} catch (e) {
  console.error(e);
}
takeAway();
if (!menuAtStart) {
  // (the menus-only pipeline too: the pause menu's first map change would make it in a drawn frame)
  try {
    await stage.menu.warm();
  } catch (e) {
    console.error(e);
  }
  document.getElementById('loading')?.remove();
} else {
  // (the fighters' shaders first: nothing stalls when they are picked)
  heroes.warm(SPECIES, scenario.id);
  await stage.menu.warm();
  heroes.rest(scenario.id);
  openSetup(firstScreen());
  openByLink();
  // (the first frames make the map's shaders: a sign stands before the menu until it runs smoothly, then it makes its entrance)
  let last = performance.now();
  let smooth = 0;
  const until = last + 15000;
  const settle = (now: number): void => {
    smooth = now - last < 50 ? smooth + 1 : 0;
    last = now;
    if (smooth < 12 && now < until) requestAnimationFrame(settle);
    else {
      document.getElementById('loading')?.remove();
      openSetup();
      // (and now, in the background: every fighter and every map's stage, whatever the camera saw at the start)
      void heroes.warmAll(SCENARIOS.map((q) => q.id));
      // (a room's link, for whoever is known or has a seat there: into it now; anyone else, once through the gate)

    }
  };
  requestAnimationFrame(settle);
}
// the cinematic camera's own little bar: it hides while the mouse rests (and for good with `?hud=0`, as in the
// scripted reviews and measurements)
if (hooks.flythrough && params.get('hud') !== '0') {
  const body = document.body;
  body.classList.add('cinematic');
  // (just the map and its bugs: no names over them)
  stage.hud.visible = false;
  const pauseButton = document.getElementById('cinePause') as HTMLButtonElement;
  let quiet = 0;
  const wake = (): void => {
    body.classList.remove('quiet');
    clearTimeout(quiet);
    quiet = window.setTimeout(() => body.classList.add('quiet'), 3000);
  };
  const flown = (): number => pathFrozenAt ?? (performance.now() - pathStart) / 1000;
  /** Carry on from `t` seconds into the flight (or stay frozen there). */
  const jump = (t: number): void => {
    const at = ((t % views.duration) + views.duration) % views.duration;
    if (pathFrozenAt !== null) pathFrozenAt = at;
    else pathStart = performance.now() - at * 1000;
  };
  const togglePause = (): void => {
    const at = flown();
    if (pathFrozenAt === null) pathFrozenAt = at;
    else {
      pathFrozenAt = null;
      pathStart = performance.now() - at * 1000;
    }
    pauseButton.textContent = pathFrozenAt === null ? 'pause' : 'resume';
  };
  pauseButton.addEventListener('click', () => {
    togglePause();
    pauseButton.blur();
  });
  (document.getElementById('cineLeave') as HTMLButtonElement).addEventListener('click', () => setCinematic(false));
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') setCinematic(false);
    else if (e.code === 'Space') togglePause();
    else if (e.code === 'ArrowLeft') jump(flown() - 3);
    else if (e.code === 'ArrowRight') jump(flown() + 3);
    else if (e.code === 'KeyR') jump(0);
    else return;
    e.preventDefault();
    wake();
  });
  window.addEventListener('pointermove', wake);
  window.addEventListener('pointerdown', wake);
  wake();
}
if (!hooks.hud) document.body.classList.add('no-hud');
requestAnimationFrame(loop);

// Debug API (console, and the scripted review): poses, fly-through time, captures, perf runs.
/**
 * Size the bugs and place their labels for the camera as it is now (call right before drawing): the
 * labels snap to whole pixels of this very frame, so they do not crawl.
 */
function placeLabels(): void {
  stage.camera.updateMatrixWorld();
  const bars = document.body.classList.contains('special');
  texts.clamp(stage.camera, bars ? 0.72 : undefined, bars ? -0.72 : -2);
  match.units.forEach((u, i) => {
    const v = bugViews[i];
    const dist = stage.camera.position.distanceTo(v.view.root.position);
    // (a scene that moves the bug places it)
    if (flock.camera.active && i === match.active) v.view.root.scale.setScalar(1);
    else v.view.setCameraDistance(dist);
    // (peeking into a decoy: a little back from it, its head bent to the lid)
    if (i === decoyBy && lastFrame - decoyOpened < DECOY_PEEK_MS) {
      at3.copy(v.view.root.position).sub(decoyAt).setY(0);
      const l = at3.length();
      if (l > 1e-3) v.view.root.position.addScaledVector(at3, 0.45 / l);
      v.view.nod = Math.max(v.view.nod, 0.35);
    }
    // (landed flat after its balloon popped: squashed a moment)
    if (v.view.squash > 0.01) {
      // (flat, held a moment; up past its height with a spring; then itself)
      const a = 1 - v.view.squash;
      const h = a < 0.375 ? 0.3 : a < 0.5 ? 0.3 + (1.15 - 0.3) * ((a - 0.375) / 0.125) : 1.15 - 0.15 * ((a - 0.5) / 0.5);
      const w = 1 / Math.sqrt(h);
      v.view.root.scale.multiply(at3.set(w, h, w));
    }
    // (right against the lens it would fill much of the picture: not drawn, unless it is the one whose turn it is)
    if (dist < Math.max(4, u.bug.species.radius * 7) && !(i === match.active && (match.phase === 'aim' || match.phase === 'special') && (!follow.gliding || match.stance)) && !debugCamera) v.view.root.visible = false;
    // (another bug between the view and what it looks at, big in the picture: not drawn either)
    else if (i !== match.active && !debugCamera && !menus.setup && dist < stage.camera.position.distanceTo(stage.controls.target) - 3) {
      const tall = (u.bug.species.radius * 2) / (dist * 2 * Math.tan((stage.camera.fov * Math.PI) / 360));
      if (tall > 0.12) v.view.root.visible = false;
    }
    // (a narrow lens, as a special attack's scene has, brings it nearer)
    const seen = dist * (Math.tan((stage.camera.fov * Math.PI) / 360) / LENS);
    v.face.near(seen < 60, seen);
    // (a Silk Swing's bite: the spider's own name is hidden a moment, so the one it bit reads)
    // (and in an egg sac's making, its name is hidden with the HUD)
    const bitNow = (swingBitAt >= 0 && i === match.active && lastFrame - swingBitAt < 1200 && !u.bug.grounded) || (i === match.active && broodLings.spinning > 0);
    v.label.update(v.view.root.position, v.height * v.view.root.scale.y, u.bug.health, u.bug.alive && !bitNow, dist, u.bug.alive && occluded(v.view.root.position, dist), i === match.active);
    // (its own name is in the way of what it points at)
    if (i === match.active && (antColumn.camera.active || flock.camera.active)) v.label.sprite.visible = false;
    if (match.underground?.unit === i) v.label.sprite.visible = false;
    // (its name under the HUD's cards while it aims a Titan Lift: off)
    if (i === match.active && lift.camera.active) v.label.sprite.visible = false;
    // (the swarm flies to its rings: what hangs over the one they lead to hides them)
    if (i !== match.active && flock.camera.active && (flock.hidesNames(match) || (match.flock && u.team === match.activeUnit.team))) v.label.sprite.visible = false;
    // (over its crown, where what it flies to is)
    if (flock.flies && u.team !== match.activeUnit.team) v.label.sprite.position.y += 0.02 * dist;
    v.label.snap(stage.camera, canvas.width, canvas.height);
  });
}

const debugApi = {
  terrain,
  ground,
  stage,
  /** Dev: pipelines made in a drawn frame (`sync`, each also warned about in the console) and in the background. */
  pipelines: stage.pipelines,
  chunks,
  controls,
  layout,
  menus,
  heroes,
  setup: openSetup,
  /** Which menu screen is up, and the way to another. */
  router,
  match: () => match,
  /** Online: the room, the seat, the lockstep (its checkpoints). */
  online: () => online,
  /** Online: the room's match that was told and waits for its map. */
  entering: () => entering,
  /** Online: the connection (its link, its room, `request` to ask the server as the lobby does). */
  session,
  leaveRoom,
  /** The player's account on the room server (to sign in from a script). */
  account,
  /** The account's friends, requests, blocks and invites, as the game's side holds them. */
  friends,
  newMatch,
  views: () => views,
  /** The bugs as they are drawn (their views). */
  bugViews: () => bugViews,
  /** Freeze the fly-through at `t` seconds (null: back to the clock). */
  seek(t: number | null): void {
    pathFrozenAt = t;
    if (t === null) pathStart = performance.now();
  },
  /** Stop (or resume) the live loop, so captures alone advance the frames. */
  pause(on: boolean): void {
    paused = on;
    advancing = false;
  },
  bow,
  antColumn,
  brood,
  flock,
  honey,
  follow,
  sound,
  music,
  webViews,
  items: itemViews,
  /** With the loop paused: play on for `seconds` at 60 frames a second (scripted reviews of moving scenes). */
  advance(seconds: number): void {
    advancing = true;
    const n = Math.max(1, Math.round(seconds * 60));
    for (let i = 0; i < n; i++) frame(lastFrame + 1000 / 60);
  },
  /**
   * Draw a frame now and save it as captures/<name>.png (dev server only). With `t`, the fly-through
   * and the render-only animation are at time `t`, and `dt` advances the dust: with the loop paused, a
   * sequence of captures is the same on every run.
   */
  capture(name: string, opts: { t?: number; dt?: number; jpeg?: boolean } = {}): Promise<string> {
    const t = opts.t ?? pathFrozenAt ?? (performance.now() - pathStart) / 1000;
    if (path) path.at(t, stage.camera, pathTarget);
    placeLabels();
    stage.render(opts.t !== undefined ? opts.t : renderSeconds(performance.now()), opts.dt ?? 0);
    return captureCanvas(canvas, name, opts.jpeg === true);
  },
  /** Restart the fly-through and the perf log together; resolves with the report after `seconds`. */
  perfRun(seconds = 60): Promise<unknown> {
    const log = perf;
    if (!log) return Promise.reject(new Error('open with ?perf=1'));
    pathFrozenAt = null;
    pathStart = performance.now();
    log.start(performance.now(), stage.frameNumber() + 1);
    return new Promise((resolve) =>
      setTimeout(() => {
        log.stop();
        // let the last GPU timings arrive
        setTimeout(() => resolve(log.report(performance.now())), 600);
      }, seconds * 1000),
    );
  },
  perfDownload: (): void => perf?.download(performance.now()),
};
(window as unknown as { __debug: unknown }).__debug = debugApi;
if (perf && 'gpu' in navigator) {
  void navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).then((a) => {
    const info = (a as unknown as { info?: { vendor?: string; architecture?: string; description?: string } } | null)?.info;
    perf.gpuAdapter = info ? `${info.vendor ?? ''} ${info.architecture ?? ''} ${info.description ?? ''}`.trim() : 'unknown';
  });
}
