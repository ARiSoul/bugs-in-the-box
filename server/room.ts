import { randomUUID } from 'node:crypto';
import type { Results } from './results';
import type { User } from './store';
import type { RoomListed, ToClient, ToServer } from '../src/net/protocol';
import type { MatchSetup } from '../src/sim/record';
import type { Growth } from '../src/game/progress';
import { TUNING } from '../src/game/tuning';
import { MatchRun } from './matchRun';

/** One end of a connection, as a room sees it. */
export interface Peer {
  send(m: ToClient): void;
}

/** A seat of a room: who has it, and whether they are there. */
export interface Seat {
  readonly token: string;
  name: string;
  peer: Peer | null;
  growths?: Readonly<Record<string, Growth>>;
  /** The names its player gives its bugs, by species. */
  names?: Readonly<Record<string, readonly string[]>>;
  /** Its player's account (none: a guest). */
  user: User | null;
  /** The computer plays it, from the start (its skill's id); a solo room's. */
  computer?: string;
  /** When its connection last sat (ms, the room's clock): since then its page loads. */
  sat: number;
  /** It said its match is made, before the room's match began (a match that is on keeps this itself). */
  made: boolean;
}

/**
 * A room: a seat for each team (two to four), a match set up by who made it, and the match itself (`run`, a
 * `MatchRun`: everything that is one match's, made when the last seat is taken). The room keeps who sits where and is
 * there, and passes on to its match what its seats send. One that comes back (with its token) gets every input so far.
 */
export class Room {
  readonly seats: (Seat | null)[];
  /** The match being played, or the last one played (null: none yet). */
  run: MatchRun | null = null;
  /** The room's clock (ms): the time now, as the server has it (a test sets its own). */
  clock: () => number = () => Date.now();
  /** When someone was last here (ms), to clear rooms nobody is in. */
  seen = Date.now();
  /** Why the room could not start (a setup that makes no match); '': it could. The registry closes such a room. */
  broken = '';

  constructor(
    readonly code: string,
    /** The match as its maker set it up (each match played takes its teams' growth and names as it starts). */
    private readonly setup: MatchSetup,
    /** Rated: its result goes into the ratings (players with confirmed accounts, the rules as shipped). */
    readonly ranked = false,
    /** Where matches go when they end (none: nowhere, as in tests of the room alone). */
    private readonly results: Results | null = null,
    /** The seats the computer plays, by its skill (null: a player's). */
    computers: readonly (string | null)[] = [],
    /** In the list of rooms anyone may join, while it waits for players. */
    readonly listed = false,
  ) {
    this.seats = setup.teams.map(() => null);
    // (a setup with no settings in it is refused here, as the room is made: not when its last seat is taken)
    TUNING.make(setup.tuning.changed, setup.tuning.version);
    // (the computer's seats: taken, and ready, from the start; the server plays them)
    computers.forEach((skill, i) => {
      if (!skill || i >= setup.teams.length) return;
      this.seats[i] = { token: randomUUID(), name: `Computer (${skill})`, peer: null, user: null, computer: skill, sat: 0, made: true };
    });
  }

  get started(): boolean {
    return this.run !== null;
  }

  /** As the list of rooms shows it (null: not listed, started, full, or nobody in it). */
  listing(): RoomListed | null {
    if (!this.listed || this.started || this.broken || this.empty) return null;
    const players = this.seats.filter((s) => !s?.computer);
    const taken = players.filter((s) => s !== null).length;
    if (taken >= players.length) return null;
    return { code: this.code, by: this.seats[0]?.name ?? '', scenario: this.setup.scenario, species: this.setup.teams.map((t) => t.species), taken, seats: players.length, ranked: this.ranked, size: this.setup.teams[0]?.size ?? 0, turnSeconds: this.setup.rules.turnSeconds ?? 0 };
  }

