import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { NO_INPUT } from '../src/game/match';
import { computerGrowth } from '../src/game/progress';
import { RULE, TUNING } from '../src/game/tuning';
import { PauseReserve } from '../src/ui/pause';
import { Lockstep } from '../src/net/lockstep';
import { isCode, PROTOCOL, readToServer, type ToClient, type ToServer } from '../src/net/protocol';
import { EVERY, setUp, type MatchSetup } from '../src/sim';
import { GONE_MS, LOAD_MS, MatchRun, STALL_MS, type RunRoom } from '../server/matchRun';
import type { Peer, Room, Seat } from '../server/room';
import { Rooms } from '../server/rooms';

const SETUP: MatchSetup = {
  scenario: 'pc-case',
  size: [3, 2, 3],
  seed: 9,
  teams: [
    { name: 'Red', species: 'ant', color: 0, size: 2, growth: computerGrowth('ant', 3) },
    { name: 'Blue', species: 'bee', color: 0, size: 2, growth: computerGrowth('bee', 1) },
  ],
  rules: { turnSeconds: 12, wind: 1 },
  tuning: { version: 0, changed: {}, hash: TUNING.defaults().hash },
  fresh: true,
};

/** A client as the game is one: its own match, stepped in lockstep; its own ticks played by the computer. */
class Client {
  readonly inbox: ToClient[] = [];
  seat = -1;
  token = '';
  code = '';
  lock: Lockstep | null = null;
  brain: Brain | null = null;
  refused: string[] = [];
  desync = -1;
  standIn: [number, boolean][] = [];
  private sentChecks = 0;
  readonly peer: Peer = { send: (m) => this.inbox.push(JSON.parse(JSON.stringify(m)) as ToClient) };

  constructor(
    private readonly rooms: Rooms,
    readonly name: string,
  ) {}

  say(m: ToServer): void {
    this.rooms.hear(this.peer, JSON.stringify(m));
  }

  /** Read what came. */
  read(): void {
    for (const m of this.inbox.splice(0)) {
      if (m.t === 'seat') [this.seat, this.token, this.code] = [m.seat, m.token, m.code];
      else if (m.t === 'start') {
        const { match } = setUp(m.setup);
        this.lock = new Lockstep(match, this.seat);
        this.brain = new Brain(SKILLS[1], 100 + this.seat);
        if (m.known > 0) this.lock.take({ t: 'inputs', from: 0, upTo: m.known, changes: m.inputs });
      } else if (m.t === 'inputs') expect(this.lock?.take(m), `batch ${m.from}..${m.upTo} at tick ${this.lock?.tick} known ${this.lock?.knownUpTo} own ${this.lock?.own}`).toBe(true);
      else if (m.t === 'refused') this.refused.push(m.why);
      else if (m.t === 'desync' && this.desync < 0) this.desync = m.tick;
      else if (m.t === 'standIn') this.standIn.push([m.seat, m.on]);
    }
  }

  /** Up to `n` ticks, as far as it can; then send what is due. */
  play(n: number): void {
    const l = this.lock;
    if (!l) return;
    for (let k = 0; k < n && l.ready; k++) l.step(l.tick < l.knownUpTo || !l.own ? NO_INPUT : (this.brain as Brain).next(l.match));
    // (at the end of the test's ticks, what is left goes too: the game sends it when its turn ends)
    const b = l.batch(n === 0);
    if (b) this.say(b);
    for (; this.sentChecks < l.digests.length; this.sentChecks++) this.say({ t: 'check', tick: (this.sentChecks + 1) * EVERY, digest: l.digests[this.sentChecks] });
  }
}

