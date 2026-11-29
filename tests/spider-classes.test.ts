import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { Match, NO_INPUT, type MatchEvent, type MatchInput } from '../src/game/match';
import { ANT, SPIDER, type BugSpecies } from '../src/game/species';
import { DRAGLINE, POUNCE, SOLDER_BLOB, TRIPWIRE, WEB_SHOT, WEAPONS, type Weapon } from '../src/game/weapons';
import type { Terrain } from '../src/terrain/Terrain';
import { world } from './helpers/worlds';
import { even } from './helpers/even';

const at = (w: Weapon): number => WEAPONS.indexOf(w);
const plain = (): Terrain => world(4, 2, 2, (_i, j) => j - 10);
/** A floor at 10 and a ceiling at 30. */
const roofed = (): Terrain => world(4, 2, 2, (_i, j) => Math.min(j - 10, 30 - j));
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
function pass(m: Match): MatchEvent[] {
  const n = m.turnNumber;
  const out: MatchEvent[] = [];
  for (let k = 0; k < 5000 && m.turnNumber === n && m.phase !== 'over'; k++) {
    m.step(NO_INPUT);
    out.push(...m.events);
  }
  return out;
}
const spiders = (m: Match) => m.units.filter((u) => u.team === 0);
const enemy = (m: Match) => m.units.find((u) => u.team === 1)!;

/** Spiders of these classes (at x 20, 22.5...) against one bug of `foe` at `ex`; all at full health, facing +x. */
function setup(members: string[], ex = 44, foe: BugSpecies = ANT, t: Terrain = plain()): Match {
  const m = new Match(t, [{ name: 'A', species: SPIDER, color: 0, size: members.length, members }, { name: 'B', species: foe, color: 0, size: 1 }], 1, { placeBugs: false, wind: 0 });
  even(m);
  spiders(m).forEach((u, k) => u.bug.drop(t, 20 + k * 2.5, 32));
  enemy(m).bug.drop(t, ex, 32);
  // (under a roof: dropped on it; put on the floor instead)
  for (const u of m.units)
    if (u.bug.y > 20) {
      u.bug.y = 12;
      u.bug.grounded = false;
    }
  run(m, 60, { faceX: 1 });
  for (const u of m.units) u.bug.health = u.bug.maxHealth;
  return m;
}

