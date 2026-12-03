import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_TEAMS, SIDES } from '../src/game/sides';
import { SPECIES } from '../src/game/species';
import { TUNING } from '../src/game/tuning';
import { readToServer, PROTOCOL } from '../src/net/protocol';
import { setUp } from '../src/sim/replay';
import { SCENARIOS } from '../src/terrain/scenarios';
import { guestWhy } from '../src/ui/screens/gate';
import { homeFocus } from '../src/ui/screens/home';
import { RETRY_AFTER } from '../src/ui/screens/hub';
import { codeTyped, roomLines, until } from '../src/ui/screens/playPage';
import { Router, screenOf, type HistoryLike, type Screen } from '../src/ui/screens/router';
import { isSolo, roomAsk, roomChoice, type Maker } from '../src/ui/screens/roomSetup';

/** A browser's history, as far as the router uses it: entries with a state, back to the one under. */
function fakeHistory(): HistoryLike & { entries: unknown[]; at: number; onPop: (state: unknown) => void } {
  const h = {
    entries: [null] as unknown[],
    at: 0,
    onPop: (_: unknown): void => undefined,
    get state(): unknown {
      return h.entries[h.at];
    },
    pushState(state: unknown): void {
      h.entries.length = h.at + 1;
      h.entries.push(state);
      h.at++;
    },
    replaceState(state: unknown): void {
      h.entries[h.at] = state;
    },
    back(): void {
      if (h.at === 0) return;
      h.at--;
      h.onPop(h.entries[h.at]);
    },
  };
  return h;
}

function menus(may: (s: Screen) => boolean = () => true): { router: Router; history: ReturnType<typeof fakeHistory>; shown: Screen[] } {
  const history = fakeHistory();
  const shown: Screen[] = [];
  const router = new Router('home', history, (s) => void shown.push(s), may);
  history.onPop = (state) => router.popped(state);
  return { router, history, shown };
}

describe('the menus, screen to screen', () => {
  it('come up on the first page; each move forward is an entry, and Back goes one screen back', () => {
    const { router, history, shown } = menus();
    router.enter();
    expect(router.screen).toBe('home');
    expect(history.entries).toHaveLength(1);
    router.go('local');
    expect(router.screen).toBe('local');
    expect(history.entries).toHaveLength(2);
    router.back();
    expect(router.screen).toBe('home');
    expect(shown).toEqual(['home', 'local', 'home']);
    // (on the first page there is nowhere back to)
    router.back();
    expect(router.screen).toBe('home');
  });

  it('the gate gives its place to the hub: Back from the hub is the first page, not the gate', () => {
    const { router, history } = menus();
    router.enter();
    router.go('gate');
    router.go('hub', true);
    expect(history.entries).toHaveLength(2);
    expect(screenOf(history.state)).toBe('hub');
    router.back();
    expect(router.screen).toBe('home');
  });

  it('a page that comes up on another screen (out of a room) has no entry under it: Back goes straight to the first page', () => {
    const { router, history } = menus();
    router.enter('hub');
    expect(router.screen).toBe('hub');
    router.back();
    expect(router.screen).toBe('home');
    expect(history.entries).toHaveLength(1);
    expect(screenOf(history.state)).toBe('home');
  });

  it('a screen that may not be shown is not: the first page is', () => {
    const { router } = menus((s) => s !== 'hub' && s !== 'gate');
    router.enter('hub');
    expect(router.screen).toBe('home');
    router.go('gate');
    expect(router.screen).toBe('home');
    router.go('local');
    expect(router.screen).toBe('local');
  });

  it('while a match is played the menus hear nothing; they come back where asked', () => {
    const { router, history, shown } = menus();
    router.enter();
    router.go('local');
    router.leave();
    expect(router.open).toBe(false);
    history.back();
    router.go('hub');
    expect(router.screen).toBe('local');
    expect(shown).toEqual(['home', 'local']);
    router.enter('local');
    expect(shown).toEqual(['home', 'local', 'local']);
    expect(router.open).toBe(true);
  });

  it('reads only its own history states', () => {
    expect(screenOf(null)).toBeNull();
    expect(screenOf({ screen: 'nonsense' })).toBeNull();
    expect(screenOf({ screen: 'hub', depth: 3 })).toBe('hub');
    const { router } = menus();
    router.enter('local');
    router.popped({ something: 'else' });
    expect(router.screen).toBe('home');
  });
});

