import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { classesOf, mixedSquad } from '../src/game/classes';
import { computerGrowth, type Growth } from '../src/game/progress';
import { SIDES } from '../src/game/sides';
import { TUNING } from '../src/game/tuning';
import { specialsAt, specialsOf } from '../src/game/weapons';
import { actionOf, buildSetup, createLobby, DEFAULT_CONFIG, defaultSquad, lobbyOf, lobbyProblem, masked, reduce, shippedTuning, startWhy, SYSTEM, viewOf, whyNot, type Draw, type Identity, type Lobby, type LobbyAction, type LobbyResult } from '../src/net/lobby';
import { readRoomState, readToServer2, type RoomState } from '../src/net/protocol2';
import { playRecorded, replay, setUp } from '../src/sim';
import { createRng } from '../src/terrain/noise';
import { SCENARIOS as ALL_SCENARIOS } from '../src/terrain/scenarios';

const NOW = 1_000_000;
const acct = (name: string, more: Partial<Identity> = {}): Identity => ({ key: `a:${name}`, name, guest: false, confirmed: true, ...more });
const guest = (name: string): Identity => ({ key: `g:${name}`, name, guest: true, confirmed: false });
const ANA = acct('Ana', { level: 12, levels: { ant: 5, spider: 1 }, names: { ant: ['Zé', 'Tó', 'Quim', 'Xico'] }, boons: ['twice'] });
const RUI = acct('Rui', { levels: { spider: 3 } });
const EVA = guest('Eva');
const LIA = acct('Lia', { confirmed: false });

type Ok = Extract<LobbyResult, { ok: true }>;
/** The result of something that must be taken; the state it leaves must hold. */
function ok(r: LobbyResult): Ok {
  if (!r.ok) throw new Error(`refused: ${r.code} (${r.message})`);
  expect(lobbyProblem(r.lobby)).toBeNull();
  return r;
}
const act = (l: Lobby, who: number, a: LobbyAction, now = NOW, draw?: Draw): Lobby => ok(reduce(l, who, a, now, draw)).lobby;
const code = (r: LobbyResult): string => (r.ok ? 'ok' : r.code);
const tryIt = (l: Lobby, who: number, a: LobbyAction, now = NOW, draw?: Draw): string => code(reduce(l, who, a, now, draw));
const join = (l: Lobby, who: Identity): Lobby => act(l, SYSTEM, { t: 'join', who });
const make = (room: Partial<Parameters<typeof createLobby>[0]> = {}, host = ANA, draw: Draw = { seed: 7, scenario: 'fridge' }): Lobby => ok(createLobby({ code: 'K7QF', ...room }, host, NOW, draw)).lobby;

/** Ana hosts, Rui and Eva seated (ids 0, 1, 2), three teams. */
const three = (): Lobby => join(join(make({ options: { teams: 3 } }), RUI), EVA);
/** A ranked room with both its players. */
const rankedRoom = (): Lobby => join(make({ ranked: true }), RUI);
/** Everybody but the host ready. */
const readied = (l: Lobby): Lobby => l.slots.reduce((q, s) => (s.state === 'player' && s.member !== q.host ? act(q, s.member, { t: 'ready', on: true }) : q), l);
/** Into the match. */
const started = (l: Lobby, draw?: Draw): Lobby => act(act(readied(l), l.host, { t: 'start' }), SYSTEM, { t: 'tick' }, NOW + DEFAULT_CONFIG.countdownMs, draw);

describe('lobby: making a room', () => {
  it('seats its maker as the host, with the rest as asked', () => {
    const l = make({ options: { teams: 3, bugs: 4, turnSeconds: 45, scenario: 'desk' }, visibility: 'friends' });
    expect(l.state).toBe('lobby');
    expect(l.host).toBe(0);
    expect(l.slots.map((s) => s.state)).toEqual(['player', 'open', 'open', 'closed']);
    expect(l.slots[0].member).toBe(0);
    expect(l.options).toEqual({ scenario: 'desk', seed: 7, bugs: 4, turnSeconds: 45, wind: 1, boxes: true, levels: true });
    expect(l.visibility).toBe('friends');
    expect(l.slots.every((s) => s.classes.length === 4)).toBe(true);
    // (the seed is the server's, whatever was asked: the options have no seed to ask for)
    expect(make({}, ANA, { seed: -1 }).options.seed).toBe(0xffffffff);
  });

  it('is public, of two teams and the default rules, when nothing is asked', () => {
    const l = make();
    expect(l.visibility).toBe('public');
    expect(l.slots.map((s) => s.state)).toEqual(['player', 'open', 'closed', 'closed']);
    expect(l.options).toMatchObject(DEFAULT_CONFIG.hosted);
    expect(l.auto).toBe(false);
    expect(l.ranked).toBe(false);
  });

  it('a solo room: the computer on the other seats, private, Start at once', () => {
    const l = make({ solo: 'hard', options: { teams: 3 }, visibility: 'public' });
    expect(l.slots.map((s) => [s.state, s.skill])).toEqual([['player', null], ['computer', 'hard'], ['computer', 'hard'], ['closed', null]]);
    expect(l.visibility).toBe('private');
    expect(startWhy(l)).toBeNull();
    expect(act(l, 0, { t: 'start' }).state).toBe('countdown');
  });

  it('a ranked room takes the preset, two teams and the map the server drew, whatever is asked', () => {
    const l = make({ ranked: true, options: { teams: 4, bugs: 5, scenario: 'desk', levels: true } });
    expect(l.ranked).toBe(true);
    expect(l.rated).toEqual({ on: true });
    expect(l.options).toEqual({ scenario: 'fridge', seed: 7, ...DEFAULT_CONFIG.ranked });
    expect(l.slots.filter((s) => s.state !== 'closed').length).toBe(2);
  });

  it('ranked needs a confirmed account, and has no computers', () => {
    expect(code(createLobby({ code: 'K7QF', ranked: true }, EVA, NOW))).toBe('room-ranked');
    expect(code(createLobby({ code: 'K7QF', ranked: true }, LIA, NOW))).toBe('room-ranked');
    expect(code(createLobby({ code: 'K7QF', ranked: true, solo: 'easy' }, ANA, NOW))).toBe('ranked-computers');
    expect(code(createLobby({ code: 'K7QF' }, EVA, NOW))).toBe('ok');
  });

  it('a Quick Match room takes its own defaults: levels off', () => {
    const l = make({ auto: true });
    expect(l.auto).toBe(true);
    expect(l.options).toMatchObject(DEFAULT_CONFIG.quick);
    expect(l.options.levels).toBe(false);
    expect(l.options.scenario).toBe('fridge');
  });

  it('refuses options out of their lists (a caller that did not read them)', () => {
    expect(code(createLobby({ code: 'K7QF', options: { bugs: 9 } }, ANA, NOW))).toBe('option');
    expect(code(createLobby({ code: 'K7QF', options: { teams: 7 } }, ANA, NOW))).toBe('teams');
    expect(code(createLobby({ code: 'K7QF', options: { wind: 3 } }, ANA, NOW))).toBe('option');
  });
});

describe('lobby: joining and leaving', () => {
  it('a joiner takes the first open seat', () => {
    const r = ok(reduce(make({ options: { teams: 3 } }), SYSTEM, { t: 'join', who: RUI }, NOW));
    expect(r.member).toBe(1);
    expect(r.lobby.slots[1]).toMatchObject({ state: 'player', member: 1, ready: false });
    expect(r.events).toEqual([{ e: 'joined', member: 1, back: false }]);
    expect(join(r.lobby, EVA).slots[2].member).toBe(2);
  });

  it('refuses a full room, a locked one, one in a match, one it was kicked from', () => {
    const full = join(make(), RUI);
    expect(tryIt(full, SYSTEM, { t: 'join', who: EVA })).toBe('room-full');
    const locked = act(make(), 0, { t: 'visibility', locked: true });
    expect(tryIt(locked, SYSTEM, { t: 'join', who: RUI })).toBe('room-locked');
    const playing = started(three());
    expect(tryIt(playing, SYSTEM, { t: 'join', who: guest('Zed') })).toBe('room-started');
    expect(tryIt(act(playing, SYSTEM, { t: 'over' }), SYSTEM, { t: 'join', who: guest('Zed') })).toBe('room-started');
    const kicked = act(three(), 0, { t: 'kick', member: 1 });
    expect(tryIt(kicked, SYSTEM, { t: 'join', who: RUI })).toBe('kicked');
    expect(tryIt(kicked, SYSTEM, { t: 'join', who: guest('Zed') })).toBe('ok');
    // (in the countdown no seat is open)
    const counting = act(readied(full), 0, { t: 'start' });
    expect(tryIt(counting, SYSTEM, { t: 'join', who: EVA })).toBe('room-full');
  });

  it('a ranked room takes only confirmed accounts', () => {
    const l = make({ ranked: true });
    expect(tryIt(l, SYSTEM, { t: 'join', who: EVA })).toBe('room-ranked');
    expect(tryIt(l, SYSTEM, { t: 'join', who: LIA })).toBe('room-ranked');
    expect(tryIt(l, SYSTEM, { t: 'join', who: RUI })).toBe('ok');
  });

  it('who is in the room already comes back to its own seat, a locked room too', () => {
    let l = act(three(), 0, { t: 'visibility', locked: true });
    l = act(l, 1, { t: 'conn', here: false });
    const r = ok(reduce(l, SYSTEM, { t: 'join', who: RUI }, NOW));
    expect(r.member).toBe(1);
    expect(r.lobby.members.length).toBe(3);
    expect(r.lobby.members[1].here).toBe(true);
    expect(r.events).toEqual([{ e: 'joined', member: 1, back: true }]);
    // (in a match as well)
    const playing = act(started(three()), 2, { t: 'conn', here: false });
    expect(ok(reduce(playing, SYSTEM, { t: 'join', who: EVA }, NOW)).member).toBe(2);
  });

  it('leaving opens the seat, and takes its Ready with it', () => {
    const l = act(three(), 1, { t: 'ready', on: true });
    const r = ok(reduce(l, 1, { t: 'leave' }, NOW));
    expect(r.lobby.slots[1]).toMatchObject({ state: 'open', member: -1, ready: false });
    expect(r.lobby.members.map((m) => m.id)).toEqual([0, 2]);
    expect(r.events).toEqual([{ e: 'left', member: 1, key: 'a:Rui', name: 'Rui', slot: 1, why: 'leave', inMatch: false }]);
    expect(tryIt(r.lobby, 1, { t: 'ready', on: true })).toBe('not-member');
  });

  it('the last member out closes the room, which then takes nothing', () => {
    const r = ok(reduce(make(), 0, { t: 'leave' }, NOW));
    expect(r.lobby.closed).toBe('empty');
    expect(r.events.at(-1)).toEqual({ e: 'closed', code: 'empty' });
    expect(tryIt(r.lobby, SYSTEM, { t: 'join', who: RUI })).toBe('no-room');
    expect(tryIt(r.lobby, SYSTEM, { t: 'tick' })).toBe('no-room');
  });

  it('a leave in the match tells the match, and the seat is open when the room is back', () => {
    const l = started(three());
    const r = ok(reduce(l, 2, { t: 'leave' }, NOW));
    expect(r.events[0]).toMatchObject({ e: 'left', member: 2, slot: 2, inMatch: true });
    expect(r.lobby.state).toBe('match');
    const back = act(act(r.lobby, SYSTEM, { t: 'over' }), 0, { t: 'back' });
    expect(back.state).toBe('lobby');
    expect(back.slots[2].state).toBe('open');
  });

  it('a lost connection takes Ready back at once; the server removes who stays gone', () => {
    let l = act(three(), 1, { t: 'ready', on: true });
    l = act(l, 1, { t: 'conn', here: false });
    expect(l.slots[1].ready).toBe(false);
    expect(l.slots[1].member).toBe(1);
    expect(l.members[1].here).toBe(false);
    expect(tryIt(l, 1, { t: 'ready', on: true })).toBe('away');
    const r = ok(reduce(l, SYSTEM, { t: 'remove', member: 1, why: 'gone' }, NOW));
    expect(r.lobby.slots[1].state).toBe('open');
    expect(r.events[0]).toMatchObject({ e: 'left', member: 1, why: 'gone' });
    expect(tryIt(l, 0, { t: 'remove', member: 1, why: 'gone' } as LobbyAction)).toBe('not-system');
    expect(tryIt(l, SYSTEM, { t: 'remove', member: 9, why: 'gone' })).toBe('member');
  });
});

