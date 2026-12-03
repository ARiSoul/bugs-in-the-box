import { describe, expect, it } from 'vitest';
import { GONE_MS } from '../server/matchRun';
import { EVERY } from '../src/sim';
import { Client, guest, idle, makeRoom, pair, playOut, startMatch, world } from './helpers/online';

/** Whole matches are played here, on the maps' own sizes: they take a while. */
const LONG = 240_000;

describe('online: the whole life of a room', () => {
  it('two members pick, ready and start; the match is played to its end with matching checkpoints; results; back to the lobby; a second match with other picks', () => {
    const { w, a, b, code } = pair();
    expect(a.state?.members.map((m) => [m.name, m.guest, m.here])).toEqual([['Ana', false, true], ['Rui', true, true]]);
    expect(a.state?.slots.map((s) => s.state)).toEqual(['player', 'player', 'closed', 'closed']);
    expect([a.me, b.me, a.state?.host]).toEqual([0, 1, 0]);
    // (each picks its own team)
    expect(a.ask({ t: 'lobby.pick', species: 'spider' })).toBe('ok');
    expect(b.ask({ t: 'lobby.pick', species: 'bee', names: ['Zum'] })).toBe('ok');
    expect(b.ask({ t: 'lobby.pick', slot: 0, species: 'ant' })).toBe('not-yours');
    a.read();
    expect(a.state?.slots.slice(0, 2).map((s) => s.species)).toEqual(['spider', 'bee']);
    // (Start waits for the guest's Ready; the host's own is not asked)
    expect(a.ask({ t: 'lobby.start' })).toBe('start-ready');
    expect(b.ask({ t: 'lobby.start' })).toBe('not-host');
    expect(b.ask({ t: 'lobby.ready', on: true })).toBe('ok');
    expect(a.ask({ t: 'lobby.start' })).toBe('ok');
    b.read();
    // (the answer first, then the room as it is now, then the countdown)
    expect(a.got.slice(-3).map((m) => m.t)).toEqual(['ok', 'room.changed', 'countdown']);
    expect(b.got.slice(-2).map((m) => m.t)).toEqual(['room.changed', 'countdown']);
    expect([a.state?.state, b.state?.state]).toEqual(['countdown', 'countdown']);
    expect(a.countdowns).toEqual([w.time.now + 3000]);
    expect(b.countdowns).toEqual([w.time.now + 3000]);
    // (the countdown is the server's clock)
    w.wait(2900);
    a.read();
    expect([a.state?.state, a.starts.length]).toEqual(['countdown', 0]);
    w.wait(200);
    a.read();
    b.read();
    expect(a.got.slice(-2).map((m) => m.t)).toEqual(['room.changed', 'start']);
    expect([a.state?.state, b.state?.state]).toEqual(['match', 'match']);
    expect([a.seat, b.seat]).toEqual([0, 1]);
    const setup = a.starts[0].setup;
    expect(setup).toEqual(b.starts[0].setup);
    expect(setup.teams.map((t) => [t.species, t.size, t.names])).toEqual([['spider', 1, undefined], ['bee', 1, ['Zum']]]);
    expect([setup.scenario, setup.fresh, setup.tuning.changed]).toEqual(['microwave', true, {}]);
    expect(setup.seed).toBe(a.state?.options.seed);
    expect(a.starts[0].sides).toEqual([0, 1]);
    // (levels are on: the account plays with the growth the server keeps, the guest at level 1)
    expect(setup.teams.map((t) => t.growth?.level)).toEqual([1, 1]);
    // (nothing of the lobby changes while the match is on; nobody new comes in)
    expect(a.ask({ t: 'lobby.options', options: { bugs: 2 } })).toBe('state');
    expect(b.ask({ t: 'lobby.pick', species: 'ant' })).toBe('state');
    expect(a.ask({ t: 'lobby.kick', member: 1 })).toBe('state');
    const late = new Client(w);
    late.hello({ guest: guest('Zed', 'c') });
    expect(late.ask({ t: 'room.join', code })).toBe('room-started');
    expect(w.online.listed()).toEqual([]);
    const first = w.online.rooms.get(code)?.run;
    playOut(w, [a, b]);
    expect([a.results.length, b.results.length]).toEqual([1, 1]);
    // (the same match on every side, to the last checkpoint)
    expect(a.lock?.tick).toBe(first?.lock.tick);
    expect(b.lock?.tick).toBe(first?.lock.tick);
    expect(a.lock?.digests).toEqual(first?.lock.digests);
    expect(b.lock?.digests).toEqual(first?.lock.digests);
    expect((first?.lock.digests.length ?? 0) * EVERY).toBeGreaterThan(600);
    expect([first?.desync, a.desyncs, b.desyncs, a.refused, b.refused]).toEqual([-1, [], [], [], []]);
    // (the result: kept, not rated; the account's experience, none for the guest)
    const r = a.results[0];
    // (the last ticks, then the result, then the room on its results)
    expect(a.got.slice(-2).map((m) => m.t)).toEqual(['result', 'room.changed']);
    expect([r.ranked, r.ended, r.next]).toEqual([false, 'over', a.rev]);
    expect(r.players.map((p) => p.place).sort()).toEqual([1, 2]);
    expect(r.players.every((p) => p.rated === false)).toBe(true);
    expect(r.players[0].xp).toBeGreaterThan(0);
    expect(r.players[1].xp).toBe(0);
    // (each its own goals: the account's moved, a guest has none)
    expect((a.results[0].goals ?? []).length).toBeGreaterThan(0);
    expect(b.results[0].goals).toEqual([]);
    expect(w.store.matchById(r.id)?.players.map((p) => [p.user, p.name])).toEqual([[w.users[0].id, 'Ana'], [null, 'Rui']]);
    expect(w.store.rating(w.users[0].id, 'all')).toBeNull();
    // (on the results: Ready taken back, a new seed, everyone reading; still nobody new)
    expect([a.state?.state, b.state?.state]).toEqual(['results', 'results']);
    expect(a.state?.members.map((m) => m.at)).toEqual(['results', 'results']);
    expect(a.state?.slots.slice(0, 2).map((s) => s.ready)).toEqual([false, false]);
    expect(a.state?.options.seed).not.toBe(setup.seed);
    expect(a.state?.locked).toBe(true);
    // (the first member back takes the room to its lobby; the other is still reading)
    expect(b.ask({ t: 'lobby.back' })).toBe('ok');
    a.read();
    expect([a.state?.state, a.state?.locked]).toEqual(['lobby', false]);
    expect(a.state?.members.map((m) => m.at)).toEqual(['results', 'lobby']);
    expect(a.ask({ t: 'lobby.back' })).toBe('ok');
    // (another match in the same room, with other picks and other rules)
    expect(a.ask({ t: 'lobby.pick', species: 'cockroach' })).toBe('ok');
    expect(b.ask({ t: 'lobby.pick', species: 'ant' })).toBe('ok');
    expect(a.ask({ t: 'lobby.options', options: { levels: false } })).toBe('ok');
    b.read();
    expect(b.what).toEqual(['levels']);
    startMatch(w, a, [b]);
    expect(a.starts.length).toBe(2);
    const second = w.online.rooms.get(code)?.run;
    expect(second).not.toBe(first);
    expect(a.starts[1].setup.teams.map((t) => [t.species, t.growth])).toEqual([['cockroach', undefined], ['ant', undefined]]);
    expect(a.starts[1].setup.seed).not.toBe(setup.seed);
    expect([a.starts[1].known, a.starts[1].inputs]).toEqual([0, []]);
    playOut(w, [a, b]);
    expect([a.results.length, b.results.length]).toEqual([2, 2]);
    expect(a.lock?.digests).toEqual(second?.lock.digests);
    expect(b.lock?.digests).toEqual(second?.lock.digests);
    expect(a.results[1].id).not.toBe(r.id);
    expect(w.store.matchById(a.results[1].id)?.players.map((p) => p.species)).toEqual(['cockroach', 'ant']);
    expect([a.desyncs, b.desyncs]).toEqual([[], []]);
    // (the server said how long each match took to make)
    expect(w.log.filter((l) => l.startsWith('[start]')).length).toBe(2);
  }, LONG);

  it("an account plays with the growth and the names the server keeps; a third seat is the computer's, at the highest level there", () => {
    const { w, a, b, code } = pair({ teams: 3, bugs: 2 });
    w.store.addXp(w.users[0].id, 'ant', 100_000);
    w.store.setProfile(w.users[0].id, { teams: { ant: ['Zé', 'Tó', 'Quim'] } });
    expect(a.ask({ t: 'lobby.slot', slot: 2, set: { computer: 'hard' } })).toBe('ok');
    expect(a.ask({ t: 'lobby.pick', slot: 2, species: 'bee' })).toBe('ok');
    expect(b.ask({ t: 'lobby.pick', slot: 2, species: 'ant' })).toBe('not-yours');
    expect(a.state?.slots[2]).toMatchObject({ state: 'computer', skill: 'hard', species: 'bee' });
    startMatch(w, a, [b]);
    const setup = a.starts[0].setup;
    const level = setup.teams[0].growth?.level ?? 0;
    expect(level).toBeGreaterThan(1);
    expect(setup.teams.map((t) => [t.species, t.names, t.growth?.level])).toEqual([['ant', ['Zé', 'Tó'], level], [b.slot?.species, undefined, 1], ['bee', undefined, level]]);
    expect(w.online.rooms.get(code)?.run?.standsIn(2)).toBe(true);
    expect([a.seat, b.seat]).toEqual([0, 1]);
  });
});

