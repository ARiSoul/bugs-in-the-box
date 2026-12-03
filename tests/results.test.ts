import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { NO_INPUT } from '../src/game/match';
import { TUNING } from '../src/game/tuning';
import { Lockstep } from '../src/net/lockstep';
import { PROTOCOL, type ToClient, type ToServer } from '../src/net/protocol';
import { EVERY, setUp, type MatchSetup } from '../src/sim';
import { Config, CONFIG } from '../server/config';
import type { Peer } from '../server/room';
import { Rooms } from '../server/rooms';
import { Results, type SeatEnd } from '../server/results';
import { SqliteStore, type User } from '../server/store';
import { Api } from '../server/api';
import { createServer } from 'node:http';

const DAY = 24 * 3600 * 1000;
const T0 = 400 * DAY;

/** A store with confirmed accounts named so; their sessions. */
function accounts(...names: string[]): { store: SqliteStore; users: User[]; sessions: string[]; results: Results; config: Config } {
  const store = new SqliteStore(':memory:');
  const users = names.map((n) => {
    const u = store.createUser(n, `${n.toLowerCase()}@example.pt`, 'h', null, 0) as User;
    store.setConfirmed(u.id);
    return store.userById(u.id) as User;
  });
  const config = new Config(store);
  return { store, users, sessions: users.map((u) => store.newSession(u.id, Date.now() + 1000 * DAY)), results: new Results(store, config), config };
}
const seat = (i: number, user: User, place: number, species = 'ant'): SeatEnd => ({ seat: i, user, name: user.name, species, place, left: false, stats: { damage: 10 } });

describe('results and ratings', () => {
  it('a ranked match: kept, every account rated overall and for its species, the winner up, the loser down', () => {
    const { store, users, results } = accounts('Ana', 'Rui');
    const r = results.finish({ code: 'ABCD', ranked: true, started: T0, ended: T0 + 60_000, scenario: 'desk', setup: {}, inputs: [], seats: [seat(0, users[0], 1, 'ant'), seat(1, users[1], 2, 'bee')] });
    expect(r.players[0].ratings.all.after).toBeGreaterThan(r.players[0].ratings.all.before);
    expect(r.players[1].ratings.all.after).toBeLessThan(r.players[1].ratings.all.before);
    expect(store.rating(users[0].id, 'all')).toMatchObject({ games: 1, wins: 1 });
    expect(store.rating(users[0].id, 'ant')).toMatchObject({ games: 1, wins: 1 });
    expect(store.rating(users[1].id, 'bee')).toMatchObject({ games: 1, wins: 0 });
    expect(store.rating(users[1].id, 'ant')).toBeNull();
    const m = store.matchById(r.id);
    expect(m).toMatchObject({ code: 'ABCD', ranked: true, scenario: 'desk' });
    expect(m?.players.map((p) => [p.name, p.place])).toEqual([['Ana', 1], ['Rui', 2]]);
    expect(store.matchesOf(users[1].id, 10).map((q) => q.id)).toEqual([r.id]);
  });

  it('a casual match is kept, not rated', () => {
    const { store, users, results } = accounts('Ana', 'Rui');
    const r = results.finish({ code: 'ABCD', ranked: false, started: T0, ended: T0, scenario: 'desk', setup: {}, inputs: [], seats: [seat(0, users[0], 1), seat(1, users[1], 2)] });
    expect(r.players[0].ratings).toEqual({});
    expect(store.rating(users[0].id, 'all')).toBeNull();
    expect(store.matchById(r.id)?.ranked).toBe(false);
  });

  it('against the same player, only the first games of a day are rated (a setting); the next day again', () => {
    const { store, users, results, config } = accounts('Ana', 'Rui');
    const play = (at: number) => results.finish({ code: 'X', ranked: true, started: at, ended: at, scenario: 'desk', setup: {}, inputs: [], seats: [seat(0, users[0], 1), seat(1, users[1], 2)] });
    for (let k = 0; k < 5; k++) play(T0 + k * 60_000);
    expect(store.rating(users[0].id, 'all')?.games).toBe(3);
    play(T0 + DAY);
    expect(store.rating(users[0].id, 'all')?.games).toBe(4);
    config.set(CONFIG.sameOpponentDaily.id, 0);
    play(T0 + DAY + 1);
    play(T0 + DAY + 2);
    expect(store.rating(users[0].id, 'all')?.games).toBe(6);
  });

  it('three or four: every pair a game by place; the rankings list who has played enough, by the rating less its doubt', () => {
    const { store, users, results, config } = accounts('Ana', 'Rui', 'Eva');
    for (let k = 0; k < 6; k++) results.finish({ code: 'X', ranked: true, started: T0 + k, ended: T0 + k * DAY, scenario: 'desk', setup: {}, inputs: [], seats: [seat(0, users[0], 1), seat(1, users[1], 2), seat(2, users[2], 3)] });
    const top = store.rankings('all', config.get('minGames'), config.get('shownSpread'), 0, 10);
    expect(top.map((r) => r.name)).toEqual(['Ana', 'Rui', 'Eva']);
    expect(top[0].shown).toBeCloseTo(top[0].rating - 2 * top[0].rd, 6);
    expect(store.rankOf(users[2].id, 'all', 5, 2)).toBe(3);
    config.set(CONFIG.minGames.id, 10);
    expect(store.rankings('all', config.get('minGames'), 2, 0, 10)).toEqual([]);
  });

  it('idle, a rating grows less sure, period by period, up to a new one', () => {
    const { users, results, config } = accounts('Ana', 'Rui');
    results.finish({ code: 'X', ranked: true, started: T0, ended: T0, scenario: 'desk', setup: {}, inputs: [], seats: [seat(0, users[0], 1), seat(1, users[1], 2)] });
    const now = results.current(users[0].id, 'all', T0);
    const later = results.current(users[0].id, 'all', T0 + 3 * config.get('periodDays') * DAY);
    expect(later.rd).toBeGreaterThan(now.rd);
    expect(results.current(users[0].id, 'all', T0 + 10_000 * DAY).rd).toBe(config.get('startDeviation'));
  });
});

