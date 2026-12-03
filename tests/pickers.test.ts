import { describe, expect, it } from 'vitest';
import { classesOf, mixedSquad } from '../src/game/classes';
import { MAX_TEAMS } from '../src/game/sides';
import { SPECIES } from '../src/game/species';
import { specialsOf } from '../src/game/weapons';
import { MOST_BUGS, nextClass, nextSpecial, pickSpecies, SECONDS, squadOf, stepSize, stepTeams, turn, WINDS, type SetupChoice } from '../src/ui/pickers/picks';

const choice = (): SetupChoice => ({
  scenario: 'pc-case',
  teams: 2,
  species: [SPECIES[0], SPECIES[1], SPECIES[2], SPECIES[3]],
  specials: ['', '', '', ''],
  members: [[], [], [], []],
  players: ['human', 'normal', 'normal', 'normal'],
  size: 3,
  seconds: 30,
  wind: 1,
  seed: 7,
  equal: false,
});

describe('the pickers (what the setup and the online room pane pick with)', () => {
  it('steps go round and round, inside their ranges', () => {
    let t = 2;
    const seen = new Set<number>();
    for (let i = 0; i < 6; i++) seen.add((t = stepTeams(t, 1)));
    expect([...seen].sort()).toEqual(Array.from({ length: MAX_TEAMS - 1 }, (_, i) => i + 2));
    expect(stepTeams(2, -1)).toBe(MAX_TEAMS);
    expect(stepSize(MOST_BUGS, 1)).toBe(1);
    expect(stepSize(1, -1)).toBe(MOST_BUGS);
    expect(turn(SECONDS, 60, 1)).toBe(15);
    expect(turn(SECONDS, 15, -1)).toBe(60);
    // (a value that is not in the list counts as the first)
    expect(turn(SECONDS, 37, 1)).toBe(SECONDS[1]);
    expect(turn(WINDS.map((w) => w[0]), 1.6, 1)).toBe(0);
  });

  it('a squad nobody changed is the mix a match gives; a changed one keeps its picks, and unknown ones fall back', () => {
    for (const s of SPECIES) for (let n = 1; n <= MOST_BUGS; n++) expect(squadOf(s.id, n, [])).toEqual(mixedSquad(s.id, n));
    const own = classesOf('ant').map((q) => q.id);
    const squad = squadOf('ant', 3, [own[1], 'nonsense']);
    expect(squad).toHaveLength(3);
    expect(squad[0]).toBe(own[1]);
    for (const id of squad) expect(own).toContain(id);
  });

  it('another species starts its special and its classes anew; the same one changes nothing', () => {
    const c = choice();
    c.specials[0] = 'titan-lift';
    c.members[0] = ['x'];
    expect(pickSpecies(c, 0, 0)).toBe(false);
    expect(c.specials[0]).toBe('titan-lift');
    expect(pickSpecies(c, 0, 1)).toBe(true);
    expect(c.species[0]).toBe(SPECIES[1]);
    expect(c.specials[0]).toBe('');
    expect(c.members[0]).toEqual([]);
    // (round and round, either way)
    expect(pickSpecies(c, 0, -1)).toBe(true);
    expect(c.species[0]).toBe(SPECIES[SPECIES.length - 1]);
    expect(pickSpecies(c, 0, SPECIES.length)).toBe(true);
    expect(c.species[0]).toBe(SPECIES[0]);
  });

  it('the next special is one the side has played to: all of them with no levels, the first alone at level 1', () => {
    const c = choice();
    const all = specialsOf('ant').map((w) => w.id);
    expect(all.length).toBeGreaterThan(1);
    nextSpecial(c, 0, 1);
    expect(c.specials[0]).toBe(all[0]);
    nextSpecial(c, 0, Infinity);
    expect(c.specials[0]).toBe(all[1]);
    for (let i = 0; i < all.length - 1; i++) nextSpecial(c, 0, Infinity);
    expect(c.specials[0]).toBe(all[0]);
  });

  it('the next class of a bug goes through its species classes and comes back, the other bugs as they were', () => {
    const c = choice();
    const own = classesOf('ant').map((q) => q.id);
    const before = squadOf('ant', c.size, c.members[0]);
    for (let i = 0; i < own.length; i++) {
      nextClass(c, 0, 1);
      expect(own).toContain(c.members[0][1]);
      expect(c.members[0][0]).toBe(before[0]);
      expect(c.members[0][2]).toBe(before[2]);
    }
    expect(c.members[0]).toEqual(before);
  });
});
