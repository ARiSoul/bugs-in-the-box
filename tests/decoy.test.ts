import { describe, expect, it } from 'vitest';
import { DECOY_PEEK, Match, NO_INPUT, type MatchEvent, type MatchInput } from '../src/game/match';
import { ANT, SPIDER } from '../src/game/species';
import { TUNING } from '../src/game/tuning';
import { BALLOON, DECOY_BOX, POLLEN_PUFF, WEAPONS } from '../src/game/weapons';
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
/** A spider at (30, 32) facing +x whose turn it is, an ant at `ax`, on flat ground at 10; `seed`, the match's. */
function setup(ax = 60, seed = 1): Match {
  const t = world(4, 2, 2, (_i, j) => j - 10);
  const m = new Match(t, [{ name: 'S', species: SPIDER, color: 0, size: 1 }, { name: 'A', species: ANT, color: 0, size: 1 }], seed, { placeBugs: false, wind: 0, items: false, tuning: TUNING.make({}) });
  even(m);
  m.units[0].bug.drop(t, 30, 32, 20);
  m.units[1].bug.drop(t, ax, 32, 20);
  run(m, 30, { faceX: 1, faceZ: 0 });
  return m;
}
/** The spider puts its decoy down before it. */
function put(m: Match): MatchEvent[] {
  run(m, 1, { weapon: WEAPONS.indexOf(DECOY_BOX) });
  return run(m, 2, { fire: true });
}

describe('Decoy Box', () => {
  it('every team has one; it is put down before the bug as a box, and the turn goes on', () => {
    const m = setup();
    const turn = m.turnNumber;
    const [p] = of(put(m), 'decoyPut');
    expect(p).toBeDefined();
    expect(p.x).toBeGreaterThan(31);
    run(m, 60);
    const it = m.items.list.find((q) => q.id === p.id);
    expect(it?.kind).toBe('decoy');
    expect(it?.resting).toBe(true);
    expect(m.turnNumber).toBe(turn);
    expect(m.phase).toBe('aim');
    // (its own side passes it by)
    const s = m.units[0].bug;
    s.x = s.px = it!.x - 1;
    run(m, 5);
    expect(m.items.list.some((q) => q.id === p.id)).toBe(true);
  });

  it('an enemy that opens it gets the glove (thrown, hurt, dizzy) or a bite', () => {
    const seen = new Set<number>();
    for (let seed = 1; seed <= 12 && seen.size < 2; seed++) {
      const m = setup(38, seed);
      put(m);
      run(m, 40);
      const it = m.items.list.find((q) => q.kind === 'decoy')!;
      const ant = m.units[1];
      // (it walks into it)
      ant.bug.x = ant.bug.px = it.x + 1.2;
      ant.bug.z = ant.bug.pz = it.z;
      const e = run(m, 3);
      const [o] = of(e, 'open');
      expect(o?.kind).toBe('decoy');
      // (it peeks in first, held where it is, unhurt; then what is in it comes out)
      const x0 = ant.bug.x;
      const peek = run(m, DECOY_PEEK - 4);
      expect(of(peek, 'gotcha')).toHaveLength(0);
      expect(ant.bug.health).toBe(100);
      expect(Math.abs(ant.bug.x - x0)).toBeLessThan(0.2);
      const [g] = of(run(m, 6), 'gotcha');
      expect(g?.glove).toBe(o.gain === 1);
      expect(ant.bug.health).toBeLessThan(100);
      if (o.gain === 1) expect(m.dizzy.has(ant.id)).toBe(true);
      seen.add(o.gain);
      expect(m.items.list.some((q) => q.kind === 'decoy')).toBe(false);
    }
    expect([...seen].sort()).toEqual([1, 2]);
  });

  it('a gag box holds a use of a joke: a balloon, a puff of pollen or a decoy box', () => {
    const m = setup(38);
    const ant = m.units[1];
    m.items.list.push({ id: 999, kind: 'gag', by: 'ants', x: ant.bug.x + 1.2, y: ant.bug.y, z: ant.bug.z, vy: 0, due: 0, trip: 0, path: [], resting: true });
    const [o] = of(run(m, 3), 'open');
    expect(o?.kind).toBe('gag');
    expect([BALLOON, POLLEN_PUFF, DECOY_BOX].map((w) => WEAPONS.indexOf(w))).toContain(o.gain);
  });
});
