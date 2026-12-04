import { describe, expect, it } from 'vitest';
import { createLobby, reduce, SYSTEM, viewOf, type Identity, type Lobby, type LobbyAction, type LobbyResult } from '../src/net/lobby';
import type { InRoom } from '../src/net/onlineSession';
import type { RoomRow } from '../src/net/protocol2';
import { alone, capLine, filterRows, LISTED_LINE, modeName, notStandard, quickRules, ratedTileLine, rowLines, saidLine, Social, SOLO_LINE, truthLine, waited } from '../src/online/finding';
import { lobbyView } from '../src/online/lobbyView';
import { resultText } from '../src/online/onlineMatch';
import { failText } from '../src/online/texts';

const NOW = 1_000_000;
const guest = (name: string): Identity => ({ key: `g:${name}`, name, guest: true, confirmed: false });
const acct = (name: string): Identity => ({ key: `a:${name}`, name, guest: false, confirmed: true });
const ok = (r: LobbyResult): Lobby => {
  if (!r.ok) throw new Error(`refused: ${r.code}`);
  return r.lobby;
};
const act = (l: Lobby, who: number, a: LobbyAction): Lobby => ok(reduce(l, who, a, NOW, { seed: 9 }));
const quick = (ranked = false): Lobby => ok(createLobby({ code: 'K7QF', auto: true, ranked, visibility: 'public' }, acct('Ana'), NOW, { seed: 7, scenario: 'desk' }));
const hosted = (options: Record<string, unknown> = {}): Lobby => ok(createLobby({ code: 'K7QF', options: { scenario: 'desk', ...options } }, acct('Ana'), NOW, { seed: 7 }));
const join = (l: Lobby, who: Identity): Lobby => act(l, SYSTEM, { t: 'join', who });
const as = (l: Lobby, me: number): InRoom => ({ rev: l.rev, state: viewOf(l, me), me });
const row = (more: Partial<RoomRow> = {}): RoomRow => ({ code: 'K7QF', host: { name: 'Ana' }, scenario: 'desk', mode: 'ffa', players: [1, 2], computers: 0, bugs: 3, turnSeconds: 30, ranked: false, since: 0, ...more });

describe('the line of truth (D55)', () => {
  it('says how many are online and how many rooms wait; alone, it says so', () => {
    expect(truthLine(7, 2)).toBe('7 players online · 2 rooms waiting');
    expect(truthLine(2, 1)).toBe('2 players online · 1 room waiting');
    expect(truthLine(3, 0)).toBe('3 players online · no room waiting');
    expect(truthLine(1, 1)).toBe('You are the only one online right now.');
    expect(truthLine(0, 0)).toBe('You are the only one online right now.');
  });
});

describe("the room browser's rows and filters (§6.3)", () => {
  it('a row: the host and the map; the mode, the seats taken, the rules, the computer, how long it has waited', () => {
    expect(rowLines(row(), 'Desk', 20_000)).toEqual(['Ana · Desk', '1 v 1 · 1/2 players · 3 bugs a team · 30 s a turn · waiting just now']);
    expect(rowLines(row({ players: [2, 3], computers: 1, bugs: 1, turnSeconds: 45, host: { name: '' } }), 'Desk', 3 * 60_000 + 5000)).toEqual(['A player · Desk', 'Free for all · 2/3 players · 1 computer · 1 bug a team · 45 s a turn · waiting 3 min']);
    // (two teams, one the computer's: still one against one)
    expect(rowLines(row({ players: [0, 1], computers: 1 }), 'Desk', 0)[1].startsWith('1 v 1 · ')).toBe(true);
    expect([modeName(2), modeName(3), modeName(4)]).toEqual(['1 v 1', 'Free for all', 'Free for all']);
    expect([waited(0, 59_000), waited(0, 61_000), waited(0, 125 * 60_000), waited(5000, 0)]).toEqual(['just now', '1 min', '2 h 5 min', 'just now']);
  });

  it('the filters: all, casual, ranked; never the room one is in', () => {
    const rows = [row({ code: 'AAAA' }), row({ code: 'BBBB', ranked: true }), row({ code: 'CCCC' })];
    expect(filterRows(rows, 'all').map((r) => r.code)).toEqual(['AAAA', 'BBBB', 'CCCC']);
    expect(filterRows(rows, 'casual').map((r) => r.code)).toEqual(['AAAA', 'CCCC']);
    expect(filterRows(rows, 'ranked').map((r) => r.code)).toEqual(['BBBB']);
    expect(filterRows(rows, 'all', 'CCCC').map((r) => r.code)).toEqual(['AAAA', 'BBBB']);
  });
});

