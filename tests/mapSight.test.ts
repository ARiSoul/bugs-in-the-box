import { describe, expect, it } from 'vitest';
import { classOf, hasPerk, PERK_TEXT, type MapPerk } from '../src/game/classes';
import { MapSight } from '../src/game/mapSight';
import { Match, NO_INPUT, SKILL_FULL, type MatchInput } from '../src/game/match';
import { ANT, BEE, COCKROACH, SPIDER, type BugSpecies } from '../src/game/species';
import { GLIDE, SOLDER_BLOB, WEAPONS, type Weapon } from '../src/game/weapons';
import { world } from './helpers/worlds';
import { even } from './helpers/even';

const at = (w: Weapon): number => WEAPONS.indexOf(w);

/** Team 0 (whose map it is) of `species` and these classes at x 20, 24...; team 1 of cockroaches of these classes at `ex`, 28... */
function setup(species: BugSpecies, members: string[], foes: string[], ex = 40): { m: Match; s: MapSight; step: (n: number, input?: Partial<MatchInput>) => void } {
  const t = world(4, 2, 2, (_i, j) => j - 10);
  const m = new Match(t, [{ name: 'A', species, color: 0, size: members.length, members }, { name: 'B', species: COCKROACH, color: 0, size: foes.length, members: foes }], 1, { placeBugs: false, wind: 0, turnSeconds: 20 });
  even(m);
  m.units.filter((u) => u.team === 0).forEach((u, k) => u.bug.drop(t, 20 + k * 4, 32));
  m.units.filter((u) => u.team === 1).forEach((u, k) => u.bug.drop(t, ex + k * 4, 32));
  const s = new MapSight(m);
  const step = (n: number, input: Partial<MatchInput> = {}): void => {
    for (let k = 0; k < n; k++) {
      m.step({ ...NO_INPUT, ...input });
      s.tick();
    }
  };
  step(30);
  return { m, s, step };
}
const foe = (m: Match, k = 0) => m.units.filter((u) => u.team === 1)[k];
const mine = (m: Match, k = 0) => m.units.filter((u) => u.team === 0)[k];
/** Steps to the next turn (nothing pressed). */
const pass = (m: Match, step: (n: number) => void): void => {
  const n = m.turnNumber;
  for (let k = 0; k < 4000 && m.turnNumber === n && m.phase !== 'over'; k++) step(1);
};
/** In the active bug's turn: a blob, charged and let go. */
const shoot = (step: (n: number, input?: Partial<MatchInput>) => void): void => {
  step(1, { weapon: at(SOLDER_BLOB) });
  step(15, { fire: true });
  step(1);
};