/** A client as the game is one, its own turns played by the computer (as in tests/net.test.ts). */
class Client {
  readonly inbox: ToClient[] = [];
  seat = -1;
  code = '';
  lock: Lockstep | null = null;
  brain: Brain | null = null;
  private sent = 0;
  readonly peer: Peer = { send: (m) => this.inbox.push(JSON.parse(JSON.stringify(m)) as ToClient) };
  constructor(private readonly rooms: Rooms) {}
  say(m: ToServer): void {
    this.rooms.hear(this.peer, JSON.stringify(m));
  }
  read(): ToClient[] {
    const got = this.inbox.splice(0);
    for (const m of got) {
      if (m.t === 'seat') [this.seat, this.code] = [m.seat, m.code];
      else if (m.t === 'start') {
        this.lock = new Lockstep(setUp(m.setup).match, this.seat);
        this.brain = new Brain(SKILLS[1], 50 + this.seat);
      } else if (m.t === 'inputs') this.lock?.take(m);
    }
    return got;
  }
  play(n: number): void {
    const l = this.lock;
    if (!l) return;
    for (let k = 0; k < n && l.ready && l.match.phase !== 'over'; k++) l.step(l.tick < l.knownUpTo || !l.own ? NO_INPUT : (this.brain as Brain).next(l.match));
    const b = l.batch(true);
    if (b) this.say(b);
    for (; this.sent < l.digests.length; this.sent++) this.say({ t: 'check', tick: (this.sent + 1) * EVERY, digest: l.digests[this.sent] });
  }
}

