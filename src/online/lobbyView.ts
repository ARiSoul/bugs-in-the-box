import { classesOf } from '../game/classes';
import { SIDES } from '../game/sides';
import { specialsAt } from '../game/weapons';
import { startWhy, whyNot, type LobbyAction, type Mine } from '../net/lobby';
import type { InRoom } from '../net/onlineSession';
import { SKILL_IDS, type RoomMember, type RoomSlot, type RoomState, type Skill, type TeamPick, type You } from '../net/protocol2';
import { scenarioById } from '../terrain/scenarios';

/**
 * The lobby as its screen shows it (docs/ONLINE_PLAN.md, §4 and §5), made from the room's state as the server told
 * it: each seat with who is in it and what this player may do with it, who is in the room, and the one main button
 * (Ready, or the host's Start) with the reason it waits for. Pure: every "may I" is asked of the lobby's own rules
 * (`whyNot`), so a button is off exactly when the server would refuse it.
 */

const WIND_NAMES: Readonly<Record<string, string>> = { '0': 'Off', '0.5': 'Breeze', '1': 'Windy', '1.6': 'Gale' };
const SKILL_NAMES: Readonly<Record<Skill, string>> = { easy: 'Easy', normal: 'Normal', hard: 'Hard' };
const VISIBILITY_NAMES: Readonly<Record<string, string>> = { public: 'Public', friends: 'Friends', private: 'Private' };

export const skillName = (skill: Skill): string => SKILL_NAMES[skill];
/** The skill after `skill`, round and round. */
export const nextSkill = (skill: Skill): Skill => SKILL_IDS[(SKILL_IDS.indexOf(skill) + 1) % SKILL_IDS.length];

/** What this player may do with a seat. */
export interface SeatMay {
  /** Sit here (an open seat). */
  readonly sit: boolean;
  /** The host's: open it, close it, give it to the computer. */
  readonly open: boolean;
  readonly close: boolean;
  readonly computer: boolean;
  /** The host's: another skill for the computer in it. */
  readonly skill: boolean;
  /** The host's: remove its player, pass them the host role. */
  readonly kick: boolean;
  readonly host: boolean;
  /** The host's: swap it with the seat before, or after (-1: not). */
  readonly left: number;
  readonly right: number;
  /** Change what it plays (one's own until Ready; the host, a computer's). */
  readonly pick: boolean;
}

export interface SeatView {
  readonly index: number;
  /** Its side's name and colour (CSS). */
  readonly side: string;
  readonly css: string;
  readonly state: RoomSlot['state'];
  readonly mine: boolean;
  /** Who is in it: a player's name, "Computer", "Open seat", "Closed". */
  readonly who: string;
  /** The member in it (-1: none). */
  readonly member: number;
  readonly isHost: boolean;
  readonly guest: boolean;
  readonly skill: Skill | null;
  /** How its player stands, in a word or two ('': nothing to say). */
  readonly status: string;
  readonly ready: boolean;
  /** Its player is not here now (the connection lost, still on the results). */
  readonly away: boolean;
  /** What it plays is hidden from this player (a ranked room, before the match). */
  readonly hidden: boolean;
  readonly may: SeatMay;
}

export interface MemberView {
  readonly id: number;
  readonly name: string;
  readonly me: boolean;
  readonly isHost: boolean;
  readonly guest: boolean;
  /** Its seat's side ('': it has no seat) and colour. */
  readonly side: string;
  readonly css: string;
  readonly status: string;
  readonly away: boolean;
}

/** The lobby's one main button. */
export interface MainAction {
  /** What a press asks for (null: nothing to press). */
  readonly ask: 'start' | 'cancel' | 'ready' | 'unready' | null;
  readonly label: string;
  readonly enabled: boolean;
  /** What it waits for, or what a press will do. */
  readonly line: string;
}

export interface LobbyView {
  readonly code: string;
  readonly phase: RoomState['state'];
  readonly isHost: boolean;
  /** "Casual · Public · Tower Case". */
  readonly header: string;
  readonly seats: readonly SeatView[];
  readonly members: readonly MemberView[];
  readonly main: MainAction;
  /** The host may change the options, the map, who may join. */
  readonly mayOptions: boolean;
  readonly mayShuffle: boolean;
  readonly mayVisibility: boolean;
  /** A ranked room. */
  readonly ranked: boolean;
  /** What a ranked room plays by, in a line ('': a casual room). */
  readonly rules: string;
  /** Whether the next match will be rated, before Start (§4.9; '': a casual room, or not in the lobby). */
  readonly rated: string;
  /** The host's switch between casual and ranked: whether it shows, whether it may be pressed, and why not. */
  readonly rankedSwitch: { readonly shown: boolean; readonly enabled: boolean; readonly why: string };
}

