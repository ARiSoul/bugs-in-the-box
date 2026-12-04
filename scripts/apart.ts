/**
 * Does a match play the same whatever runs beside it? Matches the computer plays against itself are recorded (the
 * computer thinking on the match, as a page's does), then each is played again alone with nobody thinking (as the
 * server plays a room), and again two at a time, a tick each in turn (two rooms on one server), with another computer
 * thinking on them (`THINK=0`: not) and, with `NOISE=1`, everything a page asks of a match between ticks (the render's
 * and the HUD's questions, the map sight). Every checkpoint must be the same each way; one that is not is a desync
 * waiting to happen online (a scratch buffer read before it is written, a question that changes the match).
 *
 *   npx tsx scripts/apart.ts
 *   N=50 MAPS=all VARY=1 TICKS=15000 NOISE=1 npx tsx scripts/apart.ts
 *
 * `N` seeds for each map of `MAPS` (ids by commas, or `all`; pc-case and fridge), `TICKS` at most each (9000), from
 * `SEED` (1000). `VARY=1`: the species, the levels and the team sizes varied (else the hub's room: ants against
 * spiders, two bugs a team with their classes, level 1). `PAIRS=1`: the pairs are held against each match played alone
 * with nobody thinking, not against its record.
 */
import { Brain, SKILLS } from '../src/game/brain';
import { computerGrowth } from '../src/game/progress';
import { NO_INPUT, type Match, type MatchInput } from '../src/game/match';
import { MapSight } from '../src/game/mapSight';
import { WEAPONS } from '../src/game/weapons';
import { TUNING } from '../src/game/tuning';
import { SCENARIOS } from '../src/terrain/scenarios';
import { EVERY, matchDigest, playRecorded, replay, setUp, withChange, type MatchRecord, type MatchSetup } from '../src/sim';
const tuning = TUNING.defaults();
const ONLY_PAIRS = process.env.PAIRS === '1';
const CLASSES: Record<string, string[]> = { ant: ['soldier', 'scout', 'worker'], spider: ['hunter', 'jumper', 'weaver'] };
const maps = process.env.MAPS === 'all' ? SCENARIOS.map((s) => s.id) : (process.env.MAPS ?? 'pc-case,fridge').split(',');
const n = Number(process.env.N ?? 10);
const ticks = Number(process.env.TICKS ?? 9000);
const seed0 = Number(process.env.SEED ?? 1000);
const vary = process.env.VARY === '1';
const ALL = ['ant', 'spider', 'cockroach', 'bee'];
let bad = 0;
let count = 0;
let prev: MatchRecord | null = null;

/** What a page asks of a match between ticks (the render's and the HUD's questions): none may change how it plays. */
const out3 = new Float64Array(3);
const list: number[] = [];
let asked = 0;
let threw = 0;
function ask(m: Match, t: number): void {
  const u = m.activeUnit;
  const M = m as unknown as Record<string, (...a: unknown[]) => unknown>;
  const ws = [m.currentWeapon, WEAPONS[t % WEAPONS.length]];
  const mark = { x: u.bug.x + 6, y: u.bug.y, z: u.bug.z - 4, nx: 0, ny: 1, nz: 0 };
  const calls: [string, unknown[]][] = [['aimDirection', [u, out3]], ['burrowPath', [u, (t % 5) / 4, list]], ['glideWay', [u]], ['columnHead', [u]], ['builtAhead', [u, 45]], ['combDrift', []], ['combLanding', [mark]], ['chargeCap', [u]], ['encased', [u]], ['playingDead', [u]], ['special', [u.team]], ['specialOf', [u]], ['spaces', [u.team]], ['dizzyLeft', [m.active]]];
  for (const w of ws) for (const k of ['galeHits', 'gripTarget', 'mendTarget', 'scentTarget', 'wireAt', 'pounceTarget', 'draglineAt', 'swingAt', 'swingWhy', 'wardOf', 'shareWith', 'alarmOf', 'humOf']) calls.push([k, k === 'galeHits' ? [u, w, [0.6, 0.2, 0.77]] : [u, w]]);
  for (const w of ws) calls.push(['tryPlace', [u, w, [u.bug.x + 3, u.bug.y, u.bug.z + 2, 0, 1, 0], list]]);
  for (let i = 0; i < WEAPONS.length; i += 3) calls.push(['canUse', [u, i]], ['has', [u, i]], ['usesLeft', [u.team, i]]);
  for (const [k, a] of calls) {
    asked++;
    try {
      M[k].apply(m, a);
    } catch {
      threw++;
    }
  }
}

