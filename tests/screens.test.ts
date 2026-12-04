import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RETRY_S } from '../src/net/onlineSession';
import type { RoomRow } from '../src/net/protocol2';
import { guestWhy } from '../src/ui/screens/gate';
import { homeFocus } from '../src/ui/screens/home';
import { rowLines } from '../src/online/finding';
import { codeTyped, until } from '../src/ui/screens/playPage';
import { Router, screenOf, type HistoryLike, type Screen } from '../src/ui/screens/router';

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
    expect(RETRY_S).toEqual([1, 2, 4, 8, 15]);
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

  it("a room's row says who made it, where, how full it is and by what rules", () => {
    const row: RoomRow = { code: 'K7QF', host: { name: 'Ana' }, players: [1, 3], computers: 1, ranked: false, scenario: 'desk', mode: 'ffa', bugs: 3, turnSeconds: 30, since: 0 };
    expect(rowLines(row, 'Desk', 30_000)).toEqual(['Ana · Desk', 'Free for all · 1/3 players · 1 computer · 3 bugs a team · 30 s a turn · waiting just now']);
    expect(rowLines({ ...row, host: { name: '' }, players: [1, 2], computers: 0, bugs: 1 }, 'Desk', 5 * 60_000)).toEqual(['A player · Desk', '1 v 1 · 1/2 players · 1 bug a team · 30 s a turn · waiting 5 min']);
  });

  it('says how long till the day ends', () => {
    expect(until(5 * 3600_000 + 12 * 60_000, 0)).toBe('5 h 12 min');
    expect(until(40 * 60_000, 0)).toBe('40 min');
    expect(until(0, 1000)).toBe('0 min');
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

  it("rooms are protocol 2's: the client makes no setup, takes no seat and opens no connection of a room's own", () => {
    const all = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
    for (const f of all('src')) {
      const code = readFileSync(f, 'utf8');
      expect(/NetClient|waitingBox|roomAsk|net\/client['"]/.test(code), f).toBe(false);
      // (one connection, the online session's: nothing else opens a socket)
      if (!f.endsWith('main.ts')) expect(/new WebSocket\(/.test(code), f).toBe(false);
    }
    expect(readFileSync('src/main.ts', 'utf8').match(/new WebSocket\(/g)).toHaveLength(1);
  });

  it('the local setup has no way online; only the session module reads the kept sessions', () => {
    expect(readFileSync('src/ui/setup.ts', 'utf8')).not.toMatch(/Go Online|onOnline/);
    const main = readFileSync('src/main.ts', 'utf8');
    expect(main).not.toMatch(/settings\.(get|set)(<[^>]*>)?\('sessions?'/);
    expect(main).not.toMatch(/OnlineBox/);
  });
});
