import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createLobby, reduce, SYSTEM, viewOf, type Identity, type Lobby, type LobbyAction, type LobbyResult } from '../src/net/lobby';
import type { InRoom } from '../src/net/onlineSession';
import { changeLines, lobbyView, nextSkill, pickNextClass, pickNextSpecial, pickSpecies, RANKED_RULES, ratedLine, roomLine, skillName, startLine } from '../src/online/lobbyView';
import { failText, MAP_SOON } from '../src/online/texts';

const NOW = 1_000_000;
const guest = (name: string): Identity => ({ key: `g:${name}`, name, guest: true, confirmed: false });
const acct = (name: string): Identity => ({ key: `a:${name}`, name, guest: false, confirmed: true, levels: { ant: 5 } });
const ok = (r: LobbyResult): Lobby => {
  if (!r.ok) throw new Error(`refused: ${r.code}`);
  return r.lobby;
};
const act = (l: Lobby, who: number, a: LobbyAction, now = NOW): Lobby => ok(reduce(l, who, a, now, { seed: 99 }));
const make = (teams = 2, host = acct('Ana')): Lobby => ok(createLobby({ code: 'K7QF', options: { teams, scenario: 'pc-case' } }, host, NOW, { seed: 7 }));
const join = (l: Lobby, who: Identity): Lobby => act(l, SYSTEM, { t: 'join', who });
/** The room as member `me` is told it. */
const as = (l: Lobby, me: number): InRoom => ({ rev: l.rev, state: viewOf(l, me), me });

