import { describe, expect, it } from 'vitest';
import { specialsOf } from '../src/game/weapons';
import { lobbyProblem } from '../src/net/lobby';
import { createRng } from '../src/terrain/noise';
import { STALL_MS } from '../server/matchRun';
import { Client, guest, idle, pair, playOut, startMatch, world, type World } from './helpers/online';

/** Whole matches are played here: they take a while. */
const LONG = 240_000;
const MINUTE = 60_000;

/**
 * Ana and Eva (accounts with confirmed emails; Lia is a third) in a ranked room Ana made. The ranked preset is the
 * server's settings: one bug a team and short turns here, so that a match is soon played.
 */
function ranked(more: Record<string, unknown> = {}, settings: Record<string, number> = {}): { w: World; a: Client; b: Client; code: string } {
  const w = world('Ana', 'Eva', 'Lia');
  for (const [id, value] of Object.entries({ 'ranked.bugs': 1, 'ranked.turnSeconds': 15, ...settings })) expect(w.config.set(id, value)).toBeNull();
  const a = new Client(w);
  const b = new Client(w);
  expect(a.hello({ session: w.sessions[0] })).toBe('ok');
  expect(b.hello({ session: w.sessions[1] })).toBe('ok');
  expect(a.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: true, ...more } as never)).toBe('ok');
  const code = a.state?.code ?? '';
  expect(b.ask({ t: 'room.join', code })).toBe('ok');
  a.read();
  return { w, a, b, code };
}

const roomOf = (w: World, code: string) => w.online.rooms.get(code);
/** The player of a result that sat in `seat`. */
const playerOf = (c: Client, seat: number, k = 0) => c.results[k].players.find((p) => p.seat === seat)!;
/** A number the seats' draw swaps the two seats with, and one it does not. */
const SWAPS = [0, 1, 2, 3, 4, 5, 6, 7].filter((k) => Math.floor(createRng(k)() * 2) === 0);
const KEEPS = [0, 1, 2, 3, 4, 5, 6, 7].filter((k) => Math.floor(createRng(k)() * 2) !== 0);

