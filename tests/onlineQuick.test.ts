import { describe, expect, it } from 'vitest';
import { CHAT_LIMITS, CHAT_LINES, ChatLimit, chatLine } from '../src/net/chat';
import { lobbyProblem } from '../src/net/lobby';
import { BLOCKS_MOST, readToServer2 } from '../src/net/protocol2';
import { LIMITS } from '../server/limits';
import type { SeatEnd } from '../server/results';
import type { User } from '../server/store';
import { Client, idle, makeRoom, playOut, world, type World } from './helpers/online';

/** A whole match is played here: it takes a while. */
const LONG = 240_000;
const MINUTE = 60_000;

/** A client that said who it is: an account of the world (by its place), or a guest by its name. */
let guests = 0;
function hi(w: World, who: number | string): Client {
  const c = new Client(w);
  expect(c.hello(typeof who === 'number' ? { session: w.sessions[who] } : { guest: { key: (++guests).toString(16).padStart(32, '0'), name: who } })).toBe('ok');
  return c;
}
const roomOf = (w: World, c: Client) => w.online.rooms.get(c.state?.code ?? '')!;
const quick = (c: Client, ranked = false): string => c.ask({ t: 'room.quick', ranked });

describe('Quick Match: the room it makes (§6.2, D16)', () => {
  it('nobody waits: a public room of its own, `auto`, with the Quick Match rules and a map the server drew', () => {
    const w = world('Ana');
    w.draws.maps = ['fridge', 'car'];
    const a = hi(w, 0);
    expect(quick(a)).toBe('ok');
    expect(a.state).toMatchObject({ state: 'lobby', host: a.me, auto: true, ranked: false, visibility: 'public', locked: false, options: { scenario: 'fridge', bugs: 3, turnSeconds: 30, wind: 1, boxes: true, levels: false } });
    expect(a.state?.slots.map((s) => s.state)).toEqual(['player', 'open', 'closed', 'closed']);
    expect(lobbyProblem(roomOf(w, a).lobby)).toBeNull();
    expect(w.online.listed().map((r) => r.code)).toEqual([a.state?.code]);
    // (one room a connection)
    expect(quick(a)).toBe('in-room');
  });

  it('its rules are the server\'s settings (`quick.*`); a ranked one plays the ranked preset', () => {
    const w = world('Ana', 'Eva');
    for (const [id, v] of Object.entries({ 'quick.bugs': 2, 'quick.turnSeconds': 50, 'quick.wind': 0.4, 'quick.boxes': 0, 'quick.levels': 1, 'ranked.bugs': 4 })) expect(w.config.set(id, v)).toBeNull();
    const a = hi(w, 0);
    expect(quick(a)).toBe('ok');
    expect(a.state?.options).toMatchObject({ bugs: 2, turnSeconds: 45, wind: 0.5, boxes: false, levels: true });
    const b = hi(w, 1);
    expect(quick(b, true)).toBe('ok');
    expect(b.state).toMatchObject({ auto: true, ranked: true, rated: { on: true }, options: { bugs: 4, levels: false } });
    // (a guest plays no ranked)
    expect(quick(hi(w, 'Rui'), true)).toBe('room-ranked');
  });

  it('the next player who looks lands there; the last Ready starts it, and the host may still Start', () => {
    const w = world('Ana');
    const a = hi(w, 0);
    const b = hi(w, 'Rui');
    expect(quick(a)).toBe('ok');
    expect(quick(b)).toBe('ok');
    expect(b.state?.code).toBe(a.state?.code);
    expect(w.online.rooms.size).toBe(1);
    // (full now: not listed)
    expect(w.online.listed()).toEqual([]);
    expect(a.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(a.read() && a.state?.state).toBe('lobby');
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    a.read();
    expect([a.state?.state, b.state?.state]).toEqual(['countdown', 'countdown']);
    // ("wait": Ready taken back stops it; the host's Start does as in any room)
    expect(b.ask({ t: 'lobby.ready', on: false })).toBe('ok');
    expect(a.ask({ t: 'lobby.start' })).toBe('start-ready');
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    w.wait(3100);
    a.read();
    b.read();
    expect([a.starts.length, b.starts.length]).toEqual([1, 1]);
    expect(a.starts[0].setup.teams.map((t) => t.growth?.level ?? 1)).toEqual([1, 1]);
  });

  it('an option changed by its host turns `auto` off: Ready starts nothing then', () => {
    const w = world('Ana');
    const a = hi(w, 0);
    const b = hi(w, 'Rui');
    quick(a);
    quick(b);
    expect(a.ask({ t: 'lobby.options', options: { bugs: 5 } })).toBe('ok');
    expect(a.state?.auto).toBe(false);
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(a.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(a.state?.state).toBe('lobby');
    expect(a.ask({ t: 'lobby.start' })).toBe('ok');
  });
});

describe('Quick Match: the room it chooses (§6.2)', () => {
  it('the fullest, and among equals the oldest; a hosted room counts as any other', () => {
    const w = world('Ana', 'Eva', 'Lia');
    const [a, b, c] = [hi(w, 0), hi(w, 1), hi(w, 2)];
    // (Ana's: four teams, three seats open; Eva's, then Lia's: one seat open each)
    makeRoom(a, { teams: 4 });
    w.time.now += 1000;
    const eva = makeRoom(b);
    w.time.now += 1000;
    const lia = makeRoom(c);
    const d = hi(w, 'Rui');
    expect(quick(d)).toBe('ok');
    expect(d.state?.code).toBe(eva);
    expect(d.state?.auto).toBe(false);
    // (Eva's is full now: Lia's is the fullest left)
    const e = hi(w, 'Zed');
    expect(quick(e)).toBe('ok');
    expect(e.state?.code).toBe(lia);
    const f = hi(w, 'Noa');
    expect(quick(f)).toBe('ok');
    expect(f.state?.code).toBe(a.state?.code);
  });

  it('a fuller room that is newer is taken before an older one with more seats open', () => {
    const w = world('Ana', 'Eva');
    const [a, b] = [hi(w, 0), hi(w, 1)];
    makeRoom(a, { teams: 3 });
    w.time.now += 1000;
    const eva = makeRoom(b, { teams: 2 });
    const d = hi(w, 'Rui');
    quick(d);
    expect(d.state?.code).toBe(eva);
  });

  it('only rooms of that kind that wait: public, in their lobby, not locked, with a seat open', () => {
    const w = world('Ana', 'Eva', 'Lia', 'Gil');
    const [a, b, c, d] = [hi(w, 0), hi(w, 1), hi(w, 2), hi(w, 3)];
    makeRoom(a, {}, { visibility: 'private' });
    makeRoom(b, {}, { visibility: 'friends' });
    makeRoom(c);
    expect(c.ask({ t: 'lobby.visibility', locked: true })).toBe('ok');
    expect(d.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: true })).toBe('ok');
    const e = hi(w, 'Rui');
    expect(quick(e)).toBe('ok');
    // (none of the four: its own)
    expect(e.state).toMatchObject({ host: e.me, auto: true });
    expect(w.online.rooms.size).toBe(5);
    // (a ranked search takes the ranked room, never a casual one)
    const w2 = world('Ana', 'Eva');
    const [h, k] = [hi(w2, 0), hi(w2, 1)];
    makeRoom(h);
    expect(quick(k, true)).toBe('ok');
    expect(k.state).toMatchObject({ host: k.me, ranked: true });
    const g = hi(w2, 'Rui');
    quick(g);
    expect(g.state?.code).toBe(h.state?.code);
  });

  it('never with someone blocked, either way (the client\'s own list, by name)', () => {
    const w = world('Ana', 'Eva');
    const [a, b] = [hi(w, 0), hi(w, 1)];
    quick(a);
    // (Eva blocks Ana)
    expect(b.ask({ t: 'blocks', names: ['ana'] })).toBe('ok');
    expect(quick(b)).toBe('ok');
    expect(b.state?.code).not.toBe(a.state?.code);
    // (Rui is blocked by Ana, the host, and by Eva, a host too)
    expect(a.ask({ t: 'blocks', names: ['Rui'] })).toBe('ok');
    expect(b.ask({ t: 'blocks', names: ['Ana', 'RUI'] })).toBe('ok');
    const c = hi(w, 'Rui');
    expect(quick(c)).toBe('ok');
    expect(c.state?.host).toBe(c.me);
    expect(w.online.rooms.size).toBe(3);
    // (a list taken back: the oldest room again)
    expect(a.ask({ t: 'blocks', names: [] })).toBe('ok');
    const d = hi(w, 'Rui2');
    quick(d);
    expect(d.state?.code).toBe(a.state?.code);
    // (the list has its size, and its names are names)
    expect(readToServer2(JSON.stringify({ t: 'blocks', names: Array.from({ length: BLOCKS_MOST + 1 }, () => 'Ana') }))).toBeNull();
    expect(readToServer2(JSON.stringify({ t: 'blocks', names: ['<b>'] }))).toBeNull();
  });

  it('not a room the player was removed from, nor one it left less than five minutes ago', () => {
    const w = world('Ana');
    const a = hi(w, 0);
    quick(a);
    const code = a.state?.code;
    const b = hi(w, 'Rui');
    quick(b);
    expect(b.state?.code).toBe(code);
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    expect(quick(b)).toBe('ok');
    expect(b.state?.code).not.toBe(code);
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    // (four minutes later: still not; after five: there again)
    idle(w, [a, b], 4 * MINUTE);
    expect(quick(b)).toBe('ok');
    expect(b.state?.code).not.toBe(code);
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    idle(w, [a, b], MINUTE);
    expect(quick(b)).toBe('ok');
    expect(b.state?.code).toBe(code);
    // (removed by the host: never again, however long ago)
    a.read();
    expect(a.ask({ t: 'lobby.kick', member: b.me })).toBe('ok');
    b.read();
    expect(b.kicked).toBe(true);
    idle(w, [a, b], 6 * MINUTE);
    expect(quick(b)).toBe('ok');
    expect(b.state?.code).not.toBe(code);
    // (the setting: 0 minutes, and a room left is taken again at once)
    const c = hi(w, 'Zed');
    quick(c);
    expect(c.state?.code).toBe(code);
    expect(c.ask({ t: 'room.leave' })).toBe('ok');
    expect(w.config.set('quick.leftMinutes', 0)).toBeNull();
    quick(c);
    expect(c.state?.code).toBe(code);
  });

  it('ranked: the room whose host\'s rating is nearest', () => {
    const w = world('Ana', 'Eva', 'Lia', 'Gil');
    const rate = (u: User, rating: number): void => w.store.setRating(u.id, 'all', { rating, rd: 80, vol: 0.06, games: 20, wins: 10, last: w.time.now });
    rate(w.users[0], 1300);
    rate(w.users[1], 1800);
    rate(w.users[2], 1700);
    rate(w.users[3], 1350);
    const [a, b, c, d] = [hi(w, 0), hi(w, 1), hi(w, 2), hi(w, 3)];
    // (Ana 1300 waits first, then Eva 1800: Lia, 1700, is nearer Eva, though Ana's room is older)
    expect(a.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: true })).toBe('ok');
    w.time.now += 1000;
    expect(b.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: true })).toBe('ok');
    expect(quick(c, true)).toBe('ok');
    expect(c.state?.code).toBe(b.state?.code);
    expect(quick(d, true)).toBe('ok');
    expect(d.state?.code).toBe(a.state?.code);
  });
});