describe('the tiles (§3.4)', () => {
  it('Quick Match on Ranked says when no rated opponent is left today', () => {
    expect(ratedTileLine(false, 3)).toBe('Everyone online has played you 3 times today: a match now would not be rated.');
    expect(ratedTileLine(false, 1)).toBe('Everyone online has played you 1 time today: a match now would not be rated.');
    expect(ratedTileLine(true, 3)).toBe('');
    expect(ratedTileLine(undefined, 3)).toBe('');
  });

  it('the solo tile shows the cap of experience against the computer (O7), and the results do', () => {
    expect(capLine({ today: 300, cap: 500 })).toBe('Experience against the computer today: 300 / 500');
    expect(capLine({ today: 640, cap: 500 })).toBe('Experience against the computer today: 500 / 500');
    const result = { ranked: false, goals: [], players: [{ seat: 0, name: 'Ana', place: 1, ratings: {}, xp: 58, rated: false }, { seat: 1, name: 'Computer', place: 2, ratings: {}, xp: 0, rated: false }] } as never;
    expect(resultText({ ...(result as object), computer: { today: 358, cap: 500 } } as never, 0)).toBe('Won · not ranked · +58 xp on your account\nExperience against the computer today: 358 / 500');
    expect(resultText({ ...(result as object), computer: { today: 500, cap: 500 } } as never, 0)).toContain('500 / 500: no more today (goals still count)');
    expect(resultText(result, 0)).toBe('Won · not ranked · +58 xp on your account');
  });
});

describe('a Quick Match room, as its lobby says it (§6.2, D16, D56)', () => {
  it('alone in a casual one: it is listed, and the ways on are the computer now, a friend, or waiting', () => {
    const a = alone(as(quick(), 0));
    expect(a).toMatchObject({ kind: 'casual', listed: LISTED_LINE, line: 'You are the only one looking right now.' });
    expect(a?.ways.map((w) => [w.way, w.label])).toEqual([['solo', 'Play the computer now'], ['invite', 'Invite friends'], ['wait', 'Keep waiting']]);
    expect(a?.ways[0].about).toBe(SOLO_LINE);
    expect(SOLO_LINE).toBe('Counts for goals and experience, not for rankings.');
  });

  it('alone in a ranked one: wait, switch to casual, or a friend; never the computer', () => {
    const a = alone(as(quick(true), 0));
    expect(a).toMatchObject({ kind: 'ranked', line: 'Nobody is looking for a ranked match right now.' });
    expect(a?.ways.map((w) => [w.way, w.label])).toEqual([['wait', 'Wait here'], ['casual', 'Switch to Casual'], ['invite', 'Invite a friend to a ranked match']]);
    expect(a?.ways.some((w) => w.way === 'solo')).toBe(false);
  });

  it('not that state once someone is there, in a hosted room, or out of the lobby', () => {
    const two = join(quick(), guest('Rui'));
    expect(alone(as(two, 0))).toBeNull();
    expect(alone(as(two, 1))).toBeNull();
    expect(alone(as(hosted(), 0))).toBeNull();
    expect(alone(as(act(quick(), 0, { t: 'solo' }), 0))).toBeNull();
  });

  it("everyone's button is Ready, the host's too: the last Ready starts it", () => {
    const one = lobbyView(as(quick(), 0));
    expect(one.header).toBe('Quick Match · Casual · Public · Desk');
    expect(one.main).toMatchObject({ ask: 'ready', label: 'Ready', enabled: true });
    expect(one.main.line).toContain('when the room is full and everyone is ready');
    let l = join(quick(), guest('Rui'));
    expect(lobbyView(as(l, 0)).main).toMatchObject({ ask: 'ready', label: 'Ready', line: 'Pick your team, then press Ready: the match starts when everyone is ready.' });
    expect(lobbyView(as(l, 1)).main).toMatchObject({ ask: 'ready', label: 'Ready' });
    l = act(l, 0, { t: 'ready', on: true });
    expect(lobbyView(as(l, 0)).main).toMatchObject({ ask: 'unready', label: 'Not ready', line: 'The match starts when everyone is ready.' });
    l = act(l, 1, { t: 'ready', on: true });
    expect(l.state).toBe('countdown');
    expect(lobbyView(as(l, 0), null, 2.2).main).toMatchObject({ ask: 'cancel', line: 'Starting in 3…' });
    // (its host changed an option: a hosted room, with Start)
    const own = act(join(quick(), guest('Rui')), 0, { t: 'options', options: { bugs: 5 } });
    expect(lobbyView(as(own, 0)).main).toMatchObject({ ask: 'start', label: 'Start' });
    expect(lobbyView(as(own, 0)).header).toBe('Casual · Public · Desk');
  });
});

