import { describe, expect, it } from 'vitest';
import { Brain, SKILLS } from '../src/game/brain';
import { Match, NO_INPUT, type MatchEvent, type MatchInput, type Unit } from '../src/game/match';
import { ANT, SPIDER } from '../src/game/species';
import { BALLOON, DECOY_BOX } from '../src/game/weapons';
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
const of = <T extends MatchEvent['type']>(e: MatchEvent[], type: T) => e.filter((q): q is Extract<MatchEvent, { type: T }> => q.type === type);

/** A spider (its turn) at `s`, an ant at `a`, on flat ground at 10 in a map 128 wide (open above, off at its sides). */
function setup(s: [number, number], a: [number, number]): Match {
  const t = world(4, 2, 2, (_i, j) => j - 10);
  const m = new Match(t, [{ name: 'S', species: SPIDER, color: 0, size: 1 }, { name: 'A', species: ANT, color: 0, size: 1 }], 1, { placeBugs: false, wind: 0, turnSeconds: 30 });
  even(m);
  m.units[0].bug.drop(t, ...s);
  m.units[1].bug.drop(t, ...a);
  run(m, 30);
  return m;
}
/** The brain's own scores, as it works them out (private: read here, not changed). */
type Scores = {
  balloonScore(m: Match, u: Unit, v: Unit): number;
  sneezeHarm(m: Match, u: Unit, q: Unit): number;
  decoyWay(m: Match, u: Unit, w: typeof DECOY_BOX): readonly [number, number] | null;
};
const scores = (b: Brain): Scores => b as unknown as Scores;

describe('the computer and the gags', () => {
  it('a balloon is worth most where the wind would carry the enemy off the map, little where it only comes down again', () => {
    const edge = setup([100, 32], [120, 32]);
    edge.windX = 10;
    edge.windZ = 0;
    const calm = setup([60, 32], [70, 32]);
    calm.windX = calm.windZ = 0;
    const b = new Brain(SKILLS[1], 1);
    const off = scores(b).balloonScore(edge, edge.units[0], edge.units[1]);
    const down = scores(b).balloonScore(calm, calm.units[0], calm.units[1]);
    // (all of its health, and the kill, against its fall from where it hung)
    expect(off).toBeGreaterThan(edge.units[1].bug.health + 25);
    expect(down).toBeGreaterThan(0);
    expect(down).toBeLessThan(50);
  });

  it('a sneeze is worth a kill for an enemy at the edge facing in (it is thrown out backwards), nothing in the middle', () => {
    const edge = setup([100, 32], [126, 32]);
    const ant = edge.units[1].bug;
    ant.fx = -1;
    ant.fz = 0;
    const mid = setup([40, 32], [64, 32]);
    const b = new Brain(SKILLS[1], 1);
    expect(scores(b).sneezeHarm(edge, edge.units[0], edge.units[1])).toBeGreaterThanOrEqual(100);
    expect(scores(b).sneezeHarm(mid, mid.units[0], mid.units[1])).toBe(0);
  });

  it('a decoy goes the way an enemy would walk to it; with nobody near enough, nowhere', () => {
    const near = setup([40, 32], [56, 32]);
    const way = scores(new Brain(SKILLS[1], 1)).decoyWay(near, near.units[0], DECOY_BOX);
    expect(way).not.toBeNull();
    expect(way?.[0]).toBeGreaterThan(0.9);
    const far = setup([10, 32], [120, 32]);
    expect(scores(new Brain(SKILLS[1], 1)).decoyWay(far, far.units[0], DECOY_BOX)).toBeNull();
  });

  it('after it puts a decoy down, its turn goes on: it still shoots', () => {
    const m = setup([40, 32], [56, 32]);
    // (both sides the computer, with a taste for a joke that always takes the decoy when it is thought of)
    const brains = [new Brain({ ...SKILLS[1], gag: 10 }, 4), new Brain({ ...SKILLS[1], gag: 10 }, 5)];
    const turns = new Map<number, MatchEvent[]>();
    for (let n = 0; n < 60 * 60 * 6 && m.turnNumber < 12 && m.phase !== 'over'; n++) {
      m.step(brains[m.activeUnit.team].next(m));
      const list = turns.get(m.turnNumber) ?? [];
      list.push(...m.events);
      turns.set(m.turnNumber, list);
    }
    const decoyed = [...turns.values()].filter((e) => of(e, 'decoyPut').length > 0);
    expect(decoyed.length).toBeGreaterThan(0);
    for (const e of decoyed) expect(of(e, 'fire').length).toBe(1);
  });

  it('plays a balloon on an enemy the wind would carry off the map, rather than a blob', () => {
    const m = setup([100, 32], [116, 32]);
    m.windX = 10;
    m.windZ = 0;
    const b = new Brain(SKILLS[2], 3);
    const e: MatchEvent[] = [];
    for (let n = 0; n < 60 * 35 && m.turnNumber <= 1; n++) {
      m.step(m.activeUnit.team === 0 ? b.next(m) : NO_INPUT);
      e.push(...m.events);
    }
    expect(of(e, 'fire').map((q) => q.weapon)).toEqual([BALLOON.id]);
    expect(of(e, 'balloon').some((q) => q.on && q.unit === m.units[1].id)).toBe(true);
  });

  it('under a balloon in its own turn, with nothing good to shoot, it pops it, comes down and its turn goes on', () => {
    const m = setup([40, 32], [120, 50]);
    m.windX = m.windZ = 0;
    // (its own balloon, from before; up it goes)
    const s = m.units[0];
    m.balloons.set(s.id, 1);
    s.bug.buoyant = true;
    s.bug.buoyTop = s.bug.y + 9;
    run(m, 120);
    expect(s.bug.grounded).toBe(false);
    const b = new Brain(SKILLS[1], 2);
    const e: MatchEvent[] = [];
    for (let n = 0; n < 60 * 12 && m.balloons.has(s.id); n++) {
      m.step(b.next(m));
      e.push(...m.events);
    }
    expect(of(e, 'balloon').some((q) => !q.on && q.unit === s.id)).toBe(true);
    for (let n = 0; n < 200 && !s.bug.grounded; n++) m.step(b.next(m));
    expect(s.bug.alive).toBe(true);
    expect(m.active).toBe(s.id);
    expect(m.phase).toBe('aim');
  });
});