describe('alone in a Quick Match room (D55, D56)', () => {
  it('Play the computer now: the open seat a normal computer, the room private, the match starts; then Look for a player again', () => {
    const w = world('Ana');
    for (const [id, v] of Object.entries({ 'quick.bugs': 1, 'quick.turnSeconds': 15 })) expect(w.config.set(id, v)).toBeNull();
    w.draws.maps = ['microwave'];
    const a = hi(w, 0);
    expect(a.you?.first).toBe(true);
    quick(a);
    const code = a.state?.code;
    // (not what any room does)
    expect(a.ask({ t: 'lobby.again' })).toBe('not-soloed');
    expect(a.ask({ t: 'lobby.solo' })).toBe('ok');
    expect(a.state).toMatchObject({ state: 'countdown', visibility: 'private', auto: false, soloed: true });
    expect(a.state?.slots[1]).toMatchObject({ state: 'computer', skill: 'normal' });
    expect(w.online.listed()).toEqual([]);
    // (nobody lands in it)
    const b = hi(w, 'Rui');
    quick(b);
    expect(b.state?.code).not.toBe(code);
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    w.wait(3100);
    a.read();
    expect(a.starts.length).toBe(1);
    playOut(w, [a]);
    expect(a.results.length).toBe(1);
    // (against the computer alone: scaled, and counted against the day's cap, which the result says)
    const mine = a.results[0].players.find((p) => p.seat === a.seat)!;
    const end = roomOf(w, a).run!.outcome!.seats[a.seat];
    expect(mine.xp).toBe(w.results.worthOf(end, 'normal'));
    expect(mine.xp).toBeLessThan(w.results.worthOf(end));
    expect(a.results[0].computer).toEqual({ today: mine.xp, cap: 500 });
    // (the results offer it: listed again, a Quick Match room with its seat open)
    expect(a.state).toMatchObject({ state: 'results', soloed: true });
    expect(a.ask({ t: 'lobby.again' })).toBe('ok');
    expect(a.state).toMatchObject({ state: 'lobby', visibility: 'public', auto: true, locked: false });
    expect(a.state?.soloed).toBeUndefined();
    expect(a.state?.slots.map((s) => s.state)).toEqual(['player', 'open', 'closed', 'closed']);
    expect(lobbyProblem(roomOf(w, a).lobby)).toBeNull();
    expect(w.online.listed().map((r) => r.code)).toEqual([code]);
    // (Rui said nothing all match long and was dropped for it: one who comes now)
    const c = hi(w, 'Bia');
    quick(c);
    expect(c.state?.code).toBe(code);
    // (an account that has played is no longer new)
    const again = hi(w, 0);
    expect(again.you?.first).toBeUndefined();
  }, LONG);

  it('only alone, only in a casual Quick Match room; a ranked one never offers the computer, and may turn casual in place', () => {
    const w = world('Ana', 'Eva');
    const [a, b] = [hi(w, 0), hi(w, 1)];
    makeRoom(a, {}, { visibility: 'private' });
    expect(a.ask({ t: 'lobby.solo' })).toBe('not-auto');
    expect(quick(b, true)).toBe('ok');
    expect(b.ask({ t: 'lobby.solo' })).toBe('not-auto');
    expect(b.ask({ t: 'lobby.casual' })).toBe('ok');
    expect(b.state).toMatchObject({ auto: true, ranked: false, rated: { on: false }, visibility: 'public', options: { levels: false } });
    // (someone came: no computer in their place)
    const c = hi(w, 'Rui');
    quick(c);
    expect(c.state?.code).toBe(b.state?.code);
    expect(b.ask({ t: 'lobby.solo' })).toBe('not-alone');
  });
});