const SETUP: MatchSetup = {
  scenario: 'pc-case',
  size: [3, 2, 3],
  seed: 5,
  teams: [
    { name: 'Red', species: 'ant', color: 0, size: 1 },
    { name: 'Blue', species: 'spider', color: 0, size: 1 },
  ],
  rules: { turnSeconds: 15, wind: 1 },
  tuning: { version: 0, changed: { 'rules.retreat': 1 }, hash: 'x' },
  fresh: true,
};

describe('growth kept by the server', () => {
  it('its level is the experience the server gave; the passives brought, only those of the species and as many as it allows; no items', () => {
    const { store, users, results } = accounts('Ana');
    expect(results.growthOf(users[0].id, 'ant', { level: 9, passives: ['hot-tip', 'nursery', 'carrier'], items: { patch: 3 } })).toEqual({ level: 1, passives: [], items: {} });
    store.addXp(users[0].id, 'ant', 2000);
    const g = results.growthOf(users[0].id, 'ant', { level: 1, passives: ['hot-tip', 'leftovers', 'hot-tip', 'nursery', 'carrier', 'scent'], items: {} });
    expect(g.level).toBeGreaterThan(5);
    expect(g.passives.every((p) => ['hot-tip', 'nursery', 'carrier', 'scent'].includes(p))).toBe(true);
    expect(new Set(g.passives).size).toBe(g.passives.length);
  });

  it('a match ended gives every account that played it to the end its experience, the winner more', () => {
    const { store, users, results } = accounts('Ana', 'Rui');
    const r = results.finish({ code: 'X', ranked: false, started: T0, ended: T0, scenario: 'desk', setup: {}, inputs: [], seats: [seat(0, users[0], 1, 'ant'), { ...seat(1, users[1], 2, 'bee'), left: true }] });
    expect(r.xp[0]).toBeGreaterThan(0);
    expect(r.xp[1]).toBe(0);
    expect(store.xpOf(users[0].id, 'ant')).toBe(r.xp[0]);
    expect(store.xpOf(users[1].id, 'bee')).toBe(0);
  });
});

describe('a ranked room', () => {
  it('needs accounts with confirmed emails, one seat an account; its rules are as shipped', () => {
    const { store, sessions, results } = accounts('Ana', 'Rui');
    const rooms = new Rooms(results);
    const guest = new Client(rooms);
    guest.say({ t: 'create', protocol: PROTOCOL, name: 'x', setup: SETUP, ranked: true });
    expect(guest.read()).toEqual([{ t: 'error', message: 'a ranked room needs an account with its email confirmed' }]);
    const late = store.createUser('Late', 'late@example.pt', 'h', null, 0) as User;
    const lateSession = store.newSession(late.id, Date.now() + DAY);
    const notYet = new Client(rooms);
    notYet.say({ t: 'create', protocol: PROTOCOL, name: 'x', setup: SETUP, ranked: true, session: lateSession });
    expect(notYet.read()[0]).toMatchObject({ t: 'error' });
    const a = new Client(rooms);
    a.say({ t: 'create', protocol: PROTOCOL, name: 'whatever', setup: SETUP, ranked: true, session: sessions[0] });
    a.read();
    const room = rooms.byCode.get(a.code);
    expect(room?.ranked).toBe(true);
    // (the same account again: no)
    const twice = new Client(rooms);
    twice.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: 'y', session: sessions[0] });
    expect(twice.read()).toEqual([{ t: 'error', message: 'that account already has a seat here' }]);
    const b = new Client(rooms);
    b.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: 'y', session: sessions[1] });
    const start = b.read().find((m) => m.t === 'start');
    expect(start && start.t === 'start' ? start.setup.tuning.changed : null).toEqual({});
    expect(start && start.t === 'start' ? start.setup.tuning.hash : '').toBe(TUNING.defaults().hash);
  });

  it('played to its end: every side told where it finished and how its ratings went; the match kept', () => {
    const { store, users, sessions, results } = accounts('Ana', 'Rui');
    const rooms = new Rooms(results);
    const a = new Client(rooms);
    const b = new Client(rooms);
    a.say({ t: 'create', protocol: PROTOCOL, name: 'a', setup: SETUP, ranked: true, session: sessions[0] });
    a.read();
    b.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: 'b', session: sessions[1] });
    let result: Extract<ToClient, { t: 'result' }> | undefined;
    for (let n = 0; n < 40_000 && !result; n++) {
      for (const c of [a, b]) {
        const r = c.read().find((m): m is Extract<ToClient, { t: 'result' }> => m.t === 'result');
        result ??= r;
        c.play(12);
      }
    }
    expect(result).toBeDefined();
    const r = result as Extract<ToClient, { t: 'result' }>;
    expect(r.ranked).toBe(true);
    expect(r.players.map((p) => p.place).sort()).toEqual([1, 2]);
    const winner = r.players.find((p) => p.place === 1) as (typeof r.players)[number];
    expect(winner.ratings.all.after).toBeGreaterThan(winner.ratings.all.before);
    expect(winner.xp).toBeGreaterThan(0);
    const kept = store.matchById(r.id);
    expect(kept?.players.map((p) => p.user)).toEqual(users.map((u) => u.id));
    expect(kept?.players.every((p) => typeof p.stats.shots === 'number' && p.stats.shots > 0)).toBe(true);
  });
});

