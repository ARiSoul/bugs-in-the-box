import { describe, expect, it } from 'vitest';
import { BUOY_HEIGHT } from '../src/game/bug';
import { Match, NO_INPUT, type MatchEvent, type MatchInput } from '../src/game/match';
import { Projectile } from '../src/game/projectile';
import { ANT, SPIDER } from '../src/game/species';
import { TUNING } from '../src/game/tuning';
import { BALLOON, SOLDER_BLOB, WEAPONS } from '../src/game/weapons';
import { world } from './helpers/worlds';
import { even } from './helpers/even';

function run(m: Match, ticks: number, input: Partial<MatchInput> = {}): MatchEvent[] {
  const out: MatchEvent[] = [];
  for (let n = 0; n < ticks; n++) {
    m.step({ ...NO_INPUT, ...input });
    out.push(...m.events);
  }
  return out;
}
function pass(m: Match): void {
  const n = m.turnNumber;
  for (let k = 0; k < 5000 && m.turnNumber === n && m.phase !== 'over'; k++) m.step(NO_INPUT);
}
const of = <T extends MatchEvent['type']>(e: MatchEvent[], type: T) => e.filter((q): q is Extract<MatchEvent, { type: T }> => q.type === type);
/** A spider at (30, 32) whose turn it is, an ant at (44, 32), on flat ground at 10 (open above). */
function setup(wind = 0): Match {
  const t = world(4, 3, 2, (_i, j) => j - 10);
  const m = new Match(t, [{ name: 'S', species: SPIDER, color: 0, size: 1 }, { name: 'A', species: ANT, color: 0, size: 1 }], 1, { placeBugs: false, wind, tuning: TUNING.make({}) });
  even(m);
  m.units[0].bug.drop(t, 30, 32, 20);
  m.units[1].bug.drop(t, 44, 32, 20);
  run(m, 30);
  return m;
}
/** A balloon shot that comes at the ant from right beside it. */
function shoot(m: Match): MatchEvent[] {
  const a = m.units[1].bug;
  m.projectiles.push(new Projectile(900, BALLOON, m.units[0].bug, m.physics).launch(a.x - 1.6, a.y, a.z, 12, 0, 0));
  return run(m, 6);
}