/** Two clients in a room, playing until both reach `ticks`. */
function playOut(rooms: Rooms, a: Client, b: Client, ticks: number, each = (_n: number): void => {}): void {
  for (let n = 0; n < ticks * 4 && ((a.lock?.tick ?? 0) < ticks || (b.lock?.tick ?? 0) < ticks); n++) {
    a.read();
    b.read();
    a.play(Math.max(0, Math.min(8, ticks - (a.lock?.tick ?? 0))));
    b.play(Math.max(0, Math.min(8, ticks - (b.lock?.tick ?? 0))));
    each(n);
  }
  a.read();
  b.read();
}

const room = (): { rooms: Rooms; a: Client; b: Client } => {
  const rooms = new Rooms();
  const a = new Client(rooms, 'Ana');
  const b = new Client(rooms, 'Rui');
  a.say({ t: 'create', protocol: PROTOCOL, name: a.name, setup: SETUP });
  a.read();
  expect(isCode(a.code)).toBe(true);
  b.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: b.name, growths: { bee: computerGrowth('bee', 2), ant: computerGrowth('ant', 9) } });
  a.read();
  b.read();
  return { rooms, a, b };
};

describe('the protocol', () => {
  it('takes only what is well formed', () => {
    expect(readToServer('nonsense')).toBe(null);
    expect(readToServer(JSON.stringify({ t: 'join', protocol: PROTOCOL, code: 'ab' }))).toBe(null);
    expect(readToServer(JSON.stringify({ t: 'join', protocol: 0, code: 'K7QF' }))).toBe(null);
    expect(readToServer(JSON.stringify({ t: 'inputs', from: 5, upTo: 3, changes: [] }))).toBe(null);
    expect(readToServer(JSON.stringify({ t: 'inputs', from: 0, upTo: 9, changes: [[4, {}], [2, {}]] }))).toBe(null);
    expect(readToServer(JSON.stringify({ t: 'inputs', from: 0, upTo: 9, changes: [[2, { move: 1 }]] }))).toEqual({ t: 'inputs', from: 0, upTo: 9, changes: [[2, { move: 1 }]] });
  });
});

