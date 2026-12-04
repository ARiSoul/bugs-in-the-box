import { chatLine } from '../net/chat';
import type { InRoom } from '../net/onlineSession';
import type { RoomOptions, RoomRow, RoomState } from '../net/protocol2';

/**
 * Finding a match, in words (docs/ONLINE_PLAN.md, §3.4, §6.2, §6.3, D55, D56): the line of truth over the Play page,
 * a room's row in the browser and its filters, what an `auto` room's lobby says to one who waits alone in it, what a
 * hosted room plays that is not the standard rules, the cap of experience against the computer. Pure: no DOM.
 */

/** The line of truth (D55): how many are online, how many rooms wait. `online` counts this player too. */
export function truthLine(online: number, waiting: number): string {
  if (online <= 1) return 'You are the only one online right now.';
  return `${online} players online · ${waiting === 0 ? 'no room waiting' : `${waiting} room${waiting === 1 ? '' : 's'} waiting`}`;
}

export type RoomFilter = 'all' | 'casual' | 'ranked';
export const ROOM_FILTERS: readonly (readonly [RoomFilter, string])[] = [
  ['all', 'All'],
  ['casual', 'Casual'],
  ['ranked', 'Ranked'],
];

/** The rows a filter lets through (but the room this player is in). */
export function filterRows(rows: readonly RoomRow[], filter: RoomFilter, mine = ''): RoomRow[] {
  return rows.filter((r) => r.code !== mine && (filter === 'all' || (filter === 'ranked') === r.ranked));
}

/** How long a room has waited, in a word or two. */
export function waited(since: number, now: number): string {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** How many teams a row's match has: its players' seats and the computer's. */
const teamsOf = (r: RoomRow): number => r.players[1] + r.computers;

/** A room's mode, as the browser says it: "1 v 1" for two teams, "Free for all" for more (§6.3). */
export const modeName = (teams: number): string => (teams <= 2 ? '1 v 1' : 'Free for all');

/**
 * A room's row in words (§6.3): who made it and where; then the mode, the seats taken of the seats for players, the
 * bugs a team, the turn time, a mark if the computer plays seats, how long it has waited. Casual or Ranked is the
 * row's own tag.
 */
export function rowLines(r: RoomRow, map: string, now: number): [string, string] {
  const computers = r.computers > 0 ? ` · ${r.computers} computer${r.computers === 1 ? '' : 's'}` : '';
  return [`${r.host.name || 'A player'} · ${map}`, `${modeName(teamsOf(r))} · ${r.players[0]}/${r.players[1]} players${computers} · ${r.bugs} bug${r.bugs === 1 ? '' : 's'} a team · ${r.turnSeconds} s a turn · waiting ${waited(r.since, now)}`];
}

/** The Quick Match tile's line on Ranked when no rated opponent is left today (§3.4); '': nothing to say. */
export function ratedTileLine(rated: boolean | undefined, cap: number): string {
  if (rated !== false) return '';
  const times = cap > 0 ? `${cap} time${cap === 1 ? '' : 's'}` : 'enough';
  return `Everyone online has played you ${times} today: a match now would not be rated.`;
}

/** The solo tile's line of the day's cap (O7). */
export function capLine(c: { readonly today: number; readonly cap: number }): string {
  return `Experience against the computer today: ${Math.min(c.today, c.cap)} / ${c.cap}`;
}

/** The rules a Quick Match room is made with, as `welcome` says them (the server's `quick.*` settings). */
export type QuickRules = Pick<RoomOptions, 'bugs' | 'turnSeconds' | 'wind' | 'boxes' | 'levels'>;
const SHIPPED: QuickRules = { bugs: 3, turnSeconds: 30, wind: 1, boxes: true, levels: false };
export function quickRules(limits: Readonly<Record<string, number>>): QuickRules {
  return {
    bugs: limits.quickBugs ?? SHIPPED.bugs,
    turnSeconds: limits.quickTurnSeconds ?? SHIPPED.turnSeconds,
    wind: limits.quickWind ?? SHIPPED.wind,
    boxes: limits.quickBoxes === undefined ? SHIPPED.boxes : limits.quickBoxes >= 0.5,
    levels: limits.quickLevels === undefined ? SHIPPED.levels : limits.quickLevels >= 0.5,
  };
}

const WINDS: Readonly<Record<string, string>> = { '0': 'no wind', '0.5': 'a breeze', '1': 'windy', '1.6': 'a gale' };

/**
 * What a hosted casual room plays that is not the standard rules, in one line over its options, so that nobody who
 * lands in it agrees blind (§6.2): "Not the standard rules: 5 bugs a team · 60 s a turn · levels on". '': it plays
 * them, or it is a Quick Match room, or a ranked one (whose rules are the server's and said apart).
 */
export function notStandard(s: Pick<RoomState, 'auto' | 'ranked' | 'options' | 'slots'>, quick: QuickRules): string {
  if (s.auto || s.ranked) return '';
  const o = s.options;
  const teams = s.slots.filter((q) => q.state !== 'closed').length;
  const computers = s.slots.filter((q) => q.state === 'computer').length;
  const what: string[] = [];
  if (teams !== 2) what.push(`${teams} teams`);
  if (computers > 0) what.push(`${computers} computer${computers === 1 ? '' : 's'}`);
  if (o.bugs !== quick.bugs) what.push(`${o.bugs} bug${o.bugs === 1 ? '' : 's'} a team`);
  if (o.turnSeconds !== quick.turnSeconds) what.push(`${o.turnSeconds} s a turn`);
  if (o.wind !== quick.wind) what.push(WINDS[String(o.wind)] ?? `wind ${o.wind}`);
  if (o.boxes !== quick.boxes) what.push(`boxes ${o.boxes ? 'on' : 'off'}`);
  if (o.levels !== quick.levels) what.push(`levels ${o.levels ? 'on' : 'off'}`);
  return what.length === 0 ? '' : `Not the standard rules: ${what.join(' · ')}`;
}

/** What one who waits alone in a Quick Match room may do (D56, §6.2). */
export type AloneWay = 'solo' | 'invite' | 'wait' | 'casual';
export interface Alone {
  readonly kind: 'casual' | 'ranked';
  /** "Your room is listed. The next player who looks for a match lands here." */
  readonly listed: string;
  /** The named state: nobody else is looking. */
  readonly line: string;
  readonly ways: readonly { readonly way: AloneWay; readonly label: string; readonly about: string }[];
}

export const LISTED_LINE = 'Your room is listed. The next player who looks for a match lands here.';
export const SOLO_LINE = 'Counts for goals and experience, not for rankings.';

/**
 * The named state of being alone (D55, D56): this player made a Quick Match room and nobody has landed in it. Casual:
 * play the computer now, invite friends, keep waiting. Ranked: wait here, switch to casual, invite a friend; never
 * the computer. Null: not that state (someone is here, the room is not `auto`, or it is not in its lobby).
 */
export function alone(room: InRoom): Alone | null {
  const s = room.state;
  if (!s.auto || s.state !== 'lobby' || s.host !== room.me || s.members.length !== 1) return null;
  if (s.ranked)
    return {
      kind: 'ranked',
      listed: LISTED_LINE,
      line: 'Nobody is looking for a ranked match right now.',
      ways: [
        { way: 'wait', label: 'Wait here', about: 'the room stays listed; you may look round the other pages meanwhile' },
        { way: 'casual', label: 'Switch to Casual', about: 'this room becomes a casual Quick Match room, in place' },
        { way: 'invite', label: 'Invite a friend to a ranked match', about: "copies the room's link, to send to a friend" },
      ],
    };
  return {
    kind: 'casual',
    listed: LISTED_LINE,
    line: 'You are the only one looking right now.',
    ways: [
      { way: 'solo', label: 'Play the computer now', about: SOLO_LINE },
      { way: 'invite', label: 'Invite friends', about: "copies the room's link, to send to a friend" },
      { way: 'wait', label: 'Keep waiting', about: 'the room stays listed; you may look round the other pages meanwhile' },
    ],
  };
}

/** A chat line as the log shows it: who said it and what ('': not a line of the game's). */
export function saidLine(s: Pick<RoomState, 'members'>, member: number, line: string, me = -1): string {
  const l = chatLine(line);
  if (!l) return '';
  const who = member === me ? 'You' : (s.members.find((m) => m.id === member)?.name ?? 'A player');
  return `${who}: ${l.text}`;
}

/** What is kept between visits, as the social lists need it. */
export interface Kept {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown): void;
}