/** What a ranked room plays by (D34, D35, D37, D62). */
export const RANKED_RULES = "Ranked rules: the map, the rules and who plays first are the server's. Each player picks only its team, hidden from the other until the match starts.";

/** Why a room cannot be turned ranked, by the lobby's code. */
const RANKED_WHY: Readonly<Record<string, string>> = {
  'ranked-computers': 'Ranked is for two players: no computers.',
  'ranked-teams': 'Ranked is for two players: close the other seats.',
  'ranked-members': 'Ranked needs every player to have an account with a confirmed email.',
  'room-ranked': 'Ranked needs an account with a confirmed email.',
};

/**
 * Whether the next match of a ranked room will be rated, as its lobby says before Start (§4.9). `cap`: how many
 * rated games a day the server counts against the same player (0: not known).
 */
export function ratedLine(s: RoomState, me: number, cap = 0): string {
  if (!s.ranked || (s.state !== 'lobby' && s.state !== 'countdown')) return '';
  if (s.rated.on) return 'This match will be rated.';
  if (s.rated.why !== 'daily-cap') return 'This match will not be rated.';
  const other = s.members.find((m) => m.id !== me && s.slots.some((q) => q.state === 'player' && q.member === m.id));
  const times = cap > 0 ? `${cap} time${cap === 1 ? '' : 's'}` : 'enough';
  return `You have played ${other?.name ?? 'this player'} ${times} today: this match will not be rated.`;
}

/** How a member stands, in a word or two. */
function memberStatus(state: RoomState, m: RoomMember, slot: RoomSlot | undefined): string {
  if (!m.here) return 'reconnecting';
  if (m.at === 'results') return 'reading the results';
  if (m.at === 'match') return 'in the match';
  if (!slot) return 'watching';
  if (slot.ready) return 'ready';
  if (m.id === state.host) return slot.warm ? 'host' : 'host · loading the map';
  return slot.warm ? 'not ready' : 'loading the map';
}

/** Why Start waits, as the host reads it ('': it does not). */
export function startLine(state: RoomState): string {
  const why = startWhy(state);
  if (!why) return '';
  if (why.code === 'start-teams') return 'A match needs two teams.';
  const side = SIDES[why.slot ?? 0]?.name ?? 'a seat';
  if (why.code === 'start-open') return state.ranked ? 'Waiting for a second player.' : `Waiting for ${side}: close the seat, or give it to the computer.`;
  const who = state.members.find((m) => m.id === state.slots[why.slot ?? 0]?.member);
  return `Waiting for ${who ? who.name : side} to be ready.`;
}