describe('a room', () => {
  it('two clients play the same match as the server, tick for tick, each giving its own turns', () => {
    const { rooms, a, b } = room();
    expect([a.seat, b.seat]).toEqual([0, 1]);
    // (the second team plays with what its player brought)
    expect(rooms.byCode.get(a.code)?.run?.lock?.match.teams[1].growth?.level).toBe(2);
    playOut(rooms, a, b, 2400);
    const server = rooms.byCode.get(a.code)?.run?.lock as Lockstep;
    expect([a.lock?.tick, b.lock?.tick]).toEqual([2400, 2400]);
    expect(a.lock?.digests).toEqual(server.digests.slice(0, 40));
    expect(b.lock?.digests).toEqual(a.lock?.digests);
    // (both turns were played: more than one team gave inputs)
    expect(a.lock?.match.turnNumber).toBeGreaterThan(2);
    expect([a.desync, b.desync, a.refused, b.refused]).toEqual([-1, -1, [], []]);
  });

  it('a batch for ticks that are not the sender\'s turn is refused, and not passed on', () => {
    const { rooms, a, b } = room();
    // (the first turn is the first team's: the second sends ticks of its own)
    b.say({ t: 'inputs', from: 0, upTo: 30, changes: [[0, { move: 1 }]] });
    b.read();
    a.read();
    expect(b.refused.length).toBe(1);
    expect(rooms.byCode.get(a.code)?.run?.lock?.tick).toBe(0);
    expect(a.lock?.knownUpTo).toBe(0);
  });

  it('one that comes back with its token takes its seat again, gets every input so far, and plays on the same', () => {
    const { rooms, a, b } = room();
    playOut(rooms, a, b, 900);
    rooms.gone(b.peer);
    const back = new Client(rooms, 'Rui');
    back.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: 'Rui', token: b.token });
    back.read();
    expect(back.seat).toBe(1);
    // (it catches up with every input the server has, then plays on)
    playOut(rooms, a, back, 1800);
    expect(back.lock?.digests).toEqual(a.lock?.digests);
    expect(back.desync).toBe(-1);
    // (a stranger with no token finds the room full)
    const c = new Client(rooms, 'Eva');
    c.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: 'Eva' });
    expect(c.inbox.some((m) => m.t === 'error' && /full/.test(m.message))).toBe(true);
  });

  it('a checkpoint sent ahead of ticks that never came (the connection went first) is not held against the seat that comes back', () => {
    const { rooms, a, b } = room();
    playOut(rooms, a, b, 30);
    // (its page stepped on to a checkpoint and sent it, but not yet the last ticks before it; then its connection went)
    a.say({ t: 'check', tick: EVERY, digest: 'deadbeef' });
    rooms.gone(a.peer);
    const back = new Client(rooms, 'Ana');
    back.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: 'Ana', token: a.token });
    back.read();
    b.read();
    expect(back.seat).toBe(0);
    playOut(rooms, back, b, 300);
    expect([back.desync, b.desync, rooms.byCode.get(a.code)?.run?.desync]).toEqual([-1, -1, -1]);
    expect(back.lock?.digests).toEqual(rooms.byCode.get(a.code)?.run?.lock.digests.slice(0, back.lock?.digests.length));
  });

  it('a client whose match goes another way is told, at its checkpoint', () => {
    const { rooms, a, b } = room();
    let pushed = false;
    playOut(rooms, a, b, 1200, () => {
      // (something only this client's match has: a bug moved by hand)
      if (!pushed && (b.lock?.tick ?? 0) > 300) {
        const bug = b.lock?.match.units[0].bug;
        if (bug) bug.x += 0.5;
        pushed = true;
      }
    });
    expect(b.desync).toBeGreaterThan(300);
    expect(b.desync % EVERY).toBe(0);
    expect(rooms.byCode.get(a.code)?.run?.desync).toBe(b.desync);
  });

  it('rooms nobody is in are cleared', () => {
    const { rooms, a, b } = room();
    rooms.gone(a.peer);
    rooms.sweep(0);
    expect(rooms.size).toBe(1);
    rooms.gone(b.peer);
    rooms.sweep(1000, Date.now() + 2000);
    expect(rooms.size).toBe(0);
  });
});

describe('a room of four', () => {
  it('a seat each; the match starts with the fourth; all play the same as the server', () => {
    const rooms = new Rooms();
    const four: MatchSetup = {
      ...SETUP,
      teams: [
        { name: 'Red', species: 'ant', color: 0, size: 1, growth: computerGrowth('ant', 1) },
        { name: 'Blue', species: 'bee', color: 0, size: 1, growth: computerGrowth('bee', 1) },
        { name: 'Green', species: 'spider', color: 0, size: 1, growth: computerGrowth('spider', 1) },
        { name: 'Gold', species: 'cockroach', color: 0, size: 1, growth: computerGrowth('cockroach', 1) },
      ],
    };
    const cs = ['Ana', 'Rui', 'Eva', 'Teo'].map((n) => new Client(rooms, n));
    cs[0].say({ t: 'create', protocol: PROTOCOL, name: 'Ana', setup: four });
    cs[0].read();
    for (const c of cs.slice(1)) {
      expect(rooms.byCode.get(cs[0].code)?.started).toBe(false);
      c.say({ t: 'join', protocol: PROTOCOL, code: cs[0].code, name: c.name, growths: { spider: computerGrowth('spider', 4) } });
    }
    for (const c of cs) c.read();
    expect(cs.map((c) => c.seat)).toEqual([0, 1, 2, 3]);
    const r = rooms.byCode.get(cs[0].code);
    expect(r?.started).toBe(true);
    // (each joiner's team plays with what its player brought)
    expect(r?.run?.lock?.match.teams[2].growth?.level).toBe(4);
    // (a fifth is turned away)
    const late = new Client(rooms, 'Ze');
    late.say({ t: 'join', protocol: PROTOCOL, code: cs[0].code, name: 'Ze' });
    expect(late.inbox.some((m) => m.t === 'error')).toBe(true);
    for (let n = 0; n < 2400 * 4 && cs.some((c) => (c.lock?.tick ?? 0) < 2400); n++) {
      for (const c of cs) c.read();
      for (const c of cs) c.play(Math.max(0, Math.min(8, 2400 - (c.lock?.tick ?? 0))));
    }
    for (const c of cs) c.read();
    const server = r?.run?.lock as Lockstep;
    for (const c of cs) {
      expect(c.lock?.tick).toBe(2400);
      expect(c.lock?.digests).toEqual(server.digests.slice(0, 40));
      expect([c.desync, c.refused]).toEqual([-1, []]);
    }
    // (more than two teams had turns)
    expect(cs[0].lock?.match.turnNumber).toBeGreaterThan(3);
    // (a room is made for two to four teams only)
    expect(readToServer(JSON.stringify({ t: 'create', protocol: PROTOCOL, name: 'x', setup: { ...four, teams: [...four.teams, four.teams[0]] } }))).toBe(null);
    expect(readToServer(JSON.stringify({ t: 'create', protocol: PROTOCOL, name: 'x', setup: { ...four, teams: [four.teams[0]] } }))).toBe(null);
  });
});

