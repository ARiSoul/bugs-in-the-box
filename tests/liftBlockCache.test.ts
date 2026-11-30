import { describe, expect, it } from 'vitest';
import { PreparedCache } from '../src/render/preparedCache';

/** A job the test settles by hand. */
function job() {
  let settle!: (ok: boolean) => void;
  const promise = new Promise<boolean>((res) => (settle = res));
  return { promise, settle };
}
const tick = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('PreparedCache', () => {
  it('is not ready until its job ends compiled, and then calls onReady once', async () => {
    const disposed: string[] = [];
    const cache = new PreparedCache<string, string>((v) => disposed.push(v));
    const j = job();
    const ready: string[] = [];
    const e = cache.ensure('a', () => 'clone-a', 1, () => j.promise, (x) => ready.push(x.value));
    expect(e.ready).toBe(false);
    expect(ready).toEqual([]);
    j.settle(true);
    await tick();
    expect(e.ready).toBe(true);
    expect(ready).toEqual(['clone-a']);
    // (asked again: the same entry, no new job)
    let runs = 0;
    const again = cache.ensure('a', () => 'other', 1, () => (runs++, j.promise), () => ready.push('twice'));
    expect(again).toBe(e);
    expect(runs).toBe(0);
  });

  it('ignores a job that ended without compiling, and tries again when asked again', async () => {
    const cache = new PreparedCache<string, string>(() => undefined);
    const j1 = job();
    const ready: string[] = [];
    const e = cache.ensure('a', () => 'clone-a', 1, () => j1.promise, (x) => ready.push(x.value));
    j1.settle(false);
    await tick();
    expect(e.ready).toBe(false);
    expect(e.settled).toBe(true);
    const j2 = job();
    let made = 0;
    const retry = cache.ensure('a', () => (made++, 'new'), 2, () => j2.promise, (x) => ready.push(x.value));
    expect(retry).toBe(e);
    expect(made).toBe(0);
    expect(e.settled).toBe(false);
    j2.settle(true);
    await tick();
    expect(ready).toEqual(['clone-a']);
    expect(e.ready).toBe(true);
  });

  it('does not call onReady for an entry that left the cache, and disposes it when its job settles', async () => {
    const disposed: string[] = [];
    const cache = new PreparedCache<string, string>((v) => disposed.push(v));
    const j = job();
    const ready: string[] = [];
    const e = cache.ensure('a', () => 'clone-a', 1, () => j.promise, (x) => ready.push(x.value));
    cache.reset();
    expect(disposed).toEqual([]);
    expect(e.dead).toBe(true);
    j.settle(true);
    await tick();
    expect(ready).toEqual([]);
    expect(disposed).toEqual(['clone-a']);
    expect(e.ready).toBe(false);
  });

  it('reset disposes ready entries at once and pending ones on settle', async () => {
    const disposed: string[] = [];
    const cache = new PreparedCache<string, string>((v) => disposed.push(v));
    const done = job();
    const waiting = job();
    cache.ensure('ready', () => 'r', 1, () => done.promise, () => undefined);
    cache.ensure('pending', () => 'p', 1, () => waiting.promise, () => undefined);
    done.settle(true);
    await tick();
    cache.reset();
    expect(disposed).toEqual(['r']);
    expect(cache.size).toBe(0);
    waiting.settle(false);
    await tick();
    expect(disposed).toEqual(['r', 'p']);
  });

  it('disposes an entry whose job failed, at reset', async () => {
    const disposed: string[] = [];
    const cache = new PreparedCache<string, string>((v) => disposed.push(v));
    cache.ensure('a', () => 'a', 1, () => Promise.reject(new Error('x')), () => undefined);
    await tick();
    cache.reset();
    expect(disposed).toEqual(['a']);
  });
});
