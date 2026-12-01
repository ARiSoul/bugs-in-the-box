/** Which jobs go first: a map's warm-up passes what waits in the background. */
export type Lane = 'urgent' | 'background';

interface Job {
  lane: Lane;
  start: () => Promise<void>;
  stale?: () => boolean;
  key?: string;
  promise: Promise<boolean>;
  resolve: (ran: boolean) => void;
  reject: (e: unknown) => void;
}

/**
 * Shader compiles, one at a time (three's `compileAsync` keeps its state while it waits, so two at once break it), and
 * the world's holds: while any hold is up the world is not drawn, so no frame makes a pipeline on the spot.
 * Pure: no three.js.
 */
export class CompileQueue {
  /** More than 0: the world must not be drawn. */
  holds = 0;
  private readonly urgent: Job[] = [];
  private readonly background: Job[] = [];
  private running: Job | null = null;
  private pumping = false;
  private readonly idlers: (() => void)[] = [];

  /** `timeoutMs`: a job that has not settled by then is given up (its promise rejects) and the queue goes on. */
  constructor(private readonly timeoutMs = 30000) {}

  /**
   * Queue a job. It resolves `true` when the job ran, `false` when a stale background job was skipped, and rejects
   * with the job's own error (the queue goes on either way).
   * `coalesce`: if a job with that key is queued and has not started, that job's promise is returned and none is added.
   */
  run(lane: Lane, job: () => Promise<void>, opts: { stale?: () => boolean; coalesce?: string } = {}): Promise<boolean> {
    if (opts.coalesce !== undefined) {
      const key = opts.coalesce;
      const queued = this.urgent.find((j) => j.key === key) ?? this.background.find((j) => j.key === key);
      if (queued) return queued.promise;
    }
    let resolve!: (ran: boolean) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<boolean>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    (lane === 'urgent' ? this.urgent : this.background).push({ lane, start: job, stale: opts.stale, key: opts.coalesce, promise, resolve, reject });
    this.pumpSoon();
    return promise;
  }

  /** Raise a hold now. The release lowers it once, however often it is called. */
  hold(): () => void {
    this.holds++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.holds--;
    };
  }

  /** Resolves when nothing runs or waits. */
  idle(): Promise<void> {
    if (this.running === null && this.urgent.length === 0 && this.background.length === 0) return Promise.resolve();
    return new Promise((r) => this.idlers.push(r));
  }

  private pumpSoon(): void {
    if (this.pumping || this.running !== null) return;
    this.pumping = true;
    queueMicrotask(() => {
      this.pumping = false;
      this.next();
    });
  }

  private next(): void {
    if (this.running !== null) return;
    for (;;) {
      const job = this.urgent.shift() ?? this.background.shift();
      if (!job) {
        const waiting = this.idlers.splice(0);
        for (const r of waiting) r();
        return;
      }
      if (job.lane === 'background' && job.stale?.()) {
        job.resolve(false);
        continue;
      }
      this.running = job;
      let started: Promise<void>;
      try {
        started = job.start();
      } catch (e) {
        started = Promise.reject(e);
      }
      // (a job that never settles must not hold the queue, and so the world, for ever)
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const guard = new Promise<void>((_, rej) => {
        watchdog = setTimeout(() => rej(new Error(`compile job timed out after ${this.timeoutMs} ms`)), this.timeoutMs);
      });
      Promise.race([started, guard])
        .then(
          () => job.resolve(true),
          (e) => job.reject(e),
        )
        .finally(() => {
          clearTimeout(watchdog);
          this.running = null;
          this.next();
        });
      return;
    }
  }
}
