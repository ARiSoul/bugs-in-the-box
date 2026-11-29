import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { Match, NO_INPUT, type MatchEvent, type MatchInput } from '../src/game/match';
import { ANT, SPIDER, type BugSpecies } from '../src/game/species';
import { BURST, GRIP, LIVING_BRIDGE, RAMPART, SCAFFOLD, SCENT_TRAIL, SOLDER_BLOB, WEAPONS, WORKS, type Weapon } from '../src/game/weapons';
import type { Terrain } from '../src/terrain/Terrain';
import { world } from './helpers/worlds';
import { ARMS } from '../src/ui/emblems';
import { even } from './helpers/even';

const at = (w: Weapon): number => WEAPONS.indexOf(w);
const plain = (): Terrain => world(4, 2, 2, (_i, j) => j - 10);
/** A blast that hurts and burns nothing: only its numbers count. */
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
function pass(m: Match): void {
  const n = m.turnNumber;
  for (let k = 0; k < 5000 && m.turnNumber === n && m.phase !== 'over'; k++) m.step(NO_INPUT);
}

const ants = (m: Match) => m.units.filter((u) => u.team === 0);
const enemy = (m: Match) => m.units.find((u) => u.team === 1)!;
/** Ants of these classes (at x 20, 22.5...) against one bug of `foe` at `ex`; all at full health, facing +x. */
function setup(members: string[], ex = 44, foe: BugSpecies = ANT): Match {
  const t = plain();
  const m = new Match(t, [{ name: 'A', species: ANT, color: 0, size: members.length, members }, { name: 'B', species: foe, color: 0, size: 1 }], 1, { placeBugs: false, wind: 0 });
  even(m);
  ants(m).forEach((u, k) => u.bug.drop(t, 20 + k * 2.5, 32));
  enemy(m).bug.drop(t, ex, 32);
  run(m, 60, { faceX: 1 });
  for (const u of m.units) u.bug.health = u.bug.maxHealth;
  return m;
}
const lost = (m: Match, x: number): number => {
  const e = enemy(m);
  const was = e.bug.health;
  m.explode(x, e.bug.y, e.bug.z, BLAST);
  return was - e.bug.health;
};

