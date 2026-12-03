import { describe, expect, it } from 'vitest';
import { Config } from '../server/config';
import { countOf, dayOf, GOALS, goalById, Goals, REWARDS, rewardById, weekEnds, weekOf, type Played } from '../server/goals';
import { Results, type SeatEnd } from '../server/results';
import { SqliteStore, type User } from '../server/store';

const DAY = 24 * 3600 * 1000;
/** A Monday, 00:00 UTC (5 January 1970 was one; 2800 days on, a multiple of 7, is one too). */
const MONDAY = (4 + 2800) * DAY;

function world(...names: string[]): { store: SqliteStore; users: User[]; goals: Goals; results: Results; config: Config } {
  const store = new SqliteStore(':memory:');
  const users = names.map((n) => store.createUser(n, `${n.toLowerCase()}@example.pt`, 'h', null, 0) as User);
  const config = new Config(store);
  const results = new Results(store, config);
  return { store, users, goals: results.goals, results, config };
}

const played = (o: Partial<Played> = {}): Played => ({ species: 'ant', scenario: 'desk', ranked: false, won: false, stats: {}, ...o });

describe('goals as data', () => {
  it('every goal has a unique id and a reward that exists; quests are five steps a creature', () => {
    expect(new Set(GOALS.map((q) => q.id)).size).toBe(GOALS.length);
    for (const q of GOALS) if (q.reward) expect(rewardById(q.reward.kind, q.reward.id), q.id).toBeDefined();
    for (const s of ['ant', 'spider', 'cockroach', 'bee']) expect(GOALS.filter((q) => q.quest === s).map((q) => q.step)).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(REWARDS.map((r) => `${r.kind}:${r.id}`)).size).toBe(REWARDS.length);
  });

  it('UTC days and weeks: a week starts on Monday', () => {
    expect(weekOf(MONDAY)).toBe(weekOf(MONDAY + 7 * DAY - 1));
    expect(weekOf(MONDAY - 1)).toBe(weekOf(MONDAY) - 1);
    expect(weekEnds(MONDAY + 3 * DAY)).toBe(MONDAY + 7 * DAY);
    expect(dayOf(MONDAY + DAY - 1)).toBe(dayOf(MONDAY));
  });

  it('what a match counts for a goal, through its filter', () => {
    const win = goalById('d-ant') as NonNullable<ReturnType<typeof goalById>>;
    expect(countOf(win, played({ won: true }))).toBe(1);
    expect(countOf(win, played({ won: true, species: 'bee' }))).toBe(0);
    expect(countOf(goalById('d-damage')!, played({ stats: { damage: 120.7 } }))).toBe(120);
    expect(countOf(goalById('d-desk')!, played({ scenario: 'car' }))).toBe(0);
    expect(countOf(goalById('w-ranked')!, played({ won: true }))).toBe(0);
    expect(countOf(goalById('w-ranked')!, played({ won: true, ranked: true }))).toBe(1);
  });
});