  /** Take a seat (the first free), or come back to one's own with its token. Null: the room is full. */
  sit(peer: Peer, name: string, token?: string, growths?: Readonly<Record<string, Growth>>, names?: Readonly<Record<string, readonly string[]>>, user: User | null = null): number | null {
    this.seen = Date.now();
    let seat = token ? this.seats.findIndex((s) => s?.token === token) : -1;
    if (seat < 0) {
      seat = this.seats.findIndex((s) => s === null);
      if (seat < 0) return null;
      // (signed in, a player is known by their account's name)
      this.seats[seat] = { token: randomUUID(), name: user?.name ?? (name || `Player ${seat + 1}`), peer: null, growths, names, user, sat: 0, made: false };
    }
    const s = this.seats[seat] as Seat;
    s.peer = peer;
    if (name && !s.user) s.name = name;
    // (it loads its match again: not counted silent till it is made, or too long)
    s.made = false;
    s.sat = this.clock();
    // (back in a match: what the server played for it is sent first, and it plays on from there)
    this.run?.back(seat);
    peer.send({ t: 'seat', code: this.code, seat, token: s.token });
    if (!this.run && this.seats.every((q) => q !== null)) this.start();
    else if (this.run) peer.send(this.run.startMessage());
    this.presence();
    return seat;
  }

  /** A seat's connection went. */
  gone(peer: Peer): void {
    for (const s of this.seats) if (s?.peer === peer) s.peer = null;
    this.seen = Date.now();
    this.presence();
  }

  get empty(): boolean {
    return this.seats.every((s) => !s?.peer);
  }

  /** What a seat sent: its leaving is the room's, the rest its match's. */
  hear(seat: number, m: ToServer): void {
    this.seen = Date.now();
    const s = this.seats[seat];
    const peer = s?.peer;
    if (m.t === 'leave') this.gone(peer as Peer);
    else if (this.run) this.run.hear(seat, m);
    // (no match yet)
    else if (m.t === 'inputs') peer?.send({ t: 'refused', why: 'the match has not started' });
    else if (m.t === 'hold') {
      for (const [k, q] of this.seats.entries()) if (k !== seat) q?.peer?.send({ t: 'held', seat, why: m.why, left: m.left });
    } else if (m.t === 'ready' && s) s.made = true;
  }

  /** Every seat taken: the room's match is made (a `MatchRun`), and every seat told it starts. */
  private start(): void {
    // (every team but the first plays with the growth its player brought with its species, unless the match has no levels)
    // (and every team's bugs take the names their player gave that species, if it brought any)
    // (a player signed in plays with the growth the server keeps for them: its level is the server's, not the one brought)
    const teams = this.setup.teams.map((t, i) => {
      const user = this.seats[i]?.user;
      // (boons are only the server's to give: none that a page brought)
      const own = i >= 1 ? this.seats[i]?.growths?.[t.species] : t.growth;
      const brought = own ? { level: own.level, passives: own.passives, items: own.items } : undefined;
      const grown = t.growth === undefined ? t : user && this.results ? { ...t, growth: this.results.growthOf(user.id, t.species, brought, this.ranked) } : { ...t, growth: brought ?? { level: 1, passives: [], items: {} } };
      const names = this.seats[i]?.names?.[t.species];
      return names && names.some((n) => n !== '') ? { ...grown, names } : grown;
    });
    // (a setup that does not make a match, another version's or a broken one: every seat told, the room closed)
    try {
      this.run = new MatchRun(this, { ...this.setup, teams }, this.results);
    } catch (e) {
      this.broken = e instanceof Error ? e.message : String(e);
      for (const s of this.seats) s?.peer?.send({ t: 'error', message: `this room cannot start: ${this.broken}` });
      return;
    }
    const said = this.run.startMessage();
    for (const s of this.seats) s?.peer?.send(said);
  }

  /** Whether the computer plays seats of this room from the start (a solo room). */
  get solo(): boolean {
    return this.seats.some((q) => q?.computer);
  }

  /** Whether an account already has a seat here. */
  seated(user: number): boolean {
    return this.seats.some((s) => s?.user?.id === user);
  }

  /** The clock, every so often: the match's (who holds it too long, or is gone, has the computer play for them). */
  pulse(now = this.clock()): void {
    this.run?.pulse(now);
  }

  private presence(): void {
    const here = this.seats.map((s) => !!s?.peer);
    const names = this.seats.map((s) => s?.name ?? '');
    for (const s of this.seats) s?.peer?.send({ t: 'presence', here, names });
  }
}