describe('lobby: who may change what', () => {
  /** Every request of the lobby, good in a hosted casual room in the lobby. */
  const requests: LobbyAction[] = [
    { t: 'options', options: { bugs: 2 } },
    { t: 'shuffle' },
    { t: 'visibility', visibility: 'private' },
    { t: 'slot', slot: 3, set: 'open' },
    { t: 'swap', a: 0, b: 1 },
    { t: 'kick', member: 2 },
    { t: 'host', member: 1 },
    { t: 'start' },
  ];

  it('the host may, a player may not, a stranger is not a member', () => {
    const l = readied(three());
    for (const a of requests) {
      expect(tryIt(l, 0, a), a.t).toBe('ok');
      expect(tryIt(l, 1, a), a.t).toBe('not-host');
      expect(tryIt(l, 9, a), a.t).toBe('not-member');
      expect(tryIt(l, SYSTEM, a), a.t).toBe('not-member');
    }
    expect(tryIt(l, 1, { t: 'ranked', on: true })).toBe('not-host');
    expect(tryIt(l, 1, { t: 'cancel' })).toBe('not-host');
  });

  it('nothing of the room changes in the countdown, the match or the results', () => {
    const counting = act(readied(three()), 0, { t: 'start' });
    const playing = act(counting, SYSTEM, { t: 'tick' }, NOW + 3000);
    const results = act(playing, SYSTEM, { t: 'over' });
    const frozen: LobbyAction[] = [...requests.filter((a) => a.t !== 'host'), { t: 'ranked', on: true }, { t: 'sit', slot: 3 }, { t: 'pick', species: 'bee' }, { t: 'ready', on: true }, { t: 'solo' }, { t: 'casual' }];
    for (const l of [counting, playing, results]) for (const a of frozen) expect(tryIt(l, 0, a), `${l.state} ${a.t}`).toBe('state');
    expect(tryIt(playing, 0, { t: 'cancel' })).toBe('state');
    expect(tryIt(three(), 0, { t: 'cancel' })).toBe('state');
    expect(tryIt(playing, 1, { t: 'ready', on: false })).toBe('state');
    expect(tryIt(playing, 1, { t: 'back' })).toBe('state');
  });

  it('only the server does the server\'s own', () => {
    const l = three();
    const own: LobbyAction[] = [{ t: 'tick' }, { t: 'over' }, { t: 'lobby' }, { t: 'pass' }, { t: 'rated', on: false }, { t: 'close', code: 'idle' }, { t: 'remove', member: 1, why: 'away' }];
    for (const a of own) expect(tryIt(l, 0, a), a.t).toBe('not-system');
    expect(tryIt(l, SYSTEM, { t: 'over' })).toBe('state');
    expect(tryIt(l, SYSTEM, { t: 'lobby' })).toBe('state');
    const closed = act(l, SYSTEM, { t: 'close', code: 'restart' });
    expect(closed.closed).toBe('restart');
    expect(tryIt(closed, 0, { t: 'ready', on: true })).toBe('no-room');
  });

  it('options: each from its list; a change takes every Ready back and says what changed', () => {
    const l = readied(three());
    const r = ok(reduce(l, 0, { t: 'options', options: { bugs: 5, turnSeconds: 30, wind: 0.5 } }, NOW));
    expect(r.events).toEqual([{ e: 'changed', what: ['bugs', 'wind'] }]);
    expect(r.lobby.slots.some((s) => s.ready)).toBe(false);
    expect(r.lobby.slots.every((s) => s.classes.length === 5)).toBe(true);
    expect(r.lobby.rev).toBe(l.rev + 1);
    for (const options of [{ bugs: 0 }, { bugs: 6 }, { turnSeconds: 20 }, { wind: 2 }, { scenario: 'moon' }]) expect(tryIt(l, 0, { t: 'options', options })).toBe('option');
    // (what changes nothing takes no Ready back)
    const same = ok(reduce(l, 0, { t: 'options', options: { bugs: 3 } }, NOW));
    expect(same.lobby).toBe(l);
    expect(same.events).toEqual([]);
  });

  it('fewer bugs keep each team\'s first picks; more are filled in', () => {
    let l = act(make(), 0, { t: 'pick', classes: ['soldier', 'scout', 'worker'] });
    l = act(l, 0, { t: 'options', options: { bugs: 2 } });
    expect(l.slots[0].classes).toEqual(['soldier', 'scout']);
    l = act(l, 0, { t: 'options', options: { bugs: 4 } });
    expect(l.slots[0].classes).toEqual(['soldier', 'scout', 'worker', defaultSquad('ant', 4)[3]]);
  });

  it('who may join, Locked and invites take no Ready back', () => {
    const l = readied(three());
    const next = act(l, 0, { t: 'visibility', visibility: 'private', locked: true, invites: false });
    expect(next).toMatchObject({ visibility: 'private', hostLocked: true, invites: false });
    expect(next.slots.map((s) => s.ready)).toEqual(l.slots.map((s) => s.ready));
    expect(viewOf(next, 0).locked).toBe(true);
  });

  it('another map takes a new seed, the server\'s; the map changes at most once in two seconds', () => {
    const l = three();
    const a = act(l, 0, { t: 'options', options: { scenario: 'desk' } }, NOW, { seed: 1234 });
    expect(a.options).toMatchObject({ scenario: 'desk', seed: 1234 });
    expect(a.mapRev).toBe(a.rev);
    expect(tryIt(a, 0, { t: 'shuffle' }, NOW + 1999, { seed: 5 })).toBe('flood');
    expect(tryIt(a, 0, { t: 'options', options: { scenario: 'car' } }, NOW + 1999)).toBe('flood');
    // (the rules are not the map)
    expect(tryIt(a, 0, { t: 'options', options: { bugs: 1 } }, NOW + 1)).toBe('ok');
    const b = ok(reduce(readied(a), 0, { t: 'shuffle' }, NOW + 2000, { seed: 5 }));
    expect(b.lobby.options.seed).toBe(5);
    expect(b.lobby.slots.some((s) => s.ready)).toBe(false);
    expect(b.events).toEqual([{ e: 'changed', what: ['seed'] }]);
  });

  it('seats: open, closed, the computer\'s; never under a player; two stay in the match', () => {
    let l = three();
    expect(tryIt(l, 0, { t: 'slot', slot: 1, set: 'closed' })).toBe('seated');
    expect(tryIt(l, 0, { t: 'slot', slot: 0, set: { computer: 'easy' } })).toBe('seated');
    l = act(l, 0, { t: 'slot', slot: 3, set: { computer: 'easy' } });
    expect(l.slots[3]).toMatchObject({ state: 'computer', skill: 'easy' });
    expect(l.slots[3].classes).toEqual(defaultSquad(l.slots[3].species, 3));
    l = act(l, 0, { t: 'slot', slot: 3, set: { computer: 'hard' } });
    expect(l.slots[3].skill).toBe('hard');
    l = act(l, 0, { t: 'slot', slot: 3, set: 'open' });
    expect(l.slots[3]).toMatchObject({ state: 'open', skill: null });
    l = act(l, 0, { t: 'slot', slot: 3, set: 'closed' });
    expect(l.slots[3].state).toBe('closed');
    expect(tryIt(l, 0, { t: 'slot', slot: 7, set: 'open' })).toBe('slot');
    const two = make();
    expect(tryIt(two, 0, { t: 'slot', slot: 1, set: 'closed' })).toBe('teams');
  });

  it('the closed seats are always the last: closing one moves those after it up', () => {
    let l = join(make({ options: { teams: 4 } }), RUI);
    l = act(l, 1, { t: 'sit', slot: 3 });
    l = act(l, 0, { t: 'slot', slot: 2, set: { computer: 'normal' } });
    const species = l.slots[3].species;
    l = act(l, 0, { t: 'slot', slot: 1, set: 'closed' });
    expect(l.slots.map((s) => s.state)).toEqual(['player', 'computer', 'player', 'closed']);
    expect(l.slots[2]).toMatchObject({ member: 1, species });
    // (and one that opens is the first of the closed)
    l = act(make(), 0, { t: 'slot', slot: 3, set: 'open' });
    expect(l.slots.map((s) => s.state)).toEqual(['player', 'open', 'open', 'closed']);
  });

  it('a change of the seats takes every Ready back', () => {
    const l = readied(three());
    expect(act(l, 0, { t: 'slot', slot: 3, set: { computer: 'easy' } }).slots.some((s) => s.ready)).toBe(false);
  });

  it('a player moves to an open seat with its team; the host swaps two seats', () => {
    let l = act(three(), 1, { t: 'pick', species: 'bee', special: 'queens-flight' });
    l = act(l, 1, { t: 'ready', on: true });
    l = act(l, 0, { t: 'slot', slot: 3, set: 'open' });
    expect(tryIt(l, 1, { t: 'sit', slot: 0 })).toBe('slot');
    expect(tryIt(l, 1, { t: 'sit', slot: 9 })).toBe('slot');
    l = act(l, 1, { t: 'sit', slot: 3 });
    expect(l.slots[3]).toMatchObject({ state: 'player', member: 1, species: 'bee', special: 'queens-flight', ready: false });
    expect(l.slots[1]).toMatchObject({ state: 'open', member: -1 });
    l = act(l, 2, { t: 'ready', on: true });
    const swapped = act(l, 0, { t: 'swap', a: 0, b: 2 });
    expect(swapped.slots[0]).toMatchObject({ member: 2, species: l.slots[2].species, ready: false });
    expect(swapped.slots[2]).toMatchObject({ member: 0, species: l.slots[0].species });
    expect(tryIt(act(l, 0, { t: 'slot', slot: 1, set: 'closed' }), 0, { t: 'swap', a: 0, b: 3 })).toBe('slot');
    expect(tryIt(l, 0, { t: 'swap', a: 1, b: 1 })).toBe('slot');
  });

  it('kick: never itself, never a stranger; the kicked may not come back', () => {
    const l = three();
    expect(tryIt(l, 0, { t: 'kick', member: 0 })).toBe('self');
    expect(tryIt(l, 0, { t: 'kick', member: 9 })).toBe('member');
    const r = ok(reduce(l, 0, { t: 'kick', member: 2 }, NOW));
    expect(r.events).toEqual([{ e: 'left', member: 2, key: 'g:Eva', name: 'Eva', slot: 2, why: 'kick', inMatch: false }]);
    expect(r.lobby.kicked).toEqual(['g:Eva']);
    expect(r.lobby.slots[2].state).toBe('open');
    expect(tryIt(r.lobby, SYSTEM, { t: 'join', who: EVA })).toBe('kicked');
  });

  it('a client\'s messages name the lobby\'s actions', () => {
    const msg = (m: unknown) => readToServer2(JSON.stringify(m));
    const l = three();
    const sent: unknown[] = [
      { t: 'lobby.options', options: { wind: 0 } },
      { t: 'lobby.shuffle' },
      { t: 'lobby.visibility', locked: true },
      { t: 'lobby.slot', slot: 3, set: { computer: 'easy' } },
      { t: 'lobby.swap', a: 0, b: 1 },
      { t: 'lobby.pick', species: 'bee' },
      { t: 'lobby.kick', member: 1 },
      { t: 'lobby.host', member: 1 },
      { t: 'room.leave' },
      { t: 'lobby.warm', rev: 1 },
      { t: 'lobby.back' },
    ];
    for (const m of sent) {
      const a = actionOf(msg(m)!);
      expect(a, JSON.stringify(m)).not.toBeNull();
      expect(tryIt(l, 0, a!), JSON.stringify(m)).toBe('ok');
    }
    expect(tryIt(l, 1, actionOf(msg({ t: 'lobby.ready', on: true })!)!)).toBe('ok');
    expect(tryIt(l, 1, actionOf(msg({ t: 'lobby.sit', slot: 0 })!)!)).toBe('slot');
    for (const t of ['lobby.start', 'lobby.cancel', 'lobby.solo', 'lobby.casual', 'lobby.ranked']) expect(actionOf(msg({ t, on: true })!)?.t).toBe(t.slice(6));
    for (const m of [{ t: 'pong' }, { t: 'room.join', code: 'K7QF' }, { t: 'loaded' }, { t: 'say', line: 'gg' }]) expect(actionOf(msg(m)!)).toBeNull();
  });
});