describe('ranked rooms: made, and who may be in one', () => {
  it('the preset and the map are the server\'s, whatever is asked; two seats; rated', () => {
    const w = world('Ana');
    expect(w.config.set('ranked.turnSeconds', 40)).toBeNull();
    expect(w.config.set('ranked.wind', 0.6)).toBeNull();
    expect(w.config.set('ranked.boxes', 0)).toBeNull();
    w.draws.maps = ['fridge', 'car'];
    const a = new Client(w);
    a.hello({ session: w.sessions[0] });
    expect(a.ask({ t: 'room.create', options: { scenario: 'desk', teams: 4, bugs: 5, turnSeconds: 60, levels: true }, visibility: 'public', ranked: true })).toBe('ok');
    // (a setting that is not one of the game's values is taken as the nearest)
    expect(a.state).toMatchObject({ ranked: true, rated: { on: true }, options: { scenario: 'fridge', bugs: 3, turnSeconds: 45, wind: 0.5, boxes: false, levels: false } });
    expect(a.state?.slots.map((s) => s.state)).toEqual(['player', 'open', 'closed', 'closed']);
    expect(lobbyProblem(roomOf(w, a.state?.code ?? '')!.lobby)).toBeNull();
    expect(w.online.listed()[0]).toMatchObject({ ranked: true, scenario: 'fridge' });
    // (the host chooses nothing about the match)
    for (const m of [{ t: 'lobby.options', options: { bugs: 2 } }, { t: 'lobby.shuffle' }, { t: 'lobby.slot', slot: 1, set: { computer: 'easy' } }, { t: 'lobby.slot', slot: 2, set: 'open' }] as const) expect(a.ask(m), m.t).toBe('ranked');
  });

  it('a guest and an account with no confirmed email are refused, to make one and to join one; a private one is as good (D39)', () => {
    const w = world('Ana', 'Eva');
    const nil = w.store.createUser('Nil', 'nil@example.pt', 'h', null, 0)!;
    const a = new Client(w);
    const g = new Client(w);
    const n = new Client(w);
    a.hello({ session: w.sessions[0] });
    g.hello({ guest: guest('Rui', 'b') });
    n.hello({ session: w.store.newSession(nil.id, w.time.now + MINUTE * 60) });
    expect(n.you?.confirmed).toBe(false);
    for (const c of [g, n]) expect(c.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: true })).toBe('room-ranked');
    expect(a.ask({ t: 'room.create', options: {}, visibility: 'private', ranked: true })).toBe('ok');
    const code = a.state?.code ?? '';
    expect(a.state).toMatchObject({ ranked: true, visibility: 'private' });
    expect(w.online.listed()).toEqual([]);
    for (const c of [g, n]) expect(c.ask({ t: 'room.join', code })).toBe('room-ranked');
    expect([...g.answers.values()].pop()).toMatchObject({ code: 'room-ranked', message: 'ranked needs an account with a confirmed email' });
    const b = new Client(w);
    b.hello({ session: w.sessions[1] });
    expect(b.ask({ t: 'room.join', code })).toBe('ok');
    // (and nobody in it becomes a guest there: D61)
    expect(b.ask({ t: 'identify', guest: guest('Rui', 'c') })).toBe('room-ranked');
    expect(b.you?.kind).toBe('account');
  });

  it('no kick and no swap of seats (D63); a casual room turns ranked, and takes the preset and a map the server drew', () => {
    const { w, a, b } = ranked();
    expect(a.ask({ t: 'lobby.kick', member: 1 })).toBe('ranked');
    expect([...a.answers.values()].pop()).toMatchObject({ message: 'no kick in a ranked room' });
    expect(a.ask({ t: 'lobby.swap', a: 0, b: 1 })).toBe('ranked');
    expect(b.kicked).toBe(false);
    // (off, and on again: the same check, another draw)
    expect(a.ask({ t: 'lobby.ranked', on: false })).toBe('ok');
    expect(a.ask({ t: 'lobby.options', options: { scenario: 'desk', bugs: 4 } })).toBe('ok');
    w.draws.maps = ['car'];
    expect(a.ask({ t: 'lobby.ranked', on: true })).toBe('ok');
    b.read();
    expect(b.state).toMatchObject({ ranked: true, rated: { on: true }, options: { scenario: 'car', bugs: 1, turnSeconds: 15 } });
    expect(b.what).toEqual(expect.arrayContaining(['ranked', 'bugs', 'scenario']));
    // (with a guest in it, it does not)
    const { a: host } = pair();
    expect(host.ask({ t: 'lobby.ranked', on: true })).toBe('ranked-members');
  });
});