describe('the lobby, as its screen shows it', () => {
  it('a room just made: its host alone, an open seat, and Start that says what it waits for', () => {
    const v = lobbyView(as(make(), 0));
    expect([v.code, v.phase, v.isHost]).toEqual(['K7QF', 'lobby', true]);
    expect(v.header).toBe('Casual · Public · Tower Case');
    expect(v.seats.map((s) => [s.side, s.state, s.who])).toEqual([['Red', 'player', 'Ana'], ['Blue', 'open', 'Open seat'], ['Green', 'closed', 'Closed'], ['Gold', 'closed', 'Closed']]);
    expect(v.seats[0]).toMatchObject({ mine: true, isHost: true, guest: false });
    expect(v.main).toEqual({ ask: 'start', label: 'Start', enabled: false, line: 'Waiting for Blue: close the seat, or give it to the computer.' });
    expect([v.mayOptions, v.mayShuffle, v.mayVisibility]).toEqual([true, true, true]);
    expect(v.members.map((m) => [m.name, m.me, m.isHost, m.side])).toEqual([['Ana', true, true, 'Red']]);
  });

  it('Start waits for each thing in its turn, and says which: two teams, an empty seat, a player not ready', () => {
    let l = make();
    // (one team only: the lobby's own rules keep two seats in the match, so this is a state the server never sends)
    const view = viewOf(l, 0);
    const one = { ...view, slots: view.slots.map((q, i) => (i === 1 ? { ...q, state: 'closed' as const } : q)) };
    expect(startLine(one)).toBe('A match needs two teams.');
    expect(reduce(l, 0, { t: 'slot', slot: 1, set: 'closed' }, NOW)).toMatchObject({ ok: false, code: 'teams' });
    l = join(l, guest('Rui'));
    expect(lobbyView(as(l, 0)).main).toMatchObject({ ask: 'start', enabled: false, line: 'Waiting for Rui to be ready.' });
    expect(startLine(viewOf(l, 0))).toBe('Waiting for Rui to be ready.');
    l = act(l, 1, { t: 'ready', on: true });
    expect(lobbyView(as(l, 0)).main).toEqual({ ask: 'start', label: 'Start', enabled: true, line: '' });
    // (a third seat opened: it waits again, for that seat)
    l = act(l, 0, { t: 'slot', slot: 2, set: 'open' });
    expect(lobbyView(as(l, 0)).main.line).toBe('Waiting for Green: close the seat, or give it to the computer.');
    l = act(l, 0, { t: 'slot', slot: 2, set: { computer: 'hard' } });
    expect(lobbyView(as(l, 0)).seats[2]).toMatchObject({ who: 'Computer', skill: 'hard' });
  });

  it('a button is off exactly when the server would refuse it', () => {
    const l = join(make(3), guest('Rui'));
    for (const me of [0, 1]) {
      const v = lobbyView(as(l, me));
      for (const s of v.seats) {
        const would = (a: LobbyAction): boolean => reduce(l, me, a, NOW).ok;
        expect(s.may.sit, `sit ${me} ${s.index}`).toBe(s.state === 'open' && would({ t: 'sit', slot: s.index }));
        if (s.may.close) expect(would({ t: 'slot', slot: s.index, set: 'closed' })).toBe(true);
        if (s.may.open) expect(would({ t: 'slot', slot: s.index, set: 'open' })).toBe(true);
        if (s.may.computer) expect(would({ t: 'slot', slot: s.index, set: { computer: 'normal' } })).toBe(true);
        if (s.may.kick) expect(would({ t: 'kick', member: s.member })).toBe(true);
        if (s.may.host) expect(would({ t: 'host', member: s.member })).toBe(true);
        if (s.may.left >= 0) expect(would({ t: 'swap', a: s.index, b: s.may.left })).toBe(true);
        if (s.may.right >= 0) expect(would({ t: 'swap', a: s.index, b: s.may.right })).toBe(true);
      }
    }
  });

  it('the host may open, close and hand seats to the computer, kick and pass the host on; a player may not', () => {
    const l = join(make(3), guest('Rui'));
    const host = lobbyView(as(l, 0));
    expect(host.seats[1].may).toMatchObject({ kick: true, host: true, pick: false, sit: false });
    expect(host.seats[2].may).toMatchObject({ close: true, computer: true, open: false, skill: false });
    expect(host.seats[3].may).toMatchObject({ open: true, computer: true, close: false });
    expect(host.seats[0].may).toMatchObject({ kick: false, host: false, pick: true });
    const rui = lobbyView(as(l, 1));
    expect(rui.isHost).toBe(false);
    expect([rui.mayOptions, rui.mayShuffle, rui.mayVisibility]).toEqual([false, false, false]);
    for (const s of rui.seats) expect(s.may).toMatchObject({ open: false, close: false, computer: false, skill: false, kick: false, host: false, left: -1, right: -1 });
    expect(rui.seats[1].may.pick).toBe(true);
    expect(rui.seats[0].may.pick).toBe(false);
    // (an open seat may be sat in: the player moves there)
    expect(rui.seats[2].may.sit).toBe(true);
  });

  it("a player's own card is theirs until Ready; the host picks for the computer", () => {
    let l = join(make(3), guest('Rui'));
    l = act(l, 0, { t: 'slot', slot: 2, set: { computer: 'normal' } });
    expect(lobbyView(as(l, 1)).main).toEqual({ ask: 'ready', label: 'Ready', enabled: true, line: 'Pick your team, then press Ready.' });
    expect(lobbyView(as(l, 0)).seats[2].may).toMatchObject({ pick: true, skill: true });
    expect(lobbyView(as(l, 1)).seats[2].may.pick).toBe(false);
    l = act(l, 1, { t: 'ready', on: true });
    const rui = lobbyView(as(l, 1));
    expect(rui.seats[1]).toMatchObject({ ready: true, status: 'ready' });
    expect(rui.seats[1].may.pick).toBe(false);
    expect(rui.main).toEqual({ ask: 'unready', label: 'Not ready', enabled: true, line: 'Waiting for the host to start.' });
  });

  it('the countdown: the host may cancel, a player may say wait, and both read the seconds', () => {
    let l = join(make(), guest('Rui'));
    l = act(l, 1, { t: 'ready', on: true });
    l = act(l, 0, { t: 'start' });
    expect(l.state).toBe('countdown');
    expect(lobbyView(as(l, 0), null, 2.2).main).toEqual({ ask: 'cancel', label: 'Cancel', enabled: true, line: 'Starting in 3…' });
    expect(lobbyView(as(l, 1), null, 0.4).main).toEqual({ ask: 'unready', label: 'Wait!', enabled: true, line: 'Starting in 1…' });
    expect(lobbyView(as(l, 1)).main.line).toBe('Starting');
    // (nothing of the room is changed while it counts)
    const v = lobbyView(as(l, 0));
    expect([v.mayOptions, v.mayShuffle, v.mayVisibility]).toEqual([false, false, false]);
    for (const s of v.seats) expect(s.may).toMatchObject({ open: false, close: false, computer: false, kick: false, pick: false });
    expect(roomLine(viewOf(l, 0))).toBe('Room K7QF · Tower Case · 2/2 · starting');
  });

  it('says how each member stands: loading the map, not ready, ready, reconnecting', () => {
    let l = join(make(), guest('Rui'));
    const status = (): string[] => lobbyView(as(l, 0)).members.map((m) => m.status);
    expect(status()).toEqual(['host · loading the map', 'loading the map']);
    l = act(l, 0, { t: 'warm', rev: l.rev });
    l = act(l, 1, { t: 'warm', rev: l.rev });
    expect(status()).toEqual(['host', 'not ready']);
    l = act(l, 1, { t: 'ready', on: true });
    expect(status()).toEqual(['host', 'ready']);
    l = act(l, 1, { t: 'conn', here: false });
    expect(status()).toEqual(['host', 'reconnecting']);
    expect(lobbyView(as(l, 0)).seats[1].away).toBe(true);
  });

  it('the room in a line, for the bar over the other pages', () => {
    let l = make();
    expect(roomLine(viewOf(l, 0))).toBe('Room K7QF · Tower Case · 1/2 · waiting for players');
    l = join(l, guest('Rui'));
    expect(roomLine(viewOf(l, 0))).toBe('Room K7QF · Tower Case · 2/2 · waiting for Ready');
    l = act(l, 1, { t: 'ready', on: true });
    expect(roomLine(viewOf(l, 0))).toBe('Room K7QF · Tower Case · 2/2 · everyone is ready');
  });
});

