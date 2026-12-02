/**
 * Balance: the computer plays itself, every pair of species, both ways round, on every map.
 * npx tsx scripts/balance.ts [seeds] [chance to use a loaded special, 0..1, default the skill's] [skill] [scenario]
 */
import { classesOf } from '../src/game/classes';
import { computerGrowth } from '../src/game/progress';
import { Brain, SKILLS } from '../src/game/brain';
import { Match } from '../src/game/match';
import { TUNING } from '../src/game/tuning';
import { SPECIES } from '../src/game/species';
import { WEAPONS } from '../src/game/weapons';
import { SCENARIOS } from '../src/terrain/scenarios';
import { Terrain } from '../src/terrain/Terrain';

/** Which special attack each species takes, where it has more than one: `SPECIALS=titan-lift npm run balance`. */
const SPECIALS = (process.env.SPECIALS ?? '').split(',').filter(Boolean);
const specialOf = (id: string): string | undefined => SPECIALS.find((w) => WEAPONS.some((q) => q.id === w && q.species === id));
/**
 * Each species' classes: `CLASSES=mix` (each team a mix of its species', as the computer takes in the menu), or a squad
 * by species, `CLASSES=ant:soldier.soldier.scout,bee:guard.drone.forager` (the others: their plain class).
 */
const CLASSES = process.env.CLASSES ?? '';
const membersOf = (id: string): string[] | undefined => {
  if (CLASSES === 'mix') {
    const list = classesOf(id).map((q) => q.id);
    return [1, 2, 3].map((k) => list[k % list.length]);
  }
  return CLASSES.split(',').find((s) => s.startsWith(`${id}:`))?.slice(id.length + 1).split('.');
};
/**
 * Who plays whom: every pair of species, both ways round; or, with `FFA=1`, the four species in one match, every one on
 * its own, in four orders (then a species wins 25% at par).
 */
const FFA = process.env.FFA === '1';
const lineups = (): (typeof SPECIES)[number][][] =>
  FFA ? [0, 1, 2, 3].map((k) => SPECIES.map((_, i) => SPECIES[(i + k) % SPECIES.length])) : SPECIES.flatMap((a) => SPECIES.filter((b) => b !== a).map((b) => [a, b]));
/** Levels of the two sides: `LEVELS=10,1 npm run balance`. */
const LEVELS = (process.env.LEVELS ?? '1,1').split(',').map(Number);
/** Settings to try, as `TUNE=species.spider.toughness=120,weapon.web-bow.damage=40`. */
const TUNE = Object.fromEntries((process.env.TUNE ?? '').split(',').filter(Boolean).map((kv) => { const i = kv.lastIndexOf('='); return [kv.slice(0, i), Number(kv.slice(i + 1))]; }));

const seeds = Number(process.argv[2] ?? 2);
const skill = { ...(SKILLS.find((s) => s.id === (process.argv[4] ?? 'normal')) ?? SKILLS[1]) };
if (process.argv[3]) skill.special = Number(process.argv[3]);
const only = process.argv[5];

