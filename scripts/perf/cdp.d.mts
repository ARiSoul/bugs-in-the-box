/** Types for `cdp.mjs`: a headless Chrome driven over the DevTools protocol (muted). */
export function sleep(ms: number): Promise<void>;
export interface Page {
  send(method: string, params?: Record<string, unknown>): Promise<{ result?: Record<string, unknown> } & Record<string, unknown>>;
  run(expression: string): Promise<unknown>;
  key(code: string, options?: { down?: boolean; up?: boolean; hold?: number }): Promise<void>;
  close(): void;
}
export function open(url: string, options?: { size?: string; instrument?: boolean }): Promise<Page>;
