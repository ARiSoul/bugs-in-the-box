import { describe, expect, it } from 'vitest';
import { NO_INPUT, type MatchInput } from '../src/game/match';
import { TUNING } from '../src/game/tuning';
import { EVERY, matchDigest, playRecorded, replay, setUp, withChange, type MatchRecord, type MatchSetup } from '../src/sim';

/**
 * A match is its setup and its inputs, whatever else runs beside it. The game's scratch buffers are shared by every
 * bug of every match in a page or a server: one read before it was written carried the last bug's contact from
 * elsewhere (a shot the computer tried, another room's match) into a match, and two sides playing the same inputs went
 * apart (an online desync: the page whose computer thinks against the server, and a server with two rooms).
 * These are the rooms it was found in: the hub's own (5×3×5, two bugs a team with their classes, level 1).
 */
const shipped = TUNING.defaults();
const room = (scenario: string, seed: number): MatchSetup => ({
  scenario,
  size: [5, 3, 5],
  seed,
  teams: [
    { name: 'a', species: 'ant', members: ['soldier', 'scout'], color: 0, size: 2, growth: { level: 1, passives: [], items: {} } },
    { name: 'b', species: 'spider', members: ['hunter', 'jumper'], color: 0, size: 2, growth: { level: 1, passives: [], items: {} } },
  ],
  rules: { turnSeconds: 30, wind: 1 },
  tuning: { version: shipped.version, changed: {}, hash: shipped.hash },
  fresh: true,
});

describe('a match plays the same whatever runs beside it', () => {
  it('with the computer thinking on it (as recorded), and with nobody thinking (as a server plays it again)', { timeout: 60_000 }, () => {
    // (before the fix: the first checkpoint that differs was at tick 600)
    const rec = playRecorded(room('pc-case', 325679), 900);
    const again = replay(rec, true);
    expect(again.firstDiff).toBe(-1);
    expect(again.same).toBe(true);
  });

  it('two matches stepped a tick each in turn (two rooms on one server) play as each does alone', { timeout: 60_000 }, () => {
    // (before the fix: the first of them went another way at tick 420)
    const recs: MatchRecord[] = [playRecorded(room('pc-case', 15915), 600), playRecorded(room('fridge', 15915), 600)];
    const alone = recs.map((r) => replay(r, true).checkpoints);
    const runs = recs.map((rec) => ({ rec, match: setUp(rec.setup).match, input: { ...NO_INPUT } as MatchInput, next: 0, events: '', checkpoints: [] as string[] }));
    for (let t = 0; t < 600; t++)
      for (const r of runs) {
        if (t >= r.rec.ticks) continue;
        while (r.next < r.rec.inputs.length && r.rec.inputs[r.next][0] === t) r.input = withChange(r.input, r.rec.inputs[r.next++][1]);
        r.match.step(r.input);
        if (r.match.events.length) r.events += JSON.stringify(r.match.events);
        if ((t + 1) % EVERY === 0) {
          r.checkpoints.push(matchDigest(r.match, r.events));
          r.events = '';
        }
      }
    runs.forEach((r, i) => expect(r.checkpoints.findIndex((d, k) => d !== alone[i][k]), `match ${i}: the first checkpoint that differs`).toBe(-1));
  });
});