describe('online: leaving and coming back', () => {
  it('the host leaves the match: the computer plays its team from then, the other plays on to the end, and is the host', () => {
    const { w, a, b, code } = pair();
    startMatch(w, a, [b]);
    playOut(w, [a, b], 40);
    expect(a.ask({ t: 'room.leave' })).toBe('ok');
    b.read();
    expect(b.standIn).toEqual([[0, true]]);
    expect([b.state?.host, b.state?.members.map((m) => m.name)]).toEqual([1, ['Rui']]);
    // (out of the room: its messages are nobody's)
    expect(a.ask({ t: 'lobby.back' })).toBe('not-member');
    playOut(w, [b], 80_000, () => void a.read());
    expect(b.results.length).toBe(1);
    // (the one that left is last, whatever its team did after)
    expect(b.results[0].players.map((p) => p.place)).toEqual([2, 1]);
    expect(b.lock?.digests).toEqual(w.online.rooms.get(code)?.run?.lock.digests);
    expect(w.store.matchById(b.results[0].id)?.players.map((p) => p.left)).toEqual([true, false]);
    // (its seat is open again in the lobby)
    expect(b.ask({ t: 'lobby.back' })).toBe('ok');
    expect(b.state?.slots.slice(0, 2).map((s) => s.state)).toEqual(['open', 'player']);
    // (and it may come in again, as anyone)
    expect(a.ask({ t: 'room.join', code })).toBe('ok');
    expect(a.me).toBe(2);
  }, LONG);

  it('a member lost in the match: the computer plays its turn after a while; back, it gets every input so far and plays on, the same as the server', () => {
    const { w, a, b, code } = pair();
    startMatch(w, a, [b]);
    const run = w.online.rooms.get(code)?.run;
    let back = -1;
    playOut(w, [a, b], 80_000, (k) => {
      if (k === 30) {
        b.drop();
        a.read();
        expect(a.state?.members.map((m) => m.here)).toEqual([true, false]);
      }
      // (once the server has played for it a while, it comes back: by who it is, with no token)
      if (back < 0 && b.wire.closed && run?.standsIn(1) && k > 30 + (GONE_MS + 3000) / 50) {
        back = k;
        expect(b.again().hello({ guest: guest('Rui', 'b') })).toBe('ok');
        expect(b.state?.state).toBe('match');
        expect(b.starts.length).toBe(2);
        expect(b.starts[1].known).toBeGreaterThan(0);
        expect(run.standsIn(1)).toBe(false);
      }
    });
    expect(back).toBeGreaterThan(0);
    expect(a.standIn).toEqual([[1, true], [1, false]]);
    expect([a.results.length, b.results.length]).toEqual([1, 1]);
    expect(a.lock?.digests).toEqual(run?.lock.digests);
    expect(b.lock?.digests).toEqual(run?.lock.digests);
    expect([a.desyncs, b.desyncs, run?.desync]).toEqual([[], [], -1]);
    expect(a.state?.members.map((m) => m.here)).toEqual([true, true]);
    // (lost on the results, and back: the room as it is, and its result again)
    b.drop();
    expect(b.again().hello({ guest: guest('Rui', 'b') }, { code, token: b.token })).toBe('ok');
    expect(b.state?.state).toBe('results');
    expect(b.results.length).toBe(2);
    expect(b.results[1]).toEqual(b.results[0]);
  }, LONG);

  it('a member lost who does not come back: the computer ends the match for it; it is out of the room a while after', () => {
    const { w, a, b, code } = pair();
    startMatch(w, a, [b]);
    playOut(w, [a, b], 20);
    b.drop();
    playOut(w, [a]);
    expect(a.results.length).toBe(1);
    expect(a.results[0].players.map((p) => p.place)).toEqual([1, 2]);
    expect(a.state?.members.map((m) => [m.name, m.here, m.at])).toEqual([['Ana', true, 'results'], ['Rui', false, 'results']]);
    expect(a.ask({ t: 'lobby.back' })).toBe('ok');
    expect(a.state?.slots[1].state).toBe('player');
    // (three minutes after the end, one still not back from the results leaves the room)
    idle(w, [a], 170_000);
    expect(a.state?.members.length).toBe(2);
    idle(w, [a], 10_000);
    expect(a.notices).toEqual([]);
    expect(a.state?.members.map((m) => m.name)).toEqual(['Ana']);
    expect(a.state?.slots[1].state).toBe('open');
    expect(w.online.rooms.has(code)).toBe(true);
  }, LONG);

  it('nobody back from the results: the room goes to its lobby by itself after a minute', () => {
    const { w, a, b } = pair();
    startMatch(w, a, [b]);
    playOut(w, [a, b]);
    expect(a.state?.state).toBe('results');
    idle(w, [a, b], 59_000);
    expect(a.state?.state).toBe('results');
    idle(w, [a, b], 2000);
    expect(a.state?.state).toBe('lobby');
    expect(a.state?.members.map((m) => m.at)).toEqual(['results', 'results']);
  }, LONG);

  it('the host leaves on the results: the role passes on, and the room goes to its lobby with who is left', () => {
    const { w, a, b, code } = pair();
    startMatch(w, a, [b]);
    playOut(w, [a, b]);
    expect(a.ask({ t: 'room.leave' })).toBe('ok');
    b.read();
    expect([b.state?.state, b.state?.host, b.state?.members.map((m) => m.name)]).toEqual(['results', 1, ['Rui']]);
    expect(b.ask({ t: 'lobby.back' })).toBe('ok');
    expect([b.state?.state, b.state?.slots.slice(0, 2).map((s) => s.state)]).toEqual(['lobby', ['open', 'player']]);
    expect(w.online.listed().map((r) => r.code)).toEqual([code]);
  }, LONG);

  it('a match nobody is connected to is played on by the computer, and its room closed in the end', () => {
    const { w, a, b, code } = pair();
    startMatch(w, a, [b]);
    playOut(w, [a, b], 20);
    a.drop();
    b.drop();
    expect(w.online.rooms.has(code)).toBe(true);
    w.wait(4 * 60_000, 100);
    w.wait(4 * 60_000, 1000);
    expect(w.online.rooms.has(code)).toBe(false);
    // (who it was may make another room: nothing holds it to the old one)
    expect(a.again().hello({ session: w.sessions[0] })).toBe('ok');
    expect(a.got.filter((m) => m.t === 'welcome').pop()).not.toHaveProperty('room');
  }, LONG);
});