/** Two records played again with their ticks interleaved, and a third brain thinking on each between: the first checkpoint of each that differs. */
function interleaved(recs: MatchRecord[]): number[] {
  const runs = recs.map((rec) => ({ rec, match: setUp(rec.setup).match, input: { ...NO_INPUT } as MatchInput, next: 0, events: '', first: -1, n: 0, brain: new Brain(SKILLS[2] ?? SKILLS[1], 99), sight: null as MapSight | null }));
  for (const r of runs) r.sight = new MapSight(r.match);
  const most = Math.max(...recs.map((r) => r.ticks));
  for (let t = 0; t < most; t++)
    for (const r of runs) {
      if (t >= r.rec.ticks) continue;
      if (process.env.THINK !== '0' && t % 3 === 0) r.brain.next(r.match);
      while (r.next < r.rec.inputs.length && r.rec.inputs[r.next][0] === t) r.input = withChange(r.input, r.rec.inputs[r.next++][1]);
      if (process.env.NOISE === '1' && t % 2 === 0) ask(r.match, t);
      r.match.step(r.input);
      if (process.env.NOISE === '1') r.sight?.tick();
      if (r.match.events.length) r.events += JSON.stringify(r.match.events);
      if ((t + 1) % EVERY === 0) {
        const d = matchDigest(r.match, r.events);
        r.events = '';
        if (r.first < 0 && d !== r.rec.checkpoints[r.n]) r.first = t + 1;
        r.n++;
      }
    }
  return runs.map((r) => r.first);
}

for (let i = 0; i < n; i++)
  for (const scenario of maps) {
    const sc = SCENARIOS.find((s) => s.id === scenario);
    const k0 = count++;
    const species = vary ? [ALL[k0 % 4], ALL[(k0 * 3 + 1 + (k0 >> 2)) % 4]] : ['ant', 'spider'];
    const size = vary ? 2 + (k0 % 2) : 2;
    const setup: MatchSetup = {
      scenario,
      size: (sc?.mapSize ? [...sc.mapSize] : [5, 3, 5]) as [number, number, number],
      seed: seed0 + i * 7919,
      teams: species.map((s, k) => ({ name: `${s} ${k}`, species: s, members: vary ? undefined : CLASSES[s]?.slice(0, size), color: 0, size, growth: vary ? computerGrowth(s, 1 + ((k0 * (3 + 4 * k)) % 10)) : { level: 1, passives: [], items: {} } })),
      rules: { turnSeconds: 30, wind: 1 },
      tuning: { version: tuning.version, changed: {}, hash: tuning.hash },
      fresh: true,
    };
    const t0 = performance.now();
    const rec = playRecorded(setup, ticks);
    // (PAIRS=1: the record made with no shared scratch at play, by a clean replay's own checkpoints)
    const r = replay(rec, ONLY_PAIRS);
    if (ONLY_PAIRS) (rec as { checkpoints: readonly string[] }).checkpoints = r.checkpoints;
    let pair = '';
    if (prev) {
      const f = interleaved([prev, rec]);
      if (f.some((x) => x >= 0)) {
        bad++;
        pair = ` · INTERLEAVED DIFFERS at ${f.join(', ')}`;
      }
    }
    prev = rec;
    if (!r.same) bad++;
    console.log(`${scenario} ${species.join(',')} ×${size} seed ${setup.seed}: ${rec.ticks} ticks, ${rec.end}, replay ${r.same ? 'same' : `DIFFERS at ${r.firstDiff} ground ${r.sameGround}`}${pair} (${Math.round(performance.now() - t0)} ms)`);
  }
console.log(`differ: ${bad}${asked ? ` (asked ${asked} questions, ${threw} threw)` : ''}`);