/** The lobby, as `room` (this player's) shows it; `left`: seconds till the countdown ends (null: not known). */
export function lobbyView(room: InRoom, you: You | null = null, left: number | null = null, limits: Readonly<Record<string, number>> = {}): LobbyView {
  const s = room.state;
  const mine: Mine = { id: room.me, confirmed: you?.confirmed ?? false };
  const may = (a: LobbyAction): boolean => whyNot(s, mine, a) === null;
  const isHost = s.host === room.me;
  const inLobby = s.state === 'lobby';
  const mySeat = s.slots.findIndex((q) => q.state === 'player' && q.member === room.me);
  const playing = (i: number): boolean => i >= 0 && i < s.slots.length && s.slots[i].state !== 'closed';
  const seats = s.slots.map((q, i): SeatView => {
    const m = q.state === 'player' ? s.members.find((x) => x.id === q.member) : undefined;
    const own = q.state === 'player' && q.member === room.me;
    const side = SIDES[i];
    const hostHere = isHost && inLobby;
    return {
      index: i,
      side: side.name,
      css: side.css,
      state: q.state,
      mine: own,
      who: q.state === 'player' ? (m?.name ?? 'A player') : q.state === 'computer' ? 'Computer' : q.state === 'open' ? 'Open seat' : 'Closed',
      member: m?.id ?? -1,
      isHost: m !== undefined && m.id === s.host,
      guest: m?.guest ?? false,
      skill: q.state === 'computer' ? (q.skill ?? 'normal') : null,
      status: m ? memberStatus(s, m, q) : q.state === 'open' ? 'waiting for a player' : q.state === 'closed' ? 'not in the match' : '',
      ready: q.ready,
      away: m !== undefined && (!m.here || m.at !== 'lobby'),
      hidden: q.species === '',
      may: {
        sit: q.state === 'open' && may({ t: 'sit', slot: i }),
        open: hostHere && (q.state === 'closed' || q.state === 'computer') && may({ t: 'slot', slot: i, set: 'open' }),
        close: hostHere && (q.state === 'open' || q.state === 'computer') && may({ t: 'slot', slot: i, set: 'closed' }),
        computer: hostHere && (q.state === 'open' || q.state === 'closed') && may({ t: 'slot', slot: i, set: { computer: 'normal' } }),
        skill: hostHere && q.state === 'computer',
        kick: hostHere && m !== undefined && !own && may({ t: 'kick', member: m.id }),
        host: isHost && m !== undefined && !own && may({ t: 'host', member: m.id }),
        left: hostHere && q.state !== 'closed' && playing(i - 1) && may({ t: 'swap', a: i, b: i - 1 }) ? i - 1 : -1,
        right: hostHere && q.state !== 'closed' && playing(i + 1) && may({ t: 'swap', a: i, b: i + 1 }) ? i + 1 : -1,
        pick: q.species !== '' && inLobby && ((own && !q.ready) || (isHost && q.state === 'computer')),
      },
    };
  });
  const members = s.members.map((m): MemberView => {
    const at = s.slots.findIndex((q) => q.state === 'player' && q.member === m.id);
    return { id: m.id, name: m.name, me: m.id === room.me, isHost: m.id === s.host, guest: m.guest, side: at >= 0 ? SIDES[at].name : '', css: at >= 0 ? SIDES[at].css : '', status: memberStatus(s, m, at >= 0 ? s.slots[at] : undefined), away: !m.here || m.at !== 'lobby' };
  });
  const waits = startLine(s);
  const ready = mySeat >= 0 && s.slots[mySeat].ready;
  let main: MainAction;
  if (s.state === 'countdown') {
    const n = left === null ? '' : ` in ${Math.max(1, Math.ceil(left))}…`;
    main = isHost ? { ask: 'cancel', label: 'Cancel', enabled: true, line: `Starting${n}` } : mySeat >= 0 ? { ask: 'unready', label: 'Wait!', enabled: true, line: `Starting${n}` } : { ask: null, label: '', enabled: false, line: `Starting${n}` };
  } else if (s.state !== 'lobby') main = { ask: null, label: '', enabled: false, line: s.state === 'results' ? 'The match is over.' : mySeat >= 0 ? 'Starting the match…' : 'The match is on.' };
  else if (s.auto && mySeat >= 0) {
    // (a Quick Match room, D16: each player's Ready is their Start, the host's too)
    const open = s.slots.some((q) => q.state === 'open');
    main = ready ? { ask: 'unready', label: 'Not ready', enabled: true, line: open ? 'Waiting for a player.' : 'The match starts when everyone is ready.' } : { ask: 'ready', label: 'Ready', enabled: may({ t: 'ready', on: true }), line: open ? 'Pick your team. The match starts when the room is full and everyone is ready.' : 'Pick your team, then press Ready: the match starts when everyone is ready.' };
  } else if (isHost) main = { ask: 'start', label: 'Start', enabled: waits === '', line: waits };
  else if (mySeat < 0) main = { ask: null, label: '', enabled: false, line: 'Sit in an open seat to play.' };
  else if (ready) main = { ask: 'unready', label: 'Not ready', enabled: true, line: waits || 'Waiting for the host to start.' };
  else main = { ask: 'ready', label: 'Ready', enabled: may({ t: 'ready', on: true }), line: s.ranked ? 'Pick your team, then press Ready: Ready locks your pick.' : 'Pick your team, then press Ready.' };
  const turn = isHost && inLobby ? whyNot(s, mine, { t: 'ranked', on: !s.ranked }) : null;
  return {
    code: s.code,
    phase: s.state,
    isHost,
    header: `${s.auto ? 'Quick Match · ' : ''}${s.ranked ? 'Ranked' : 'Casual'} · ${VISIBILITY_NAMES[s.visibility]}${s.locked && (s.state === 'lobby' || s.state === 'countdown') ? ' · locked' : ''} · ${scenarioById(s.options.scenario).name}`,
    seats,
    members,
    main,
    mayOptions: isHost && inLobby && !s.ranked,
    mayShuffle: isHost && inLobby && !s.ranked,
    mayVisibility: isHost && inLobby,
    ranked: s.ranked,
    rules: s.ranked ? RANKED_RULES : '',
    rated: ratedLine(s, room.me, limits.sameOpponentDaily ?? 0),
    rankedSwitch: { shown: isHost && inLobby, enabled: turn === null, why: turn ? (RANKED_WHY[turn.code] ?? '') : '' },
  };
}

