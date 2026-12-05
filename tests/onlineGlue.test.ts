import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { NO_INPUT } from '../src/game/match';
import { TUNING } from '../src/game/tuning';
import { createLobby, reduce, SYSTEM, viewOf, type Lobby, type LobbyAction, type LobbyResult } from '../src/net/lobby';
import type { RoomState, ToClient2 } from '../src/net/protocol2';
import { OnlineMatch, resultText, seen, teamOf, type Lost, type MatchSays, type Result, type RoomWire } from '../src/online/onlineMatch';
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
  readonly sent: MatchSays[] = [];
  readonly listeners: ((m: ToClient2) => void)[] = [];
  /** Where its inputs go (the other seat, as the room passes them on). */
  to: Wire | null = null;

  on(l: (m: ToClient2) => void): () => void {
    this.listeners.push(l);
    return () => this.listeners.splice(this.listeners.indexOf(l) >>> 0, 1);
  }

  send(m: MatchSays): void {
    const copy = JSON.parse(JSON.stringify(m)) as MatchSays;
    this.sent.push(copy);
    if (copy.t === 'inputs') this.to?.say(copy);
  }

  say(m: ToClient2): void {
    for (const l of [...this.listeners]) l(m);
  }

  of<T extends MatchSays['t']>(t: T): Extract<MatchSays, { t: T }>[] {
    return this.sent.filter((m): m is Extract<MatchSays, { t: T }> => m.t === t);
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
    expect([a.wire.of('loaded').length, b.wire.of('loaded').length]).toEqual([1, 1]);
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
    expect(back.wire.of('loaded').length).toBe(1);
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
    expect(b.lost).toEqual(['place']);
    expect([b.o.lock?.knownUpTo, b.o.desync]).toEqual([0, -1]);
    const sent = b.wire.sent.length;
    b.o.flush();
    b.o.hold('paused', 10);
    expect(b.wire.sent.length).toBe(sent);
    // (an early batch that does not follow on, the same, and the room is not told the seat's match is made)
    const c = seat(1);
    c.wire.say({ t: 'inputs', from: 6, upTo: 12, changes: [] });
    c.o.attach(setUp(SETUP).match);
    expect(c.lost).toEqual(['place']);
    expect(c.wire.of('loaded')).toEqual([]);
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

  it('put away, it listens no more and says no more; the connection is not its own to close', () => {
    const b = seat(1);
    b.o.attach(setUp(SETUP).match);
    b.o.close();
    b.o.close();
    expect([b.wire.listeners.length, b.lost, b.o.live]).toEqual([0, [], false]);
    const sent = b.wire.sent.length;
    b.o.flush();
    b.o.hold('paused', 10);
    expect(b.wire.sent.length).toBe(sent);
    expect('close' in b.wire).toBe(false);
  });

  it('a match that is over sends what is left of its ticks at once, and nothing after', () => {
    const a = seat(0);
    const m = setUp(SETUP).match;
    a.o.attach(m);
    for (let k = 0; k < 3; k++) a.o.step(NO_INPUT);
    a.o.flush();
    expect(a.wire.of('inputs')).toEqual([]);
    (m as { phase: string }).phase = 'over';
    a.o.flush();
    expect(a.wire.of('inputs').map((i) => [i.from, i.upTo])).toEqual([[0, 3]]);
    // (the page steps on under the end screen: the room, which has its end, hears no more of it)
    for (let frame = 0; frame < 20; frame++) {
      a.o.step(NO_INPUT);
      a.o.flush();
      a.o.hold('reading', 3);
    }
    expect(a.wire.of('inputs').length).toBe(1);
    expect(a.wire.of('hold')).toEqual([]);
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
    // (nothing of the other's to play: for a moment that is only the gap between two batches, so the line holds; then it waits)
    expect(b.o.status(null, HASH).text).toBe("Room K7QF · Ana vs Rui · Ana's turn");
    b.clock.now += 1400;
    expect(b.o.status(null, HASH).text).toBe("Room K7QF · Ana vs Rui · Ana's turn");
    b.clock.now += 200;
    expect(b.o.status(null, HASH).text).toBe('Room K7QF · Ana vs Rui · waiting for Ana…');
    b.wire.say({ t: 'inputs', from: 0, upTo: 6, changes: [] });
    expect(b.o.status(30, HASH).text).toBe("Room K7QF · Ana vs Rui · Ana's turn");
    b.wire.say({ t: 'held', seat: 0, why: 'reading', left: 12 });
    b.clock.now += 2500;
    expect(b.o.status(null, HASH).text).toBe('Room K7QF · Ana vs Rui · Ana is reading · 10 s left');
    b.wire.say({ t: 'held', seat: 0, why: null, left: 0 });
    b.o.seen({ here: [false, true], names: ['', 'Rui'] });
    expect(b.o.status(null, HASH)).toEqual({ text: 'Room K7QF · Red vs Rui · the Red player is away', warn: true });
    b.wire.say({ t: 'standIn', seat: 0, on: true });
    expect(b.o.status(null, HASH).text).toBe('Room K7QF · Red vs Rui · the Red player is away: the computer plays for them');
  });

  it('says whose turn it is among three and four seats, and the computer by its name', () => {
    const four: MatchSetup = { ...SETUP, teams: [...SETUP.teams, { name: 'Green', species: 'spider', color: 0, size: 2 }, { name: 'Yellow', species: 'cockroach', color: 0, size: 2 }] };
    const wire = new Wire();
    const o = new OnlineMatch('K7QF', 2, wire, four, { inputs: [], known: 0 }, { here: [true, true, true, true], names: ['Ana', 'Rui', 'Eva', 'Computer'] }, () => 0);
    o.attach(setUp(four).match);
    wire.say({ t: 'inputs', from: 0, upTo: 6, changes: [] });
    expect(o.status(null, HASH).text).toBe("Room K7QF · Ana vs Rui vs Eva vs Computer · Ana's turn");
    wire.say({ t: 'standIn', seat: 3, on: true });
    expect(o.standIn).toEqual([false, false, false, true]);
  });

  it('a ranked match that waits for a player says for whom and how long; ended by a leave, it steps no more (D64)', () => {
    const wire = new Wire();
    const o = new OnlineMatch('K7QF', 0, wire, SETUP, { inputs: [], known: 0 }, { here: [true, true], names: ['Ana', 'Rui'] }, () => 0, () => 100_000);
    o.attach(setUp(SETUP).match);
    // (the other lost the connection: said in steps of 5 s, as the server's clock has it)
    o.seen({ here: [true, false], names: ['Ana', 'Rui'] });
    wire.say({ t: 'waiting', seat: 1, until: 157_000 });
    expect(o.waiting).toEqual([null, 60]);
    expect(o.status(null, HASH)).toEqual({ text: 'Room K7QF · Ana vs Rui · Rui lost the connection: the match waits for them, up to 60 s', warn: true });
    // (there, and silent)
    o.seen({ here: [true, true], names: ['Ana', 'Rui'] });
    wire.say({ t: 'waiting', seat: 1, until: 112_000 });
    expect(o.status(null, HASH).text).toBe('Room K7QF · Ana vs Rui · Rui is not playing: the match waits for them, up to 15 s');
    // (this side itself)
    wire.say({ t: 'waiting', seat: 1, until: null });
    wire.say({ t: 'waiting', seat: 0, until: 130_000 });
    expect(o.status(null, HASH).text).toBe('Room K7QF · Ana vs Rui · the match waits for you, up to 30 s: play, or it ends as your leave');
    wire.say({ t: 'waiting', seat: 0, until: null });
    expect(o.status(null, HASH).text).toBe('Room K7QF · Ana vs Rui · your turn');
    // (a seat the match does not have is not taken)
    wire.say({ t: 'waiting', seat: 7, until: 130_000 });
    expect(o.waiting).toEqual([null, null]);
    // ---- the server ends it by the other's leave: the game here is not over, and nothing more is stepped or sent
    expect(o.step(NO_INPUT)).toBe(true);
    wire.say({ t: 'waiting', seat: 1, until: 130_000 });
    wire.say({ t: 'result', id: 1, ranked: true, ended: 'left', next: 0, players: [{ seat: 0, place: 1, xp: 0, rated: true, ratings: {} }, { seat: 1, place: 2, xp: 0, rated: true, left: 'gone', ratings: {} }] });
    expect([o.left, o.waiting]).toEqual([true, [null, null]]);
    expect(o.step(NO_INPUT)).toBe(false);
    const sent = wire.sent.length;
    o.flush();
    o.hold('paused', 10);
    expect(wire.sent.length).toBe(sent);
  });

  it('passes on a goal of its own', () => {
    const a = seat(0);
    const said: string[] = [];
    a.o.onGoal = (g) => said.push(g.text);
    a.wire.say({ t: 'goal', goal: { id: 'g', kind: 'daily', text: 'Win a match', value: 1, need: 1, done: true, reward: null } });
    expect(said).toEqual(['Win a match']);
  });
});