describe('lobby: picks', () => {
  it('each player picks its own team; the host picks the computer\'s, never a player\'s', () => {
    let l = act(three(), 0, { t: 'slot', slot: 3, set: { computer: 'normal' } });
    l = act(l, 1, { t: 'pick', species: 'cockroach', special: 'blackout-swarm', classes: ['flyer', 'shield', 'scuttler'] });
    expect(l.slots[1]).toMatchObject({ species: 'cockroach', special: 'blackout-swarm', classes: ['flyer', 'shield', 'scuttler'] });
    expect(tryIt(l, 0, { t: 'pick', slot: 1, species: 'ant' })).toBe('not-yours');
    expect(tryIt(l, 1, { t: 'pick', slot: 0, species: 'ant' })).toBe('not-yours');
    expect(tryIt(l, 1, { t: 'pick', slot: 3, species: 'ant' })).toBe('not-yours');
    expect(tryIt(l, 0, { t: 'pick', slot: 2, species: 'ant' })).toBe('not-yours');
    l = act(l, 0, { t: 'pick', slot: 3, species: 'spider', special: 'web-bow' });
    expect(l.slots[3]).toMatchObject({ species: 'spider', special: 'web-bow', classes: defaultSquad('spider', 3) });
    expect(tryIt(l, 0, { t: 'pick', slot: 9, species: 'ant' })).toBe('slot');
  });

  it('a creature\'s own classes, one for each bug; a creature\'s own special', () => {
    const l = three();
    expect(tryIt(l, 1, { t: 'pick', species: 'dragon' })).toBe('species');
    expect(tryIt(l, 1, { t: 'pick', species: 'bee', classes: ['worker', 'worker', 'worker'] })).toBe('classes');
    expect(tryIt(l, 1, { t: 'pick', species: 'bee', classes: ['drone', 'guard'] })).toBe('classes');
    expect(tryIt(l, 1, { t: 'pick', species: 'bee', classes: ['drone', 'guard', 'forager', 'forager'] })).toBe('classes');
    expect(tryIt(l, 1, { t: 'pick', species: 'bee', special: 'web-bow' })).toBe('special');
    expect(tryIt(l, 1, { t: 'pick', species: 'bee', classes: ['drone', 'guard', 'forager'], special: 'queens-flight' })).toBe('ok');
  });

  it('another creature takes its first special and a squad of its classes in turn, unless they are picked with it', () => {
    const l = act(three(), 1, { t: 'pick', species: 'bee' });
    expect(l.slots[1].special).toBe(specialsOf('bee')[0].id);
    expect(l.slots[1].classes).toEqual(defaultSquad('bee', 3));
    // (each bug of three a class of its own: a player's squad starts mixed, as the computer's and as locally)
    expect(new Set(l.slots[1].classes).size).toBe(3);
    expect(l.slots[1].classes).toEqual(mixedSquad('bee', 3));
  });

  it('with levels on, a special must be open at the level the slot plays at; a guest plays at level 1', () => {
    const second = (species: string) => specialsOf(species)[1].id;
    const l = three();
    expect(l.options.levels).toBe(true);
    // (Ana: ants at 5, spiders at 1; Rui: spiders at 3; Eva: a guest)
    expect(tryIt(l, 0, { t: 'pick', species: 'ant', special: second('ant') })).toBe('ok');
    expect(tryIt(l, 0, { t: 'pick', species: 'spider', special: second('spider') })).toBe('special');
    expect(tryIt(l, 1, { t: 'pick', species: 'spider', special: second('spider') })).toBe('ok');
    expect(tryIt(l, 2, { t: 'pick', species: 'ant', special: second('ant') })).toBe('special');
    expect(specialsAt('ant', 1).some((w) => w.id === second('ant'))).toBe(false);
    // (levels off: every special is open, for everyone)
    const level = act(l, 0, { t: 'options', options: { levels: false } });
    expect(tryIt(level, 2, { t: 'pick', species: 'ant', special: second('ant') })).toBe('ok');
    // (and a special that levels close is put back to the first when they come on again)
    const picked = act(level, 2, { t: 'pick', species: 'ant', special: second('ant') });
    expect(act(picked, 0, { t: 'options', options: { levels: true } }).slots[2].special).toBe(specialsOf('ant')[0].id);
  });

  it('the computer plays at the level of the highest player', () => {
    let l = act(three(), 0, { t: 'slot', slot: 3, set: { computer: 'hard' } });
    // (Ana's ants at 5, Rui's spiders at 3, Eva a guest)
    expect(viewOf(l, 1).slots.map((s) => s.level)).toEqual([5, 3, 1, 5]);
    expect(tryIt(l, 0, { t: 'pick', slot: 3, species: 'bee', special: specialsOf('bee')[1].id })).toBe('ok');
    l = act(l, 0, { t: 'pick', species: 'spider' });
    expect(viewOf(l, 1).slots.map((s) => s.level)).toEqual([1, 3, 1, 3]);
    l = act(l, 1, { t: 'pick', species: 'bee' });
    expect(viewOf(l, 1).slots.map((s) => s.level)).toEqual([1, 1, 1, 1]);
    expect(tryIt(l, 0, { t: 'pick', slot: 3, species: 'bee', special: specialsOf('bee')[1].id })).toBe('special');
    expect(viewOf(act(l, 0, { t: 'options', options: { levels: false } }), 1).slots.every((s) => s.level === undefined)).toBe(true);
  });

  it('a changed pick takes that player\'s Ready back, and nobody else\'s', () => {
    let l = act(act(three(), 1, { t: 'ready', on: true }), 2, { t: 'ready', on: true });
    l = act(l, 1, { t: 'pick', species: 'bee' });
    expect(l.slots.map((s) => s.ready)).toEqual([false, false, true, false]);
    // (the same pick again changes nothing)
    const again = act(l, 1, { t: 'ready', on: true });
    expect(ok(reduce(again, 1, { t: 'pick', species: 'bee' }, NOW)).lobby).toBe(again);
  });

  it('a guest names its bugs with its pick; an account\'s names are its profile\'s', () => {
    let l = act(three(), 2, { t: 'ready', on: true });
    l = act(l, 2, { t: 'pick', names: ['Bip', 'Bop'] });
    expect(l.members[2].names).toEqual({ [l.slots[2].species]: ['Bip', 'Bop'] });
    // (names are shown only: they take no Ready back)
    expect(l.slots[2].ready).toBe(true);
    const before = l.members[0].names;
    l = act(l, 0, { t: 'pick', names: ['Nope'] });
    expect(l.members[0].names).toEqual(before);
    // (and no view of the room carries anyone's)
    expect(JSON.stringify(viewOf(l, 0))).not.toContain('Bip');
  });
});