describe('a ranked room, as its screen shows it (P2b)', () => {
  const ranked = (): Lobby => join(ok(createLobby({ code: 'K7QF', ranked: true }, acct('Ana'), NOW, { seed: 7, scenario: 'fridge' })), acct('Rui'));

  it('says its rules, hides the other team, and leaves the host nothing of the match to choose', () => {
    let l = ranked();
    l = act(l, 0, { t: 'pick', species: 'bee' });
    l = act(l, 1, { t: 'pick', species: 'cockroach' });
    const v = lobbyView(as(l, 0));
    expect([v.ranked, v.rules, v.header]).toEqual([true, RANKED_RULES, 'Ranked · Public · Mini Fridge']);
    // (alone in it, it waits for a player: no seat to close, no computer to give it to)
    expect(lobbyView(as(ok(createLobby({ code: 'K7QF', ranked: true }, acct('Ana'), NOW, { seed: 7, scenario: 'fridge' })), 0)).main.line).toBe('Waiting for a second player.');
    expect([v.mayOptions, v.mayShuffle, v.mayVisibility]).toEqual([false, false, true]);
    const [mine, theirs] = [v.seats.find((s) => s.mine)!, v.seats.find((s) => s.state === 'player' && !s.mine)!];
    expect([mine.hidden, theirs.hidden, theirs.who]).toEqual([false, true, 'Rui']);
    expect(JSON.stringify(as(l, 0).state)).not.toContain('cockroach');
    // (no kick, no swap, no seat given to the computer: D63)
    for (const s of v.seats) expect([s.may.kick, s.may.close, s.may.open, s.may.computer], String(s.index)).toEqual([false, false, false, false]);
    expect(lobbyView(as(l, 1)).main).toMatchObject({ ask: 'ready', enabled: true, line: 'Pick your team, then press Ready: Ready locks your pick.' });
    // (a casual room says none of it)
    const casual = lobbyView(as(make(), 0));
    expect([casual.ranked, casual.rules, casual.rated]).toEqual([false, '', '']);
  });

  it('says before Start whether the match will be rated, and why not (§4.9)', () => {
    let l = ranked();
    expect(lobbyView(as(l, 0)).rated).toBe('This match will be rated.');
    l = act(l, SYSTEM, { t: 'rated', on: false, why: 'daily-cap' });
    expect(lobbyView(as(l, 0), null, null, { sameOpponentDaily: 3 }).rated).toBe('You have played Rui 3 times today: this match will not be rated.');
    expect(lobbyView(as(l, 1), null, null, { sameOpponentDaily: 1 }).rated).toBe('You have played Ana 1 time today: this match will not be rated.');
    expect(lobbyView(as(l, 1)).rated).toBe('You have played Ana enough today: this match will not be rated.');
    expect(ratedLine(viewOf(act(l, SYSTEM, { t: 'rated', on: false, why: 'other' }), 0), 0)).toBe('This match will not be rated.');
    // (through the countdown; not in the match)
    l = act(act(l, 1, { t: 'ready', on: true }), 0, { t: 'start' });
    expect(lobbyView(as(l, 0), null, null, { sameOpponentDaily: 3 }).rated).toMatch(/not be rated/);
    expect(ratedLine({ ...viewOf(l, 0), state: 'match' }, 0, 3)).toBe('');
  });

  it("the host's switch between casual and ranked is off exactly when the server would refuse it, with the reason", () => {
    const you = { kind: 'account' as const, id: 1, name: 'Ana', confirmed: true };
    // (two confirmed accounts, two seats, no computers: it may be turned)
    let l = join(make(2), acct('Rui'));
    expect(lobbyView(as(l, 0), you).rankedSwitch).toEqual({ shown: true, enabled: true, why: '' });
    expect(lobbyView(as(l, 1), you).rankedSwitch.shown).toBe(false);
    expect(reduce(l, 0, { t: 'ranked', on: true }, NOW, { seed: 1, scenario: 'desk' }).ok).toBe(true);
    // (a guest in the room)
    l = join(make(2), guest('Eva'));
    expect(lobbyView(as(l, 0), you).rankedSwitch).toEqual({ shown: true, enabled: false, why: 'Ranked needs every player to have an account with a confirmed email.' });
    // (a computer; a third seat)
    l = act(make(2), 0, { t: 'slot', slot: 1, set: { computer: 'easy' } });
    expect(lobbyView(as(l, 0), you).rankedSwitch).toMatchObject({ enabled: false, why: 'Ranked is for two players: no computers.' });
    expect(lobbyView(as(make(3), 0), you).rankedSwitch).toMatchObject({ enabled: false, why: 'Ranked is for two players: close the other seats.' });
    // (a host who is a guest, or not confirmed)
    expect(lobbyView(as(make(2, guest('Eva')), 0), { ...you, kind: 'guest', confirmed: false }).rankedSwitch).toMatchObject({ enabled: false, why: 'Ranked needs every player to have an account with a confirmed email.' });
    // (and back to casual, always)
    expect(lobbyView(as(ranked(), 0), you).rankedSwitch).toEqual({ shown: true, enabled: true, why: '' });
  });

  it('says that the room turned ranked, or casual', () => {
    const l = join(make(2), acct('Rui'));
    const turned = ok(reduce(l, 0, { t: 'ranked', on: true }, NOW, { seed: 1, scenario: 'desk' }));
    expect(changeLines(viewOf(l, 1), viewOf(turned, 1), 1).join(' ')).toContain('The room is ranked now');
    expect(changeLines(viewOf(turned, 1), viewOf(act(turned, 0, { t: 'ranked', on: false }), 1), 1).join(' ')).toContain('The room is casual now.');
  });
});

