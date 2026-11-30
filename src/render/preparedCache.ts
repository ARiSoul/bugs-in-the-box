/** One thing made now and ready later (its shaders are compiled in the background). */
export interface Prepared<V> {
  value: V;
  /** Its shaders are compiled: it may be shown without a stall. */
  ready: boolean;
  /** The job that compiles it has finished (compiled or not). */
  settled: boolean;
  /** The cache was reset while it was still compiling: it is disposed as soon as the job settles. */
  dead: boolean;
  /** What the owner's clock said when it was made (a job made for an older one is stale). */
  epoch: number;
}

/**
 * Things that are compiled in the background before they are shown (a clone of a drawn part's material for a block's
 * top), and what is done when one is ready. Pure: no three.js.
 */
export class PreparedCache<K, V> {
  private readonly map = new Map<K, Prepared<V>>();

  /** `dispose` frees a value (a material). */
  constructor(private readonly dispose: (v: V) => void) {}

  /**
   * The entry for `key`, made (and its job started) if there is none. An entry whose job ended without compiling it is
   * tried again. `run` starts the job (true: compiled); `onReady` is called when it ends compiled, for an entry still
   * in the cache only.
   */
  ensure(key: K, make: () => V, epoch: number, run: (e: Prepared<V>) => Promise<boolean>, onReady: (e: Prepared<V>) => void): Prepared<V> {
    let e = this.map.get(key);
    if (e && (e.ready || !e.settled)) return e;
    if (!e) {
      e = { value: make(), ready: false, settled: false, dead: false, epoch };
      this.map.set(key, e);
    } else {
      e.settled = false;
      e.epoch = epoch;
    }
    const entry = e;
    const done = (ok: boolean): void => {
      entry.settled = true;
      if (entry.dead) {
        this.dispose(entry.value);
        return;
      }
      if (ok && this.map.get(key) === entry) {
        entry.ready = true;
        onReady(entry);
      }
    };
    run(entry).then(done, () => done(false));
    return entry;
  }

  /** Forget everything: what is compiled is disposed now, what is still compiling when its job settles. */
  reset(): void {
    for (const e of this.map.values()) {
      if (e.ready || e.settled) this.dispose(e.value);
      else e.dead = true;
    }
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}