describe('Spider classes', () => {
  it("each class's skill is its own bugs' only", () => {
    const m = setup(['weaver', 'hunter', 'jumper']);
    const [weaver, hunter, jumper] = spiders(m);
    const skills = [TRIPWIRE, POUNCE, DRAGLINE];
    expect(skills.map((w) => m.has(weaver, at(w)))).toEqual([true, false, false]);
    expect(skills.map((w) => m.has(hunter, at(w)))).toEqual([false, true, false]);
    expect(skills.map((w) => m.has(jumper, at(w)))).toEqual([false, false, true]);
    expect(m.stock[0][at(DRAGLINE)]).toBe(3);
    for (const w of skills) expect(m.has(enemy(m), at(w))).toBe(false);
  });

  it('Tripwire: strung across the way, just before the weaver; the first enemy that walks over it in its turn is held; the turn goes on', () => {
    const m = setup(['weaver']);
    const events = use(m, TRIPWIRE);
    expect(events.some((e) => e.type === 'wire')).toBe(true);
    expect(m.phase).toBe('aim');
    expect(m.wires.length).toBe(1);
    const w = m.wires[0];
    // (across: along z, a little before it, as wide as its reach)
    expect(Math.hypot(w.bx - w.ax, w.bz - w.az)).toBeGreaterThan(10);
    expect(Math.abs(w.bx - w.ax)).toBeLessThan(0.5);
    expect(w.ax - spiders(m)[0].bug.x).toBeGreaterThan(2);
    // (once a turn: it says so)
    const again = use(m, TRIPWIRE).find((e) => e.type === 'noRoom');
    expect(again && again.type === 'noRoom' && again.why).toBe('once a turn');
    // (its own walk over it: nothing)
    pass(m);
    expect(m.activeUnit.team).toBe(1);
    const e = enemy(m);
    e.bug.drop(m.field, (w.ax + w.bx) / 2 + 5, (w.az + w.bz) / 2 + 2);
    const walk = run(m, 120, { move: 1, faceX: -1 });
    expect(walk.some((q) => q.type === 'wireSnap')).toBe(true);
    expect(e.web).toBeGreaterThanOrEqual(0);
    expect(m.wires.length).toBe(0);
  });

  it('Pounce: the hunter leaps onto the enemy before it and bites (22); the turn ends', () => {
    const m = setup(['hunter'], 29);
    const e = enemy(m);
    const events = use(m, POUNCE);
    expect(events.some((q) => q.type === 'pounce')).toBe(true);
    expect(m.phase).toBe('flight');
    const after = run(m, 60);
    expect(after.some((q) => q.type === 'pounceHit')).toBe(true);
    expect(e.bug.maxHealth - e.bug.health).toBe(m.dealt(e, 22));
    const h = spiders(m)[0].bug;
    expect(Math.abs(h.x - e.bug.x)).toBeLessThan(4);
    // (no fall damage: it meant to)
    expect(h.health).toBe(h.maxHealth);
  });

  it('Pounce: too far, or a wall between: it says why, and the turn goes on', () => {
    const far = setup(['hunter'], 44);
    const no = use(far, POUNCE).find((q) => q.type === 'noRoom');
    expect(no && no.type === 'noRoom' && no.why).toBe('no enemy to leap at the way it faces');
    expect(far.phase).toBe('aim');
    const t = world(4, 2, 2, (i, j) => Math.min(j - 10, Math.abs(i - 25) - 1));
    const walled = setup(['hunter'], 30, ANT, t);
    expect(walled.pounceTarget(spiders(walled)[0], POUNCE)).toBeNull();
  });

  it('Dragline: a thread to the ceiling it aims at; it pulls itself up there and holds on; no fall damage', () => {
    const m = setup(['jumper'], 44, ANT, roofed());
    const j = spiders(m)[0];
    j.aimH = 0;
    j.aimV = 1;
    const events = use(m, DRAGLINE);
    expect(events.some((q) => q.type === 'dragline')).toBe(true);
    run(m, 90);
    expect(j.bug.y).toBeGreaterThan(25);
    expect(j.bug.health).toBe(j.bug.maxHealth);
    expect(m.phase).toBe('aim');
    // (nothing the way it aims: it says why)
    const open = setup(['jumper']);
    spiders(open)[0].aimH = 0;
    spiders(open)[0].aimV = 1;
    const no = use(open, DRAGLINE).find((q) => q.type === 'noRoom');
    expect(no && no.type === 'noRoom' && no.why).toContain('nothing to hold on to');
  });

  it("a weaver's webs are a quarter wider; a hunter's are not", () => {
    const radius = (cls: string): number => {
      const m = setup([cls]);
      const b = spiders(m)[0].bug;
      (m as unknown as { openWeb: (x: number, y: number, z: number, w: Weapon, g: boolean) => void }).openWeb(b.x + 5, b.y, b.z, WEB_SHOT, false);
      return m.webs[m.webs.length - 1].radius;
    };
    expect(radius('weaver')).toBeCloseTo(WEB_SHOT.webRadius * 1.25, 6);
    expect(radius('hunter')).toBeCloseTo(WEB_SHOT.webRadius, 6);
  });

  it("Venom: an enemy a hunter hurt loses 4 as each of its next 2 turns starts, never its last point", () => {
    const m = setup(['hunter']);
    const e = enemy(m);
    m.explode(e.bug.x + 1.5, e.bug.y, e.bug.z, BLAST);
    const hurt = e.bug.health;
    expect(m.venoms.some((v) => v.unit === e.id)).toBe(true);
    const t1 = pass(m);
    expect(m.activeUnit).toBe(e);
    expect(t1.find((q) => q.type === 'venom')).toMatchObject({ unit: e.id, amount: 4 });
    expect(e.bug.health).toBe(hurt - 4);
    pass(m);
    e.bug.health = 3;
    pass(m);
    expect(e.bug.health).toBe(1);
    expect(e.bug.alive).toBe(true);
    pass(m);
    pass(m);
    expect(e.bug.health).toBe(1);
  });

  it('a jumper is thrown half as far by a blast', () => {
    const throwOf = (cls: string): number => {
      const m = setup([cls]);
      const b = spiders(m)[0].bug;
      m.explode(b.x - 2, b.y, b.z, { ...BLAST, damage: 10 });
      return Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
    };
    expect(throwOf('jumper')).toBeCloseTo(throwOf('weaver') * 0.5, 4);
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

    it('a hunter pounces on an enemy near before it, where the bite finishes it (a sure kill beats a shot)', () => {
      const m = setup(['hunter'], 30);
      enemy(m).bug.health = 18;
      run(m, 1, { faceX: -1 });
      expect(turn(m).some((e) => e.type === 'pounceHit')).toBe(true);
    });

    it('a weaver strings a tripwire towards a near enemy, then shoots', () => {
      const events = turn(setup(['weaver'], 40));
      expect(events.some((e) => e.type === 'wire')).toBe(true);
      expect(events.some((e) => e.type === 'fire')).toBe(true);
    });

    it('a jumper far from every enemy draglines up towards it', () => {
      const m = setup(['jumper'], 100, ANT, world(4, 2, 2, (_i, j) => Math.min(j - 10, 24 - j)));
      expect(turn(m).some((e) => e.type === 'dragline')).toBe(true);
    });
  });
});