describe('the first page (D58, D59)', () => {
  it('a first visit has the focus on Play Local; afterwards, on the choice made last', () => {
    expect(homeFocus(undefined, true)).toBe('local');
    expect(homeFocus('local', true)).toBe('local');
    expect(homeFocus('online', true)).toBe('online');
    expect(homeFocus('nonsense', true)).toBe('local');
  });

  it('never on Play Online where the build has no online side', () => {
    expect(homeFocus('online', false)).toBe('local');
  });
});

describe('the gate and the hub', () => {
  it("a guest's name follows the rule of account names", () => {
    expect(guestWhy('Ana')).toBeNull();
    expect(guestWhy('Ana Maria_2')).toBeNull();
    expect(guestWhy('')).not.toBeNull();
    expect(guestWhy('ab')).not.toBeNull();
    expect(guestWhy(' Ana')).not.toBeNull();
    expect(guestWhy('x'.repeat(21))).not.toBeNull();
    expect(guestWhy('<b>Ana</b>')).not.toBeNull();
  });

  it('a server that does not answer is asked again after 1, 2, 4, 8, then every 15 s', () => {
    expect(RETRY_AFTER).toEqual([1, 2, 4, 8, 15]);
  });
});

describe('the Play page', () => {
  it('a code as typed: lower case raised, what is not in the code alphabet dropped, four at most', () => {
    expect(codeTyped('k7qf')).toBe('K7QF');
    expect(codeTyped(' k-7 q.f! ')).toBe('K7QF');
    expect(codeTyped('k7qfzz')).toBe('K7QF');
    // (letters and digits left out of the alphabet because they read alike)
    expect(codeTyped('0O1I')).toBe('');
  });

  it("a room's row says who made it, where, with what and how full it is", () => {
    const [top, sub] = roomLines({ code: 'K7QF', by: 'Ana', scenario: 'desk', species: ['ant', 'bee'], taken: 1, seats: 2, ranked: false, size: 3, turnSeconds: 30 }, { map: 'Desk', teams: 'Ants vs Bees' });
    expect(top).toBe('Ana · Desk');
    expect(sub).toBe('Ants vs Bees · 3 bugs a team · 30 s a turn · 1 of 2 players');
    expect(roomLines({ code: 'K7QF', by: '', scenario: 'desk', species: [], taken: 0, seats: 2, ranked: true, size: 1, turnSeconds: 0 }, { map: 'Desk', teams: '' })[0]).toBe('A player · Desk · ranked');
  });

  it('says how long till the day ends', () => {
    expect(until(5 * 3600_000 + 12 * 60_000, 0)).toBe('5 h 12 min');
    expect(until(40 * 60_000, 0)).toBe('40 min');
    expect(until(0, 1000)).toBe('0 min');
  });
});

