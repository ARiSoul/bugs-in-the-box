import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { NO_INPUT } from '../src/game/match';
import { TUNING } from '../src/game/tuning';
import type { ToClient, ToServer } from '../src/net/protocol';
import { OnlineMatch, resultText, sit, type Lost, type Result, type RoomDoor, type RoomWire } from '../src/online/onlineMatch';
import { EVERY, setUp, type InputChange, type MatchSetup } from '../src/sim';

const HASH = TUNING.defaults().hash;
const SETUP: MatchSetup = {
  scenario: 'pc-case',
  size: [3, 2, 3],
  seed: 9,
  teams: [
    { name: 'Red', species: 'ant', color: 0, size: 2 },
    { name: 'Blue', species: 'bee', color: 0, size: 2 },
  ],
  rules: { turnSeconds: 12, wind: 1 },
  tuning: { version: 0, changed: {}, hash: HASH },
  fresh: true,
};

/** A room's connection as a seat has it: what it sent, and a way to say things to it. */
class Wire implements RoomWire {
  readonly sent: ToServer[] = [];
  readonly listeners: ((m: ToClient) => void)[] = [];
  onLost: (() => void) | null = null;
  closed = 0;
  /** Where its inputs go (the other seat, as the room passes them on). */
  to: Wire | null = null;

  on(l: (m: ToClient) => void): () => void {
    this.listeners.push(l);
    return () => this.listeners.splice(this.listeners.indexOf(l) >>> 0, 1);
  }

  send(m: ToServer): void {
    const copy = JSON.parse(JSON.stringify(m)) as ToServer;
    this.sent.push(copy);
    if (copy.t === 'inputs') this.to?.say(copy);
  }

  close(): void {
    this.closed++;
  }

  say(m: ToClient): void {
    for (const l of [...this.listeners]) l(m);
  }

  of<T extends ToServer['t']>(t: T): Extract<ToServer, { t: T }>[] {
    return this.sent.filter((m): m is Extract<ToServer, { t: T }> => m.t === t);
  }
}

/** A seat as the page is one: its match made from the setup, attached, its own ticks played by the computer. */
function seat(n: number, start: { inputs: readonly InputChange[]; known: number } = { inputs: [], known: 0 }, clock = { now: 0 }): { o: OnlineMatch; wire: Wire; brain: Brain; lost: Lost[]; clock: { now: number } } {
  const wire = new Wire();
  const o = new OnlineMatch('K7QF', n, wire, SETUP, start, { here: [true, true], names: ['Ana', 'Rui'] }, () => clock.now);
  const lost: Lost[] = [];
  o.onLost = (why) => lost.push(why);
  return { o, wire, brain: new Brain(SKILLS[1], 100 + n), lost, clock };
}

/** Both seats step as far as they can, a frame at a time, until both are at `ticks`. */
function play(a: ReturnType<typeof seat>, b: ReturnType<typeof seat>, ticks: number): void {
  for (let frame = 0; frame < ticks * 4 && ((a.o.lock?.tick ?? 0) < ticks || (b.o.lock?.tick ?? 0) < ticks); frame++) {
    for (const s of [a, b]) {
      const l = s.o.lock;
      if (!l) continue;
      for (let k = 0; k < 8 && l.tick < ticks; k++) if (!s.o.step(l.own ? s.brain.next(l.match) : NO_INPUT)) break;
      s.o.flush();
      // (at the end of the test's ticks, what is left goes too: the game sends it as its turn goes on)
      const rest = l.tick >= ticks ? l.batch(true) : null;
      if (rest) s.wire.send(rest);
    }
  }
}