describe('holding the match', () => {
  it('a hold is read only as one: reading, paused, or none, with a time left', () => {
    expect(readToServer(JSON.stringify({ t: 'hold', why: 'reading', left: 12.5 }))).toEqual({ t: 'hold', why: 'reading', left: 12.5 });
    expect(readToServer(JSON.stringify({ t: 'hold', why: null, left: 0 }))).toEqual({ t: 'hold', why: null, left: 0 });
    expect(readToServer(JSON.stringify({ t: 'hold', why: 'sleeping', left: 3 }))).toBe(null);
    expect(readToServer(JSON.stringify({ t: 'hold', why: 'paused', left: 1e9 }))).toEqual({ t: 'hold', why: 'paused', left: 3600 });
  });

  it('the seat whose turn it is tells the other why it waits; the other seat may not hold the match', () => {
    const { a, b } = room();
    // (the first turn is the first seat's)
    a.say({ t: 'hold', why: 'reading', left: 15 });
    b.say({ t: 'hold', why: 'paused', left: 60 });
    const toB = b.inbox.filter((m) => m.t === 'held');
    const toA = a.inbox.filter((m) => m.t === 'held');
    expect(toB).toEqual([{ t: 'held', seat: 0, why: 'reading', left: 15 }]);
    expect(toA).toEqual([]);
    expect(b.inbox.some((m) => m.t === 'refused')).toBe(true);
    // (and that it no longer holds it)
    a.say({ t: 'hold', why: null, left: 0 });
    expect(b.inbox.filter((m) => m.t === 'held').at(-1)).toEqual({ t: 'held', seat: 0, why: null, left: 0 });
  });

  it('holds change nothing of the match: both play the same, with holds between their batches', () => {
    const { rooms, a, b } = room();
    let n = 0;
    playOut(rooms, a, b, 1500, () => {
      if (n++ % 7 === 0) (a.lock?.own ? a : b).say({ t: 'hold', why: n % 2 ? 'reading' : null, left: 5 });
    });
    expect(b.lock?.digests).toEqual(a.lock?.digests);
    expect([a.desync, b.desync]).toEqual([-1, -1]);
  });
});