describe('lobby: Ready, Start and the countdown', () => {
  it('Start says why it is refused: an empty seat, a player not ready', () => {
    let l = join(make({ options: { teams: 3 } }), RUI);
    expect(startWhy(l)).toEqual({ code: 'start-open', slot: 2 });
    const r = reduce(l, 0, { t: 'start' }, NOW);
    expect(r).toMatchObject({ ok: false, code: 'start-open', slot: 2 });
    l = act(l, 0, { t: 'slot', slot: 2, set: { computer: 'easy' } });
    expect(reduce(l, 0, { t: 'start' }, NOW)).toMatchObject({ ok: false, code: 'start-ready', slot: 1 });
    l = act(l, 1, { t: 'ready', on: true });
    expect(startWhy(l)).toBeNull();
    // (the same on the state a client has)
    expect(startWhy(viewOf(l, 1))).toBeNull();
    expect(startWhy(viewOf(act(l, 1, { t: 'ready', on: false }), 1))).toEqual({ code: 'start-ready', slot: 1 });
  });

  it('the host needs no Ready; closing the empty seat is the other way on', () => {
    let l = join(make({ options: { teams: 3 } }), RUI);
    l = act(l, 0, { t: 'slot', slot: 2, set: 'closed' });
    l = act(l, 1, { t: 'ready', on: true });
    expect(l.slots[0].ready).toBe(false);
    const r = ok(reduce(l, 0, { t: 'start' }, NOW));
    expect(r.lobby.state).toBe('countdown');
    expect(r.lobby.countdown).toBe(NOW + 3000);
    expect(r.events).toEqual([{ e: 'countdown', endsAt: NOW + 3000 }]);
  });

  it('nothing counts down by itself in a hosted room, and nothing starts before its time', () => {
    const l = readied(three());
    expect(l.state).toBe('lobby');
    expect(ok(reduce(l, SYSTEM, { t: 'tick' }, NOW + 1e9)).lobby).toBe(l);
    const counting = act(l, 0, { t: 'start' });
    expect(ok(reduce(counting, SYSTEM, { t: 'tick' }, NOW + 2999)).lobby).toBe(counting);
    const r = ok(reduce(counting, SYSTEM, { t: 'tick' }, NOW + 3000));
    expect(r.lobby.state).toBe('match');
    expect(r.lobby.countdown).toBeNull();
    expect(r.events).toEqual([{ e: 'match' }]);
    expect(r.lobby.members.every((m) => m.at === 'match')).toBe(true);
    expect(viewOf(r.lobby, 0).locked).toBe(true);
  });

  it('"wait": a Ready taken back, a leave, a lost connection or the host\'s Cancel end the countdown', () => {
    const counting = act(readied(three()), 0, { t: 'start' });
    const stops: [number, LobbyAction][] = [
      [1, { t: 'ready', on: false }],
      [2, { t: 'leave' }],
      [1, { t: 'conn', here: false }],
      [0, { t: 'cancel' }],
      [0, { t: 'leave' }],
      [0, { t: 'host', member: 1 }],
    ];
    for (const [who, a] of stops) {
      const r = ok(reduce(counting, who, a, NOW + 500));
      expect(r.lobby.state, a.t).toBe('lobby');
      expect(r.lobby.countdown, a.t).toBeNull();
      expect(r.events, a.t).toContainEqual({ e: 'countdown', endsAt: null });
      // (and it does not start later by itself)
      expect(ok(reduce(r.lobby, SYSTEM, { t: 'tick' }, NOW + 9000)).lobby.state).toBe('lobby');
    }
    // (the host's own Ready, which it does not need, is its "wait" too)
    expect(act(counting, 0, { t: 'ready', on: false }).state).toBe('lobby');
    // (a cancel keeps the others' Ready)
    expect(act(counting, 0, { t: 'cancel' }).slots.map((s) => s.ready)).toEqual([false, true, true, false]);
  });

  it('a Quick Match room starts by its last Ready, the host\'s too; never before it is full', () => {
    let l = make({ auto: true });
    l = act(l, 0, { t: 'ready', on: true });
    expect(l.state).toBe('lobby');
    l = join(l, RUI);
    expect(l.state).toBe('lobby');
    const r = ok(reduce(l, 1, { t: 'ready', on: true }, NOW));
    expect(r.lobby.state).toBe('countdown');
    expect(r.events).toEqual([{ e: 'countdown', endsAt: NOW + 3000 }]);
    // (its host may cancel: its own Ready goes with it, so the next Ready starts it again)
    const back = act(r.lobby, 0, { t: 'cancel' });
    expect(back.slots.map((s) => s.ready)).toEqual([false, true, false, false]);
    expect(act(back, 0, { t: 'ready', on: true }).state).toBe('countdown');
    // (and may start it as any host does, without its own Ready)
    const other = act(join(make({ auto: true }), RUI), 1, { t: 'ready', on: true });
    expect(other.state).toBe('lobby');
    expect(act(other, 0, { t: 'start' }).state).toBe('countdown');
  });

  it('a Quick Match room whose host changes an option is a hosted room from then on', () => {
    let l = join(make({ auto: true }), RUI);
    l = act(l, 0, { t: 'options', options: { bugs: 4 } });
    expect(l.auto).toBe(false);
    l = act(act(l, 0, { t: 'ready', on: true }), 1, { t: 'ready', on: true });
    expect(l.state).toBe('lobby');
  });

  it('alone in a casual Quick Match room: play the computer now', () => {
    const l = make({ auto: true });
    const r = ok(reduce(l, 0, { t: 'solo' }, NOW));
    expect(r.lobby.slots[1]).toMatchObject({ state: 'computer', skill: 'normal' });
    expect(r.lobby).toMatchObject({ visibility: 'private', auto: false, state: 'countdown' });
    expect(tryIt(join(l, RUI), 0, { t: 'solo' })).toBe('not-alone');
    expect(tryIt(make(), 0, { t: 'solo' })).toBe('not-auto');
    expect(tryIt(make({ auto: true, ranked: true }), 0, { t: 'solo' })).toBe('not-auto');
  });

  it('after it, the host may look for a player again: public, a Quick Match room, its seat open, the Quick Match rules (§3.8)', () => {
    let l = ok(reduce(make({ auto: true }), 0, { t: 'solo' }, NOW)).lobby;
    expect(l.soloed).toBe(true);
    // (not while the countdown runs or the match is on)
    expect(tryIt(l, 0, { t: 'again' })).toBe('state');
    l = ok(reduce(l, SYSTEM, { t: 'tick' }, NOW + 5000)).lobby;
    expect(tryIt(l, 0, { t: 'again' })).toBe('state');
    l = ok(reduce(l, SYSTEM, { t: 'over' }, NOW + 9000, { seed: 77 })).lobby;
    expect(l.state).toBe('results');
    // (from the results: back in the lobby at once)
    const r = ok(reduce(l, 0, { t: 'again' }, NOW + 9500));
    expect(r.lobby).toMatchObject({ state: 'lobby', visibility: 'public', auto: true, soloed: false, hostLocked: false });
    expect(r.lobby.slots.map((s) => s.state)).toEqual(['player', 'open', 'closed', 'closed']);
    expect(r.lobby.members[0].at).toBe('lobby');
    expect(lobbyProblem(r.lobby)).toBeNull();
    expect(tryIt(r.lobby, 0, { t: 'again' })).toBe('not-soloed');
    // (from the lobby too, whatever the host changed meanwhile: the rules it was made with)
    let back = ok(reduce(l, 0, { t: 'back' }, NOW + 9500)).lobby;
    back = ok(reduce(back, 0, { t: 'options', options: { bugs: 5, levels: true } }, NOW + 9600)).lobby;
    const again = ok(reduce(back, 0, { t: 'again' }, NOW + 9700)).lobby;
    expect(again).toMatchObject({ auto: true, visibility: 'public', options: { bugs: 3, levels: false } });
    // (a room that never was one, and anyone but its host)
    expect(tryIt(make(), 0, { t: 'again' })).toBe('not-soloed');
    expect(tryIt(l, 5, { t: 'again' })).toBe('not-member');
  });

  it('warm: only shown, never needed; a new map is cold again', () => {
    let l = three();
    l = act(l, 1, { t: 'warm', rev: l.rev });
    expect(l.slots[1].warm).toBe(true);
    expect(startWhy(readied(l))).toBeNull();
    const next = act(l, 0, { t: 'shuffle' }, NOW, { seed: 3 });
    expect(next.slots[1].warm).toBe(false);
    // (the map of an older revision is not this one)
    expect(act(next, 1, { t: 'warm', rev: l.rev }).slots[1].warm).toBe(false);
    expect(act(next, 1, { t: 'warm', rev: next.rev }).slots[1].warm).toBe(true);
  });
});

