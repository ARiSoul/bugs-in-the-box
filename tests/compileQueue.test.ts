import { describe, expect, it } from 'vitest';
import { CompileQueue } from '../src/render/compileQueue';

/** A job the test settles by hand. */
function manual(log: string[], name: string) {
  let done!: () => void;
  let fail!: (e: unknown) => void;
  const job = (): Promise<void> => {
    log.push(`start ${name}`);
    return new Promise<void>((res, rej) => {
      done = res;
      fail = rej;
    });
  };
  return { job, done: () => done(), fail: (e: unknown) => fail(e) };
}
const tick = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

describe('CompileQueue', () => {
  it('runs one job at a time', async () => {
    const q = new CompileQueue();
    const log: string[] = [];
    const a = manual(log, 'a');
    const b = manual(log, 'b');
    const pa = q.run('urgent', a.job);
    const pb = q.run('urgent', b.job);
    await tick();
    expect(log).toEqual(['start a']);
    a.done();
    await pa;
    await tick();
    expect(log).toEqual(['start a', 'start b']);
    b.done();
    expect(await pb).toBe(true);
  });

  it('lets urgent jobs pass queued background jobs', async () => {
    const q = new CompileQueue();
    const log: string[] = [];
    const first = manual(log, 'first');
    const bg = manual(log, 'bg');
    const urgent = manual(log, 'urgent');
    void q.run('background', first.job);
    await tick();
    void q.run('background', bg.job);
    void q.run('urgent', urgent.job);
    first.done();
    await tick();
    expect(log).toEqual(['start first', 'start urgent']);
    urgent.done();
    await tick();
    expect(log).toEqual(['start first', 'start urgent', 'start bg']);
    bg.done();
    await q.idle();
  });

  it('skips a stale background job and resolves false', async () => {
    const q = new CompileQueue();
    const log: string[] = [];
    const a = manual(log, 'a');
    let stale = false;
    void q.run('urgent', a.job);
    await tick();
    const skipped = q.run(
      'background',
      () => {
        log.push('start stale');
        return Promise.resolve();
      },
      { stale: () => stale },
    );
    stale = true;
    a.done();
    expect(await skipped).toBe(false);
    expect(log).toEqual(['start a']);
  });

  it('coalesces a queued job with the same key', async () => {
    const q = new CompileQueue();
    const log: string[] = [];
    const a = manual(log, 'a');
    const w1 = manual(log, 'w1');
    void q.run('urgent', a.job);
    await tick();
    const p1 = q.run('urgent', w1.job, { coalesce: 'warm' });
    const p2 = q.run(
      'urgent',
      () => {
        log.push('start w2');
        return Promise.resolve();
      },
      { coalesce: 'warm' },
    );
    expect(p2).toBe(p1);
    a.done();
    await tick();
    w1.done();
    await p1;
    expect(log).toEqual(['start a', 'start w1']);
  });

  it('does not coalesce into a job that has started', async () => {
    const q = new CompileQueue();
    const log: string[] = [];
    const w1 = manual(log, 'w1');
    const p1 = q.run('urgent', w1.job, { coalesce: 'warm' });
    await tick();
    const w2 = manual(log, 'w2');
    const p2 = q.run('urgent', w2.job, { coalesce: 'warm' });
    expect(p2).not.toBe(p1);
    w1.done();
    await tick();
    w2.done();
    await p2;
    expect(log).toEqual(['start w1', 'start w2']);
  });

  it('counts holds, and a release lowers it once', () => {
    const q = new CompileQueue();
    const r1 = q.hold();
    const r2 = q.hold();
    expect(q.holds).toBe(2);
    r1();
    r1();
    expect(q.holds).toBe(1);
    r2();
    expect(q.holds).toBe(0);
  });

  it('goes on after a job throws, and a hold released in finally is lowered', async () => {
    const q = new CompileQueue();
    const log: string[] = [];
    const release = q.hold();
    const bad = manual(log, 'bad');
    const failed = q.run('urgent', bad.job).finally(release);
    const good = manual(log, 'good');
    const next = q.run('urgent', good.job);
    await tick();
    bad.fail(new Error('boom'));
    await expect(failed).rejects.toThrow('boom');
    expect(q.holds).toBe(0);
    await tick();
    good.done();
    expect(await next).toBe(true);
    await q.idle();
  });

  it('also survives a job that throws at once', async () => {
    const q = new CompileQueue();
    const bad = q.run('urgent', () => {
      throw new Error('sync boom');
    });
    const ok = q.run('urgent', () => Promise.resolve());
    await expect(bad).rejects.toThrow('sync boom');
    expect(await ok).toBe(true);
  });

  it('gives up a job that never settles, and goes on', async () => {
    const q = new CompileQueue(20);
    const log: string[] = [];
    const a = manual(log, 'a');
    const b = manual(log, 'b');
    const pa = q.run('urgent', a.job);
    const pb = q.run('urgent', b.job);
    await expect(pa).rejects.toThrow(/timed out/);
    await tick();
    expect(log).toEqual(['start a', 'start b']);
    b.done();
    expect(await pb).toBe(true);
  });
});