/** The room, in a line (the bar over the hub's other pages): "Room K7QF · Tower Case · 1/2 · waiting for players". */
export function roomLine(s: RoomState): string {
  const seats = s.slots.filter((q) => q.state === 'player' || q.state === 'open').length;
  const taken = s.slots.filter((q) => q.state === 'player').length;
  const how = s.state === 'countdown' ? 'starting' : s.state === 'match' ? 'in a match' : s.state === 'results' ? 'the match is over' : s.slots.some((q) => q.state === 'open') ? 'waiting for players' : startWhy(s) ? 'waiting for Ready' : 'everyone is ready';
  return `Room ${s.code} · ${scenarioById(s.options.scenario).name} · ${taken}/${seats} · ${how}`;
}

// ---- what a pick asks for ----

/** The pick a click on a seat's card asks for: another creature. */
export const pickSpecies = (species: string, slot?: number): TeamPick => ({ species, ...(slot === undefined ? {} : { slot }) });

/** The next of the specials its creature has at the level it plays at (null: it has no other). */
export function pickNextSpecial(q: RoomSlot, levels: boolean, slot?: number): TeamPick | null {
  const own = specialsAt(q.species, levels ? (q.level ?? 1) : Infinity).map((w) => w.id);
  if (own.length < 2) return null;
  const special = own[(Math.max(0, own.indexOf(q.special)) + 1) % own.length];
  return { special, ...(slot === undefined ? {} : { slot }) };
}

/** Bug `k` of the seat takes the next class of its creature (null: it has no such bug, or one class only). */
export function pickNextClass(q: RoomSlot, k: number, slot?: number): TeamPick | null {
  const list = classesOf(q.species).map((c) => c.id);
  if (list.length < 2 || k < 0 || k >= q.classes.length) return null;
  const classes = [...q.classes];
  classes[k] = list[(list.indexOf(classes[k]) + 1) % list.length];
  return { classes, ...(slot === undefined ? {} : { slot }) };
}

// ---- what changed, in words ----

const OPTION_WORDS: Readonly<Record<string, (o: RoomState['options']) => [string, string]>> = {
  scenario: (o) => ['Map', scenarioById(o.scenario).name],
  bugs: (o) => ['Bugs each', String(o.bugs)],
  turnSeconds: (o) => ['Turn time', `${o.turnSeconds} s`],
  wind: (o) => ['Wind', WIND_NAMES[String(o.wind)] ?? String(o.wind)],
  boxes: (o) => ['Boxes', o.boxes ? 'on' : 'off'],
  levels: (o) => ['Levels', o.levels ? 'on' : 'off'],
};

/**
 * What changed from one state of the room to the next, a line each (D11: nobody agrees to rules they did not see):
 * the options ("Turn time: 30 s → 45 s"), who came and went, who the host is, who may join.
 */
export function changeLines(was: RoomState, now: RoomState, me = -1): string[] {
  const out: string[] = [];
  for (const words of Object.values(OPTION_WORDS)) {
    const [name, before] = words(was.options);
    const after = words(now.options)[1];
    if (before !== after) out.push(`${name}: ${before} → ${after}`);
  }
  if (was.options.seed !== now.options.seed && was.options.scenario === now.options.scenario && now.state !== 'results' && was.state !== 'results') out.push('Another map: shuffled.');
  const teams = (s: RoomState): number => s.slots.filter((q) => q.state !== 'closed').length;
  if (teams(was) !== teams(now)) out.push(`Teams: ${teams(was)} → ${teams(now)}`);
  for (const m of now.members) if (!was.members.some((q) => q.id === m.id) && m.id !== me) out.push(`${m.name} joined.`);
  for (const m of was.members) if (!now.members.some((q) => q.id === m.id)) out.push(`${m.name} left.`);
  if (was.host !== now.host) {
    const host = now.members.find((m) => m.id === now.host);
    if (host) out.push(now.host === me ? 'You are the host now.' : `${host.name} is the host now.`);
  }
  if (was.visibility !== now.visibility) out.push(`Who may join: ${VISIBILITY_NAMES[now.visibility].toLowerCase()}.`);
  if (was.ranked !== now.ranked) out.push(now.ranked ? 'The room is ranked now: ranked rules, a map the server drew, picks hidden until the match starts.' : 'The room is casual now.');
  const lobby = (s: RoomState): boolean => s.state === 'lobby' || s.state === 'countdown';
  if (lobby(was) && lobby(now) && was.locked !== now.locked) out.push(now.locked ? 'The room is locked: nobody new may join.' : 'The room is open again.');
  // (the host changed something, and Ready was taken back: said to who had pressed it)
  const mine = (s: RoomState): RoomSlot | undefined => s.slots.find((q) => q.state === 'player' && q.member === me);
  if (lobby(was) && now.state === 'lobby' && mine(was)?.ready && mine(now) && !mine(now)?.ready && out.length > 0 && was.state === 'lobby') out.push('Your Ready was taken back.');
  return out;
}