describe('landing in a hosted room: what is not the standard rules (§6.2)', () => {
  const std = quickRules({});
  it('one line, what differs and nothing else', () => {
    expect(notStandard(viewOf(hosted({ bugs: 5, turnSeconds: 60 }), 1), std)).toBe('Not the standard rules: 5 bugs a team · 60 s a turn · levels on');
    expect(notStandard(viewOf(hosted({ levels: false }), 1), std)).toBe('');
    expect(notStandard(viewOf(hosted({ levels: false, teams: 4, wind: 1.6, boxes: false, bugs: 1 }), 1), std)).toBe('Not the standard rules: 4 teams · 1 bug a team · a gale · boxes off');
    const withComputer = act(hosted({ levels: false, teams: 3 }), 0, { t: 'slot', slot: 2, set: { computer: 'hard' } });
    expect(notStandard(viewOf(withComputer, 1), std)).toBe('Not the standard rules: 3 teams · 1 computer');
  });

  it('nothing to say of a Quick Match room, or of a ranked one', () => {
    expect(notStandard(viewOf(quick(), 0), std)).toBe('');
    expect(notStandard(viewOf(quick(true), 0), std)).toBe('');
  });

  it('the standard rules are the server\'s settings, as `welcome` says them', () => {
    expect(std).toEqual({ bugs: 3, turnSeconds: 30, wind: 1, boxes: true, levels: false });
    const own = quickRules({ quickBugs: 5, quickTurnSeconds: 60, quickWind: 0.5, quickBoxes: 0, quickLevels: 1 });
    expect(own).toEqual({ bugs: 5, turnSeconds: 60, wind: 0.5, boxes: false, levels: true });
    expect(notStandard(viewOf(hosted({ bugs: 5, turnSeconds: 60, wind: 0.5, boxes: false }), 1), own)).toBe('');
  });
});

describe('quick chat and the lists kept on the client (§4.11)', () => {
  const kept = (): { map: Map<string, unknown>; get<T>(k: string): T | undefined; set(k: string, v: unknown): void } => {
    const map = new Map<string, unknown>();
    return { map, get: <T>(k: string) => map.get(k) as T | undefined, set: (k, v) => void map.set(k, v) };
  };

  it('a line is worded by its id, with who said it', () => {
    const s = viewOf(join(quick(), guest('Rui')), 0);
    expect(saidLine(s, 1, 'good-game', 0)).toBe('Rui: Good game');
    expect(saidLine(s, 0, 'nice-shot', 0)).toBe('You: Nice shot');
    expect(saidLine(s, 7, 'hello', 0)).toBe('A player: Hello!');
    expect(saidLine(s, 1, '<script>', 0)).toBe('');
  });

  it('a block list by name for this visit, told whenever it changes; a blocked player is not heard', () => {
    const k = kept();
    const told: string[][] = [];
    const social = new Social(k, (names) => told.push([...names]));
    expect([social.blocks, social.blocked('Rui'), social.hears('Rui')]).toEqual([[], false, true]);
    social.block('Rui', true);
    social.block('Zed', true);
    social.block('rui', true);
    expect(social.blocks).toEqual(['rui', 'Zed']);
    expect([social.blocked('RUI'), social.hears('Rui'), social.hears('Ana')]).toEqual([true, false, true]);
    social.block('Zed', false);
    expect(told[told.length - 1]).toEqual(['rui']);
    // (for this visit: another one starts without it; what an older client kept is read, till an account takes it in)
    expect(new Social(k).blocked('Rui')).toBe(false);
    k.set('blocks', ['Rui']);
    const old = new Social(k);
    expect([old.blocked('rui'), old.kept]).toEqual([true, ['Rui']]);
    old.forget();
    expect([k.get('blocks'), new Social(k).blocks]).toEqual([[], []]);
    // (what the account blocks counts too, and is not said twice)
    social.setAccount(['Rui', 'Eva']);
    expect([social.blocks, social.blocked('eva'), social.hears('Eva'), told[told.length - 1]]).toEqual([[], true, false, []]);
    // (what is kept is not trusted to be a list of names)
    k.set('blocks', 'nonsense');
    expect(new Social(k).blocks).toEqual([]);
  });

  it('a mute for this visit, and "mute all", which is remembered', () => {
    const k = kept();
    const social = new Social(k);
    social.mute('Rui', true);
    expect([social.isMuted('rui'), social.hears('Rui'), social.hears('Ana')]).toEqual([true, false, true]);
    social.mute('Rui', false);
    expect(social.hears('Rui')).toBe(true);
    social.muteAll = true;
    expect([social.hears('Rui'), social.hears('Ana')]).toEqual([false, false]);
    const next = new Social(k);
    expect([next.muteAll, next.isMuted('Rui')]).toEqual([true, false]);
  });

  it('the refusals of this phase have words', () => {
    for (const code of ['chat-fast', 'not-soloed', 'not-alone', 'room-ranked']) expect(failText(code), code).not.toBe('That could not be done.');
  });
});