describe('Balloon', () => {
  it('every team has one; a shot ties it to the bug it hits, which floats up and hangs there', () => {
    const m = setup();
    expect(m.canUse(m.units[0], WEAPONS.indexOf(BALLOON))).toBe(true);
    const ant = m.units[1];
    const y0 = ant.bug.y;
    const e = shoot(m);
    expect(of(e, 'balloon')).toEqual([expect.objectContaining({ unit: ant.id, on: true })]);
    expect(m.balloons.has(ant.id)).toBe(true);
    run(m, 60 * 12);
    expect(ant.bug.y).toBeGreaterThan(y0 + BUOY_HEIGHT - 1.5);
    expect(ant.bug.y).toBeLessThan(y0 + BUOY_HEIGHT + 1);
    expect(ant.bug.health).toBe(100);
  });

  it('a blast by the balloon pops it, and the bug falls, and is hurt by the fall', () => {
    const m = setup();
    const ant = m.units[1];
    shoot(m);
    run(m, 60 * 8);
    const [bx, by, bz] = m.balloonAt(ant.bug);
    // (a small blast at the balloon, high over the bug: the blast itself does not reach it)
    m.explode(bx, by + 0.6, bz, { ...SOLDER_BLOB, damage: 0, blastRadius: 0.6 });
    expect(of(m.events, 'balloon')).toEqual([expect.objectContaining({ unit: ant.id, on: false })]);
    expect(ant.bug.buoyant).toBe(false);
    run(m, 120);
    expect(ant.bug.grounded).toBe(true);
    expect(ant.bug.health).toBeLessThan(100);
  });

  it('it pops by itself as its bug\'s own next turn ends', () => {
    const m = setup();
    const ant = m.units[1];
    shoot(m);
    pass(m);
    expect(m.active).toBe(ant.id);
    expect(m.balloons.has(ant.id)).toBe(true);
    const e: MatchEvent[] = [];
    for (let k = 0; k < 5000 && m.active === ant.id; k++) {
      m.step(NO_INPUT);
      e.push(...m.events);
    }
    expect(of(e, 'balloon').some((q) => q.unit === ant.id && !q.on)).toBe(true);
    expect(m.balloons.size).toBe(0);
  });

  it('in its own turn, the jump key pops it: it falls from where it is', () => {
    const m = setup();
    const ant = m.units[1];
    shoot(m);
    pass(m);
    expect(m.active).toBe(ant.id);
    run(m, 30);
    expect(ant.bug.grounded).toBe(false);
    const e = run(m, 1, { jump: true });
    expect(of(e, 'balloon')).toEqual([expect.objectContaining({ unit: ant.id, on: false })]);
    expect(m.balloons.has(ant.id)).toBe(false);
    run(m, 180);
    expect(ant.bug.grounded).toBe(true);
    // (the fall hurts it; its turn goes on all the same, down on the ground)
    expect(ant.bug.health).toBeLessThan(100);
    expect(m.active).toBe(ant.id);
    expect(m.phase).toBe('aim');
  });

  it('in its own turn it may shoot from up there, but not build', () => {
    const m = setup();
    const ant = m.units[1];
    shoot(m);
    pass(m);
    run(m, 30);
    const y = ant.bug.y;
    // (a wall: not from a balloon)
    const wall = WEAPONS.findIndex((w) => w.kind === 'wall' && w.species === ANT.id);
    run(m, 1, { weapon: wall });
    const no = run(m, 2, { fire: true });
    expect(of(no, 'noRoom')).toEqual([expect.objectContaining({ unit: ant.id, why: 'under a balloon: only a shot' })]);
    run(m, 2);
    // (a blob, charged and let go: it flies from up there)
    run(m, 1, { weapon: WEAPONS.indexOf(SOLDER_BLOB) });
    run(m, 20, { fire: true });
    expect(m.charging).toBe(true);
    const e = run(m, 1);
    expect(of(e, 'fire')).toEqual([expect.objectContaining({ unit: ant.id, weapon: SOLDER_BLOB.id })]);
    expect(m.projectiles.length).toBe(1);
    expect(m.projectiles[0].y).toBeGreaterThan(y - 2);
    expect(m.phase).toBe('flight');
  });

  it('its shot gives the time to get away once, as it goes: not again after the balloon is seen', () => {
    const m = setup();
    run(m, 1, { weapon: WEAPONS.indexOf(BALLOON) });
    run(m, 20, { fire: true });
    run(m, 1);
    expect(m.phase).toBe('flight');
    let again = 0;
    let last = m.retreatTicks;
    let ticks = 0;
    for (; ticks < 60 * 20 && m.phase === 'flight'; ticks++) {
      m.step(NO_INPUT);
      if (m.retreatTicks > last) again++;
      last = m.retreatTicks;
    }
    expect(again).toBe(0);
    // (the balloon seen, 3 s at most, and the bugs settled: the next turn not long after)
    expect(ticks).toBeLessThan(60 * 5);
  });

  it('the wind carries it; a shot that hits no bug ties nothing', () => {
    const calm = setup(0);
    const windy = setup(1);
    windy.windX = 10;
    windy.windZ = 0;
    shoot(calm);
    shoot(windy);
    run(calm, 60 * 6);
    run(windy, 60 * 6);
    expect(windy.units[1].bug.x - calm.units[1].bug.x).toBeGreaterThan(1);
    const m = setup();
    m.projectiles.push(new Projectile(901, BALLOON, m.units[0].bug, m.physics).launch(36, 14, 40, 0, -10, 0));
    const e = run(m, 30);
    expect(of(e, 'balloon')).toEqual([expect.objectContaining({ unit: -1 })]);
    expect(m.balloons.size).toBe(0);
  });
});