describe('the counts and the pushed list (D55, §6.3)', () => {
  it('a connection that watches is sent the list, how many are online and how many rooms wait: when it changes, at most once in 2 s', () => {
    const w = world('Ana', 'Eva');
    const a = hi(w, 0);
    expect(a.ask({ t: 'rooms.watch', on: true })).toBe('ok');
    expect(a.lists).toEqual([{ t: 'rooms', list: [], online: 1, waiting: 0 }]);
    // (nothing changed: nothing sent)
    idle(w, [a], 10_000);
    expect(a.lists.length).toBe(1);
    const b = hi(w, 1);
    makeRoom(b);
    w.wait(100);
    a.read();
    expect(a.lists.length).toBe(2);
    expect(a.lists[1]).toMatchObject({ online: 2, waiting: 1 });
    expect(a.lists[1].list[0]).toMatchObject({ code: b.state?.code, host: { name: 'Eva' }, mode: 'ffa', players: [1, 2], computers: 0, ranked: false, bugs: 1, turnSeconds: 15 });
    // (what changes in the two seconds after that comes as one list)
    const c = hi(w, 'Rui');
    makeRoom(c, { teams: 4 });
    expect(c.ask({ t: 'lobby.slot', slot: 1, set: { computer: 'easy' } })).toBe('ok');
    w.wait(500);
    a.read();
    expect(a.lists.length).toBe(2);
    w.wait(LIMITS.roomsEveryMs);
    a.read();
    expect(a.lists.length).toBe(3);
    expect(a.lists[2]).toMatchObject({ online: 3, waiting: 2 });
    // (the fullest first: fewest seats open)
    expect(a.lists[2].list.map((r) => [r.code, r.players, r.computers])).toEqual([
      [b.state?.code, [1, 2], 0],
      [c.state?.code, [1, 3], 1],
    ]);
    const at = 2;
    // (it stops watching: nothing more)
    expect(a.ask({ t: 'rooms.watch', on: false })).toBe('ok');
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    idle(w, [a, c], 10_000);
    expect(a.lists.length).toBe(at + 1);
    expect(w.online.counts()).toEqual({ online: 3, waiting: 1 });
    // (GET /api/rooms' rows are the same list)
    expect(w.online.listed().map((r) => r.code)).toEqual([c.state?.code]);
  });

  it('`rated`: whether a rated opponent is there today, for an account that may play ranked', () => {
    const w = world('Ana', 'Eva');
    const a = hi(w, 0);
    const g = hi(w, 'Rui');
    a.ask({ t: 'rooms.watch', on: true });
    g.ask({ t: 'rooms.watch', on: true });
    // (nobody else who may: not said; a guest: never)
    expect(a.lists[0].rated).toBeUndefined();
    expect(g.lists[0].rated).toBeUndefined();
    hi(w, 1);
    w.wait(LIMITS.roomsEveryMs);
    a.read();
    expect(a.lists[a.lists.length - 1]).toMatchObject({ online: 3, rated: true });
    // (the day's rated games against Eva are played)
    const day = Math.floor(w.time.now / (24 * 3600 * 1000));
    for (let k = 0; k < 3; k++) w.store.addPairGame(w.users[0].id, w.users[1].id, day);
    w.wait(LIMITS.roomsEveryMs);
    a.read();
    g.read();
    expect(a.lists[a.lists.length - 1].rated).toBe(false);
    expect(g.lists.every((l) => l.rated === undefined)).toBe(true);
  });
});