describe('the mini-map perks', () => {
  it('every class has one, with its line', () => {
    const map: Record<string, MapPerk> = { worker: 'trail-map', soldier: 'guard-post', scout: 'far-sight', weaver: 'web-sense', hunter: 'tremor-sense', jumper: 'lookout', scuttler: 'under-radar', shield: 'double-blip', flyer: 'low-flight', forager: 'waggle-dance', guard: 'alarm-map', drone: 'buzz' };
    const of: Record<string, string> = { worker: 'ant', soldier: 'ant', scout: 'ant', weaver: 'spider', hunter: 'spider', jumper: 'spider', scuttler: 'cockroach', shield: 'cockroach', flyer: 'cockroach', forager: 'bee', guard: 'bee', drone: 'bee' };
    for (const [cls, perk] of Object.entries(map)) {
      expect(hasPerk(classOf(of[cls], cls), perk)).toBe(true);
      expect(PERK_TEXT[perk].startsWith('map:')).toBe(true);
    }
  });

  it('a scuttler is off the enemy map till it shoots in its turn; its own side always sees it', () => {
    const { m, s, step } = setup(ANT, ['worker'], ['scuttler']);
    const q = foe(m);
    expect(s.shows(0, q)).toBe(false);
    expect(s.shows(1, q)).toBe(true);
    pass(m, step);
    expect(m.activeUnit).toBe(q);
    shoot(step);
    pass(m, step);
    expect(s.shows(0, q)).toBe(true);
    // (its next turn, it does not shoot: off the map again)
    pass(m, step);
    pass(m, step);
    expect(s.shows(0, q)).toBe(false);
  });

  it('a soldier shows hidden enemies within 15, a scout within 25, a drone within 12', () => {
    const near = setup(ANT, ['soldier'], ['scuttler'], 32);
    expect(near.s.shows(0, foe(near.m))).toBe(true);
    const far = setup(ANT, ['soldier'], ['scuttler'], 40);
    expect(far.s.shows(0, foe(far.m))).toBe(false);
    const scout = setup(ANT, ['scout'], ['scuttler'], 40);
    expect(scout.s.shows(0, foe(scout.m))).toBe(true);
    const drone = setup(BEE, ['drone'], ['scuttler'], 30);
    expect(drone.s.shows(0, foe(drone.m))).toBe(true);
    const away = setup(BEE, ['drone'], ['scuttler'], 36);
    expect(away.s.shows(0, foe(away.m))).toBe(false);
  });

  it("a scout sees whose side has its special loaded", () => {
    const { m, s } = setup(ANT, ['scout'], ['shield']);
    expect(s.loaded(0, foe(m))).toBe(false);
    m.skill[1] = SKILL_FULL;
    expect(s.loaded(0, foe(m))).toBe(true);
    expect(s.loaded(1, mine(m))).toBe(false);
  });

  it('a jumper up high shows hidden enemies under it, within 30', () => {
    const { m, s } = setup(SPIDER, ['jumper'], ['scuttler'], 44);
    expect(s.shows(0, foe(m))).toBe(false);
    mine(m).bug.y += 12;
    expect(s.shows(0, foe(m))).toBe(true);
  });

  it("a weaver's side sees an enemy held in a web", () => {
    const { m, s } = setup(SPIDER, ['weaver'], ['scuttler'], 60);
    expect(s.shows(0, foe(m))).toBe(false);
    foe(m).web = 0;
    expect(s.shows(0, foe(m))).toBe(true);
  });

  it("a hunter's side feels a hidden enemy that moved in its last turn, and its way", () => {
    const { m, s, step } = setup(SPIDER, ['hunter'], ['scuttler'], 60);
    pass(m, step);
    step(90, { move: 1, faceX: 1 });
    pass(m, step);
    expect(s.shows(0, foe(m))).toBe(true);
    expect((s.felt(0, foe(m)) ?? []).length).toBeGreaterThan(4);
    // (one that stood still: nothing to feel)
    const still = setup(SPIDER, ['hunter'], ['scuttler'], 60);
    pass(still.m, still.step);
    pass(still.m, still.step);
    expect(still.s.shows(0, foe(still.m))).toBe(false);
    expect(still.s.felt(0, foe(still.m))).toBeNull();
  });

  it("a guard's side marks the enemy that hurt one of them, for two of their turns", () => {
    const { m, s, step } = setup(BEE, ['guard', 'forager'], ['scuttler'], 70);
    pass(m, step);
    const q = foe(m);
    expect(m.activeUnit).toBe(q);
    const b = mine(m, 1).bug;
    m.explode(b.x, b.y, b.z, { ...SOLDER_BLOB, damage: 10 });
    s.tick();
    pass(m, step);
    expect(s.shows(0, q)).toBe(true);
    for (let k = 0; k < 4; k++) pass(m, step);
    expect(s.shows(0, q)).toBe(false);
  });

  it('a flyer is off the enemy map after a glide, till its next turn', () => {
    const { m, s, step } = setup(ANT, ['worker'], ['flyer'], 60);
    const q = foe(m);
    expect(s.shows(0, q)).toBe(true);
    pass(m, step);
    step(1, { weapon: at(GLIDE) });
    step(2, { fire: true });
    pass(m, step);
    expect(s.shows(0, q)).toBe(false);
    pass(m, step);
    expect(m.activeUnit).toBe(q);
    expect(s.shows(0, q)).toBe(true);
  });

  it("a shield shows on the enemy map as two blips, the false one 16 away, inside the map; its own side sees one", () => {
    const { m, s } = setup(ANT, ['worker'], ['shield']);
    const q = foe(m);
    const b = s.blip(0, q);
    expect(b).not.toBeNull();
    const [x, z] = b ?? [0, 0];
    expect(Math.round(Math.sqrt((x - q.bug.x) ** 2 + (z - q.bug.z) ** 2))).toBe(16);
    expect(s.blip(1, q)).toBeNull();
  });

  it('the false blip is only ever over ground: never in the air past an edge, whichever way it is drawn', () => {
    // (ground only where x < 52: past it, a drop to nothing, as beside a desk)
    const t = world(4, 2, 2, (i, j) => (i < 52 ? j - 10 : 99));
    const m = new Match(t, [{ name: 'A', species: ANT, color: 0, size: 1 }, { name: 'B', species: COCKROACH, color: 0, size: 1, members: ['shield'] }], 1, { placeBugs: false, wind: 0 });
    even(m);
    m.units[0].bug.drop(t, 20, 32);
    m.units[1].bug.drop(t, 48, 32);
    const s = new MapSight(m);
    const q = m.units[1];
    // (every way it may be drawn: its turn numbers change the way)
    const own = (s as unknown as { own: Map<number, number> }).own;
    for (let turn = 0; turn < 16; turn++) {
      own.set(q.id, turn);
      const b = s.blip(0, q);
      expect(b).not.toBeNull();
      const [x, z] = b ?? [0, 0];
      expect(x).toBeLessThan(52);
      expect(t.raycast(x, q.bug.y + 3, z, 0, -1, 0, 14)).toBeGreaterThanOrEqual(0);
    }
  });

  it('the info perks are known by side: box contents, boxes on their way, webs', () => {
    const ant = setup(ANT, ['worker'], ['shield']);
    expect(ant.s.has(0, 'trail-map')).toBe(true);
    expect(ant.s.has(1, 'trail-map')).toBe(false);
    expect(setup(BEE, ['forager'], ['shield']).s.has(0, 'waggle-dance')).toBe(true);
    expect(setup(SPIDER, ['weaver'], ['shield']).s.has(0, 'web-sense')).toBe(true);
  });
});