const wins: Record<string, [number, number]> = {};
const species: Record<string, [number, number]> = {};
const first: [number, number] = [0, 0];
const weapons: Record<string, { shots: number; harm: number; own: number; hits: number; kills: number }> = {};
let matches = 0;
let ticks = 0;
let turns = 0;
let fell = 0;
/** Bursts (in its turn, getting away) and what was built, by kind. */
const bursts = [0, 0];
/** Tunnels the computer dug (burrows). */
let dug = 0;
const built: Record<string, number> = {};
/** The gags: balloons tied, what their falls did (harm, kills), pollen clouds over someone, sneezes and what they threw off, decoys put and opened. */
const gags = { balloons: 0, balloonHarm: 0, balloonKills: 0, clouds: 0, sneezes: 0, sneezeKills: 0, decoys: 0, opened: 0 };
/** By class (species:class): the damage its bugs did to enemies, and its skills used. */
const byClass: Record<string, { harm: number; skills: number }> = {};
const classKey = (u: { bug: { species: { id: string } }; cls: { id: string } }): string => `${u.bug.species.id}:${u.cls.id}`;
for (const sc of SCENARIOS) {
  if (only && sc.id !== only) continue;
  const terrain = new Terrain(...((sc.mapSize ?? [5, 3, 5]) as [number, number, number]));
  for (let seed = 1; seed <= seeds; seed++)
    for (const lineup of lineups()) {
      {
        const [a, b] = lineup;
        sc.generate(terrain, seed);
        const m = new Match(
          terrain,
          lineup.map((s, i) => ({ name: 'abcd'[i], species: s, special: specialOf(s.id), members: membersOf(s.id), color: 0, size: 3, growth: computerGrowth(s.id, LEVELS[Math.min(i, LEVELS.length - 1)]) })),
          seed * 31,
          { tuning: TUNING.make(TUNE), strictBounds: sc.strictBounds, spawnLevels: sc.spawnLevels === true, turntable: sc.turntable?.(terrain.W, terrain.H, terrain.D), confine: sc.confine?.(terrain.W, terrain.H, terrain.D) },
        );
        const brains = lineup.map((_, i) => new Brain(skill, seed * 2 + i));
        let shot = '';
        let hit = false;
        /** Bugs under a balloon or falling from one; bugs that sneezed, and the tick of it. */
        const tied = new Set<number>();
        const sneezed = new Map<number, number>();
        for (let n = 0; n < 60 * 60 * 20 && m.phase !== 'over'; n++) {
          const unit = m.activeUnit;
          m.step(brains[unit.team].next(m));
          ticks++;
          // (down from its balloon: no more of its harm is the balloon's)
          for (const q of tied) if (!m.balloons.has(q) && m.units[q].bug.grounded && !m.units[q].bug.justLanded && !m.events.some((e) => e.type === 'balloon' && e.unit === q)) tied.delete(q);
          for (const e of m.events) {
            if (e.type === 'balloon' && e.on && e.unit >= 0) {
              gags.balloons++;
              tied.add(e.unit);
            } else if (e.type === 'pollen' && e.units.some((q) => m.units[q].team !== unit.team)) gags.clouds++;
            else if (e.type === 'sneeze') {
              gags.sneezes++;
              sneezed.set(e.unit, m.tick);
            } else if (e.type === 'decoyPut') gags.decoys++;
            else if (e.type === 'gotcha') gags.opened++;
            else if (e.type === 'damage' && tied.has(e.unit) && !m.balloons.has(e.unit)) gags.balloonHarm += e.amount;
            if (e.type === 'death' && tied.has(e.unit)) gags.balloonKills++;
            if (e.type === 'death' && (sneezed.get(e.unit) ?? -1e9) > m.tick - 200) gags.sneezeKills++;
            if (e.type === 'fire') {
              shot = e.weapon;
              hit = false;
              (weapons[shot] ??= { shots: 0, harm: 0, own: 0, hits: 0, kills: 0 }).shots++;
            } else if (e.type === 'damage' && shot) {
              const w = weapons[shot];
              if (m.units[e.unit].team === unit.team) w.own += e.amount;
              else {
                (byClass[classKey(unit)] ??= { harm: 0, skills: 0 }).harm += e.amount;
                w.harm += e.amount;
                if (!hit) w.hits++;
                hit = true;
              }
            } else if (e.type === 'death') {
              if (m.units[e.unit].bug.y < -3) fell++;
              if (shot && m.units[e.unit].team !== unit.team) weapons[shot].kills++;
            } else if (e.type === 'burst') bursts[m.phase === 'aim' ? 0 : 1]++;
            else if (e.type === 'burrow') dug++;
            else if (e.type === 'mend' || e.type === 'scent' || e.type === 'grip' || e.type === 'wire' || e.type === 'pounce' || e.type === 'dragline' || (e.type === 'playDead' && e.on) || (e.type === 'bodyguard' && !e.took) || (e.type === 'glide' && e.on) || e.type === 'nectar' || e.type === 'alarm' || e.type === 'hum') (byClass[classKey(unit)] ??= { harm: 0, skills: 0 }).skills++;
            else if (e.type === 'built') built[e.weapon] = (built[e.weapon] ?? 0) + 1;
            else if (e.type === 'turn') {
              turns++;
              shot = '';
            }
          }
        }
        matches++;
        if (m.phase !== 'over' || m.winner < 0) continue;
        const win = lineup[m.winner];
        first[m.winner === 0 ? 0 : 1]++;
        if (lineup.length === 2) (wins[`${win.id} over ${(m.winner === 0 ? b : a).id}`] ??= [0, 0])[0]++;
        for (const s of lineup) (species[s.id] ??= [0, 0])[s === win ? 0 : 1]++;
      }
    }
}
const pct = (x: number, n: number): string => `${((100 * x) / Math.max(1, n)).toFixed(0)}%`;
console.log(`${matches} matches, ${(ticks / 3600 / matches).toFixed(1)} min, ${(turns / matches).toFixed(1)} turns each, first team wins ${pct(first[0], first[0] + first[1])}, fell ${(fell / matches).toFixed(2)} a match`);
for (const [id, [w, l]] of Object.entries(species)) console.log(id.padEnd(10), pct(w, w + l));
console.log(Object.entries(wins).map(([k, v]) => `${k} ${v[0]}`).join(' · '));
let all = 0;
for (const w of Object.values(weapons)) all += w.shots;
for (const [id, w] of Object.entries(weapons).sort((p, q) => q[1].shots - p[1].shots))
  console.log(id.padEnd(15), pct(w.shots, all).padStart(4), 'of shots · harm', (w.harm / w.shots).toFixed(1).padStart(5), '· hits', pct(w.hits, w.shots).padStart(4), '· kills', (w.kills / w.shots).toFixed(2), '· own', (w.own / w.shots).toFixed(1));
console.log(
  `gags a match: balloons ${(gags.balloons / matches).toFixed(2)} (their falls ${(gags.balloonHarm / Math.max(1, gags.balloons)).toFixed(1)} harm each, ${gags.balloonKills} dead up there or from the fall) · pollen clouds on enemies ${(gags.clouds / matches).toFixed(2)}, sneezes ${(gags.sneezes / matches).toFixed(2)} (${gags.sneezeKills} killed) · decoys put ${(gags.decoys / matches).toFixed(2)}, opened by an enemy ${(gags.opened / matches).toFixed(2)}`,
);
console.log(`bursts ${(bursts[0] / matches).toFixed(2)} a match to get somewhere, ${(bursts[1] / matches).toFixed(2)} to get away · tunnels dug ${(dug / matches).toFixed(2)} a match · built a match: ${Object.entries(built).map(([k, v]) => `${k} ${(v / matches).toFixed(2)}`).join(' · ')}`);
if (CLASSES)
  console.log(
    'by class:',
    Object.entries(byClass)
      .sort()
      .map(([k, c]) => `${k} harm ${(c.harm / matches).toFixed(0)} skills ${(c.skills / matches).toFixed(2)}`)
      .join(' · '),
  );