describe('quick chat (§4.11, D26)', () => {
  it('the lines are data: about 24 of them and a few emotes, each with an id the protocol takes', () => {
    expect(CHAT_LINES.filter((l) => l.kind === 'line').length).toBe(24);
    expect(CHAT_LINES.filter((l) => l.kind === 'emote').length).toBeGreaterThanOrEqual(4);
    expect(new Set(CHAT_LINES.map((l) => l.id)).size).toBe(CHAT_LINES.length);
    for (const l of CHAT_LINES) expect(readToServer2(JSON.stringify({ t: 'say', line: l.id })), l.id).toEqual({ t: 'say', line: l.id });
    expect(chatLine('good-game')?.text).toBe('Good game');
    expect(chatLine('free text')).toBeUndefined();
  });

  it('a member\'s limits: one line each 2 s, ten a minute', () => {
    const l = new ChatLimit();
    expect([l.take(0), l.take(1999), l.take(2000)]).toEqual([true, false, true]);
    const said = Array.from({ length: 20 }, (_, k) => l.take(4000 + k * CHAT_LIMITS.everyMs)).filter(Boolean).length;
    expect(said).toBe(CHAT_LIMITS.aMinute - 2);
    // (a minute after the first: one more)
    expect(l.take(59_999)).toBe(false);
    expect(l.take(60_000)).toBe(true);
  });

  it('a line goes to everyone in the room, by its id; a line that is not the game\'s, or said outside a room, is refused', () => {
    const w = world('Ana');
    const [a, b, c] = [hi(w, 0), hi(w, 'Rui'), hi(w, 'Zed')];
    expect(c.ask({ t: 'say', line: 'hello' })).toBe('not-member');
    quick(a);
    quick(b);
    expect(b.ask({ t: 'say', line: 'hello' })).toBe('ok');
    a.read();
    expect([a.said, b.said, c.read() && c.said]).toEqual([[[b.me, 'hello']], [[b.me, 'hello']], []]);
    expect(b.ask({ t: 'say', line: 'nothing-of-the-kind' })).toBe('bad');
    expect(readToServer2(JSON.stringify({ t: 'say', line: 'free text!' }))).toBeNull();
    // (too soon; then in its time)
    expect(b.ask({ t: 'say', line: 'ready' })).toBe('chat-fast');
    w.time.now += CHAT_LIMITS.everyMs;
    expect(b.ask({ t: 'say', line: 'ready' })).toBe('ok');
    // (ten a minute: the eleventh is refused, whoever else may still speak)
    b.pace = CHAT_LIMITS.everyMs;
    const took = Array.from({ length: 12 }, () => b.ask({ t: 'say', line: 'yes' })).filter((x) => x === 'ok').length;
    expect(took).toBe(CHAT_LIMITS.aMinute - 2);
    expect(a.ask({ t: 'say', line: 'wait' })).toBe('ok');
    // (one who blocks the speaker is not told its lines)
    expect(a.ask({ t: 'blocks', names: ['Rui'] })).toBe('ok');
    idle(w, [a, b], MINUTE);
    const before = a.said.length;
    expect(b.ask({ t: 'say', line: 'sorry' })).toBe('ok');
    a.read();
    expect(a.said.length).toBe(before);
    expect(b.said[b.said.length - 1]).toEqual([b.me, 'sorry']);
  });

  it('in the match too', () => {
    const w = world('Ana');
    const [a, b] = [hi(w, 0), hi(w, 'Rui')];
    quick(a);
    quick(b);
    a.ask({ t: 'lobby.ready', on: true });
    b.ask({ t: 'lobby.ready', on: true });
    w.wait(3100);
    a.read();
    expect(a.state?.state).toBe('match');
    expect(a.ask({ t: 'say', line: 'good-luck' })).toBe('ok');
    b.read();
    expect(b.said).toEqual([[a.me, 'good-luck']]);
  });
});