describe('lobby: the host', () => {
  const others = (): Lobby => {
    // (ids: 0 Ana (host), 1 Eva (a guest), 2 Rui, 3 Lia)
    return join(join(join(make({ options: { teams: 4 } }), EVA), RUI), LIA);
  };

  it('leaves in the lobby: the role goes to who has been there longest, accounts before guests', () => {
    const r = ok(reduce(others(), 0, { t: 'leave' }, NOW));
    expect(r.lobby.host).toBe(2);
    expect(r.events).toContainEqual({ e: 'host', member: 2 });
    // (those who are connected come first)
    const gone = act(others(), 2, { t: 'conn', here: false });
    expect(act(gone, 0, { t: 'leave' }).host).toBe(3);
    // (a guest, if there is nobody else)
    expect(act(join(make(), EVA), 0, { t: 'leave' }).host).toBe(1);
  });

  it('leaves in the countdown, in the match, on the results: the room has a host all the same', () => {
    const counting = act(readied(others()), 0, { t: 'start' });
    const a = act(counting, 0, { t: 'leave' });
    expect([a.state, a.host]).toEqual(['lobby', 2]);
    const playing = act(counting, SYSTEM, { t: 'tick' }, NOW + 3000);
    const b = act(playing, 0, { t: 'leave' });
    expect([b.state, b.host]).toEqual(['match', 2]);
    const c = act(act(playing, SYSTEM, { t: 'over' }), 0, { t: 'leave' });
    expect([c.state, c.host]).toEqual(['results', 2]);
  });

  it('is gone too long, or idle: the server passes the role on, and it stays a member', () => {
    const l = act(others(), 0, { t: 'conn', here: false });
    const r = ok(reduce(l, SYSTEM, { t: 'pass' }, NOW));
    expect(r.lobby.host).toBe(2);
    expect(r.lobby.members.map((m) => m.id)).toEqual([0, 1, 2, 3]);
    expect(tryIt(make(), SYSTEM, { t: 'pass' })).toBe('member');
  });

  it('is not there when the room is back in its lobby: the role is passed on then', () => {
    let l = started(others());
    l = act(l, 0, { t: 'conn', here: false });
    expect(l.host).toBe(0);
    l = act(l, SYSTEM, { t: 'over' });
    expect(l.host).toBe(0);
    const r = ok(reduce(l, 3, { t: 'back' }, NOW));
    expect(r.lobby.state).toBe('lobby');
    expect(r.lobby.host).toBe(2);
  });

  it('passes the role on purpose: to a member who is there, at any time', () => {
    const l = others();
    expect(tryIt(l, 0, { t: 'host', member: 0 })).toBe('self');
    expect(tryIt(l, 0, { t: 'host', member: 9 })).toBe('member');
    expect(tryIt(act(l, 1, { t: 'conn', here: false }), 0, { t: 'host', member: 1 })).toBe('away');
    const next = act(l, 0, { t: 'host', member: 1 });
    expect(next.host).toBe(1);
    expect(tryIt(next, 0, { t: 'start' })).toBe('not-host');
    expect(act(started(l), 0, { t: 'host', member: 3 }).host).toBe(3);
  });
});

describe('lobby: ranked', () => {
  it('nobody chooses anything about the match; no kick, no swap, no computers', () => {
    const l = rankedRoom();
    for (const a of [{ t: 'options', options: { bugs: 5 } }, { t: 'shuffle' }, { t: 'slot', slot: 2, set: 'open' }, { t: 'slot', slot: 1, set: { computer: 'easy' } }, { t: 'swap', a: 0, b: 1 }, { t: 'kick', member: 1 }] as LobbyAction[]) expect(tryIt(l, 0, a), a.t).toBe('ranked');
    // (who may join is not the match)
    expect(tryIt(l, 0, { t: 'visibility', visibility: 'private', locked: true })).toBe('ok');
  });

  it('the other\'s pick is never in what a member is sent, before the match starts', () => {
    let l = rankedRoom();
    l = act(l, 0, { t: 'pick', species: 'bee', special: 'honey-fall', classes: ['drone', 'guard', 'forager'] });
    l = act(l, 1, { t: 'pick', species: 'cockroach', special: 'wing-storm', classes: ['flyer', 'flyer', 'shield'] });
    const hides = (q: Lobby): void => {
      expect(masked(q)).toBe(true);
      const mine = viewOf(q, 0);
      const theirs = viewOf(q, 1);
      const [a, b] = [q.slots.findIndex((s) => s.member === 0), q.slots.findIndex((s) => s.member === 1)];
      expect(mine.slots[a]).toMatchObject({ species: 'bee', special: 'honey-fall', classes: ['drone', 'guard', 'forager'] });
      expect(mine.slots[b]).toMatchObject({ species: '', special: '', classes: [] });
      expect(theirs.slots[b]).toMatchObject({ species: 'cockroach', special: 'wing-storm' });
      expect(theirs.slots[a]).toMatchObject({ species: '', special: '', classes: [] });
      // (nowhere in it, under any name)
      for (const word of ['cockroach', 'wing-storm', 'flyer', 'shield']) expect(JSON.stringify(mine)).not.toContain(word);
      for (const word of ['bee', 'honey-fall', 'drone', 'guard', 'forager']) expect(JSON.stringify(theirs)).not.toContain(word);
      // (someone who is not in the room sees neither)
      expect(viewOf(q, -1).slots.every((s) => s.species === '' && s.classes.length === 0)).toBe(true);
      expect(readRoomState(JSON.parse(JSON.stringify(mine)))).toEqual(mine);
    };
    hides(l);
    l = act(l, 1, { t: 'ready', on: true });
    hides(l);
    const counting = act(l, 0, { t: 'start' });
    hides(counting);
    // (through a cancelled countdown: nothing was seen, so nothing is undone)
    hides(act(counting, 0, { t: 'cancel' }));
    // (through a lost connection and its return, and a leave and another's arrival)
    hides(act(act(counting, 1, { t: 'conn', here: false }), SYSTEM, { t: 'join', who: RUI }));
    const alone = act(counting, 1, { t: 'leave' });
    expect(JSON.stringify(viewOf(alone, 0))).not.toContain('cockroach');
    // (the match starts: the picks are shown, with the seats)
    const playing = act(counting, SYSTEM, { t: 'tick' }, NOW + 3000, { seats: 1 });
    expect(masked(playing)).toBe(false);
    const seen = viewOf(playing, 0).slots.filter((s) => s.state === 'player').map((s) => s.species).sort();
    expect(seen).toEqual(['bee', 'cockroach']);
    // (the next match's picks are hidden again from the results on)
    const after = act(playing, SYSTEM, { t: 'over' }, NOW, { seed: 9, scenario: 'car' });
    expect(masked(after)).toBe(false);
    hides(act(after, 0, { t: 'back' }));
  });

  it('a pick locks at Ready, and the host\'s at Start', () => {
    let l = act(rankedRoom(), 1, { t: 'ready', on: true });
    expect(tryIt(l, 1, { t: 'pick', species: 'bee' })).toBe('pick-locked');
    expect(tryIt(l, 0, { t: 'pick', species: 'bee' })).toBe('ok');
    expect(tryIt(act(l, 1, { t: 'ready', on: false }), 1, { t: 'pick', species: 'bee' })).toBe('ok');
    l = act(l, 0, { t: 'start' });
    expect(tryIt(l, 0, { t: 'pick', species: 'bee' })).toBe('state');
  });

  it('who sits where is the server\'s draw, as the match starts', () => {
    const l = act(act(rankedRoom(), 1, { t: 'ready', on: true }), 0, { t: 'start' });
    const orders = new Set<string>();
    for (let seats = 0; seats < 40; seats++) {
      const m = act(l, SYSTEM, { t: 'tick' }, NOW + 3000, { seats });
      orders.add(m.slots.slice(0, 2).map((s) => s.member).join());
      // (the same draw, the same seats)
      expect(act(l, SYSTEM, { t: 'tick' }, NOW + 3000, { seats }).slots).toEqual(m.slots);
    }
    expect([...orders].sort()).toEqual(['0,1', '1,0']);
    // (a casual room's seats are as seated)
    const casual = act(readied(three()), 0, { t: 'start' });
    expect(act(casual, SYSTEM, { t: 'tick' }, NOW + 3000, { seats: 1 }).slots.map((s) => s.member)).toEqual([0, 1, 2, -1]);
  });

  it('after each match the server draws another map and seed', () => {
    const l = act(started(rankedRoom()), SYSTEM, { t: 'over' }, NOW, { seed: 99, scenario: 'car' });
    expect(l.options).toMatchObject({ scenario: 'car', seed: 99 });
    // (a casual room keeps its map: only the seed is new)
    const c = act(started(three()), SYSTEM, { t: 'over' }, NOW, { seed: 99, scenario: 'car' });
    expect(c.options).toMatchObject({ scenario: 'fridge', seed: 99 });
  });

  it('a room turns ranked only with two seats, no computers and members who may play it', () => {
    expect(tryIt(three(), 0, { t: 'ranked', on: true })).toBe('ranked-teams');
    expect(tryIt(make({ solo: 'easy' }), 0, { t: 'ranked', on: true })).toBe('ranked-computers');
    expect(tryIt(join(make(), EVA), 0, { t: 'ranked', on: true })).toBe('ranked-members');
    expect(tryIt(join(make(), LIA), 0, { t: 'ranked', on: true })).toBe('ranked-members');
    let l = join(make({ options: { bugs: 5, turnSeconds: 60, wind: 0, levels: true } }), RUI);
    l = act(l, 1, { t: 'ready', on: true });
    const r = ok(reduce(l, 0, { t: 'ranked', on: true }, NOW, { seed: 31, scenario: 'microwave' }));
    expect(r.lobby.ranked).toBe(true);
    expect(r.lobby.options).toEqual({ scenario: 'microwave', seed: 31, ...DEFAULT_CONFIG.ranked });
    expect(r.events).toEqual([{ e: 'changed', what: ['ranked', 'bugs', 'turnSeconds', 'wind', 'levels', 'scenario'] }]);
    expect(r.lobby.slots.some((s) => s.ready)).toBe(false);
    expect(r.lobby.rated).toEqual({ on: true });
    const off = act(r.lobby, 0, { t: 'ranked', on: false });
    expect(off.ranked).toBe(false);
    expect(off.rated).toEqual({ on: false });
    expect(tryIt(off, 0, { t: 'kick', member: 1 })).toBe('ok');
  });

  it('a room that turns casual again plays what it played before it turned ranked', () => {
    const mine = { scenario: 'desk', bugs: 5, turnSeconds: 60, wind: 0, boxes: false, levels: true };
    const l = join(make({ options: mine }), RUI);
    const r = ok(reduce(l, 0, { t: 'ranked', on: true }, NOW, { seed: 31, scenario: 'microwave' })).lobby;
    expect(r.options).toEqual({ scenario: 'microwave', seed: 31, ...DEFAULT_CONFIG.ranked });
    // (a ranked match played: the server drew another map; the casual choice is still kept)
    const played = act(act(started(r), SYSTEM, { t: 'over' }, NOW, { seed: 99, scenario: 'car' }), 0, { t: 'back' });
    expect(played.options.scenario).toBe('car');
    const back = ok(reduce(played, 0, { t: 'ranked', on: false }, NOW, { seed: 77, scenario: 'fridge' }));
    expect(back.lobby.options).toEqual({ ...mine, seed: 77 });
    expect(back.lobby.casual).toBeNull();
    expect(back.events).toEqual([{ e: 'changed', what: ['ranked', 'bugs', 'turnSeconds', 'wind', 'boxes', 'levels', 'scenario'] }]);
    expect(back.lobby.slots.every((s) => !s.warm)).toBe(true);
    // (the host may change it again, and what it then chose is what a second round trip gives back)
    const other = act(back.lobby, 0, { t: 'options', options: { bugs: 2 } });
    const again = act(ok(reduce(other, 0, { t: 'ranked', on: true }, NOW, { seed: 5, scenario: 'car' })).lobby, 0, { t: 'ranked', on: false });
    expect(again.options).toMatchObject({ ...mine, bugs: 2 });
    // (the same map drawn as the one it had: the map and its seed stay)
    const same = ok(reduce(l, 0, { t: 'ranked', on: true }, NOW, { seed: 31, scenario: 'desk' })).lobby;
    const kept = ok(reduce(same, 0, { t: 'ranked', on: false }, NOW, { seed: 8, scenario: 'car' }));
    expect(kept.lobby.options).toEqual({ ...mine, seed: 31 });
  });

  it('a room made ranked keeps the drawn map and the preset as its casual start', () => {
    const l = rankedRoom();
    expect(l.casual).toBeNull();
    const off = ok(reduce(l, 0, { t: 'ranked', on: false }, NOW, { seed: 77, scenario: 'fridge' }));
    expect(off.lobby.options).toEqual(l.options);
    expect(off.events).toEqual([{ e: 'changed', what: ['ranked'] }]);
    // (a Quick Match room that was casual, turned ranked by its host, and is then made casual by `casual`)
    const q = make({ auto: true, options: { scenario: 'desk' } });
    const ranked = ok(reduce(q, 0, { t: 'ranked', on: true }, NOW, { seed: 3, scenario: 'car' })).lobby;
    expect(ok(reduce(ranked, 0, { t: 'casual' }, NOW, { seed: 4 })).lobby.options).toMatchObject({ scenario: 'desk', seed: 4, ...DEFAULT_CONFIG.quick });
  });

  it('alone in a ranked Quick Match room: it becomes a casual one in place', () => {
    const l = make({ auto: true, ranked: true });
    const r = ok(reduce(l, 0, { t: 'casual' }, NOW));
    expect(r.lobby).toMatchObject({ ranked: false, auto: true, rated: { on: false } });
    expect(r.lobby.options).toMatchObject(DEFAULT_CONFIG.quick);
    expect(tryIt(r.lobby, SYSTEM, { t: 'join', who: EVA })).toBe('ok');
    expect(tryIt(join(l, RUI), 0, { t: 'casual' })).toBe('not-alone');
    expect(tryIt(make({ auto: true }), 0, { t: 'casual' })).toBe('not-auto');
  });

  it('the server says whether the next match is rated, and why not', () => {
    const l = act(rankedRoom(), SYSTEM, { t: 'rated', on: false, why: 'daily-cap' });
    expect(viewOf(l, 0).rated).toEqual({ on: false, why: 'daily-cap' });
    expect(ok(reduce(l, SYSTEM, { t: 'rated', on: false, why: 'daily-cap' }, NOW)).lobby).toBe(l);
  });

  it('boons are shown in a casual room, never in a ranked one', () => {
    expect(viewOf(three(), 1).slots[0].boons).toEqual(['twice']);
    expect(viewOf(started(rankedRoom()), 1).slots.every((s) => s.boons === undefined)).toBe(true);
  });
});