describe('a room made in the hub (P1: the client builds the setup, protocol 1)', () => {
  const maker: Maker = { growth: () => ({ level: 4, passives: [], items: {} }), names: (id) => (id === 'ant' ? ['Zé', 'Ana'] : undefined) };

  it('gives a setup a match is made of, for every map and every number of teams', () => {
    for (const sc of SCENARIOS)
      for (let teams = 2; teams <= MAX_TEAMS; teams++) {
        const c = roomChoice(4242, false);
        c.scenario = sc.id;
        c.teams = teams;
        c.size = 2;
        const ask = roomAsk(c, 'public', maker);
        expect(ask.setup.scenario).toBe(sc.id);
        expect(ask.setup.size).toEqual(sc.mapSize ?? [5, 3, 5]);
        expect(ask.setup.teams).toHaveLength(teams);
        const { match } = setUp(ask.setup);
        expect(match.teams).toHaveLength(teams);
        expect(match.units).toHaveLength(teams * 2);
      }
  }, 120_000);

  it("is today's `create`, as the room server reads it", () => {
    const c = roomChoice(7, false);
    const ask = roomAsk(c, 'public', maker);
    const m = readToServer(JSON.stringify({ t: 'create', protocol: PROTOCOL, name: 'Ana', setup: ask.setup, ranked: false, computers: ask.computers, listed: ask.listed }));
    expect(m?.t).toBe('create');
  });

  it('the first seat is the maker’s: its growth and its bugs’ names; the others start at a first level', () => {
    const c = roomChoice(7, false);
    c.teams = 3;
    const { setup } = roomAsk(c, 'public', maker);
    expect(setup.teams[0].growth?.level).toBe(4);
    expect(setup.teams[0].names).toEqual(['Zé', 'Ana']);
    expect(setup.teams[1].growth?.level).toBe(1);
    expect(setup.teams[1].names).toBeUndefined();
    expect(setup.teams.map((t) => t.species)).toEqual(SPECIES.slice(0, 3).map((s) => s.id));
    expect(setup.teams.map((t) => t.color)).toEqual(SIDES.slice(0, 3).map((s) => s.color));
    expect(setup.seed).toBe(7);
    expect(setup.fresh).toBe(true);
    for (const t of setup.teams) expect(t.members).toHaveLength(c.size);
  });

  it('with levels off nobody brings growth', () => {
    const c = roomChoice(7, false);
    c.equal = true;
    for (const t of roomAsk(c, 'public', maker).setup.teams) expect(t.growth).toBeUndefined();
  });

  it('the settings are the shipped ones, whatever the maker changed for local play', () => {
    const { setup } = roomAsk(roomChoice(7, false), 'public', maker);
    expect(setup.tuning.changed).toEqual({});
    expect(setup.tuning.hash).toBe(TUNING.defaults().hash);
  });

  it('who may join: a public room is listed, a private one is not; seats are for players', () => {
    const c = roomChoice(7, false);
    expect(isSolo(c)).toBe(false);
    expect(roomAsk(c, 'public', maker)).toMatchObject({ listed: true, solo: false, computers: undefined });
    expect(roomAsk(c, 'private', maker)).toMatchObject({ listed: false, solo: false });
  });

  it('the computer on some seats: the server plays them; on every other seat, it is a solo room, never listed', () => {
    const c = roomChoice(7, false);
    c.teams = 3;
    c.players[2] = 'hard';
    expect(roomAsk(c, 'public', maker)).toMatchObject({ listed: true, solo: false, computers: [null, null, 'hard'] });
    const solo = roomChoice(7, true);
    solo.teams = 4;
    expect(isSolo(solo)).toBe(true);
    expect(roomAsk(solo, 'public', maker)).toMatchObject({ listed: false, solo: true, computers: [null, 'normal', 'normal', 'normal'] });
    // (the seats past the teams in play do not count)
    const two = roomChoice(7, false);
    two.players[1] = 'easy';
    expect(isSolo(two)).toBe(true);
  });

  it('a squad picked for more bugs than the team has now is cut to its size', () => {
    const c = roomChoice(7, false);
    c.members[0] = roomAsk(c, 'public', maker).setup.teams[0].members?.slice() ?? [];
    c.size = 2;
    expect(roomAsk(c, 'public', maker).setup.teams[0].members).toHaveLength(2);
  });
});

describe('the screens and the layers', () => {
  const dir = 'src/ui/screens';
  const sources = readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')] as const);

  it('no screen imports main', () => {
    for (const [f, code] of sources) expect(/from\s+['"](\.\.\/)+main['"]/.test(code), f).toBe(false);
  });

  it('the first page and the pickers know nothing of the server (D2)', () => {
    for (const f of ['src/ui/screens/home.ts', 'src/ui/setup.ts', 'src/ui/pickers/picks.ts', 'src/ui/pickers/teamCard.ts', 'src/ui/pickers/optionsPanel.ts']) expect(/from\s+['"][^'"]*\/net\//.test(readFileSync(f, 'utf8')), f).toBe(false);
  });

  it('the local setup has no way online; only the session module reads the kept sessions', () => {
    expect(readFileSync('src/ui/setup.ts', 'utf8')).not.toMatch(/Go Online|onOnline/);
    const main = readFileSync('src/main.ts', 'utf8');
    expect(main).not.toMatch(/settings\.(get|set)(<[^>]*>)?\('sessions?'/);
    expect(main).not.toMatch(/OnlineBox/);
  });
});
