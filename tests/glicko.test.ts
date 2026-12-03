import { describe, expect, it } from 'vitest';
import { idle, pairs, rate } from '../server/glicko';
import { Config, CONFIG } from '../server/config';
import { SqliteStore } from '../server/store';

describe('Glicko-2', () => {
  it("gives the paper's own worked example: 1500, 200, 0.06 after a win and two losses", () => {
    const r = rate({ rating: 1500, rd: 200, vol: 0.06 }, [
      { rating: 1400, rd: 30, score: 1 },
      { rating: 1550, rd: 100, score: 0 },
      { rating: 1700, rd: 300, score: 0 },
    ], 0.5);
    expect(r.rating).toBeCloseTo(1464.06, 1);
    expect(r.rd).toBeCloseTo(151.52, 1);
    expect(r.vol).toBeCloseTo(0.05999, 4);
  });

  it('a new player moves fast; one the system is sure of, little; idle, it grows less sure, up to a new one', () => {
    const beat = [{ rating: 1500, rd: 50, score: 1 }];
    const fresh = rate({ rating: 1500, rd: 350, vol: 0.06 }, beat, 0.5);
    const known = rate({ rating: 1500, rd: 50, vol: 0.06 }, beat, 0.5);
    expect(fresh.rating - 1500).toBeGreaterThan(5 * (known.rating - 1500));
    const later = idle(known, 10, 350);
    expect(later.rd).toBeGreaterThan(known.rd);
    expect(idle(known, 10_000, 350).rd).toBe(350);
    expect(rate(known, [], 0.5).rd).toBeGreaterThan(known.rd);
  });

  it('a match of several: every pair a game, by where each finished', () => {
    expect(pairs([1, 3, 2])).toEqual([
      [-1, 1, 1],
      [0, -1, 0],
      [0, 1, -1],
    ]);
    expect(pairs([1, 2, 2])[1][2]).toBe(0.5);
  });
});

describe("the server's settings", () => {
  it('as shipped till an admin changes one, within its range; back as shipped', () => {
    const store = new SqliteStore(':memory:');
    const c = new Config(store);
    expect(c.get('minGames')).toBe(5);
    expect(c.set(CONFIG.minGames.id, 10)).toBeNull();
    expect(c.get('minGames')).toBe(10);
    expect(c.set(CONFIG.minGames.id, 1000)).toContain('from 0 to 100');
    expect(c.set('no.such', 1)).toContain('no setting');
    expect(c.all().find((d) => d.id === CONFIG.minGames.id)).toMatchObject({ now: 10, changed: true, value: 5 });
    expect(c.set(CONFIG.minGames.id, null)).toBeNull();
    expect(c.get('minGames')).toBe(5);
  });

  it('only an admin may read or change them through the API; an account is made one by name', async () => {
    const { createServer } = await import('node:http');
    const { Api } = await import('../server/api');
    const store = new SqliteStore(':memory:');
    const api = new Api(store, { clock: () => 1000 });
    const server = createServer((req, res) => void api.handles(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;
    const call = async (method: string, path: string, body?: unknown, token?: string) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    await call('POST', '/api/signup', { name: 'Boss', email: 'boss@example.pt', password: '12345678', back: 'http://localhost/' });
    const token = (await call('POST', '/api/login', { name: 'Boss', password: '12345678' })).body.token as string;
    expect((await call('GET', '/api/admin/config', undefined, token)).status).toBe(403);
    expect(store.setAdmin('boss', true)).toBe(true);
    expect(store.setAdmin('nobody', true)).toBe(false);
    const got = await call('GET', '/api/admin/config', undefined, token);
    expect((got.body.settings as { id: string }[]).map((d) => d.id)).toContain('rankings.minGames');
    expect((await call('PUT', '/api/admin/config', { id: 'rankings.sameOpponentDaily', value: 5 }, token)).status).toBe(200);
    expect(api.config.get('sameOpponentDaily')).toBe(5);
    expect((await call('PUT', '/api/admin/config', { id: 'rankings.sameOpponentDaily', value: -1 }, token)).status).toBe(400);
    server.close();
  });
});