describe('lobby: who someone is', () => {
  it('a guest signs in, in a lobby: the seat is kept, the name and level change, Ready is taken back', () => {
    let l = act(three(), 2, { t: 'ready', on: true });
    const eva = acct('Eva Real', { levels: { cockroach: 4 }, level: 3 });
    const r = ok(reduce(l, 2, { t: 'identify', who: eva }, NOW));
    l = r.lobby;
    expect(l.slots[2]).toMatchObject({ state: 'player', member: 2, ready: false });
    expect(l.members[2]).toMatchObject({ name: 'Eva Real', guest: false, key: 'a:Eva Real', level: 3 });
    expect(r.events).toEqual([{ e: 'renamed', member: 2, was: 'Eva' }]);
    expect(viewOf(l, 0).slots[2].level).toBe(4);
  });

  it('the join\'s checks run again: seated here already, kicked from here, a ranked room', () => {
    const l = act(join(join(join(make({ options: { teams: 4 } }), RUI), EVA), LIA), 0, { t: 'kick', member: 3 });
    expect(tryIt(l, 2, { t: 'identify', who: RUI })).toBe('seated');
    expect(tryIt(l, 2, { t: 'identify', who: LIA })).toBe('kicked');
    expect(l.members[2]).toMatchObject({ name: 'Eva', guest: true });
    expect(tryIt(rankedRoom(), 1, { t: 'identify', who: guest('Rui') })).toBe('room-ranked');
    expect(tryIt(rankedRoom(), 1, { t: 'identify', who: LIA })).toBe('room-ranked');
  });

  it('an account goes on as a guest: the seat is kept, at level 1', () => {
    let l = act(three(), 0, { t: 'pick', species: 'ant', special: specialsOf('ant')[1].id });
    l = act(l, 0, { t: 'identify', who: guest('Ana G') });
    expect(l.members[0]).toMatchObject({ guest: true, confirmed: false, levels: {}, boons: [] });
    expect(l.members[0].level).toBeUndefined();
    expect(l.host).toBe(0);
    expect(l.slots[0].special).toBe(specialsOf('ant')[0].id);
    expect(viewOf(l, 1).slots[0].level).toBe(1);
  });

  it('in the countdown it ends the countdown; in a match the seat stays', () => {
    const counting = act(readied(three()), 0, { t: 'start' });
    expect(act(counting, 2, { t: 'identify', who: acct('Eva Real') }).state).toBe('lobby');
    const playing = act(counting, SYSTEM, { t: 'tick' }, NOW + 3000);
    const next = act(playing, 2, { t: 'identify', who: acct('Eva Real') });
    expect(next.state).toBe('match');
    expect(next.slots[2].member).toBe(2);
  });
});

describe('lobby: after a match', () => {
  it('back to the lobby keeps everything but the seed and Ready', () => {
    let l = act(three(), 0, { t: 'slot', slot: 3, set: { computer: 'hard' } });
    l = act(l, 1, { t: 'pick', species: 'bee', special: 'queens-flight', classes: ['guard', 'drone', 'forager'] });
    l = act(l, 0, { t: 'options', options: { bugs: 3, turnSeconds: 60 } });
    l = act(l, 0, { t: 'visibility', visibility: 'friends' });
    const playing = started(l);
    const r = ok(reduce(playing, SYSTEM, { t: 'over' }, NOW + 60_000, { seed: 4242 }));
    expect(r.events).toEqual([{ e: 'results' }]);
    const results = r.lobby;
    expect(results.state).toBe('results');
    expect(results.options).toEqual({ ...l.options, seed: 4242 });
    expect(results.mapRev).toBe(results.rev);
    expect(results.slots.some((s) => s.ready || s.warm)).toBe(false);
    expect(results.members.every((m) => m.at === 'results')).toBe(true);
    const back = ok(reduce(results, 1, { t: 'back' }, NOW + 61_000));
    expect(back.events).toEqual([{ e: 'lobby' }]);
    const again = back.lobby;
    expect(again.state).toBe('lobby');
    expect(again.members.map((m) => m.at)).toEqual(['results', 'lobby', 'results']);
    expect(again.members.map((m) => [m.id, m.name])).toEqual(l.members.map((m) => [m.id, m.name]));
    expect(again.slots.map(({ ready: _r, warm: _w, ...s }) => s)).toEqual(l.slots.map(({ ready: _r, warm: _w, ...s }) => s));
    expect(again).toMatchObject({ host: l.host, visibility: 'friends', ranked: false, auto: false, hostLocked: false });
    expect(viewOf(again, 0).locked).toBe(false);
    // (and a second match)
    expect(started(act(again, 0, { t: 'back' })).state).toBe('match');
  });

  it('with nobody back, the server takes the room to its lobby', () => {
    const results = act(started(three()), SYSTEM, { t: 'over' });
    const r = ok(reduce(results, SYSTEM, { t: 'lobby' }, NOW));
    expect(r.lobby.state).toBe('lobby');
    expect(r.lobby.members.every((m) => m.at === 'results')).toBe(true);
    // (who never comes back from the results leaves the room)
    expect(act(r.lobby, SYSTEM, { t: 'remove', member: 2, why: 'results' }).slots[2].state).toBe('open');
  });

  it('a room the host locked stays locked', () => {
    const l = act(three(), 0, { t: 'visibility', locked: true });
    const again = act(act(started(l), SYSTEM, { t: 'over' }), 0, { t: 'back' });
    expect(viewOf(again, 0).locked).toBe(true);
  });
});

