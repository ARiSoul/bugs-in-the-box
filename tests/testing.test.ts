import { describe, expect, it } from 'vitest';
import { BURST_AT, Match, NO_INPUT, type MatchInput } from '../src/game/match';
import { ANT, BEE } from '../src/game/species';
import { HONEY_FALL, QUEENS_FLIGHT, TITAN_LIFT, ANT_COLUMN, WEAPONS } from '../src/game/weapons';
import { flat } from './helpers/worlds';
import { even } from './helpers/even';

function setup(): Match {
  const t = flat(10);
  const m = new Match(t, [{ name: 'B', species: BEE, color: 0, size: 1 }, { name: 'A', species: ANT, color: 0, size: 1 }], 1, { placeBugs: false });
  even(m);
  m.units[0].bug.drop(t, 20, 32);
  m.units[1].bug.drop(t, 40, 32);
  run(m, 60);
  return m;
}
function run(m: Match, ticks: number, input: Partial<MatchInput> = {}): void {
  for (let n = 0; n < ticks; n++) m.step({ ...NO_INPUT, ...input });
}
const at = (w: (typeof WEAPONS)[number]): number => WEAPONS.indexOf(w);

describe('Everything, for testing', () => {
  it('before: a team has one special, not loaded', () => {
    const m = setup();
    const [bee, ant] = m.units;
    expect(m.canUse(bee, at(QUEENS_FLIGHT))).toBe(false);
    expect(m.has(bee, at(HONEY_FALL))).toBe(false);
    expect(m.has(ant, at(TITAN_LIFT))).toBe(false);
  });

  it('after: every special of each team species, loaded, as often as one likes; uses of Burst are not taken', () => {
    const m = setup();
    const [bee, ant] = m.units;
    m.testAll();
    for (const w of [QUEENS_FLIGHT, HONEY_FALL]) expect(m.canUse(bee, at(w))).toBe(true);
    for (const w of [ANT_COLUMN, TITAN_LIFT]) expect(m.canUse(ant, at(w))).toBe(true);
    // (not the other species' own)
    expect(m.has(bee, at(TITAN_LIFT))).toBe(false);
    const before = m.usesLeft(0, BURST_AT);
    run(m, 1, { weapon: BURST_AT });
    run(m, 1, { fire: true });
    run(m, 120);
    expect(m.usesLeft(0, BURST_AT)).toBe(before);
    // (a special used is still loaded after)
    expect(m.canUse(bee, at(HONEY_FALL)) || m.activeUnit !== bee).toBe(true);
  });
});