describe("a room's seats as a match's teams", () => {
  const ok = (r: LobbyResult): Lobby => {
    if (!r.ok) throw new Error(r.code);
    return r.lobby;
  };
  /** A room of three seats: Ana, Rui, and the computer on the third. */
  function room(): RoomState {
    let l = ok(createLobby({ code: 'K7QF', options: { teams: 3 } }, { key: 'g:ana', name: 'Ana', guest: true, confirmed: false }, 0, { seed: 7 }));
    const act = (who: number, a: LobbyAction): void => void (l = ok(reduce(l, who, a, 0)));
    act(SYSTEM, { t: 'join', who: { key: 'g:rui', name: 'Rui', guest: true, confirmed: false } });
    act(l.host, { t: 'slot', slot: 2, set: { computer: 'normal' } });
    return viewOf(l, l.host);
  }

  it('names who plays each team, and says who is there', () => {
    const s = room();
    const teams = seen(s);
    expect(teams).toEqual({ names: ['Ana', 'Rui', 'Computer'], here: [true, true, true] });
    const ana = s.members.find((m) => m.name === 'Ana');
    const rui = s.members.find((m) => m.name === 'Rui');
    expect([teamOf(s, ana?.id ?? -9), teamOf(s, rui?.id ?? -9), teamOf(s, 99)]).toEqual([0, 1, -1]);
  });

  it('a player who left keeps the name the match began with', () => {
    const s = room();
    const gone: RoomState = { ...s, slots: s.slots.map((q, i) => (i === 1 ? { ...q, state: 'open' as const, member: undefined } : q)) };
    const now = seen(gone, seen(s).names);
    expect([now.names[1], now.here[1]]).toEqual(['Rui', false]);
  });
});