describe('a player\'s goals', () => {
  it('daily ones: three, different, the same all day, others the next; weekly ones kept all week', () => {
    const { users, goals } = world('Ana', 'Rui');
    const a = goals.slots(users[0].id, 'daily', MONDAY + 1000).map((q) => q.id);
    expect(a).toHaveLength(3);
    expect(new Set(a).size).toBe(3);
    expect(goals.slots(users[0].id, 'daily', MONDAY + DAY - 1).map((q) => q.id)).toEqual(a);
    // (another player, or another day: a pick of its own, almost surely not the same)
    const others = [goals.slots(users[1].id, 'daily', MONDAY).map((q) => q.id), ...[1, 2, 3].map((d) => goals.slots(users[0].id, 'daily', MONDAY + d * DAY).map((q) => q.id))];
    expect(others.some((o) => o.join() !== a.join())).toBe(true);
    const w = goals.slots(users[0].id, 'weekly', MONDAY).map((q) => q.id);
    expect(goals.slots(users[0].id, 'weekly', MONDAY + 6 * DAY).map((q) => q.id)).toEqual(w);
    expect(w.every((id) => id.startsWith('w-'))).toBe(true);
  });

  it('a swap a day (a setting), only of one not done', () => {
    const { users, goals, config } = world('Ana');
    const u = users[0].id;
    const before = goals.slots(u, 'daily', MONDAY).map((q) => q.id);
    expect(goals.reroll(u, 1, MONDAY)).toBeNull();
    const after = goals.slots(u, 'daily', MONDAY).map((q) => q.id);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(new Set(after).size).toBe(3);
    expect(goals.reroll(u, 0, MONDAY)).toBe('no more swaps today');
    expect(goals.page(u, MONDAY).rerolls).toBe(0);
    // (the next day: one again)
    expect(goals.page(u, MONDAY + DAY).rerolls).toBe(1);
    config.set('goals.rerolls', 3);
    expect(goals.reroll(u, 9, MONDAY)).toBe('no such goal');
  });

  it('a match counts for the open goals; one done gives its reward; a quest moves one step at a time', () => {
    const { store, users, goals } = world('Ana');
    const u = users[0];
    const now = MONDAY + 5000;
    // (a big match: every daily stat, a win with ants)
    const big = played({ won: true, stats: { damage: 400, kills: 3, boxes: 3, balloons: 2, sneezes: 2, gotchas: 1, specials: 2, builds: 3, offMap: 1 } });
    const moved = goals.count(u, big, now);
    const daily = goals.page(u.id, now).daily;
    // (the daily goals that need one match are done, by this one)
    for (const d of daily) if (d.need <= countOf(goalById(d.id)!, big)) expect(d.done, d.id).toBe(true);
    expect(moved.find((q) => q.id === 'a-first-win')?.done).toBe(true);
    expect(store.rewardsOf(u.id).map((r) => r.id)).toContain('first-win');
    expect(store.rewardsOf(u.id).map((r) => r.id)).toContain('off-the-edge');
    // (the ants' quest: its first step only)
    expect(goals.page(u.id, now).quests.find((q) => q.id === 'q-ant-1')?.value).toBe(1);
    expect(goals.page(u.id, now).quests.find((q) => q.id === 'q-ant-2')?.value).toBe(0);
    goals.count(u, big, now);
    goals.count(u, big, now);
    // (step one done at three matches; the next match counts for step two, three of its knock-outs)
    expect(goals.page(u.id, now).quests.find((q) => q.id === 'q-ant-1')?.done).toBe(true);
    goals.count(u, big, now);
    expect(goals.page(u.id, now).quests.find((q) => q.id === 'q-ant-2')?.value).toBe(3);
    // (a done goal no longer counts, nor shows as moved)
    expect(goals.count(u, big, now).some((q) => q.id === 'a-first-win')).toBe(false);
    // (boons from the daily ones, for so many games; a game played with them spends one each)
    const boons = store.boonsOf(u.id);
    expect(boons.length).toBeGreaterThan(0);
    const games = boons[0].games;
    store.spendBoons(u.id);
    expect(store.boonsOf(u.id).find((b) => b.id === boons[0].id)?.games ?? 0).toBe(games - 1);
  });

  it('a quest finished gives its colour and its title', () => {
    const { store, users, goals } = world('Ana');
    const u = users[0];
    const huge = played({ species: 'bee', won: true, stats: { kills: 50, specials: 50, damage: 5000 } });
    // (three matches for the first step, one each for the next three, five wins for the last)
    for (let k = 0; k < 11; k++) goals.count(u, huge, MONDAY);
    const quests = goals.page(u.id, MONDAY).quests.filter((q) => q.id.startsWith('q-bee-'));
    expect(quests.every((q) => q.done)).toBe(true);
    expect(store.rewardsOf(u.id).filter((r) => r.kind !== 'badge').map((r) => r.id).sort()).toEqual(['honey-gold', 'queens-own']);
  });

  it('the end of a match: goals for each account that played to the end, solo matches too; none for one who left or a guest', () => {
    const { users, results } = world('Ana', 'Rui');
    const seat = (i: number, user: User | null, place: number, left = false): SeatEnd => ({ seat: i, user, name: user?.name ?? 'Computer', species: 'ant', place, left, stats: { damage: 50 } });
    const r = results.finish({ code: 'X', ranked: false, started: MONDAY, ended: MONDAY, scenario: 'desk', setup: {}, inputs: [], seats: [seat(0, users[0], 1), seat(1, null, 2), seat(2, users[1], 3, true)] });
    expect(r.goals[0].map((q) => q.id)).toContain('a-first-win');
    expect(r.goals[1]).toEqual([]);
    expect(r.goals[2]).toEqual([]);
  });
});