/** At most this many names are blocked (the protocol's limit). */
const BLOCKS_MOST = 200;

/**
 * Who this player does not want to meet or hear, kept on the client until accounts keep theirs (§15, P2a): a block
 * list by name (Quick Match never puts the two in one room, and a blocked player's chat is never shown), mutes for
 * this visit (by name), and "mute all", remembered from match to match (§4.11).
 */
export class Social {
  private readonly muted = new Set<string>();

  constructor(
    private readonly kept: Kept,
    private readonly changed: (blocks: readonly string[]) => void = () => {},
  ) {}

  /** The names blocked, as they were typed. */
  get blocks(): readonly string[] {
    const list = this.kept.get<unknown>('blocks');
    return Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string').slice(0, BLOCKS_MOST) : [];
  }

  blocked(name: string): boolean {
    const n = name.toLowerCase();
    return this.blocks.some((b) => b.toLowerCase() === n);
  }

  /** Block a name, or take the block back. */
  block(name: string, on: boolean): void {
    const n = name.toLowerCase();
    const list = this.blocks.filter((b) => b.toLowerCase() !== n);
    if (on) list.unshift(name);
    const next = list.slice(0, BLOCKS_MOST);
    this.kept.set('blocks', next);
    this.changed(next);
  }

  get muteAll(): boolean {
    return this.kept.get<boolean>('chatMuteAll') === true;
  }

  set muteAll(on: boolean) {
    this.kept.set('chatMuteAll', on);
  }

  isMuted(name: string): boolean {
    return this.muted.has(name.toLowerCase());
  }

  mute(name: string, on: boolean): void {
    if (on) this.muted.add(name.toLowerCase());
    else this.muted.delete(name.toLowerCase());
  }

  /** Whether a line said by `name` is shown: not when everyone is muted, nor that player, nor one who is blocked. */
  hears(name: string): boolean {
    return !this.muteAll && !this.isMuted(name) && !this.blocked(name);
  }
}