describe('online: a solo room', () => {
  it('the computer on every other seat; Start at once; played to the end; kept, not rated, the experience given', () => {
    const w = world('Ana');
    const a = new Client(w);
    a.hello({ session: w.sessions[0] });
    const code = makeRoom(a, { teams: 3 }, { solo: 'easy' });
    expect(a.state?.slots.map((s) => [s.state, s.skill])).toEqual([['player', undefined], ['computer', 'easy'], ['computer', 'easy'], ['closed', undefined]]);
    expect(a.state?.visibility).toBe('private');
    expect(w.online.listed()).toEqual([]);
    // (the Quick Match button is not this room's)
    expect(a.ask({ t: 'lobby.solo' })).toBe('not-auto');
    expect(a.ask({ t: 'lobby.start' })).toBe('ok');
    w.wait(3100);
    a.read();
    expect(a.starts[0].setup.teams.length).toBe(3);
    playOut(w, [a]);
    expect(a.results.length).toBe(1);
    const r = a.results[0];
    expect(r.players.map((p) => p.rated)).toEqual([false, false, false]);
    expect(r.players[0].xp).toBeGreaterThan(0);
    expect(w.store.matchById(r.id)?.players.map((p) => p.name)).toEqual(['Ana', 'Computer (easy)', 'Computer (easy)']);
    expect(w.store.rating(w.users[0].id, 'all')).toBeNull();
    expect(a.lock?.digests).toEqual(w.online.rooms.get(code)?.run?.lock.digests);
    // (what the match gave shows in the lobby that comes next: the level it plays at)
    expect(a.ask({ t: 'lobby.back' })).toBe('ok');
    expect(a.state?.state).toBe('lobby');
    expect(a.state?.slots[0].level).toBe(w.results.growthOf(w.users[0].id, a.slot?.species ?? '').level);
  }, LONG);
});

