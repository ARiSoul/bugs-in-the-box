import { describe, expect, it } from 'vitest';
import { CLASSES, classesOf, classOf, mixedSquad, plainClass } from '../src/game/classes';
import { Match, type TeamSpec } from '../src/game/match';
import { computerGrowth } from '../src/game/progress';
import { ANT, BEE, SPECIES } from '../src/game/species';
import { ANT_COLUMN, TITAN_LIFT, WEAPONS } from '../src/game/weapons';
import { flat } from './helpers/worlds';

const at = (w: (typeof WEAPONS)[number]): number => WEAPONS.indexOf(w);

function match(ants: Partial<TeamSpec>, size = 3): Match {
  return new Match(flat(10), [{ name: 'A', species: ANT, color: 0, size, ...ants }, { name: 'B', species: BEE, color: 0, size: 1 }], 1, { placeBugs: false });
}

describe('Classes', () => {
  it('every species has three, its plain one first: no modifiers, no special of its own', () => {
    for (const s of SPECIES) {
      const list = classesOf(s.id);
      expect(list.length).toBe(3);
      expect(list[0].modifiers.length).toBe(0);
      expect(list[0].special).toBeUndefined();
      expect(plainClass(s.id)).toBe(list[0]);
    }
    expect(new Set(CLASSES.map((q) => `${q.species}:${q.id}`)).size).toBe(CLASSES.length);
    // (a class's special is one of its own species')
    for (const q of CLASSES) if (q.special) expect(WEAPONS.find((w) => w.id === q.special)?.species).toBe(q.species);
  });

  it("a team's bugs take their classes in order; none, or an unknown one: the plain class", () => {
    const m = match({ members: ['soldier', 'nobody'] });
    const ants = m.units.filter((u) => u.team === 0);
    expect(ants.map((u) => u.cls.id)).toEqual(['soldier', 'worker', 'worker']);
    expect(classOf('ant', 'nobody').id).toBe('worker');
  });

  it("a class's modifiers sit on the bug's numbers, and it starts at its full health", () => {
    const m = match({ members: ['soldier', 'scout', 'worker'] });
    const [soldier, scout, worker] = m.units.filter((u) => u.team === 0).map((u) => u.bug);
    expect(worker.maxHealth).toBe(100);
    expect(soldier.maxHealth).toBeCloseTo(115, 6);
    expect(soldier.health).toBeCloseTo(soldier.maxHealth, 6);
    expect(scout.maxHealth).toBeCloseTo(90, 6);
    expect(soldier.stats.get('speed')).toBeLessThan(worker.stats.get('speed'));
    expect(scout.stats.get('speed')).toBeGreaterThan(worker.stats.get('speed'));
  });

  it("a class's own special, where it is played to; else its team's", () => {
    // (level 3: both ant specials are played to; the team took the Ant Column)
    const m = match({ members: ['soldier', 'worker'], growth: computerGrowth('ant', 3), special: 'ant-column' });
    const [soldier, worker] = m.units.filter((u) => u.team === 0);
    expect(m.specialOf(soldier)).toBe(at(TITAN_LIFT));
    expect(m.has(soldier, at(TITAN_LIFT))).toBe(true);
    expect(m.has(soldier, at(ANT_COLUMN))).toBe(false);
    expect(m.specialOf(worker)).toBe(at(ANT_COLUMN));
    // (level 1: the Titan Lift is not played to yet: the soldier has its team's)
    const low = match({ members: ['soldier'], growth: computerGrowth('ant', 1) });
    expect(low.specialOf(low.units[0])).toBe(at(ANT_COLUMN));
  });
});

describe('a squad nobody picked', () => {
  it('gives each bug of three a different class, the plain one last, and goes round for more', () => {
    for (const s of SPECIES) {
      const list = classesOf(s.id).map((q) => q.id);
      const three = mixedSquad(s.id, 3);
      expect(new Set(three).size).toBe(3);
      expect(three[2]).toBe(list[0]);
      expect(mixedSquad(s.id, 5)).toEqual([list[1], list[2], list[0], list[1], list[2]]);
    }
  });
});