describe('an online match, as a seat has it', () => {
  it('two seats play the same match, each giving its own turns, and send their checkpoints', () => {
    const a = seat(0);
    const b = seat(1);
    a.wire.to = b.wire;
    b.wire.to = a.wire;
    a.o.attach(setUp(SETUP).match);
    b.o.attach(setUp(SETUP).match);
    // (each told the room its match is made, once)
    expect([a.wire.of('ready').length, b.wire.of('ready').length]).toEqual([1, 1]);
    expect([a.o.watching, b.o.watching]).toEqual([false, true]);
    play(a, b, 1800);
    expect([a.o.lock?.tick, b.o.lock?.tick]).toEqual([1800, 1800]);
    expect(a.o.lock?.digests).toEqual(b.o.lock?.digests);
    expect(a.o.lock?.match.turnNumber).toBeGreaterThan(1);
    expect(a.wire.of('check').map((c) => c.tick)).toEqual(Array.from({ length: 1800 / EVERY }, (_, i) => (i + 1) * EVERY));
    expect(a.wire.of('check').map((c) => c.digest)).toEqual(a.o.lock?.digests);
    expect([a.lost, b.lost]).toEqual([[], []]);
  });

  it('a seat that comes back plays every input so far first, and sends no checkpoint of those again', () => {
    const a = seat(0);
    const b = seat(1);
    a.wire.to = b.wire;
    b.wire.to = a.wire;
    a.o.attach(setUp(SETUP).match);
    b.o.attach(setUp(SETUP).match);
    play(a, b, 900);
    // (the room's inputs so far, as it gives them to one that comes back)
    const known = 900;
    const back = seat(1, { inputs: [...(a.o.lock?.history ?? [])], known });
    let stepped = 0;
    back.o.attach(setUp(SETUP).match, () => stepped++);
    expect(stepped).toBe(known);
    expect(back.o.lock?.tick).toBe(known);
    expect(back.o.lock?.digests).toEqual(a.o.lock?.digests);
    back.o.flush();
    expect(back.wire.of('check')).toEqual([]);
    expect(back.wire.of('ready').length).toBe(1);
    // (and it plays on with the first, the same)
    a.wire.to = back.wire;
    back.wire.to = a.wire;
    play(a, back, 1500);
    expect(back.o.lock?.digests).toEqual(a.o.lock?.digests);
    expect(back.wire.of('check').map((c) => c.tick)).toEqual(Array.from({ length: (1500 - known) / EVERY }, (_, i) => known + (i + 1) * EVERY));
    expect(back.lost).toEqual([]);
  });

  it('batches that come before the match is made wait for it', () => {
    const b = seat(1);
    b.wire.say({ t: 'inputs', from: 0, upTo: 6, changes: [[2, { move: 1 }]] });
    b.wire.say({ t: 'inputs', from: 6, upTo: 12, changes: [] });
    expect(b.o.lock).toBeNull();
    expect(b.o.step(NO_INPUT)).toBe(false);
    b.o.attach(setUp(SETUP).match);
    expect(b.o.lock?.knownUpTo).toBe(12);
    expect(b.lost).toEqual([]);
    for (let i = 0; i < 12; i++) expect(b.o.step(NO_INPUT)).toBe(true);
    // (the next tick is the other's, and has not come)
    expect(b.o.step(NO_INPUT)).toBe(false);
  });

  it('a batch that does not follow on loses the place: told once, and nothing more is taken or sent', () => {
    const b = seat(1);
    b.o.attach(setUp(SETUP).match);
    b.wire.say({ t: 'inputs', from: 30, upTo: 36, changes: [] });
    expect(b.lost).toEqual(['place']);
    expect(b.o.live).toBe(false);
    b.wire.say({ t: 'inputs', from: 0, upTo: 6, changes: [] });
    b.wire.say({ t: 'desync', tick: 60, seat: 1 });
    b.wire.onLost?.();
    expect(b.lost).toEqual(['place']);
    expect([b.o.lock?.knownUpTo, b.o.desync]).toEqual([0, -1]);
    const sent = b.wire.sent.length;
    b.o.flush();
    b.o.hold('paused', 10);
    expect(b.wire.sent.length).toBe(sent);
    // (an early batch that does not follow on, the same, and the room is not told the seat is ready)
    const c = seat(1);
    c.wire.say({ t: 'inputs', from: 6, upTo: 12, changes: [] });
    c.o.attach(setUp(SETUP).match);
    expect(c.lost).toEqual(['place']);
    expect(c.wire.of('ready')).toEqual([]);
  });

  it('the server playing this seat loses the seat; playing another only shows', () => {
    const a = seat(0);
    a.o.attach(setUp(SETUP).match);
    a.wire.say({ t: 'standIn', seat: 1, on: true });
    expect([a.o.standIn, a.lost]).toEqual([[false, true], []]);
    a.wire.say({ t: 'standIn', seat: 1, on: false });
    expect(a.o.standIn).toEqual([false, false]);
    a.wire.say({ t: 'standIn', seat: 0, on: true });
    expect(a.lost).toEqual(['seat']);
  });

  it('a connection that goes is told; one closed on purpose is not, and listens no more', () => {
    const a = seat(0);
    a.wire.onLost?.();
    expect(a.lost).toEqual(['connection']);
    // (lost, it is still closed when the page puts it away)
    a.o.close();
    expect([a.wire.closed, a.wire.listeners.length, a.wire.onLost]).toEqual([1, 0, null]);
    const b = seat(1);
    b.o.close();
    b.o.close();
    expect([b.wire.closed, b.wire.listeners.length, b.wire.onLost, b.lost]).toEqual([1, 0, null, []]);
    expect(b.o.live).toBe(false);
  });

  it('tells its hold when it changes, and once a second while it lasts', () => {
    const a = seat(0);
    a.o.attach(setUp(SETUP).match);
    a.o.hold(null, 0);
    expect(a.wire.of('hold')).toEqual([]);
    a.o.hold('reading', 12.34);
    a.clock.now = 400;
    a.o.hold('reading', 11.9);
    a.clock.now = 1100;
    a.o.hold('reading', 11.2);
    a.o.hold('paused', 30);
    a.o.hold(null, 0);
    a.o.hold(null, 0);
    expect(a.wire.of('hold').map((h) => [h.why, h.left])).toEqual([['reading', 12.3], ['reading', 11.2], ['paused', 30], [null, 0]]);
  });

  it('says how the match stands', () => {
    const a = seat(0);
    expect(a.o.status(null, HASH)).toEqual({ text: 'Room K7QF', warn: false });
    a.o.attach(setUp(SETUP).match);
    expect(a.o.status(null, HASH)).toEqual({ text: 'Room K7QF · Ana vs Rui · your turn', warn: false });
    expect(a.o.status(41.2, HASH).text).toBe('Room K7QF · Ana vs Rui · your turn · paused: 42 s left');
    expect(a.o.status(0, HASH).text).toBe('Room K7QF · Ana vs Rui · your turn · no pause left: your turn goes on');
    expect(a.o.status(null, 'other')).toEqual({ text: 'Room K7QF · Ana vs Rui · your turn · another version of the game', warn: true });
    a.wire.say({ t: 'desync', tick: 120, seat: 0 });
    expect(a.o.status(null, HASH)).toEqual({ text: 'Room K7QF · Ana vs Rui · your turn · out of step since tick 120', warn: true });
    // ---- the seat that watches
    const b = seat(1);
    b.o.attach(setUp(SETUP).match);
    expect(b.o.status(null, HASH).text).toBe('Room K7QF · Ana vs Rui · waiting for Ana…');
    b.wire.say({ t: 'inputs', from: 0, upTo: 6, changes: [] });
    expect(b.o.status(30, HASH).text).toBe("Room K7QF · Ana vs Rui · Ana's turn");
    b.wire.say({ t: 'held', seat: 0, why: 'reading', left: 12 });
    b.clock.now = 2500;
    expect(b.o.status(null, HASH).text).toBe('Room K7QF · Ana vs Rui · Ana is reading · 10 s left');
    b.wire.say({ t: 'held', seat: 0, why: null, left: 0 });
    b.wire.say({ t: 'presence', here: [false, true], names: ['', 'Rui'] });
    expect(b.o.status(null, HASH)).toEqual({ text: 'Room K7QF · Red vs Rui · the Red player is away', warn: true });
    b.wire.say({ t: 'standIn', seat: 0, on: true });
    expect(b.o.status(null, HASH).text).toBe('Room K7QF · Red vs Rui · the Red player is away: the computer plays for them');
  });

  it("passes on the server's result and goals for its own seat", () => {
    const a = seat(0);
    const said: string[] = [];
    a.o.onResult = (text) => said.push(text);
    a.o.onGoal = (g) => said.push(g.text);
    const goal = { id: 'g', kind: 'daily', text: 'Win a match', value: 1, need: 1, done: true, reward: null };
    a.wire.say({ t: 'goal', goal });
    a.wire.say({ t: 'result', id: 1, ranked: false, players: [{ seat: 1, place: 1, xp: 0, ratings: {} }] });
    a.wire.say({ t: 'result', id: 1, ranked: false, players: [{ seat: 0, place: 2, xp: 30, ratings: {} }, { seat: 1, place: 1, xp: 0, ratings: {} }] });
    expect(said).toEqual(['Win a match', 'Place 2 of 2 · not ranked · +30 xp on your account']);
  });
});