describe('Ant classes', () => {
  it("each class's skill is its own bugs' only; other species never have them", () => {
    const m = setup(['worker', 'soldier', 'scout']);
    const [worker, soldier, scout] = ants(m);
    expect([GRIP, SCAFFOLD, SCENT_TRAIL].map((w) => m.has(worker, at(w)))).toEqual([false, true, false]);
    expect([GRIP, SCAFFOLD, SCENT_TRAIL].map((w) => m.has(soldier, at(w)))).toEqual([true, false, false]);
    expect([GRIP, SCAFFOLD, SCENT_TRAIL].map((w) => m.has(scout, at(w)))).toEqual([false, false, true]);
    const s = setup(['worker'], 44, SPIDER);
    for (const w of [GRIP, SCAFFOLD, SCENT_TRAIL]) expect(s.has(enemy(s), at(w))).toBe(false);
  });

  it('every weapon that is not a special attack has an icon for its slot', () => {
    for (const w of WEAPONS) if (w.sceneTicks === 0) expect(ARMS[w.id], w.id).toBeTruthy();
  });

  it('uses: two of a skill for each bug of its class; one more Burst for each scout; one more item where there is a worker', () => {
    const m = setup(['worker', 'worker', 'scout']);
    expect(m.stock[0][at(SCAFFOLD)]).toBe(4);
    expect(m.stock[0][at(SCENT_TRAIL)]).toBe(2);
    expect(m.stock[0][at(BURST)]).toBe(BURST.start! + 1);
    const soldiers = setup(['soldier', 'soldier']);
    expect(soldiers.stock[0][at(SCAFFOLD)]).toBe(0);
    expect(soldiers.stock[0][at(BURST)]).toBe(BURST.start);
    expect(m.spaces(0)).toBe(soldiers.spaces(0) + 1);
  });

  it('a worker builds without using up the works (each build its own uses still)', () => {
    const m = setup(['worker']);
    let n = 0;
    for (const w of [RAMPART, RAMPART, LIVING_BRIDGE, LIVING_BRIDGE, RAMPART]) {
      if (!m.canUse(m.activeUnit, at(w))) continue;
      ants(m)[0].bug.drop(m.field, 20, 8 + n * 9);
      run(m, 40, { faceX: 1 });
      if (use(m, w).some((q) => q.type === 'built')) n++;
      pass(m);
      if (m.activeUnit.team === 1) pass(m);
    }
    expect(n).toBe(4);
    expect(m.works[0]).toBe(WORKS);
    expect(m.stock[0][at(RAMPART)]).toBe(0);
  });

  it('Grip: the enemy right before the soldier is bitten (20) and thrown over its back; the turn ends', () => {
    // (a spider, a little into it: it is lifted over the soldier's head, not pushed into it)
    const m = setup(['soldier'], 22.6, SPIDER);
    const e = enemy(m);
    const x0 = e.bug.x;
    const events = use(m, GRIP);
    const grip = events.find((q) => q.type === 'grip');
    expect(grip).toMatchObject({ unit: 0, target: e.id });
    expect(e.bug.maxHealth - e.bug.health).toBe(m.dealt(e, 20));
    expect(m.phase).not.toBe('aim');
    run(m, 40);
    // (over its back: it faces +x, so the enemy lands behind it)
    expect(e.bug.x).toBeLessThan(ants(m)[0].bug.x);
    expect(e.bug.x).toBeLessThan(x0 - 3);
  });

  it('Grip: nobody before it, nothing happens and the turn goes on', () => {
    const m = setup(['soldier'], 40);
    const events = use(m, GRIP);
    expect(events.some((q) => q.type === 'noRoom')).toBe(true);
    expect(events.some((q) => q.type === 'grip')).toBe(false);
    expect(m.phase).toBe('aim');
    // (one behind it is not taken either)
    const back = setup(['soldier'], 20 - ANT.radius * 2 - 1);
    expect(use(back, GRIP).some((q) => q.type === 'grip')).toBe(false);
  });

  it('Scaffold: a wall of its team near the worker grows back whole; once a turn; the turn goes on', () => {
    const m = setup(['worker']);
    expect(use(m, RAMPART).some((q) => q.type === 'built')).toBe(true);
    const t = m.field as Terrain;
    expect(t.sample(24, 12, 32)).toBeLessThan(0);
    // (nothing to mend yet)
    expect(use(m, SCAFFOLD).some((q) => q.type === 'noRoom')).toBe(true);
    expect(m.stock[0][at(SCAFFOLD)]).toBe(2);
    m.explode(24, 13, 32, { ...BLAST, damage: 0, blastRadius: 2.5 });
    expect(t.sample(24, 13, 32)).toBeGreaterThan(0);
    const events = use(m, SCAFFOLD);
    const mend = events.find((q) => q.type === 'mend');
    expect(mend && mend.type === 'mend' && mend.pieces).toBeGreaterThan(0);
    expect(events.some((q) => q.type === 'regrown')).toBe(true);
    expect(t.sample(24, 13, 32)).toBeLessThan(0);
    expect(m.phase).toBe('aim');
    expect(m.stock[0][at(SCAFFOLD)]).toBe(1);
    m.explode(24, 13, 32, { ...BLAST, damage: 0, blastRadius: 2.5 });
    expect(use(m, SCAFFOLD).some((q) => q.type === 'noRoom')).toBe(true);
  });

  it("Scent Trail: the enemy on its aim is marked; its team's next blow on it hurts a quarter more, once", () => {
    const control = setup(['scout']);
    const plainLoss = lost(control, enemy(control).bug.x + 1.5);
    const m = setup(['scout']);
    ants(m)[0].aimH = 1;
    ants(m)[0].aimV = 0;
    const events = use(m, SCENT_TRAIL);
    expect(events.find((q) => q.type === 'scent')).toMatchObject({ target: enemy(m).id, team: 0 });
    expect(m.scented(0, enemy(m).id)).toBe(true);
    expect(m.phase).toBe('aim');
    expect(lost(m, enemy(m).bug.x + 1.5)).toBe(Math.round(plainLoss * 1.25));
    expect(m.scented(0, enemy(m).id)).toBe(false);
  });

  it('Scent Trail: it lasts two of its own turns, through walls; off its aim, nobody is marked', () => {
    const m = setup(['scout']);
    ants(m)[0].aimH = 1;
    ants(m)[0].aimV = 0;
    // (a wall between does not stop a scent)
    use(m, RAMPART);
    expect(use(m, SCENT_TRAIL).some((q) => q.type === 'scent')).toBe(true);
    for (let k = 0; k < 4; k++) pass(m);
    expect(m.activeUnit.team).toBe(0);
    expect(m.scented(0, enemy(m).id)).toBe(true);
    pass(m);
    expect(m.scented(0, enemy(m).id)).toBe(false);
    // (turned away from it: nobody; and it says why)
    const off = setup(['scout']);
    run(off, 30, { faceX: -1 });
    const no = use(off, SCENT_TRAIL).find((q) => q.type === 'noRoom');
    expect(no && no.type === 'noRoom' && no.why).toBe('no enemy the way it faces');
  });

  it('Scent Trail: as a turn starts (its aim 45° up), the enemy it faces on the level is marked', () => {
    const m = setup(['scout']);
    // (the aim as every turn starts: not touched)
    expect(ants(m)[0].aimV).toBeGreaterThan(0.6);
    expect(use(m, SCENT_TRAIL).some((q) => q.type === 'scent')).toBe(true);
  });

  it('testing: a bug of any class of its species has every class skill', () => {
    const m = setup(['worker'], 20 + ANT.radius * 2 + 1.5);
    m.testAll();
    const [worker] = ants(m);
    for (const w of [GRIP, SCAFFOLD, SCENT_TRAIL]) expect(m.has(worker, at(w)), w.id).toBe(true);
    expect(use(m, SCENT_TRAIL).some((q) => q.type === 'scent')).toBe(true);
    expect(use(m, GRIP).some((q) => q.type === 'grip')).toBe(true);
  });

  it('Guard: a bug with a soldier of its own beside it takes 15% less from a blast; not the soldier itself', () => {
    const lossOf = (members: string[], who: number): number => {
      const m = new Match(plain(), [{ name: 'A', species: ANT, color: 0, size: 2, members }, { name: 'B', species: ANT, color: 0, size: 1 }], 1, { placeBugs: false, wind: 0 });
      even(m);
      const [a, b] = ants(m);
      a.bug.drop(m.field, 20, 32);
      b.bug.drop(m.field, 22.5, 32);
      enemy(m).bug.drop(m.field, 50, 32);
      run(m, 60, { faceX: 1 });
      const u = ants(m)[who];
      u.bug.health = u.bug.maxHealth;
      m.explode(u.bug.x, u.bug.y + 3, u.bug.z - 1.5, BLAST);
      return u.bug.maxHealth - u.bug.health;
    };
    const bare = lossOf(['worker', 'worker'], 1);
    expect(bare).toBeGreaterThan(0);
    expect(lossOf(['soldier', 'worker'], 1)).toBe(Math.round(bare * 0.85));
    // (the soldier, with a worker beside it: no guard)
    expect(lossOf(['worker', 'soldier'], 1)).toBe(bare);
  });

  describe('the computer', () => {
    /** One turn of the computer for team 0: its events. */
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

    it('a soldier grips the enemy beside it', () => {
      const m = setup(['soldier'], 20 + ANT.radius * 2 + 1);
      // (turned away from it: it turns to it first)
      run(m, 1, { faceX: -1 });
      expect(turn(m).some((e) => e.type === 'grip')).toBe(true);
    });

    it('a scout marks an enemy, then shoots', () => {
      const events = turn(setup(['scout']));
      const k = events.findIndex((e) => e.type === 'scent');
      expect(k).toBeGreaterThanOrEqual(0);
      expect(events.slice(k).some((e) => e.type === 'fire')).toBe(true);
    });

    it('a worker mends its wall, then shoots', () => {
      const m = setup(['worker']);
      use(m, RAMPART);
      pass(m);
      pass(m);
      m.explode(24, 13, 32, { ...BLAST, damage: 0, blastRadius: 2.5 });
      const events = turn(m);
      expect(events.some((e) => e.type === 'mend')).toBe(true);
      expect(events.some((e) => e.type === 'fire')).toBe(true);
    });
  });
});
