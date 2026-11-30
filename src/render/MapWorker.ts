import type { GenFailure, GenReply, GenRequest } from '../workers/generateProtocol';

/** The map generation worker: one request at a time is answered, the answer to an older one is still returned to its caller. */
export class MapWorker {
  private worker: Worker | null;
  private readonly pending = new Map<number, (r: GenReply | null) => void>();

  constructor() {
    try {
      this.worker = new Worker(new URL('../workers/generate.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<GenReply | GenFailure>) => {
        const done = this.pending.get(e.data.id);
        this.pending.delete(e.data.id);
        done?.('error' in e.data ? null : e.data);
      };
      this.worker.onerror = () => this.fail();
    } catch {
      this.worker = null;
    }
  }

  /** The map made in the worker; null when the worker cannot (the caller makes it on this thread). */
  generate(r: GenRequest): Promise<GenReply | null> {
    const w = this.worker;
    if (!w) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.pending.set(r.id, resolve);
      w.postMessage(r);
    });
  }

  private fail(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const done of this.pending.values()) done(null);
    this.pending.clear();
  }
}