describe('the goals API', () => {
  it('a player sees their goals page and swaps a daily goal; nobody without a session', async () => {
    const { createServer } = await import('node:http');
    const { Api } = await import('../server/api');
    const store = new SqliteStore(':memory:');
    const u = store.createUser('Ana', 'ana@example.pt', 'h', null, 0) as User;
    const token = store.newSession(u.id, Date.now() + DAY);
    const api = new Api(store, { clock: () => MONDAY });
    const server = createServer((req, res) => void api.handles(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;
    const call = async (method: string, path: string, body?: unknown, auth = true) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    try {
      const page = await call('GET', '/api/goals');
      expect(page.status).toBe(200);
      expect((page.body.daily as unknown[]).length).toBe(3);
      expect((page.body.quests as unknown[]).length).toBe(20);
      expect(page.body.dayEnds).toBe(MONDAY + DAY);
      const swapped = await call('POST', '/api/goals/reroll', { slot: 0 });
      expect(swapped.status).toBe(200);
      expect(swapped.body.rerolls).toBe(0);
      expect((await call('POST', '/api/goals/reroll', { slot: 0 })).status).toBe(400);
      expect((await call('GET', '/api/goals', undefined, false)).status).toBe(401);
    } finally {
      server.close();
    }
  });
});

describe('rewards', () => {
  it('a player level from all the experience: 1 to 50', async () => {
    const { playerLevel } = await import('../server/goals');
    expect(playerLevel(0)).toEqual({ level: 1, into: 0, next: 200 });
    expect(playerLevel(199).level).toBe(1);
    expect(playerLevel(200)).toEqual({ level: 2, into: 0, next: 300 });
    expect(playerLevel(500).level).toBe(3);
    expect(playerLevel(1e9)).toMatchObject({ level: 50, next: 0 });
  });

  it('boons go into a match that is not ranked, never a ranked one, and are spent by it', () => {
    const { store, users, results } = world('Ana', 'Rui');
    const u = users[0];
    store.addBoon(u.id, 'extra-gag', 2);
    store.addBoon(u.id, 'nonsense', 2);
    expect(results.growthOf(u.id, 'ant', undefined, false).boons).toEqual(['extra-gag']);
    expect(results.growthOf(u.id, 'ant', undefined, true).boons).toBeUndefined();
    const end = (ranked: boolean) =>
      results.finish({ code: 'X', ranked, started: MONDAY, ended: MONDAY, scenario: 'desk', setup: {}, inputs: [], seats: [{ seat: 0, user: u, name: 'Ana', species: 'ant', place: 2, left: false, boons: !ranked, stats: {} }, { seat: 1, user: users[1], name: 'Rui', species: 'ant', place: 1, left: false, stats: {} }] });
    end(true);
    expect(store.boonsOf(u.id).find((b) => b.id === 'extra-gag')?.games).toBe(2);
    end(false);
    expect(store.boonsOf(u.id).find((b) => b.id === 'extra-gag')?.games).toBe(1);
  });

  it('a look: only what one owns, up to three badges; what others see', () => {
    const { store, users, goals } = world('Ana');
    const u = users[0].id;
    expect(goals.setLook(u, { title: 'veteran' })).toBe('only what you own');
    store.giveReward(u, 'title', 'veteran', 1);
    store.giveReward(u, 'colour', 'honey-gold', 1);
    for (const b of ['first-win', 'hundred', 'builder', 'balloonist']) store.giveReward(u, 'badge', b, 1);
    expect(goals.setLook(u, { badges: ['first-win', 'hundred', 'builder', 'balloonist'] })).toMatch(/up to 3/);
    expect(goals.setLook(u, { badges: ['first-win', 'first-win'] })).toMatch(/each once/);
    expect(goals.setLook(u, { title: 'veteran', colour: 'honey-gold', badges: ['hundred', 'first-win'] })).toBeNull();
    expect(goals.lookOf(u)).toEqual({ title: 'Veteran', colour: '#f2c230', badges: [{ id: 'hundred', look: '✚', text: 'A hundred knocked out' }, { id: 'first-win', look: '★', text: 'First win' }] });
    // (the bugs' names are kept beside it)
    store.setProfile(u, { ...store.profile(u), teams: { ant: ['Zé'] } });
    expect(goals.lookOf(u).title).toBe('Veteran');
    expect(goals.setLook(u, {})).toBeNull();
    expect(goals.lookOf(u)).toEqual({ title: null, colour: null, badges: [] });
    expect(store.profile(u).teams).toEqual({ ant: ['Zé'] });
  });
});