describe('online: a client out of step (D36)', () => {
  it('only it is told; it starts again from the server\'s inputs and plays on; the match stands', () => {
    const { w, a, b, code } = pair();
    startMatch(w, a, [b]);
    const run = w.online.rooms.get(code)?.run;
    b.lie = EVERY;
    playOut(w, [a, b], 80_000, () => {
      if (b.desyncs.length > 0) b.lie = -1;
    });
    expect(b.desyncs).toEqual([EVERY]);
    expect(a.desyncs).toEqual([]);
    expect(b.starts.length).toBe(2);
    expect(b.starts[1].known).toBeGreaterThanOrEqual(EVERY);
    expect([a.results.length, b.results.length]).toEqual([1, 1]);
    expect(a.lock?.digests).toEqual(run?.lock.digests);
    expect(b.lock?.digests).toEqual(run?.lock.digests);
    expect(a.standIn).toEqual([]);
    expect(w.log.filter((l) => l.startsWith('[desync]')).length).toBe(1);
  }, LONG);

  it('out of step again: its seat is taken for gone, the computer plays it, and the others play on', () => {
    const { w, a, b } = pair();
    startMatch(w, a, [b]);
    b.lie = EVERY;
    playOut(w, [a, b]);
    expect(b.desyncs).toEqual([EVERY, EVERY]);
    expect(a.desyncs).toEqual([]);
    expect(a.standIn).toEqual([[1, true]]);
    expect(a.results.length).toBe(1);
    expect(a.results[0].players.map((p) => p.place)).toEqual([1, 2]);
    // (it is still in the room, and told how the match ended)
    expect(b.results.length).toBe(1);
    expect(b.state?.state).toBe('results');
  }, LONG);
});