describe('what a pick asks for', () => {
  it('another creature, the next special, the next class of one bug; for a seat of the computer, with the seat', () => {
    const l = act(make(3), 0, { t: 'slot', slot: 2, set: { computer: 'normal' } });
    const s = viewOf(l, 0);
    expect(pickSpecies('bee')).toEqual({ species: 'bee' });
    expect(pickSpecies('bee', 2)).toEqual({ species: 'bee', slot: 2 });
    const mine = s.slots[0];
    const cls = pickNextClass(mine, 1);
    expect(cls?.classes).toHaveLength(mine.classes.length);
    expect(cls?.classes?.[1]).not.toBe(mine.classes[1]);
    expect(cls?.classes?.[0]).toBe(mine.classes[0]);
    expect(pickNextClass(mine, 9)).toBeNull();
    // (what it asks for is what the server takes)
    if (cls) expect(reduce(l, 0, { t: 'pick', ...cls }, NOW).ok).toBe(true);
    const special = pickNextSpecial(mine, false);
    if (special) {
      expect(special.special).not.toBe(mine.special);
      expect(reduce(act(l, 0, { t: 'options', options: { levels: false } }, NOW + 5000), 0, { t: 'pick', ...special }, NOW + 9000).ok).toBe(true);
    }
    expect(pickNextClass(s.slots[2], 0, 2)).toMatchObject({ slot: 2 });
  });

  it("the computer's skills go round", () => {
    expect([nextSkill('easy'), nextSkill('normal'), nextSkill('hard')]).toEqual(['normal', 'hard', 'easy']);
    expect(skillName('hard')).toBe('Hard');
  });
});