describe('ranked rooms: picks are hidden until the match starts (D62)', () => {
  it('nothing of the other\'s pick is ever sent before the match: not as it is made, not through a cancelled countdown, not to one who leaves and comes back', () => {
    const { w, a, b, code } = ranked();
    const honey = specialsOf('bee').map((q) => q.id).pop() as string;
    const storm = specialsOf('cockroach').map((q) => q.id).pop() as string;
    expect(a.ask({ t: 'lobby.pick', species: 'bee', special: honey })).toBe('ok');
    expect(b.ask({ t: 'lobby.pick', species: 'cockroach', special: storm })).toBe('ok');
    /** Whether anything `c` was sent while the room was not in its match says one of `words`. */
    const leaked = (c: Client, words: readonly string[]): string[] => {
      const out: string[] = [];
      let inMatch = false;
      for (const m of c.got) {
        if (m.t === 'room.changed' || m.t === 'room') inMatch = m.state.state === 'match' || m.state.state === 'results';
        else if (m.t === 'welcome' && m.room) inMatch = m.room.state.state === 'match' || m.room.state.state === 'results';
        if (m.t === 'start' || m.t === 'result' || inMatch) continue;
        const text = JSON.stringify(m);
        for (const word of words) if (text.includes(`"${word}"`)) out.push(`${m.t}: ${word}`);
      }
      return out;
    };
    const check = (): void => {
      for (const c of [a, b]) c.read();
      expect(leaked(a, ['cockroach', storm])).toEqual([]);
      expect(leaked(b, ['bee', honey])).toEqual([]);
    };
    check();
    expect(b.state?.slots[0]).toMatchObject({ state: 'player', member: 0, species: '', special: '', classes: [] });
    expect(b.state?.slots[1]).toMatchObject({ species: 'cockroach', special: storm });
    // (a pick locks at Ready)
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(b.ask({ t: 'lobby.pick', species: 'ant' })).toBe('pick-locked');
    // (a countdown, cancelled: nothing was seen, so nothing is unlocked)
    expect(a.ask({ t: 'lobby.start' })).toBe('ok');
    w.wait(1500);
    check();
    expect(b.state?.state).toBe('countdown');
    expect(a.ask({ t: 'lobby.cancel' })).toBe('ok');
    check();
    // (and one the other stops)
    expect(a.ask({ t: 'lobby.start' })).toBe('ok');
    expect(b.ask({ t: 'lobby.ready', on: false })).toBe('ok');
    check();
    // (lost and back; out and in again; someone else in its place)
    b.drop();
    expect(b.again().hello({ session: w.sessions[1] })).toBe('ok');
    check();
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    expect(b.ask({ t: 'room.join', code })).toBe('ok');
    check();
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    const c = new Client(w);
    c.hello({ session: w.sessions[2] });
    expect(c.ask({ t: 'room.join', code })).toBe('ok');
    expect(leaked(c, ['bee', honey])).toEqual([]);
    expect(c.ask({ t: 'lobby.sit', slot: 0 })).toBe('slot');
    expect(c.ask({ t: 'lobby.pick', species: 'spider' })).toBe('ok');
    // (the host's pick locks at Start: the countdown takes no pick)
    expect(c.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(a.ask({ t: 'lobby.start' })).toBe('ok');
    expect(a.ask({ t: 'lobby.pick', species: 'ant' })).toBe('state');
    w.wait(3100);
    a.read();
    c.read();
    expect(leaked(a, ['spider'])).toEqual([]);
    expect(leaked(c, ['bee', honey])).toEqual([]);
    // (revealed by `start`, with the seat)
    expect(a.starts.length).toBe(1);
    expect(c.starts[0].setup.teams.map((t) => t.species).sort()).toEqual(['bee', 'spider']);
    expect(c.starts[0].setup.teams[a.seat]).toMatchObject({ species: 'bee', special: honey });
  });

  it('who sits where is drawn by the server as the match starts (D37)', () => {
    expect(SWAPS.length * KEEPS.length).toBeGreaterThan(0);
    for (const [draw, swapped] of [[SWAPS[0], true], [KEEPS[0], false]] as const) {
      const { w, a, b } = ranked();
      w.draws.seats = draw;
      expect(a.ask({ t: 'lobby.pick', species: 'bee' })).toBe('ok');
      expect(b.ask({ t: 'lobby.pick', species: 'cockroach' })).toBe('ok');
      startMatch(w, a, [b]);
      expect([a.seat, b.seat], String(draw)).toEqual(swapped ? [1, 0] : [0, 1]);
      expect(a.starts[0].setup.teams.map((t) => t.species)).toEqual(swapped ? ['cockroach', 'bee'] : ['bee', 'cockroach']);
      expect(a.state?.slots.slice(0, 2).map((s) => s.member)).toEqual(swapped ? [1, 0] : [0, 1]);
      // (a team's colour is its seat's)
      expect(a.starts[0].setup.teams.map((t) => t.name.split(' ')[0])).toEqual(['Red', 'Blue']);
      expect(a.starts[0].setup.teams.every((t) => t.growth === undefined)).toBe(true);
    }
  });
});

describe('ranked rooms: a match, rated', () => {
  it('played to its end: rated for both, by the server\'s result; a new map for the next; against the same player only the day\'s first games are rated, and the lobby says so before Start', () => {
    const { w, a, b, code } = ranked({}, { 'rankings.sameOpponentDaily': 1 });
    expect(a.state?.rated).toEqual({ on: true });
    startMatch(w, a, [b]);
    const first = a.starts[0].setup;
    expect([first.scenario, first.teams.length, first.teams[0].size, first.rules.turnSeconds]).toEqual(['microwave', 2, 1, 15]);
    const run = roomOf(w, code)?.run;
    playOut(w, [a, b]);
    expect([a.results.length, b.results.length]).toEqual([1, 1]);
    expect(a.lock?.digests).toEqual(run?.lock.digests);
    const r = a.results[0];
    expect([r.ranked, r.ended]).toEqual([true, 'over']);
    expect(r.players.map((p) => [p.rated, p.why, p.left])).toEqual([[true, undefined, undefined], [true, undefined, undefined]]);
    const won = r.players.find((p) => p.place === 1)!;
    const lost = r.players.find((p) => p.place === 2)!;
    expect(won.ratings.all.after).toBeGreaterThan(won.ratings.all.before);
    expect(lost.ratings.all.after).toBeLessThan(lost.ratings.all.before);
    expect(w.store.rating(w.users[0].id, 'all')?.games).toBe(1);
    expect(a.standIn).toEqual([]);
    // (a new map and a new seed for the next match, drawn as this one ended: D35)
    expect(a.state?.state).toBe('results');
    expect(a.state?.options.scenario).toBe('fridge');
    expect(a.state?.options.seed).not.toBe(first.seed);
    // (the day's rated game against that player is played: the lobby says the next one is not)
    expect(a.state?.rated).toEqual({ on: false, why: 'daily-cap' });
    expect(a.ask({ t: 'lobby.back' })).toBe('ok');
    expect(b.ask({ t: 'lobby.back' })).toBe('ok');
    expect(b.state?.rated).toEqual({ on: false, why: 'daily-cap' });
    const before = w.store.rating(w.users[0].id, 'all');
    startMatch(w, a, [b]);
    expect(a.starts[1].setup.scenario).toBe('fridge');
    playOut(w, [a, b]);
    const again = a.results[1];
    expect(again.ranked).toBe(true);
    expect(again.players.map((p) => [p.rated, p.why])).toEqual([[false, 'daily-cap'], [false, 'daily-cap']]);
    expect(again.players.every((p) => p.ratings.all.before === p.ratings.all.after)).toBe(true);
    // (not rated: no ranked match to anybody's goals, whoever won it)
    for (const c of [a, b]) expect((c.results[1].goals ?? []).filter((g) => g.id.includes('ranked'))).toEqual([]);
    expect(w.store.rating(w.users[0].id, 'all')).toEqual({ ...before, last: w.store.rating(w.users[0].id, 'all')?.last });
    expect(a.state?.options.scenario).toBe('microwave');
    // (with someone else in the room, the next one is rated again)
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    const c = new Client(w);
    c.hello({ session: w.sessions[2] });
    expect(a.ask({ t: 'lobby.back' })).toBe('ok');
    expect(c.ask({ t: 'room.join', code })).toBe('ok');
    expect(c.state?.rated).toEqual({ on: true });
  }, LONG);
});

describe('ranked rooms: leaving a match (D64, D38)', () => {
  it('a leave ends the match at once: the stayer wins, the leaver loses, and no computer plays; early, the leaver takes the loss and the stayer\'s rating stays', () => {
    const { w, a, b, code } = ranked();
    startMatch(w, a, [b]);
    playOut(w, [a, b], 40);
    const run = roomOf(w, code)?.run;
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    a.read();
    expect(a.results.length).toBe(1);
    expect([a.standIn, run?.standsIn(0), run?.standsIn(1), run?.over]).toEqual([[], false, false, true]);
    const r = a.results[0];
    expect([r.ranked, r.ended]).toEqual([true, 'left']);
    const mine = playerOf(a, a.seat);
    const theirs = playerOf(a, b.seat);
    expect([mine.place, mine.left, mine.rated, mine.why]).toEqual([1, undefined, false, 'early-leave']);
    expect([theirs.place, theirs.left, theirs.rated]).toEqual([2, 'leave', true]);
    // (the leaver's full loss; the stayer's gain withheld: an instant win cannot be traded)
    expect(mine.ratings.all.after).toBe(mine.ratings.all.before);
    expect(theirs.ratings.all.after).toBeLessThan(theirs.ratings.all.before);
    expect([w.store.rating(w.users[0].id, 'all')?.games, w.store.rating(w.users[1].id, 'all')?.games]).toEqual([0, 1]);
    const kept = w.store.matchById(r.id);
    expect(kept?.ranked).toBe(true);
    expect(kept?.players.map((p) => [p.user, p.left])).toEqual(a.seat === 0 ? [[w.users[0].id, false], [w.users[1].id, true]] : [[w.users[1].id, true], [w.users[0].id, false]]);
    // (the leaver gets no experience; the stayer does)
    expect([mine.xp > 0, theirs.xp]).toEqual([true, 0]);
    // (and the stayer's win, not rated, is no ranked win to its goals: the others count it as any match)
    const moved = (r.goals ?? []).map((g) => g.id);
    expect(moved).toContain('a-first-win');
    expect(moved.filter((id) => id.includes('ranked'))).toEqual([]);
    // (the room: on its results, the leaver's seat open, a new map)
    expect(a.state?.state).toBe('results');
    expect(a.state?.members.map((m) => m.name)).toEqual(['Ana']);
    expect(a.state?.slots.filter((s) => s.state === 'open').length).toBe(1);
    expect(w.log.filter((l) => l.startsWith('[leave]')).length).toBe(1);
    // (what comes of the game after is nobody's)
    a.play(12);
    a.read();
    expect([a.refused, a.results.length]).toEqual([[], 1]);
  }, LONG);

  it('a leave after the turns it must come after: the stayer gains', () => {
    const { w, a, b } = ranked({}, { 'ranked.minTurns': 0 });
    startMatch(w, a, [b]);
    playOut(w, [a, b], 40);
    expect(a.ask({ t: 'room.leave' })).toBe('ok');
    b.read();
    const mine = playerOf(b, b.seat);
    expect([mine.place, mine.rated, mine.why]).toEqual([1, true, undefined]);
    expect(mine.ratings.all.after).toBeGreaterThan(mine.ratings.all.before);
    // (rated: a ranked win to its goals)
    expect((b.results[0].goals ?? []).map((g) => g.id)).toEqual(expect.arrayContaining(['a-ranked-ten', 'a-ranked-colour']));
    // (the host left: the stayer is the host of the room)
    expect(b.state?.host).toBe(b.me);
  }, LONG);

  it('a lost connection: the match waits, and nobody plays for it; back in time, it goes on to its end', () => {
    const { w, a, b, code } = ranked();
    startMatch(w, a, [b]);
    const run = roomOf(w, code)?.run;
    playOut(w, [a, b], 30);
    b.drop();
    w.wait(100);
    const since = w.time.now;
    a.read();
    expect(a.waits).toEqual([[b.seat, since + 60_000]]);
    // (the stayer plays what is its own; then the match stands still)
    playOut(w, [a], 30_000 / 50);
    expect([a.results.length, a.standIn, run?.standsIn(b.seat)]).toEqual([0, [], false]);
    const at = run?.lock.tick;
    playOut(w, [a], 100);
    if (run?.lock.source === b.seat) expect(run.lock.tick).toBe(at);
    expect(b.again().hello({ session: w.sessions[1] })).toBe('ok');
    expect([b.state?.state, b.starts.length]).toEqual(['match', 2]);
    // (told who is waited for, as it comes back; and, once its match is made, that nobody is)
    expect(b.waits).toEqual([[b.seat, since + 60_000]]);
    playOut(w, [a, b]);
    expect(a.waits).toEqual([[b.seat, since + 60_000], [b.seat, null]]);
    expect([a.results.length, b.results.length]).toEqual([1, 1]);
    expect(a.results[0].ended).toBe('over');
    expect(a.results[0].players.every((p) => p.rated && p.left === undefined)).toBe(true);
    expect(a.lock?.digests).toEqual(run?.lock.digests);
    expect(b.lock?.digests).toEqual(run?.lock.digests);
    expect([a.desyncs, b.desyncs]).toEqual([[], []]);
  }, LONG);

  it('not back in time: the match ends as its leave; each player is waited for so long in all', () => {
    const { w, a, b, code } = ranked({}, { 'ranked.waitMatchSeconds': 80, 'ranked.minTurns': 0 });
    startMatch(w, a, [b]);
    const run = roomOf(w, code)?.run;
    playOut(w, [a, b], 30);
    b.drop();
    playOut(w, [a], 50_000 / 50);
    expect(b.again().hello({ session: w.sessions[1] })).toBe('ok');
    playOut(w, [a, b], 20);
    expect(a.waits.length).toBe(2);
    // (gone again: what is left of its waiting, 30 s of the 80)
    b.drop();
    w.wait(100);
    const since = w.time.now;
    a.read();
    const until = a.waits[2][1] as number;
    expect(a.waits[2][0]).toBe(b.seat);
    expect(until - since).toBeGreaterThan(28_000);
    expect(until - since).toBeLessThan(30_000);
    playOut(w, [a], 29_000 / 50);
    expect(a.results.length).toBe(0);
    playOut(w, [a]);
    expect(a.results.length).toBe(1);
    expect(w.time.now).toBeLessThan(until + 500);
    const r = a.results[0];
    expect([r.ended, playerOf(a, a.seat).place, playerOf(a, b.seat).left, playerOf(a, a.seat).rated]).toEqual(['left', 1, 'gone', true]);
    expect([run?.over, run?.standsIn(b.seat), a.standIn]).toEqual([true, false, []]);
    expect(w.log.filter((l) => l.startsWith('[leave]')).length).toBe(1);
    // (it is still of the room, and told how the match ended when it is back)
    expect(b.again().hello({ session: w.sessions[1] })).toBe('ok');
    expect(b.state?.state).toBe('results');
    expect(b.results.length).toBe(1);
    expect(playerOf(b, b.seat)).toMatchObject({ place: 2, left: 'gone' });
  }, LONG);

  it('there, and silent on its turn beyond what it may hold the match for: the same wait, then the same end', () => {
    const { w, a, b, code } = ranked();
    startMatch(w, a, [b]);
    const run = roomOf(w, code)!.run!;
    const [quiet, other] = run.lock.source === a.seat ? [a, b] : [b, a];
    const began = w.time.now;
    playOut(w, [other], 80_000, () => void quiet.read());
    expect(other.results.length).toBe(1);
    expect(other.waits.length).toBe(1);
    expect(other.waits[0][0]).toBe(quiet.seat);
    expect((other.waits[0][1] as number) - began).toBeGreaterThan(STALL_MS + 59_000);
    expect(w.time.now - began).toBeLessThan(STALL_MS + 62_000);
    expect([other.results[0].ended, playerOf(other, quiet.seat).left, playerOf(other, other.seat).place]).toEqual(['left', 'gone', 1]);
    expect(run.standsIn(quiet.seat)).toBe(false);
    // (the silent one is told too: it is there)
    expect(quiet.results.length).toBe(1);
  }, LONG);

  it('both gone, and neither back when the wait runs out: no result, not rated, no leave counted, the room closed', () => {
    const { w, a, b, code } = ranked();
    startMatch(w, a, [b]);
    playOut(w, [a, b], 30);
    a.drop();
    b.drop();
    w.wait(59_000);
    expect(w.online.rooms.has(code)).toBe(true);
    w.wait(2000);
    expect(w.online.rooms.has(code)).toBe(false);
    const kept = w.store.matchById(1);
    expect(kept?.players.map((p) => [p.place, p.left, p.ratings])).toEqual([[2, true, {}], [2, true, {}]]);
    expect(w.store.rating(w.users[0].id, 'all')).toBeNull();
    expect(w.log.filter((l) => l.startsWith('[leave]'))).toEqual([]);
    expect(a.again().hello({ session: w.sessions[0] })).toBe('ok');
    expect(a.state).toBeNull();
  }, LONG);

  it('one of two who were gone is back in time: it wins', () => {
    const { w, a, b } = ranked({}, { 'ranked.minTurns': 0 });
    startMatch(w, a, [b]);
    playOut(w, [a, b], 30);
    a.drop();
    b.drop();
    w.wait(20_000);
    expect(a.again().hello({ session: w.sessions[0] })).toBe('ok');
    playOut(w, [a]);
    expect(a.results.length).toBe(1);
    expect([a.results[0].ended, playerOf(a, a.seat).place, playerOf(a, a.seat).rated, playerOf(a, b.seat).left]).toEqual(['left', 1, true, 'gone']);
  }, LONG);

  it('out of step twice: its part of the match ends as a loss, and the other wins by it (D36)', () => {
    const { w, a, b } = ranked({}, { 'ranked.minTurns': 0 });
    startMatch(w, a, [b]);
    b.lie = 120;
    playOut(w, [a, b]);
    expect(a.results.length).toBe(1);
    expect([a.results[0].ended, playerOf(a, b.seat).left, playerOf(a, a.seat).place, a.standIn]).toEqual(['left', 'desync', 1, []]);
    // (a fault that may be ours is not counted as a leave)
    expect(w.log.filter((l) => l.startsWith('[leave]'))).toEqual([]);
    expect(b.results.length).toBe(1);
  }, LONG);

  it('three ranked matches left in a day: no ranked for an hour, to make, to join or to turn a room into', () => {
    const { w, a, b, code } = ranked();
    for (let k = 0; k < 3; k++) {
      if (k > 0) expect(b.ask({ t: 'room.join', code })).toBe('ok');
      a.read();
      startMatch(w, a, [b]);
      playOut(w, [a, b], 10);
      expect(b.ask({ t: 'room.leave' })).toBe('ok');
      a.read();
      expect(a.ask({ t: 'lobby.back' })).toBe('ok');
    }
    expect(b.ask({ t: 'room.join', code })).toBe('ranked-leaves');
    expect(b.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: true })).toBe('ranked-leaves');
    // (casual is open to it; with it in the room, the room does not turn ranked)
    expect(b.ask({ t: 'room.create', options: {}, visibility: 'public', ranked: false })).toBe('ok');
    expect(b.ask({ t: 'lobby.ranked', on: true })).toBe('ranked-members');
    expect(b.ask({ t: 'room.leave' })).toBe('ok');
    // (the stayer left none)
    expect(w.online.stopped(w.users[0].id, w.time.now)).toBeNull();
    w.time.now += 59 * MINUTE;
    expect(b.ask({ t: 'room.join', code })).toBe('ranked-leaves');
    w.time.now += 2 * MINUTE;
    expect(b.ask({ t: 'room.create', options: {}, visibility: 'private', ranked: true })).toBe('ok');
  }, LONG);
});