describe("the server's result, in words", () => {
  const result = (over: Partial<Result>): Result => ({ t: 'result', id: 7, ranked: true, ended: 'over', next: 3, players: [{ seat: 0, place: 1, xp: 0, rated: true, ratings: { all: { before: 1500, after: 1512 } } }, { seat: 1, place: 2, xp: 0, rated: true, ratings: { all: { before: 1500, after: 1488 } } }], ...over });

  it('says the place, the rating and the experience', () => {
    expect(resultText(result({}), 0)).toBe('Won · rating 1500 → 1512 (+12)');
    expect(resultText(result({}), 1)).toBe('Place 2 of 2 · rating 1500 → 1488 (-12)');
    expect(resultText(result({}), 2)).toBeNull();
  });

  it('a match ended by a leave: who left, who wins, and what was not rated and why (D36, D38, D64)', () => {
    const left = (how: 'leave' | 'gone' | 'desync', more: Partial<Result['players'][number]> = {}): Result =>
      result({ ended: 'left', players: [{ seat: 0, place: 1, xp: 0, rated: true, ratings: { all: { before: 1500, after: 1512 } }, ...more }, { seat: 1, place: 2, xp: 0, rated: true, left: how, ratings: { all: { before: 1500, after: 1488 } } }] });
    expect(resultText(left('leave'), 0, ['Ana', 'Rui'])).toBe('Rui left the match: you win · rating 1500 → 1512 (+12)');
    expect(resultText(left('gone'), 0)).toBe('The other player left the match: you win · rating 1500 → 1512 (+12)');
    expect(resultText(left('leave'), 1)).toBe('You left the match: it is a loss · rating 1500 → 1488 (-12)');
    expect(resultText(left('gone'), 1)).toBe('You were away too long: the match ended as a loss · rating 1500 → 1488 (-12)');
    expect(resultText(left('desync'), 1)).toMatch(/^Your game went out of step twice\. The match was ended as a loss for you\..*a fault of ours\. · rating 1500 → 1488/);
    // (left too early: the stayer's rating stays, and that is said)
    expect(resultText(left('leave', { rated: false, why: 'early-leave', ratings: { all: { before: 1500, after: 1500 } } }), 0, ['Ana', 'Rui'])).toBe('Rui left the match: you win · rating 1500 · your rating stays: the match was left too early to count');
    // (the day's games against this player are played; nobody was there at the end)
    expect(resultText(result({ players: [{ seat: 0, place: 1, xp: 0, rated: false, why: 'daily-cap', ratings: { all: { before: 1500, after: 1500 } } }] }), 0)).toBe("Won · rating 1500 · not rated: today's rated games against this player are played");
    expect(resultText(result({ ended: 'left', players: [{ seat: 0, place: 2, xp: 0, rated: false, why: 'no-result', left: 'gone', ratings: {} }, { seat: 1, place: 2, xp: 0, rated: false, why: 'no-result', left: 'gone', ratings: {} }] }), 0)).toBe('You were away too long: the match ended as a loss · no result: not rated');
  });

  it('a guest is told what the match is worth, and how it becomes theirs (D65)', () => {
    expect(resultText(result({ ranked: false, players: [{ seat: 0, place: 1, xp: 0, rated: false, would: { xp: 140 }, ratings: {} }] }), 0)).toBe('Won · not ranked\nThis match is worth 140 experience. Create an account, or sign in, and it is yours, with any goals it moves.');
  });

  it('says the goals it moved, the ones done first', () => {
    const goals = [
      { id: 'a', kind: 'daily', text: 'Hit three bugs', value: 2, need: 3, done: false, reward: null },
      { id: 'b', kind: 'weekly', text: 'Win a match', value: 1, need: 1, done: true, reward: { kind: 'boon', id: 'x', text: 'Double experience' } },
    ];
    expect(resultText(result({ ranked: false, goals }), 0)).toBe('Won · not ranked\nGoals: ✓ Win a match (Double experience) · Hit three bugs 2/3');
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