describe('what changed in the room, in words (D11)', () => {
  it('says each option that changed, from what to what', () => {
    const was = make();
    const now = act(was, 0, { t: 'options', options: { turnSeconds: 45, bugs: 4, wind: 0, boxes: false, scenario: 'desk' } }, NOW + 5000);
    expect(changeLines(viewOf(was, 0), viewOf(now, 0), 0)).toEqual(['Map: Tower Case → Desk', 'Bugs each: 3 → 4', 'Turn time: 30 s → 45 s', 'Wind: Windy → Off', 'Boxes: on → off']);
    expect(changeLines(viewOf(was, 0), viewOf(act(was, 0, { t: 'shuffle' }, NOW + 5000), 0), 0)).toEqual(['Another map: shuffled.']);
  });

  it('says who came and went, who the host is now, and who may join', () => {
    const one = make();
    const two = join(one, guest('Rui'));
    expect(changeLines(viewOf(one, 0), viewOf(two, 0), 0)).toEqual(['Rui joined.']);
    // (to the one who came in, nothing: it knows)
    expect(changeLines(viewOf(one, 1), viewOf(two, 1), 1)).toEqual([]);
    const passed = act(two, 0, { t: 'host', member: 1 });
    expect(changeLines(viewOf(two, 1), viewOf(passed, 1), 1)).toEqual(['You are the host now.']);
    expect(changeLines(viewOf(two, 0), viewOf(passed, 0), 0)).toEqual(['Rui is the host now.']);
    const left = act(two, 1, { t: 'leave' });
    expect(changeLines(viewOf(two, 0), viewOf(left, 0), 0)).toEqual(['Rui left.']);
    const priv = act(one, 0, { t: 'visibility', visibility: 'private' });
    expect(changeLines(viewOf(one, 0), viewOf(priv, 0), 0)).toEqual(['Who may join: private.']);
    const locked = act(one, 0, { t: 'visibility', locked: true });
    expect(changeLines(viewOf(one, 0), viewOf(locked, 0), 0)).toEqual(['The room is locked: nobody new may join.']);
    const three = act(one, 0, { t: 'slot', slot: 2, set: 'open' });
    expect(changeLines(viewOf(one, 0), viewOf(three, 0), 0)).toEqual(['Teams: 2 → 3']);
  });

  it('a Ready that the host’s change took back is said to who had pressed it', () => {
    let l = join(make(), guest('Rui'));
    l = act(l, 1, { t: 'ready', on: true });
    const now = act(l, 0, { t: 'options', options: { turnSeconds: 60 } }, NOW + 5000);
    expect(viewOf(now, 1).slots[1].ready).toBe(false);
    expect(changeLines(viewOf(l, 1), viewOf(now, 1), 1)).toEqual(['Turn time: 30 s → 60 s', 'Your Ready was taken back.']);
    expect(changeLines(viewOf(l, 0), viewOf(now, 0), 0)).toEqual(['Turn time: 30 s → 60 s']);
  });
});

describe("what the server's refusals say (§12)", () => {
  it('each code has its words', () => {
    expect(failText('offline')).toBe('The game server does not answer.');
    expect(failText('lost')).toBe('Connection lost. Reconnecting…');
    expect(failText('protocol')).toBe('The game was updated. Reload to play online.');
    expect(failText('build')).toBe(failText('protocol'));
    expect(failText('full')).toBe('The server is full. Try again in a moment.');
    expect(failText('banned')).toBe('This account cannot play online.');
    expect(failText('replaced')).toBe('This account is now playing in another window.');
    expect(failText('session')).toBe('You were signed out.');
    expect(failText('no-room')).toBe('No room with that code. It may have started or closed.');
    expect(failText('room-full')).toBe('That room is full.');
    expect(failText('room-locked')).toBe('That room is locked.');
    expect(failText('kicked')).toBe('The host removed you from the room.');
    expect(failText('name-taken')).toBe('That name belongs to an account. Choose another.');
    expect(failText('desync')).toBe('Your game went out of step: catching up…');
    expect(failText('fault')).toBe('This match hit a fault of the game and does not count. It was reported.');
    for (const code of ['empty', 'idle', 'restart', 'broken']) expect(failText(`closed-${code}`)).not.toBe('That could not be done.');
    expect(MAP_SOON).toMatch(/map/);
  });

  it("a code it has no words for: the server's own, as a sentence; none: a plain one", () => {
    expect(failText('new-code', 'something else')).toBe('Something else.');
    expect(failText('new-code', 'wait a moment!')).toBe('Wait a moment!');
    expect(failText('new-code')).toBe('That could not be done.');
  });

  it('every code the lobby refuses with has words of its own', () => {
    const codes = [...readFileSync('src/net/lobby.ts', 'utf8').matchAll(/no\('([a-z-]+)'/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(10);
    // (but the server's own actions, which no player sends)
    for (const code of new Set(codes)) if (!/^not-(auto|system|soloed)$/.test(code)) expect(failText(code), code).not.toBe('That could not be done.');
    for (const code of ['ranked-leaves', 'ranked-members', 'room-ranked', 'claimed']) expect(failText(code), code).not.toBe('That could not be done.');
  });
});

describe('the lobby view', () => {
  it('knows no screen', () => {
    for (const f of ['src/online/lobbyView.ts', 'src/online/texts.ts']) {
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code.match(/\b(document|window|location)\.[a-zA-Z]/), f).toBeNull();
      const imports = [...code.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
      expect(imports.filter((i) => /three|\/(render|ui|input|audio|data|debug|workers)\//.test(i)), f).toEqual([]);
    }
  });
});