describe('the list of rooms', () => {
  it('a room made to be listed is in it while it waits for players; not one made without, a solo one, a full one, or one nobody is in', () => {
    const rooms = new Rooms();
    const ok = { ...SETUP, tuning: { version: 0, changed: {}, hash: TUNING.defaults().hash } };
    const [a, b, c, d] = [new Client(rooms), new Client(rooms), new Client(rooms), new Client(rooms)];
    a.say({ t: 'create', protocol: PROTOCOL, name: 'Ana', setup: ok, listed: true });
    a.read();
    b.say({ t: 'create', protocol: PROTOCOL, name: 'Rui', setup: ok });
    c.say({ t: 'create', protocol: PROTOCOL, name: 'Eva', setup: ok, listed: true, computers: [null, 'normal'] });
    expect(rooms.open()).toEqual([{ code: a.code, by: 'Ana', scenario: ok.scenario, species: ok.teams.map((t) => t.species), taken: 1, seats: 2, ranked: false, size: ok.teams[0].size, turnSeconds: ok.rules.turnSeconds ?? 0 }]);
    // (its maker gone: not listed; back, listed again)
    rooms.gone(a.peer);
    expect(rooms.open()).toEqual([]);
    const token = rooms.byCode.get(a.code)?.seats[0]?.token;
    const a2 = new Client(rooms);
    a2.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: 'Ana', token });
    expect(rooms.open().map((r) => r.code)).toEqual([a.code]);
    // (full: the match starts, and it is listed no more)
    d.say({ t: 'join', protocol: PROTOCOL, code: a.code, name: 'Zé' });
    expect(rooms.open()).toEqual([]);
  });

  it('anyone may ask the server for it', async () => {
    const { store } = accounts('Ana');
    const api = new Api(store);
    const rooms = new Rooms();
    api.rooms = () => rooms.open();
    const server = createServer((req, res) => void api.handles(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;
    const a = new Client(rooms);
    a.say({ t: 'create', protocol: PROTOCOL, name: 'Ana', setup: { ...SETUP, tuning: { version: 0, changed: {}, hash: TUNING.defaults().hash } }, listed: true });
    a.read();
    const got = (await (await fetch(`http://127.0.0.1:${port}/api/rooms`)).json()) as { rooms: { code: string; by: string }[] };
    expect(got.rooms.map((r) => [r.code, r.by])).toEqual([[a.code, 'Ana']]);
    server.close();
  });
});

