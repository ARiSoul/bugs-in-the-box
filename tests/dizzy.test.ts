import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { Match, NO_INPUT, type MatchEvent, type MatchInput } from '../src/game/match';
import { ANT, SPIDER } from '../src/game/species';
import { TUNING, RULE } from '../src/game/tuning';
import { SOLDER_BLOB } from '../src/game/weapons';
import { world } from './helpers/worlds';
import { even } from './helpers/even';
import { TICK_RATE } from '../src/game/bug';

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
/** A spider at (30, 32) whose turn it is, an ant at (44, 32), on flat ground at 10. */
function setup(): Match {
  const t = world(4, 2, 2, (_i, j) => j - 10);
  const m = new Match(t, [{ name: 'S', species: SPIDER, color: 0, size: 1 }, { name: 'A', species: ANT, color: 0, size: 1 }], 1, { placeBugs: false, wind: 0, tuning: TUNING.make({}) });
  even(m);
  m.units[0].bug.drop(t, 30, 32, 20);
  m.units[1].bug.drop(t, 44, 32, 20);
  run(m, 30);
  return m;
}
const of = <T extends MatchEvent['type']>(e: MatchEvent[], type: T) => e.filter((q): q is Extract<MatchEvent, { type: T }> => q.type === type);
/** How far (radians, about +y) a bug turns in `ticks` holding `turn`. */
function turned(m: Match, turn: -1 | 1, ticks: number): number {
  const b = m.activeUnit.bug;
  const a0 = Math.atan2(b.fx, b.fz);
  run(m, ticks, { turn });
  let d = Math.atan2(b.fx, b.fz) - a0;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

describe('Dizzy', () => {
  it('a hard blow leaves a bug dizzy: its next turn, left and right are swapped for a while, then it has its head back', () => {
    const m = setup();
    const ant = m.units[1];
    // (a blast right beside it throws it hard)
    m.explode(ant.bug.x - 0.8, ant.bug.y, ant.bug.z, SOLDER_BLOB);
    expect(of(m.events, 'dizzy')).toEqual([{ type: 'dizzy', unit: ant.id, on: true }]);
    expect(m.dizzy.get(ant.id)).toBe(0);
    pass(m);
    expect(m.active).toBe(ant.id);
    run(m, 90);
    expect(m.dizzyLeft(ant.id)).toBeGreaterThan(0);
    const swapped = turned(m, 1, 20);
    // (the same key, once its head is back, turns it the other way)
    const left = m.dizzyLeft(ant.id);
    run(m, left + 2);
    expect(m.dizzyLeft(ant.id)).toBe(0);
    const plain = turned(m, 1, 20);
    expect(Math.sign(swapped)).toBe(-Math.sign(plain));
    expect(Math.abs(plain)).toBeGreaterThan(0.1);
  });

  it('a soft blow does not, and the time is a setting', () => {
    const m = setup();
    const ant = m.units[1];
    m.explode(ant.bug.x - 2.6, ant.bug.y, ant.bug.z, { ...SOLDER_BLOB, damage: 10 });
    expect(m.dizzy.has(ant.id)).toBe(false);
    const t = TUNING.make({ [RULE.dizzyTime]: 2 });
    expect(t.get(RULE.dizzyTime)).toBe(2);
    expect(Math.round(t.get(RULE.dizzyTime) * TICK_RATE)).toBe(120);
  });

  it('the computer, dizzy, still turns the way it means to', () => {
    const m = setup();
    const ant = m.units[1];
    m.explode(ant.bug.x - 0.8, ant.bug.y, ant.bug.z, SOLDER_BLOB);
    pass(m);
    const b = new Brain(SKILLS[2], 7);
    for (let n = 0; n < 60 * 30 && m.active === ant.id; n++) m.step(b.next(m));
    // (it shot, and its shot came near the spider)
    const spider = m.units[0];
    expect(spider.bug.health).toBeLessThan(100);
  });
});