describe("the server's result, in words", () => {
  const result = (over: Partial<Result>): Result => ({ t: 'result', id: 7, ranked: true, players: [{ seat: 0, place: 1, xp: 0, ratings: { all: { before: 1500, after: 1512 } } }, { seat: 1, place: 2, xp: 0, ratings: { all: { before: 1500, after: 1488 } } }], ...over });

  it('says the place, the rating and the experience', () => {
    expect(resultText(result({}), 0)).toBe('Won · rating 1500 → 1512 (+12)');
    expect(resultText(result({}), 1)).toBe('Place 2 of 2 · rating 1500 → 1488 (-12)');
    expect(resultText(result({}), 2)).toBeNull();
  });

  it('says the goals it moved, the ones done first', () => {
    const goals = [
      { id: 'a', kind: 'daily', text: 'Hit three bugs', value: 2, need: 3, done: false, reward: null },
      { id: 'b', kind: 'weekly', text: 'Win a match', value: 1, need: 1, done: true, reward: { kind: 'boon', id: 'x', text: 'Double experience' } },
    ];
    expect(resultText(result({ ranked: false, goals }), 0)).toBe('Won · not ranked\nGoals: ✓ Win a match (Double experience) · Hit three bugs 2/3');
  });
});

describe('taking a seat', () => {
  /** A door as `NetClient` is one, answering as a room would. */
  class Door extends Wire implements RoomDoor {
    readonly url = 'ws://game.test:8787';
    asked: unknown[] = [];
    opened = 0;
    constructor(private readonly refuse = '') {
      super();
    }
    open(): Promise<void> {
      this.opened++;
      return Promise.resolve();
    }
    next<T>(pick: (m: ToClient) => T | null | undefined): Promise<T> {
      return new Promise((resolve, reject) => {
        const off = this.on((m) => {
          if (m.t === 'error') return void (off(), reject(new Error(m.message)));
          const v = pick(m);
          if (v === null || v === undefined) return;
          off();
          resolve(v);
        });
      });
    }
    join(...args: unknown[]): Promise<{ seat: number; token: string }> {
      this.asked = args;
      if (this.refuse) {
        this.say({ t: 'error', message: this.refuse });
        return Promise.reject(new Error(this.refuse));
      }
      return Promise.resolve({ seat: 1, token: 'new-token' });
    }
  }
  const tab = (): { store: Map<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } => {
    const store = new Map<string, string>();
    return { store, getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) };
  };

  it('gives the token this tab kept, keeps the new one, and makes the match when the room starts', async () => {
    const door = new Door();
    const t = tab();
    t.setItem('room:http://game.test:8787:K7QF', 'old-token');
    const s = await sit(door, 'K7QF', { name: 'Rui', growths: {}, session: 'sess' }, t);
    expect(door.asked).toEqual(['K7QF', 'Rui', 'old-token', {}, undefined, 'sess']);
    expect(t.getItem('room:http://game.test:8787:K7QF')).toBe('new-token');
    expect([s.code, s.seat]).toEqual(['K7QF', 1]);
    door.say({ t: 'presence', here: [true, true], names: ['Ana', 'Rui'] });
    door.say({ t: 'start', setup: SETUP, inputs: [], known: 0 });
    const o = await s.match;
    expect([o.code, o.seat, o.names, o.here]).toEqual(['K7QF', 1, ['Ana', 'Rui'], [true, true]]);
    // (a batch that comes right after the start is not lost)
    door.say({ t: 'inputs', from: 0, upTo: 6, changes: [] });
    o.attach(setUp(SETUP).match);
    expect(o.lock?.knownUpTo).toBe(6);
  });

  it('throws what the room said when it cannot be entered', async () => {
    const door = new Door('room K7QF is full');
    await expect(sit(door, 'K7QF', { name: 'Rui', growths: {} }, tab())).rejects.toThrow('room K7QF is full');
  });
});

describe('the online glue', () => {
  it('knows no screen: no DOM, no render, no UI', () => {
    const code = readFileSync('src/online/onlineMatch.ts', 'utf8');
    const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(stripped.match(/\b(document|window|location|sessionStorage|localStorage)\./)).toBeNull();
    const imports = [...code.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(imports.filter((i) => /three|\/(render|ui|input|audio|data|debug|workers)\//.test(i))).toEqual([]);
  });
});