describe('a solo room', () => {
  it('its computer seats are the server’s from the start: it plays with one player, to the end; kept, not ranked; the player’s experience given', () => {
    const { store, users, sessions, results } = accounts('Ana');
    const rooms = new Rooms(results);
    const a = new Client(rooms);
    // (ranked with a computer: no)
    a.say({ t: 'create', protocol: PROTOCOL, name: 'a', setup: SETUP, ranked: true, session: sessions[0], computers: [null, 'normal'] });
    expect(a.read()).toEqual([{ t: 'error', message: 'a ranked room has no computer seats' }]);
    // (a setup of another version: the room cannot start; it says so, and is gone; the server goes on)
    a.say({ t: 'create', protocol: PROTOCOL, name: 'a', setup: SETUP, session: sessions[0], computers: [null, 'normal'] });
    expect(a.read().some((m) => m.t === 'error' && m.message.startsWith('this room cannot start'))).toBe(true);
    expect(rooms.size).toBe(0);
    const ok = { ...SETUP, tuning: { version: 0, changed: {}, hash: TUNING.defaults().hash } };
    a.say({ t: 'create', protocol: PROTOCOL, name: 'a', setup: ok, session: sessions[0], computers: [null, 'normal'] });
    const got = a.read();
    expect(got.some((m) => m.t === 'start')).toBe(true);
    const room = rooms.byCode.get(a.code);
    expect(room?.solo).toBe(true);
    a.say({ t: 'ready' });
    let result: Extract<ToClient, { t: 'result' }> | undefined;
    let t = Date.now();
    for (let n = 0; n < 60_000 && !result; n++) {
      t += 50;
      room?.pulse(t);
      result ??= a.read().find((m): m is Extract<ToClient, { t: 'result' }> => m.t === 'result');
      a.play(3);
    }
    expect(result?.ranked).toBe(false);
    const kept = store.matchById(result?.id ?? -1);
    expect(kept?.players.map((p) => [p.user, p.name])).toEqual([[users[0].id, 'Ana'], [null, 'Computer (normal)']]);
    expect(kept?.players[1].left).toBe(false);
    expect(result?.players[0].xp).toBeGreaterThan(0);
    expect(store.rating(users[0].id, 'all')).toBeNull();
  });
});

describe('what a room counts for the goals', () => {
  it('balloons on enemies, sneezes it caused, its decoys opened by an enemy, specials, builds, enemies off the map: each side its own', () => {
    const { sessions, results } = accounts('Ana');
    const rooms = new Rooms(results);
    const a = new Client(rooms);
    const ok = { ...SETUP, tuning: { version: 0, changed: {}, hash: TUNING.defaults().hash } };
    a.say({ t: 'create', protocol: PROTOCOL, name: 'a', setup: ok, session: sessions[0], computers: [null, 'normal'] });
    a.read();
    const run = rooms.byCode.get(a.code)?.run as unknown as { watch(e: unknown[]): void; counts: Record<string, number>[]; lastActive: number; lock: Lockstep };
    const units = run.lock.match.units;
    const mine = units.find((u) => u.team === 0)?.id ?? 0;
    const theirs = units.find((u) => u.team === 1)?.id ?? 1;
    run.lastActive = 0;
    run.watch([
      { type: 'balloon', unit: theirs, on: true, x: 0, y: 0, z: 0 },
      { type: 'balloon', unit: mine, on: true, x: 0, y: 0, z: 0 },
      { type: 'pollen', x: 0, y: 0, z: 0, units: [theirs] },
      { type: 'decoyPut', unit: mine, id: 77, x: 0, y: 0, z: 0 },
      { type: 'built', build: 1, unit: mine, weapon: 'rampart', pieces: [] },
      { type: 'fire', unit: mine, weapon: 'ant-column' },
    ]);
    run.lastActive = 1;
    run.watch([
      { type: 'sneeze', unit: theirs, lost: false },
      { type: 'open', unit: theirs, kind: 'decoy', x: 0, y: 0, z: 0, id: 77, gain: 0, kept: false },
    ]);
    expect(run.counts[0]).toMatchObject({ balloons: 1, sneezes: 1, gotchas: 1, builds: 1, specials: 1 });
    expect(run.counts[1]).toMatchObject({ balloons: 0, sneezes: 0, gotchas: 0 });
  });

  it('a goal the match finishes is told to its player at once, once; it is kept only at the end', () => {
    const { store, users, sessions, results } = accounts('Ana');
    store.setGoalProgress(users[0].id, 'a-balloonist', 24, null);
    const rooms = new Rooms(results);
    const a = new Client(rooms);
    const ok = { ...SETUP, tuning: { version: 0, changed: {}, hash: TUNING.defaults().hash } };
    a.say({ t: 'create', protocol: PROTOCOL, name: 'a', setup: ok, session: sessions[0], computers: [null, 'normal'] });
    a.read();
    const run = rooms.byCode.get(a.code)?.run as unknown as { watch(e: unknown[]): void; lastActive: number; lock: Lockstep };
    const theirs = run.lock.match.units.find((u) => u.team === 1)?.id ?? 1;
    const goals = (): string[] => a.read().flatMap((m) => (m.t === 'goal' ? [m.goal.id] : []));
    run.lastActive = 0;
    run.watch([{ type: 'fire', unit: 0, weapon: 'solder-blob' }]);
    expect(goals()).toEqual([]);
    run.watch([{ type: 'balloon', unit: theirs, on: true, x: 0, y: 0, z: 0 }]);
    expect(goals()).toEqual(['a-balloonist']);
    run.watch([{ type: 'balloon', unit: theirs, on: true, x: 0, y: 0, z: 0 }]);
    expect(goals()).toEqual([]);
    // (not kept yet: the match is not over)
    expect(store.goalProgress(users[0].id, 'a-balloonist')).toMatchObject({ value: 24, done: null });
  });
});