describe('lobby: what a client makes of its view', () => {
  it('asks the same rules why a button would be refused', () => {
    const l = three();
    const mine = { id: 1, confirmed: true, levels: { spider: 3 } };
    const view = viewOf(l, 1);
    expect(whyNot(view, mine, { t: 'ready', on: true })).toBeNull();
    expect(whyNot(view, mine, { t: 'start' })?.code).toBe('not-host');
    expect(whyNot(view, mine, { t: 'pick', species: 'spider', special: specialsOf('spider')[1].id })).toBeNull();
    expect(whyNot(view, mine, { t: 'pick', species: 'ant', special: specialsOf('ant')[1].id })?.code).toBe('special');
    expect(whyNot(viewOf(l, 0), { id: 0 }, { t: 'start' })).toMatchObject({ code: 'start-ready', slot: 1 });
    expect(whyNot(viewOf(readied(l), 0), { id: 0 }, { t: 'start' })).toBeNull();
    expect(whyNot(viewOf(started(l), 0), { id: 0 }, { t: 'options', options: { bugs: 1 } })?.code).toBe('state');
  });

  it('a view made into a lobby shows as the same view, hidden picks too', () => {
    for (const l of [three(), act(readied(three()), 0, { t: 'start' }), started(three()), rankedRoom(), act(three(), 0, { t: 'visibility', locked: true })]) {
      for (const m of l.members) {
        const view = viewOf(l, m.id);
        expect(viewOf(lobbyOf(view, { id: m.id, levels: m.levels }), m.id)).toEqual(view);
      }
    }
    // (in a ranked room a client may still ask about its own seat)
    const view = viewOf(rankedRoom(), 1);
    expect(whyNot(view, { id: 1 }, { t: 'pick', species: 'bee' })).toBeNull();
    expect(whyNot(view, { id: 1 }, { t: 'ready', on: true })).toBeNull();
  });
});

// ---- any sequence of actions ----

const SPECIES = ['ant', 'spider', 'cockroach', 'bee', 'dragon'];
const SCENARIOS = ['pc-case', 'speaker', 'fridge', 'microwave', 'desk', 'car', 'moon'];
const PEOPLE: Identity[] = [ANA, RUI, EVA, LIA, guest('Zed'), acct('Bia', { levels: { bee: 9, ant: 2 } }), acct('Gil'), guest('Ivo')];

/** An action drawn at random: mostly good ones, some that make no sense. */
function someAction(rng: () => number, l: Lobby): [number, LobbyAction, Draw | undefined] {
  const int = (n: number): number => Math.floor(rng() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)];
  const member = (): number => (rng() < 0.9 && l.members.length > 0 ? pick(l.members).id : int(12) - 2);
  const who = rng() < 0.45 ? l.host : member();
  const slot = (): number => (rng() < 0.95 ? int(4) : int(9) - 3);
  const species = pick(SPECIES);
  const draw: Draw | undefined = rng() < 0.8 ? { seed: int(2 ** 31) - 1000, scenario: pick(SCENARIOS), seats: int(100) } : undefined;
  // (often, what takes the room on: someone joins, a player is ready, the host starts, the countdown ends or is cancelled, the match ends)
  if (rng() < 0.3) {
    const open = l.slots.findIndex((s) => s.state === 'open');
    const waiting = l.slots.find((s) => s.state === 'player' && !s.ready && s.member !== l.host);
    if (l.state === 'countdown') return rng() < 0.3 ? [l.host, { t: 'cancel' }, draw] : [SYSTEM, { t: 'tick' }, draw];
    if (l.state === 'match') return [SYSTEM, { t: 'over' }, draw];
    if (l.state === 'results') return l.soloed && rng() < 0.5 ? [l.host, { t: 'again' }, draw] : [who, { t: 'back' }, draw];
    if (l.auto && l.members.length === 1 && rng() < 0.5) return [l.host, { t: l.ranked ? 'casual' : 'solo' }, draw];
    if (open >= 0) return rng() < 0.6 ? [SYSTEM, { t: 'join', who: pick(PEOPLE) }, draw] : [l.host, { t: 'slot', slot: open, set: pick(['closed', { computer: 'normal' }] as const) }, draw];
    if (waiting) return [waiting.member, { t: 'ready', on: true }, draw];
    return [l.host, { t: 'start' }, draw];
  }
  const k = int(30);
  const a: LobbyAction =
    k === 0 ? { t: 'join', who: pick(PEOPLE) }
    : k === 1 ? { t: 'leave' }
    : k === 2 ? { t: 'conn', here: rng() < 0.6 }
    : k === 3 ? { t: 'identify', who: pick(PEOPLE) }
    : k === 4 ? { t: 'options', options: { bugs: int(7), turnSeconds: pick([15, 30, 45, 60, 20]), wind: pick([0, 0.5, 1, 1.6, 3]), boxes: rng() < 0.5, levels: rng() < 0.5 } }
    : k === 5 ? { t: 'options', options: { scenario: pick(SCENARIOS) } }
    : k === 6 ? { t: 'shuffle' }
    : k === 7 ? { t: 'visibility', visibility: pick(['public', 'friends', 'private'] as const), locked: rng() < 0.2, invites: rng() < 0.5 }
    : k === 8 ? { t: 'ranked', on: rng() < 0.6 }
    : k === 9 || k === 10 ? { t: 'slot', slot: slot(), set: pick(['open', 'closed', { computer: 'easy' }, { computer: 'hard' }] as const) }
    : k === 11 ? { t: 'sit', slot: slot() }
    : k === 12 ? { t: 'swap', a: slot(), b: slot() }
    : k === 13 || k === 14 ? { t: 'pick', slot: rng() < 0.5 ? undefined : slot(), species, special: rng() < 0.5 ? undefined : pick([...specialsOf(species === 'dragon' ? 'ant' : species).map((w) => w.id), 'web-bow', 'nope']), classes: rng() < 0.5 ? undefined : Array.from({ length: rng() < 0.8 ? l.options.bugs : int(7) }, () => pick([...classesOf(species === 'dragon' ? 'bee' : species).map((q) => q.id), 'worker'])), names: rng() < 0.3 ? ['Bip', '', 'Bop'] : undefined }
    : k <= 18 ? { t: 'ready', on: rng() < 0.75 }
    : k === 19 ? { t: 'warm', rev: l.rev - int(3) }
    : k <= 21 ? { t: 'start' }
    : k === 22 ? { t: 'cancel' }
    : k === 23 ? { t: 'kick', member: member() }
    : k === 24 ? { t: 'host', member: member() }
    : k === 25 ? { t: 'back' }
    : k === 26 ? pick([{ t: 'solo' }, { t: 'casual' }] as const)
    : k === 27 ? { t: 'tick' }
    : k === 28 ? pick([{ t: 'over' }, { t: 'lobby' }, { t: 'pass' }, { t: 'rated', on: rng() < 0.5, why: 'daily-cap' }] as const)
    : { t: 'remove', member: member(), why: pick(['gone', 'away', 'results'] as const) };
  const server = a.t === 'join' || a.t === 'tick' || a.t === 'over' || a.t === 'lobby' || a.t === 'pass' || a.t === 'rated' || a.t === 'remove';
  return [server && rng() < 0.9 ? SYSTEM : who, a, draw];
}

describe('lobby: any sequence of actions', () => {
  it('never throws, never leaves the room in a state that does not hold, never shows a hidden pick', () => {
    const seen = new Set<string>();
    const refused = new Set<string>();
    const states = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      const rng = createRng(seed);
      const made = createLobby({ code: 'K7QF', options: { teams: 2 + (seed % 3) }, auto: seed % 4 === 0, ranked: seed % 5 === 0, solo: seed % 7 === 0 && seed % 5 !== 0 ? 'easy' : undefined }, seed % 2 ? ANA : RUI, NOW, { seed, scenario: 'speaker' });
      let l = ok(made).lobby;
      let now = NOW;
      for (let step = 0; step < 400 && l.closed === null; step++) {
        now += Math.floor(rng() * 2500);
        const [who, a, draw] = someAction(rng, l);
        const frozen = JSON.stringify(l);
        let r: LobbyResult | undefined;
        expect(() => (r = reduce(l, who, a, now, draw)), `seed ${seed} step ${step} ${JSON.stringify(a)}`).not.toThrow();
        const res = r as LobbyResult;
        // (the state that was is never touched)
        expect(JSON.stringify(l)).toBe(frozen);
        if (!res.ok) {
          refused.add(res.code);
          expect(typeof res.message).toBe('string');
          continue;
        }
        seen.add(a.t);
        const where = `seed ${seed} step ${step} ${JSON.stringify(a)} by ${who}`;
        expect(lobbyProblem(res.lobby), where).toBeNull();
        expect(res.lobby.rev, where).toBeGreaterThanOrEqual(l.rev);
        if (res.lobby !== l) expect(res.lobby.rev, where).toBe(l.rev + 1);
        l = res.lobby;
        states.add(l.state);
        if (l.closed !== null) break;
        for (const m of l.members) {
          const view = viewOf(l, m.id);
          // (what a member is sent is a room state, and reads as one)
          expect(readRoomState(JSON.parse(JSON.stringify(view))), where).toEqual(view);
          // (the server's own never goes out)
          const text = JSON.stringify(view);
          expect(text.includes('"key"') || text.includes('a:') || text.includes('g:') || text.includes('confirmed') || text.includes('kicked'), where).toBe(false);
          if (masked(l)) for (const s of view.slots) if (s.member !== m.id) expect([s.species, s.special, s.classes.length, s.level], where).toEqual(['', '', 0, undefined]);
          // (a client can ask the rules about what it was sent)
          expect(() => whyNot(view, { id: m.id }, a, now), where).not.toThrow();
        }
      }
    }
    // (the draw goes everywhere: every action taken at least once, the refusals met, every state reached)
    for (const t of ['join', 'leave', 'conn', 'identify', 'options', 'shuffle', 'visibility', 'ranked', 'slot', 'sit', 'swap', 'pick', 'ready', 'warm', 'start', 'cancel', 'kick', 'host', 'back', 'solo', 'casual', 'tick', 'over', 'lobby', 'remove', 'pass', 'rated']) expect(seen, t).toContain(t);
    for (const s of ['lobby', 'countdown', 'match', 'results']) expect(states, s).toContain(s);
    for (const c of ['state', 'not-host', 'not-member', 'not-system', 'ranked', 'room-full', 'room-started', 'kicked', 'slot', 'seated', 'teams', 'species', 'special', 'classes', 'option', 'start-open', 'start-ready', 'self', 'member']) expect(refused, c).toContain(c);
  });

  it('is deterministic: the same actions at the same times give the same room', () => {
    const run = (): string => {
      const rng = createRng(11);
      let l = make({ options: { teams: 4 } });
      let now = NOW;
      for (let step = 0; step < 300 && l.closed === null; step++) {
        now += 700;
        const [who, a, draw] = someAction(rng, l);
        const r = reduce(l, who, a, now, draw);
        if (r.ok) l = r.lobby;
      }
      return JSON.stringify(l);
    };
    expect(run()).toBe(run());
  });
});

