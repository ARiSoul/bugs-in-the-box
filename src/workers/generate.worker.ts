/**
 * Map generation worker: makes a scenario's ground and layout off the main thread (a map change was one frame of 0.3 to
 * 1.0 s). The grid's buffers are transferred, not copied.
 */
import { generateMap, type GenFailure, type GenReply, type GenRequest } from './generateProtocol';

interface WorkerScope {
  onmessage: ((e: MessageEvent<GenRequest>) => void) | null;
  postMessage(message: GenReply | GenFailure, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (e) => {
  try {
    const r = generateMap(e.data);
    scope.postMessage(r, [r.dens.buffer, r.material.buffer]);
  } catch (err) {
    scope.postMessage({ id: e.data.id, error: String(err) });
  }
};