describe('the pause online', () => {
  it('holds the match only on its own turn, from its reserve; spent, the match goes on under it', () => {
    const r = new PauseReserve(1);
    // (the other's turn: it holds nothing, and spends nothing)
    expect(r.hold(false, 0.5)).toBe(false);
    expect(r.left).toBe(1);
    expect(r.hold(true, 0.4)).toBe(true);
    expect(r.hold(true, 0.4)).toBe(true);
    expect(r.hold(true, 0.4)).toBe(false);
    expect(r.left).toBe(0);
    expect(r.hold(true, 0.1)).toBe(false);
  });

  it('its limits, and reading\'s, are settings, as shipped: 20 s a turn and 90 a match to read, 60 to pause', () => {
    expect([TUNING.get(RULE.readTurn).value, TUNING.get(RULE.readMatch).value, TUNING.get(RULE.pauseMatch).value]).toEqual([20, 90, 60]);
  });
});

describe('the server keeps the clock', () => {
  /** The room's clock run by hand from `t0`, a tenth of a second at a time, while `go` says so. */
  const clock = (r: Room, t0: number, ms: number, each = (): void => {}): number => {
    let t = t0;
    r.clock = () => t;
    for (; t < t0 + ms; t += 100) {
      r.pulse(t);
      each();
    }
    return t;
  };

  it('a seat whose player is gone on its turn is played by the computer after a while; the others play on, the same as the server', () => {
    const { rooms, a, b } = room();
    const r = rooms.byCode.get(a.code) as Room;
    const server = r.run?.lock as Lockstep;
    const t0 = Date.now();
    r.clock = () => t0;
    r.pulse(t0);
    // (the first turn is the first seat's: its match made, its player goes)
    a.say({ t: 'ready' });
    rooms.gone(a.peer);
    let t = clock(r, t0, GONE_MS - 500, () => b.read());
    expect(r.run?.standsIn(0)).toBe(false);
    t = clock(r, t, 1000, () => b.read());
    expect(r.run?.standsIn(0)).toBe(true);
    expect(b.standIn).toEqual([[0, true]]);
    // (the server plays it at the match's pace; the other sees its ticks, and plays its own turn when it comes)
    t = clock(r, t, 60_000, () => {
      b.read();
      b.play(8);
    });
    b.read();
    expect(server.match.turnNumber).toBeGreaterThan(3);
    expect(b.lock?.tick).toBeGreaterThan(server.tick - 10);
    expect(b.lock?.digests).toEqual(server.digests.slice(0, b.lock?.digests.length));
    expect([b.desync, b.refused]).toEqual([-1, []]);
  });

  it('it comes back with its token: the others are told, it gets every input so far, and plays on from there', () => {
    const { rooms, a, b } = room();
    const r = rooms.byCode.get(a.code) as Room;
    const t0 = Date.now();
    r.clock = () => t0;
    r.pulse(t0);
    a.say({ t: 'ready' });
    rooms.gone(a.peer);
    let t = clock(r, t0, GONE_MS + 2000, () => {
      b.read();
      b.play(8);
    });
    expect(r.run?.standsIn(0)).toBe(true);
    const back = new Client(rooms, 'Ana');
    back.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: 'Ana', token: a.token });
    back.read();
    b.read();
    expect(r.run?.standsIn(0)).toBe(false);
    expect(b.standIn).toEqual([[0, true], [0, false]]);
    expect(back.lock?.knownUpTo).toBe(r.run?.lock?.tick);
    // (and plays on with the other, the room's clock going on as they play)
    playOut(rooms, back, b, (r.run?.lock?.tick ?? 0) + 1800, () => {
      t += 50;
      r.clock = () => t;
      r.pulse(t);
    });
    const server = r.run?.lock as Lockstep;
    expect(back.lock?.digests).toEqual(server.digests.slice(0, back.lock?.digests.length));
    expect(b.lock?.digests.slice(0, back.lock?.digests.length)).toEqual(back.lock?.digests);
    expect([back.desync, b.desync, back.refused, b.refused]).toEqual([-1, -1, [], []]);
  });

  it('one connected but silent on its turn is played by the computer, after what it may hold the match for', () => {
    const { rooms, a } = room();
    const r = rooms.byCode.get(a.code) as Room;
    const t0 = Date.now();
    r.clock = () => t0;
    r.pulse(t0);
    a.say({ t: 'ready' });
    // (reading: 20 s a turn, so the clock waits for it as long)
    a.say({ t: 'hold', why: 'reading', left: 20 });
    let t = clock(r, t0, 18_000);
    expect(r.run?.standsIn(0)).toBe(false);
    // (spent: the clock runs, and once it has been silent too long, the computer plays)
    t = clock(r, t, 2000 + STALL_MS + 500);
    expect(r.run?.standsIn(0)).toBe(true);
    a.read();
    expect(a.refused).toContain('no time left to hold the match');
    // (its own batches are not taken now: it has to come back first)
    a.say({ t: 'inputs', from: r.run?.lock?.tick ?? 0, upTo: (r.run?.lock?.tick ?? 0) + 6, changes: [] });
    a.read();
    expect(a.refused.at(-1)).toBe('the computer plays this seat: come back first');
    expect(t).toBeGreaterThan(t0);
  });

  it('a seat still loading its map is not taken for silent, till it says it is ready or it takes too long', () => {
    const { rooms, a } = room();
    const r = rooms.byCode.get(a.code) as Room;
    const t0 = Date.now();
    r.clock = () => t0;
    r.pulse(t0);
    let t = clock(r, t0, STALL_MS * 3);
    expect(r.run?.standsIn(0)).toBe(false);
    a.say({ t: 'ready' });
    t = clock(r, t, STALL_MS + 500);
    expect(r.run?.standsIn(0)).toBe(true);
    // (one that never says it is ready: after the loading's limit)
    const other = room();
    const r2 = other.rooms.byCode.get(other.a.code) as Room;
    r2.clock = () => t0;
    r2.pulse(t0);
    clock(r2, t0, LOAD_MS - 1000);
    expect(r2.run?.standsIn(0)).toBe(false);
    clock(r2, t0 + LOAD_MS - 1000, STALL_MS + 2000);
    expect(r2.run?.standsIn(0)).toBe(true);
  });

  it("the readings are the match's own settings, kept by the server too", () => {
    expect(TUNING.defaults().get(RULE.readTurn)).toBe(20);
    expect(STALL_MS).toBeGreaterThan(GONE_MS);
  });
});


