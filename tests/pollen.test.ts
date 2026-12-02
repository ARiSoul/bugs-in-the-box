import { describe, expect, it } from 'vitest';
import { Match, NO_INPUT, type MatchEvent, type MatchInput } from '../src/game/match';
import { Projectile } from '../src/game/projectile';
import { ANT, SPIDER } from '../src/game/species';
import { TUNING, RULE } from '../src/game/tuning';
import { POLLEN_PUFF, SOLDER_BLOB, WEAPONS } from '../src/game/weapons';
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
/** A spider at (30, 32) whose turn it is, two ants at (44, 32) and (46, 34), on flat ground at 10. */
function setup(): Match {
  const t = world(4, 2, 2, (_i, j) => j - 10);
  const m = new Match(t, [{ name: 'S', species: SPIDER, color: 0, size: 1 }, { name: 'A', species: ANT, color: 0, size: 2 }], 1, { placeBugs: false, wind: 0, tuning: TUNING.make({}) });
  even(m);
  const ants = m.units.filter((u) => u.team === 1);
  m.units[0].bug.drop(t, 30, 32, 20);
  ants[0].bug.drop(t, 44, 32, 20);
  ants[1].bug.drop(t, 46, 34, 20);
  run(m, 30);
  return m;
}
/** A puff that lands right between the ants. */
function puff(m: Match): MatchEvent[] {
  m.projectiles.push(new Projectile(900, POLLEN_PUFF, m.units[0].bug, m.physics).launch(45, 12, 33, 0, -8, 0));
  return run(m, 20);
}

describe('Pollen Puff', () => {
  it('every team has one; its cloud gets every bug in it, which sneezes in its next turn, thrown backwards', () => {
    const m = setup();
    expect(m.canUse(m.units[0], WEAPONS.indexOf(POLLEN_PUFF))).toBe(true);
    const ants = m.units.filter((u) => u.team === 1);
    const [p] = of(puff(m), 'pollen');
    expect(p.units.sort()).toEqual(ants.map((a) => a.id).sort());
    expect(m.units[0].bug.health).toBe(100);
    pass(m);
    const a = m.activeUnit;
    expect(ants).toContain(a);
    const x0 = a.bug.x;
    const fx = a.bug.fx;
    const e: MatchEvent[] = [];
    for (let k = 0; k < 5000 && m.activeUnit === a; k++) {
      m.step(NO_INPUT);
      e.push(...m.events);
    }
    const sneezes = of(e, 'sneeze').filter((s) => s.unit === a.id);
    expect(sneezes.length).toBe(TUNING.make({}).get(RULE.sneezes));
    // (backwards, from where it faced)
    expect(Math.sign(a.bug.x - x0)).toBe(-Math.sign(fx) || 0);
    expect(m.sneezy.has(a.id)).toBe(false);
  });

  it('a sneeze lets a shot being charged go off, the weakest it can be: a dribble', () => {
    const m = setup();
    puff(m);
    pass(m);
    const a = m.activeUnit;
    run(m, 1, { weapon: WEAPONS.indexOf(SOLDER_BLOB) });
    const first = m.sneezy.get(a.id)?.[0] ?? 0;
    expect(first).toBeGreaterThan(m.tick + 20);
    // (it starts charging a little before its first sneeze)
    run(m, first - m.tick - 12);
    const e = run(m, 20, { fire: true });
    expect(of(e, 'sneeze')).toEqual([{ type: 'sneeze', unit: a.id, lost: true }]);
    expect(m.charging).toBe(false);
    expect(m.phase).toBe('flight');
    expect(m.projectiles.length).toBe(1);
    const p = m.projectiles[0];
    expect(Math.hypot(p.vx, p.vy, p.vz)).toBeLessThan(SOLDER_BLOB.maxSpeed * 0.3);
  });

  it('plays the same every time', () => {
    const trace = (): number[] => {
      const m = setup();
      puff(m);
      pass(m);
      const out: number[] = [];
      for (let k = 0; k < 900; k++) {
        run(m, 1);
        out.push(m.activeUnit.bug.x, m.activeUnit.bug.y);
      }
      return out;
    };
    expect(trace()).toEqual(trace());
  });

  it("a sneeze's dribble sits where it comes down a moment, then goes off", () => {
    const t = world(4, 2, 2, (_i, j) => j - 10);
    const p = new Projectile(1, SOLDER_BLOB, null).launch(30, 12, 30, 0, -4, 0);
    p.sputter = 24;
    let n = 0;
    let r = 'fly';
    for (; n < 200 && r === 'fly'; n++) r = p.step(t, 0, 0, []);
    expect(r).toBe('explode');
    expect(p.sitting).toBe(true);
    // (it came down within a few ticks, then sat its 24)
    expect(n).toBeGreaterThan(24);
    expect(n).toBeLessThan(24 + 40);
  });
});