describe('experience against the computer (O7)', () => {
  const end = (i: number, user: User | null, place: number, computer?: string): SeatEnd => ({ seat: i, user, name: user?.name ?? 'Computer', species: 'ant', place, left: false, stats: { damage: 40, kills: 1 }, ...(computer ? { computer } : {}) });
  const match = (w: World, seats: SeatEnd[], at = w.time.now) => w.results.finish({ code: 'X', ranked: false, started: at, ended: at, scenario: 'desk', setup: {}, inputs: [], seats });

  it('scaled by the weakest computer when nobody else plays; in full against a player', () => {
    const w = world('Ana', 'Eva');
    const [ana, eva] = w.users;
    const full = w.results.worthOf(end(0, ana, 1));
    expect(w.results.versusOf([end(0, ana, 1), end(1, null, 2, 'easy')], 0)).toBe('easy');
    expect(w.results.versusOf([end(0, ana, 1), end(1, null, 2, 'hard'), end(2, null, 3, 'normal')], 0)).toBe('normal');
    expect(w.results.versusOf([end(0, ana, 1), end(1, eva, 2), end(2, null, 3, 'easy')], 0)).toBe('human');
    // (a guest's seat, or one a player left to the computer: a player's)
    expect(w.results.versusOf([end(0, ana, 1), end(1, null, 2)], 0)).toBe('human');
    expect(match(w, [end(0, ana, 1), end(1, null, 2, 'easy')]).xp[0]).toBe(Math.round(full * 0.5));
    expect(match(w, [end(0, ana, 1), end(1, null, 2, 'normal')]).xp[0]).toBe(Math.round(full * 0.8));
    expect(match(w, [end(0, eva, 1), end(1, null, 2, 'hard')]).xp[0]).toBe(full);
    expect(match(w, [end(0, ana, 1), end(1, eva, 2), end(2, null, 3, 'easy')]).xp[0]).toBe(full);
    // (the shares are the server's settings)
    expect(w.config.set('computer.xpEasy', 0.25)).toBeNull();
    expect(w.results.worthOf(end(0, ana, 1), 'easy')).toBe(Math.round(full * 0.25));
  });

  it('capped a UTC day, the cap a setting; goals count in full; a match against a player is never capped', () => {
    const w = world('Ana', 'Eva');
    const [ana, eva] = w.users;
    const full = w.results.worthOf(end(0, ana, 1));
    expect(w.config.set('computer.xpDaily', full + 10)).toBeNull();
    const before = w.store.xpOf(ana.id, 'ant');
    expect(match(w, [end(0, ana, 1), end(1, null, 2, 'hard')]).xp[0]).toBe(full);
    expect(w.results.computerXp(ana.id, w.time.now)).toEqual({ today: full, cap: full + 10 });
    const second = match(w, [end(0, ana, 1), end(1, null, 2, 'hard')]);
    expect(second.xp[0]).toBe(10);
    expect(match(w, [end(0, ana, 1), end(1, null, 2, 'hard')]).xp[0]).toBe(0);
    expect(w.store.xpOf(ana.id, 'ant') - before).toBe(full + 10);
    expect(w.results.computerXp(ana.id, w.time.now).today).toBe(full + 10);
    // (the goals that count matches moved all three times)
    expect(w.results.goals.page(ana.id, w.time.now).achievements.some((g) => g.value >= 3) || w.results.goals.page(ana.id, w.time.now).quests.some((g) => g.value >= 3 || g.done)).toBe(true);
    // (against a player: in full, and not counted)
    expect(match(w, [end(0, ana, 1), end(1, eva, 2)]).xp[0]).toBe(full);
    expect(w.results.computerXp(ana.id, w.time.now).today).toBe(full + 10);
    // (the next UTC day: from nothing)
    const tomorrow = w.time.now + 24 * 3600 * 1000;
    expect(w.results.computerXp(ana.id, tomorrow).today).toBe(0);
    expect(match(w, [end(0, ana, 1), end(1, null, 2, 'hard')], tomorrow).xp[0]).toBe(full);
  });

  it('a guest\'s match against the computer, claimed by an account: the cap applies then', () => {
    const w = world('Ana');
    const [ana] = w.users;
    expect(w.config.set('computer.xpDaily', 20)).toBeNull();
    const got = w.results.claim(ana, { species: 'ant', scenario: 'desk', won: true, stats: { damage: 40 }, xp: 60, computer: true }, w.time.now);
    expect(got.xp).toBe(20);
    expect(w.results.claim(ana, { species: 'ant', scenario: 'desk', won: true, stats: { damage: 40 }, xp: 60 }, w.time.now).xp).toBe(60);
  });
});