describe('the names players give their bugs', () => {
  it("a player who joins brings them, by species; their team's bugs take them, on every side; a bad one is not taken", () => {
    const rooms = new Rooms();
    const a = new Client(rooms, 'Ana');
    const b = new Client(rooms, 'Rui');
    a.say({ t: 'create', protocol: PROTOCOL, name: a.name, setup: { ...SETUP, teams: [{ ...SETUP.teams[0], names: ['Zé', ''] }, SETUP.teams[1]] } });
    a.read();
    b.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: b.name, names: { bee: ['Abelhuda', 'Mel'], ant: ['Not', 'Mine'] } });
    a.read();
    b.read();
    const names = (l: Lockstep | null | undefined) => l?.match.units.map((u) => u.name);
    const server = rooms.byCode.get(a.code)?.run?.lock;
    expect(names(server)).toEqual(['Zé', 'Abelhuda', 'ant 2', 'Mel']);
    expect(names(a.lock)).toEqual(names(server));
    expect(names(b.lock)).toEqual(names(server));
    expect(readToServer(JSON.stringify({ t: 'join', protocol: PROTOCOL, code: 'K7QF', name: 'x', names: { bee: ['<b>'] } }))).toMatchObject({ t: 'join', names: undefined });
  });
});

describe("a room's match is a thing of its own (MatchRun)", () => {
  /** Seats as a room keeps them, and what a match sees of its room. */
  const host = (): { room: RunRoom; seats: Seat[]; got: ToClient[][]; time: { now: number } } => {
    const got: ToClient[][] = [[], []];
    const time = { now: 1_000_000 };
    const seats: Seat[] = got.map((inbox, i) => ({ token: `t${i}`, name: `P${i}`, peer: { send: (m: ToClient) => void inbox.push(m) }, user: null, sat: time.now, made: false }));
    return { room: { code: 'K7QF', ranked: false, seats, clock: () => time.now }, seats, got, time };
  };

  it('before the match: no run; inputs are refused, and a match said made counts when it starts', () => {
    const rooms = new Rooms();
    const a = new Client(rooms, 'Ana');
    const b = new Client(rooms, 'Rui');
    a.say({ t: 'create', protocol: PROTOCOL, name: a.name, setup: SETUP });
    a.read();
    const r = rooms.byCode.get(a.code) as Room;
    expect([r.run, r.started]).toEqual([null, false]);
    a.say({ t: 'inputs', from: 0, upTo: 1, changes: [] });
    a.say({ t: 'check', tick: EVERY, digest: 'x' });
    a.read();
    expect(a.refused).toEqual(['the match has not started']);
    r.pulse(Date.now());
    a.say({ t: 'ready' });
    expect(r.seats[0]).toMatchObject({ made: true });
    b.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: b.name });
    b.say({ t: 'hold', why: null, left: 0 });
    expect(r.run).toBeInstanceOf(MatchRun);
    expect(r.started).toBe(true);
    expect(r.run?.setup.teams.map((t) => t.species)).toEqual(['ant', 'bee']);
  });

  it('a second match in the same seats starts from nothing: its own ticks, stand-ins, holds, desync and counts', () => {
    const { room, seats, got, time } = host();
    const first = new MatchRun(room, SETUP);
    expect(got.flat()).toEqual([]);
    expect(first.startMessage()).toMatchObject({ t: 'start', known: 0, inputs: [] });
    // (the first seat's player goes: the computer plays it, and the match goes on)
    first.hear(0, { t: 'ready' });
    const peer = seats[0].peer;
    seats[0].peer = null;
    first.pulse(time.now);
    for (let k = 0; k < 300; k++) first.pulse((time.now += 100));
    expect(first.standsIn(0)).toBe(true);
    expect(first.lock.tick).toBeGreaterThan(300);
    expect(got[1].some((m) => m.t === 'standIn' && m.on)).toBe(true);
    // (a wrong checkpoint from the other seat: the first match's desync)
    first.hear(1, { t: 'check', tick: EVERY, digest: 'not this' });
    expect(first.desync).toBe(EVERY);
    // (the room's next match: the same seats, the player back)
    seats[0].peer = peer;
    for (const s of seats) {
      s.sat = time.now;
      s.made = false;
    }
    for (const g of got) g.splice(0);
    const second = new MatchRun(room, { ...SETUP, seed: 10 });
    expect([second.lock.tick, second.desync, second.standsIn(0), second.over]).toEqual([0, -1, false, false]);
    expect(second.startedAt).toBeGreaterThan(first.startedAt);
    expect(second.startMessage()).toMatchObject({ t: 'start', known: 0, inputs: [], setup: { seed: 10 } });
    expect(second.places()).toEqual([1, 1]);
    // (and the first is as it was: nothing of the second is its)
    const at = first.lock.tick;
    second.pulse(time.now);
    for (let k = 0; k < 50; k++) second.pulse((time.now += 100));
    expect([first.lock.tick, first.desync, first.standsIn(0)]).toEqual([at, EVERY, true]);
    // (its seats still load, within their time: nobody is played by the computer yet)
    expect(second.standsIn(0)).toBe(false);
    expect(got.flat().filter((m) => m.t === 'standIn')).toEqual([]);
  });

  it('a setup that makes no match throws as the run is made (the room then says it cannot start)', () => {
    const { room } = host();
    expect(() => new MatchRun(room, { ...SETUP, scenario: 'no such place' })).toThrow();
  });
});
