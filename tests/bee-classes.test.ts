import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { Match, NO_INPUT, SKILL_FULL, type MatchEvent, type MatchInput } from '../src/game/match';
import type { Item } from '../src/game/items';
import { ANT, BEE, COCKROACH, type BugSpecies } from '../src/game/species';
import { ALARM, HUM, NECTAR_SHARE, SOLDER_BLOB, WEAPONS, type Weapon } from '../src/game/weapons';
import type { Terrain } from '../src/terrain/Terrain';
import { world } from './helpers/worlds';
import { even } from './helpers/even';

const at = (w: Weapon): number => WEAPONS.indexOf(w);
const plain = (): Terrain => world(4, 2, 2, (_i, j) => j - 10);
const BLAST: Weapon = { ...SOLDER_BLOB, id: 'capacitor', blastRadius: 3, damage: 40 };

function run(m: Match, ticks: number, input: Partial<MatchInput> = {}): MatchEvent[] {
  const events: MatchEvent[] = [];
  for (let n = 0; n < ticks; n++) {
    m.step({ ...NO_INPUT, ...input });
    events.push(...m.events);
  }
  return events;
}
function use(m: Match, w: Weapon): MatchEvent[] {
  run(m, 1, { weapon: at(w) });
  return run(m, 1, { fire: true });
}
const bees = (m: Match) => m.units.filter((u) => u.team === 0);
const enemy = (m: Match) => m.units.find((u) => u.team === 1)!;

/** Bees of these classes (at x 20, 22.5...) against one bug of `foe` at `ex`; all at full health, facing +x. */
function setup(members: string[], ex = 44, foe: BugSpecies = ANT, gap = 2.5): Match {
  const t = plain();
  const m = new Match(t, [{ name: 'A', species: BEE, color: 0, size: members.length, members }, { name: 'B', species: foe, color: 0, size: 1 }], 1, { placeBugs: false, wind: 0 });
  even(m);
  bees(m).forEach((u, k) => u.bug.drop(t, 20 + k * gap, 32));
  enemy(m).bug.drop(t, ex, 32);
  run(m, 60, { faceX: 1 });
  for (const u of m.units) u.bug.health = u.bug.maxHealth;
  return m;
}
/** What a blast by the active side takes from `u`. */
const blast = (m: Match, u: { bug: { x: number; y: number; z: number; health: number } }): number => {
  const was = u.bug.health;
  m.explode(u.bug.x + 1.5, u.bug.y, u.bug.z, BLAST);
  return was - u.bug.health;
};

describe('Bee classes', () => {
  it("each class's skill is its own bugs' only", () => {
    const m = setup(['forager', 'guard', 'drone']);
    const [forager, guard, drone] = bees(m);
    const skills = [NECTAR_SHARE, ALARM, HUM];
    expect(skills.map((w) => m.has(forager, at(w)))).toEqual([true, false, false]);
    expect(skills.map((w) => m.has(guard, at(w)))).toEqual([false, true, false]);
    expect(skills.map((w) => m.has(drone, at(w)))).toEqual([false, false, true]);
    expect(skills.map((w) => m.stock[0][at(w)])).toEqual([2, 2, 2]);
  });

  it('Nectar Share: the hurt ally nearest it is healed 15; nobody hurt near: it says why; the turn goes on', () => {
    const m = setup(['forager', 'guard']);
    const [, ally] = bees(m);
    const none = use(m, NECTAR_SHARE).find((e) => e.type === 'noRoom');
    expect(none && none.type === 'noRoom' && none.why).toBe('no hurt ally near it (up to 6)');
    ally.bug.health = 50;
    const events = use(m, NECTAR_SHARE);
    expect(events.find((e) => e.type === 'nectar')).toMatchObject({ target: ally.id });
    expect(ally.bug.health).toBeGreaterThan(50);
    expect(m.phase).toBe('aim');
  });

  it('Alarm: it and its allies near it hit a fifth harder with their next blow, once', () => {
    const control = setup(['guard', 'forager']);
    const plainLoss = blast(control, enemy(control));
    const m = setup(['guard', 'forager']);
    const events = use(m, ALARM);
    expect(events.find((e) => e.type === 'alarm')).toMatchObject({ units: bees(m).map((u) => u.id) });
    const e = enemy(m);
    expect(blast(m, e)).toBe(Math.round(plainLoss * 1.2));
    e.bug.health = e.bug.maxHealth;
    expect(blast(m, e)).toBe(plainLoss);
  });

  it('Hum: every bug near it is pushed away, unhurt; a heavy shield is not', () => {
    const m = setup(['drone'], 24);
    const e = enemy(m);
    const events = use(m, HUM);
    expect(events.find((q) => q.type === 'hum')).toMatchObject({ hit: [e.id] });
    expect(e.bug.vx).toBeGreaterThan(5);
    expect(e.bug.health).toBe(e.bug.maxHealth);
    expect(m.phase).toBe('aim');
    const shield = new Match(plain(), [{ name: 'A', species: BEE, color: 0, size: 1, members: ['drone'] }, { name: 'B', species: COCKROACH, color: 0, size: 1, members: ['shield'] }], 1, { placeBugs: false, wind: 0 });
    even(shield);
    bees(shield)[0].bug.drop(shield.field, 20, 32);
    enemy(shield).bug.drop(shield.field, 24, 32);
    run(shield, 60, { faceX: 1 });
    expect(use(shield, HUM).find((q) => q.type === 'hum')).toMatchObject({ hit: [] });
  });

  it("a guard's blows hurt a fifth more below 30; a forager's box loads the special; a drone flies a fifth faster", () => {
    const strong = setup(['guard']);
    const full = blast(strong, enemy(strong));
    const weak = setup(['guard']);
    bees(weak)[0].bug.health = 20;
    expect(blast(weak, enemy(weak))).toBe(Math.round(full * 1.2));
    const f = setup(['forager']);
    const was = f.skill[0];
    const box = { id: 99, kind: 'fuse', by: 'ants', x: 0, y: 0, z: 0, vy: 0, due: 0, trip: 0 } as unknown as Item;
    (f as unknown as { open: (u: unknown, it: Item) => void }).open(bees(f)[0], box);
    expect(f.skill[0] - was).toBe(Math.min(150, SKILL_FULL - was));
    expect(bees(setup(['drone']))[0].bug.flyMul).toBeCloseTo(1.2, 6);
    expect(bees(setup(['forager']))[0].bug.flyMul).toBe(1);
  });

  describe('the computer', () => {
    const turn = (m: Match, seed = 3): MatchEvent[] => {
      const brain = new Brain(SKILLS[1], seed);
      const n = m.turnNumber;
      const out: MatchEvent[] = [];
      for (let k = 0; k < 5000 && m.turnNumber === n && m.phase !== 'over'; k++) {
        m.step(brain.next(m));
        out.push(...m.events);
      }
      return out;
    };

    it('a forager heals the hurt ally beside it, then shoots', () => {
      const m = setup(['forager', 'guard']);
      bees(m)[1].bug.health = 40;
      const events = turn(m);
      expect(events.some((e) => e.type === 'nectar')).toBe(true);
      expect(events.some((e) => e.type === 'fire')).toBe(true);
    });

    it('a guard gives the alarm with an enemy in reach, then shoots', () => {
      const events = turn(setup(['guard'], 40));
      expect(events.some((e) => e.type === 'alarm')).toBe(true);
      expect(events.some((e) => e.type === 'fire')).toBe(true);
    });

    it('a drone hums away an enemy right beside it', () => {
      expect(turn(setup(['drone'], 23.5)).some((e) => e.type === 'hum')).toBe(true);
    });
  });
});