describe('the rankings API', () => {
  it('a page of a scope, where one signed in stands, a player’s page and a match: no accounts’ ids, no inputs', async () => {
    const { store, users, sessions } = accounts('Ana', 'Rui', 'Eva');
    const api = new Api(store);
    const results = new Results(store, api.config);
    let id = 0;
    for (let k = 0; k < 6; k++) id = results.finish({ code: 'X', ranked: true, started: T0 + k * DAY, ended: T0 + k * DAY + 600_000, scenario: 'desk', setup: { secret: 1 }, inputs: [[0, { move: 1 }]], seats: [seat(0, users[0], 1, 'spider'), seat(1, users[1], 2), seat(2, users[2], 3, 'bee')] }).id;
    const server = createServer((req, res) => void api.handles(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;
    const get = async (path: string, token?: string) => (await (await fetch(`http://127.0.0.1:${port}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })).json()) as Record<string, unknown>;
    const all = await get('/api/rankings?scope=all', sessions[1]);
    expect((all.rows as { rank: number; name: string }[]).map((r) => [r.rank, r.name])).toEqual([[1, 'Ana'], [2, 'Rui'], [3, 'Eva']]);
    expect(all.you).toMatchObject({ name: 'Rui', rank: 2, games: 6 });
    expect(((await get('/api/rankings?scope=spider')).rows as { name: string }[]).map((r) => r.name)).toEqual(['Ana']);
    expect((await get('/api/rankings?scope=dragons')).rows).toEqual([]);
    const ana = await get('/api/players/ana');
    expect(ana).toMatchObject({ name: 'Ana', ratings: { all: { rank: 1, games: 6, wins: 6 }, spider: { rank: 1 } } });
    expect((ana.matches as unknown[]).length).toBe(6);
    const m = (await get(`/api/matches/${id}`)).match as Record<string, unknown>;
    expect(m).toMatchObject({ id, ranked: true, scenario: 'desk', minutes: 10 });
    expect(JSON.stringify(m)).not.toContain('secret');
    expect(JSON.stringify(m)).not.toContain('"user"');
    expect(await get('/api/players/nobody')).toEqual({ error: 'no such player' });
    server.close();
  });
});