describe('lobby: the view', () => {
  it('is a room state, and says each member\'s role', () => {
    const l = three();
    const v: RoomState = viewOf(l, 1);
    expect(v).toMatchObject({ code: 'K7QF', state: 'lobby', host: 0, mode: 'ffa', locked: false, invites: true });
    expect(v.slots.map((s) => s.side)).toEqual([0, 1, 2, 3]);
    expect(v.slots.map((s) => s.member)).toEqual([0, 1, 2, undefined]);
    expect(v.members.map((m) => [m.name, m.guest, m.role, m.level])).toEqual([['Ana', false, 'player', 12], ['Rui', false, 'player', undefined], ['Eva', true, 'player', undefined]]);
    expect(readRoomState(JSON.parse(JSON.stringify(v)))).toEqual(v);
  });
});

// ---- the match a lobby makes ----

describe('lobby: the setup of its match', () => {
  /** The setup a lobby makes, which must be one. */
  const built = (l: Lobby, server?: Parameters<typeof buildSetup>[1]) => {
    const b = buildSetup(l, server);
    if (!b) throw new Error('no setup');
    return b;
  };

  it('makes none of a room that cannot play: an empty seat', () => {
    expect(buildSetup(make())).toBeNull();
    expect(buildSetup(join(make({ options: { teams: 3 } }), RUI))).toBeNull();
    expect(buildSetup(join(make(), RUI))).not.toBeNull();
  });

  it('is the server\'s: the scenario\'s own size, the lobby\'s seed, the shipped tuning, a fresh map, the rules from the options', () => {
    let l = join(make({ options: { scenario: 'desk', bugs: 2, turnSeconds: 45, wind: 0.5, boxes: false } }, ANA, { seed: 314 }), RUI);
    l = started(l);
    const { setup, seats, computers, sides } = built(l);
    expect(setup.scenario).toBe('desk');
    expect(setup.size).toEqual(ALL_SCENARIOS.find((s) => s.id === 'desk')!.mapSize);
    expect(setup.seed).toBe(314);
    expect(setup.rules).toEqual({ turnSeconds: 45, wind: 0.5, items: false });
    expect(setup.tuning).toEqual({ version: 0, changed: {}, hash: TUNING.defaults().hash });
    expect(setup.tuning).toEqual(shippedTuning());
    expect(setup.fresh).toBe(true);
    expect(setup.teams.map((t) => [t.name, t.color, t.size])).toEqual([['Red Ants', SIDES[0].color, 2], ['Blue Spiders', SIDES[1].color, 2]]);
    expect([seats, computers, sides]).toEqual([[0, 1], [null, null], [0, 1]]);
    // (a map with no size of its own takes the default)
    expect(built(started(join(make({ options: { scenario: 'fridge' } }), RUI))).setup.size).toEqual([5, 3, 5]);
    // (what the server says wins over the lobby: another seed, another tuning)
    const other = built(l, { seed: 9, tuning: { version: 3, changed: {}, hash: 'abc' } }).setup;
    expect([other.seed, other.tuning.hash]).toEqual([9, 'abc']);
  });

  it('each team as its slot picked it: creature, special, classes, names', () => {
    let l = act(three(), 0, { t: 'options', options: { levels: false } });
    l = act(l, 0, { t: 'pick', species: 'ant', special: 'titan-lift', classes: ['soldier', 'scout', 'worker'] });
    l = act(l, 1, { t: 'pick', species: 'bee', special: 'honey-fall', classes: ['drone', 'drone', 'guard'] });
    l = act(l, 2, { t: 'pick', species: 'spider', names: ['Bip', '', 'Bop', 'Extra'] });
    const { setup } = built(started(l));
    expect(setup.teams.map((t) => [t.species, t.special, t.members])).toEqual([
      ['ant', 'titan-lift', ['soldier', 'scout', 'worker']],
      ['bee', 'honey-fall', ['drone', 'drone', 'guard']],
      ['spider', 'web-bow', mixedSquad('spider', 3)],
    ]);
    // (an account's from its profile, as many as it has bugs; a guest's from its pick; none: none)
    expect(setup.teams.map((t) => t.names)).toEqual([['Zé', 'Tó', 'Quim'], undefined, ['Bip', '', 'Bop']]);
    // (levels off: nobody has growth)
    expect(setup.teams.every((t) => t.growth === undefined)).toBe(true);
  });

  it('levels on: an account as the server keeps it, a guest at level 1, the computer as high as the highest player', () => {
    let l = act(three(), 0, { t: 'slot', slot: 3, set: { computer: 'hard' } });
    l = act(l, 0, { t: 'pick', species: 'ant', special: 'titan-lift' });
    l = started(l);
    const kept: Growth = { level: 5, passives: ['many-hands'], items: {} };
    const { setup, seats, computers } = built(l, { growths: { 0: kept } });
    expect(setup.teams[0].growth).toEqual(kept);
    // (an account the server said nothing of: the level the lobby knows, nothing else)
    expect(setup.teams[1].growth).toEqual({ level: 3, passives: [], items: {} });
    expect(setup.teams[2].growth).toEqual({ level: 1, passives: [], items: {} });
    expect(setup.teams[3].growth).toEqual(computerGrowth(l.slots[3].species, 5));
    expect([seats, computers]).toEqual([[0, 1, 2, null], [null, null, null, 'hard']]);
    // (a guest's growth is never what anyone says it is)
    expect(built(l, { growths: { 2: { level: 9, passives: [], items: {} } } }).setup.teams[2].growth?.level).toBe(1);
    // (a special the level the server keeps does not open is the first one instead)
    expect(built(l, { growths: { 0: { level: 1, passives: [], items: {} } } }).setup.teams[0].special).toBe('ant-column');
  });

  it('a ranked match: the preset, no growth, the seats as the server drew them', () => {
    let l = act(rankedRoom(), 1, { t: 'pick', species: 'cockroach', special: 'wing-storm' });
    l = started(l, { seats: 3 });
    const { setup, seats } = built(l);
    expect(setup.rules).toEqual({ turnSeconds: 30, wind: 1, items: true });
    expect(setup.teams.every((t) => t.growth === undefined && t.size === 3)).toBe(true);
    expect(seats).toEqual(l.slots.slice(0, 2).map((s) => s.member));
    expect(setup.teams[seats.indexOf(1)]).toMatchObject({ species: 'cockroach', special: 'wing-storm' });
    expect(setup.teams.map((t) => t.color)).toEqual([SIDES[0].color, SIDES[1].color]);
  });

  it('makes a real match on every map', () => {
    for (const sc of ALL_SCENARIOS) {
      const l = started(join(make({ options: { scenario: sc.id, bugs: 2 } }), EVA));
      const { setup } = built(l);
      const { match, terrain } = setUp(setup);
      expect([terrain.W, terrain.H, terrain.D], sc.id).toEqual((sc.mapSize ?? [5, 3, 5]).map((n) => n * 32));
      expect(match.teams.length, sc.id).toBe(2);
      expect(match.units.length, sc.id).toBe(4);
      const brains = setup.teams.map((_, i) => new Brain(SKILLS[1], 5 + i));
      for (let n = 0; n < 30; n++) match.step(brains[match.activeUnit.team].next(match));
      expect(match.phase, sc.id).not.toBe('over');
    }
  }, 60_000);

  it('makes real matches of two, three and four teams, with the computer on some seats, that play the same again', () => {
    for (const teams of [2, 3, 4]) {
      let l = make({ options: { teams, scenario: 'microwave', bugs: teams === 4 ? 2 : 3 } }, ANA, { seed: 40 + teams });
      l = join(l, EVA);
      // (the seats nobody took: the computer's, at one skill and another)
      for (let i = 2; i < teams; i++) l = act(l, 0, { t: 'slot', slot: i, set: { computer: i === 2 ? 'easy' : 'hard' } });
      if (teams > 2) l = act(l, 0, { t: 'pick', slot: 2, species: 'bee', classes: defaultSquad('bee', l.options.bugs) });
      l = act(l, 1, { t: 'pick', species: 'cockroach' });
      l = started(l);
      const { setup, seats, computers, sides } = built(l, { growths: { 0: { level: 4, passives: [], items: {} } } });
      expect(setup.teams.length).toBe(teams);
      expect(seats).toEqual([0, 1, null, null].slice(0, teams));
      expect(computers).toEqual([null, null, 'easy', 'hard'].slice(0, teams));
      expect(sides).toEqual([0, 1, 2, 3].slice(0, teams));
      const { match } = setUp(setup);
      expect(match.teams.map((t) => t.species.id)).toEqual(l.slots.slice(0, teams).map((s) => s.species));
      expect(match.units.length).toBe(teams * l.options.bugs);
      expect(match.units.filter((u) => u.team === 0).map((u) => u.cls.id)).toEqual(l.slots[0].classes);
      // (played by the computer for a while, kept, and played again tick for tick)
      const record = playRecorded(setup, 240);
      expect(record.ticks).toBe(240);
      expect(replay(record).same).toBe(true);
    }
  }, 60_000);

  it('a setup goes over the wire and back as it is', () => {
    const { setup } = built(started(three()));
    expect(JSON.parse(JSON.stringify(setup))).toEqual(setup);
  });
});