describe('the two person-timers (D66)', () => {
  it('a public room, everyone else ready, the host idle: asked once, alone, with no number; then the role passes on', () => {
    const { w, a, b } = pair();
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    idle(w, [a, b], 59_000);
    expect([a.aways, b.aways]).toEqual([[], []]);
    idle(w, [a, b], 2000);
    expect([a.aways, b.aways]).toEqual([['host'], []]);
    expect(a.got.filter((m) => m.t === 'away')).toEqual([{ t: 'away', ask: 'host' }]);
    // (it answers: it keeps the role, and is asked again only after as long)
    expect(a.ask({ t: 'here' })).toBe('ok');
    idle(w, [a, b], 45_000);
    expect([a.state?.host, a.aways]).toEqual([0, ['host']]);
    idle(w, [a, b], 20_000);
    expect(a.aways).toEqual(['host', 'host']);
    idle(w, [a, b], 31_000);
    expect([a.state?.host, b.state?.host]).toEqual([1, 1]);
    expect(a.state?.members.map((m) => m.name)).toEqual(['Ana', 'Rui']);
    // (the new host is not asked at once: the old one is not ready; nobody is removed from a casual room by a timer)
    idle(w, [a, b], 200_000);
    expect([a.aways.length, b.aways, a.state?.members.length]).toEqual([2, [], 2]);
  });

  it('a private room has no timers; anything the host does starts its time again', () => {
    const { w, a, b } = pair({}, { visibility: 'private' });
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    idle(w, [a, b], 300_000);
    expect([a.aways, b.aways, a.state?.host]).toEqual([[], [], 0]);
    const p = pair();
    expect(p.b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    idle(p.w, [p.a, p.b], 50_000);
    expect(p.a.ask({ t: 'lobby.visibility', invites: false })).toBe('ok');
    idle(p.w, [p.a, p.b], 50_000);
    expect(p.a.aways).toEqual([]);
  });

  it('a full public ranked room: who is not ready is asked "Still there?", alone, and moved out with no answer', () => {
    const { w, a, b } = ranked();
    idle(w, [a, b], 89_000);
    expect([a.aways, b.aways]).toEqual([[], []]);
    idle(w, [a, b], 2000);
    expect([a.aways, b.aways]).toEqual([[], ['ready']]);
    expect(b.ask({ t: 'here' })).toBe('ok');
    idle(w, [a, b], 60_000);
    expect([b.aways, a.state?.members.length]).toEqual([['ready'], 2]);
    idle(w, [a, b], 31_000);
    expect(b.aways).toEqual(['ready', 'ready']);
    idle(w, [a, b], 31_000);
    expect(b.notices).toContain('room-left');
    expect(b.state).not.toBeNull();
    expect(a.state?.members.map((m) => m.name)).toEqual(['Ana']);
    expect(a.state?.slots.slice(0, 2).map((s) => s.state)).toEqual(['player', 'open']);
    // (it may come in again; ready, it is not asked)
    expect(b.ask({ t: 'room.join', code: a.state?.code ?? '' })).toBe('ok');
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    idle(w, [a, b], 50_000);
    expect(b.aways.length).toBe(2);
  });

  it('a private ranked room asks nobody', () => {
    const { w, a, b } = ranked({ visibility: 'private' });
    idle(w, [a, b], 300_000);
    expect([a.aways, b.aways, a.state?.members.length]).toEqual([[], [], 2]);
  });
});

describe("a guest's held match (D65)", () => {
  it('the result says what the match is worth; signed in on that connection, it is counted for that account, once', () => {
    const { w, a, b } = pair();
    startMatch(w, a, [b]);
    playOut(w, [a, b]);
    const mine = playerOf(b, b.seat);
    expect(mine.xp).toBe(0);
    expect(mine.would?.xp).toBeGreaterThan(0);
    expect(playerOf(b, a.seat).would).toBeUndefined();
    const species = b.starts[0].setup.teams[b.seat].species;
    const eva = w.users[1];
    expect(w.store.xpOf(eva.id, species)).toBe(0);
    // (it signs in: the same connection, the same seat)
    expect(b.ask({ t: 'identify', session: w.sessions[1] })).toBe('ok');
    expect(b.claims.length).toBe(1);
    expect(b.claims[0].xp).toBe(mine.would?.xp);
    expect(b.claims[0].goals.length).toBeGreaterThan(0);
    expect(w.store.xpOf(eva.id, species)).toBe(mine.would?.xp);
    expect(b.you).toMatchObject({ kind: 'account', name: 'Eva' });
    expect(w.store.rating(eva.id, 'all')).toBeNull();
    // (once: a guest again, and an account again, gets nothing more)
    expect(b.ask({ t: 'identify', guest: guest('Rui', 'b') })).toBe('ok');
    expect(b.ask({ t: 'identify', session: w.sessions[1] })).toBe('ok');
    expect(b.claims.length).toBe(1);
    expect(w.store.xpOf(eva.id, species)).toBe(mine.would?.xp);
  }, LONG);

  it('held for half an hour, and no longer; a guest who left its match has none', () => {
    const { w, a, b } = pair();
    startMatch(w, a, [b]);
    playOut(w, [a, b]);
    w.time.now += 31 * MINUTE;
    expect(b.ask({ t: 'identify', session: w.sessions[1] })).toBe('ok');
    expect(b.claims).toEqual([]);
    const p = pair();
    startMatch(p.w, p.a, [p.b]);
    playOut(p.w, [p.a, p.b], 30);
    expect(p.b.ask({ t: 'room.leave' })).toBe('ok');
    playOut(p.w, [p.a], 80_000, () => void p.b.read());
    expect(p.b.ask({ t: 'identify', session: p.w.sessions[1] })).toBe('ok');
    expect(p.b.claims).toEqual([]);
  }, LONG);
});
