import { emailWhy, nameWhy, passwordWhy } from './accounts';

/** Who is signed in, as the server says. */
export interface Me {
  readonly user: { readonly id: number; readonly name: string; readonly discord: boolean; readonly email: string | null; readonly confirmed: boolean };
  readonly profile: { readonly teams: Readonly<Record<string, readonly string[]>> };
}

/** What a call to the accounts came to: what it gave, or why not. */
export type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string };

/** The room server's address for plain HTTP, from its WebSocket one. */
export const httpOf = (ws: string): string => ws.replace(/^ws(s?):\/\//, 'http$1://');

/**
 * The game's side of accounts: signing in and up, out, who it is, its profile; the session's token kept by whoever
 * makes it (`keep`). Nothing of the page: the settings page shows it.
 */
export class AccountClient {
  constructor(
    private readonly base: string,
    private token: string | null,
    private readonly keep: (token: string | null) => void,
  ) {}

  get signedIn(): boolean {
    return this.token !== null;
  }

  /** Whether the server signs in with Discord (asked once). */
  private discordKnown: Promise<boolean> | null = null;
  hasDiscord(): Promise<boolean> {
    this.discordKnown ??= this.call<{ discord: boolean }>('GET', '/api/info').then((r) => r.ok && r.value.discord === true);
    return this.discordKnown;
  }

  /** The address that signs in with Discord, and comes back to `back` with a session. */
  discordUrl(back: string): string {
    return `${this.base}/api/auth/discord?back=${encodeURIComponent(back)}`;
  }

  /** A new account; a link to confirm its email goes to it, and comes back to `back`. */
  signUp(name: string, email: string, password: string, back: string): Promise<Answer<Me>> {
    const why = nameWhy(name) ?? emailWhy(email.trim()) ?? passwordWhy(password);
    if (why) return Promise.resolve({ ok: false, why });
    return this.signWith('/api/signup', { name, email: email.trim(), password, back });
  }

  signIn(name: string, password: string): Promise<Answer<Me>> {
    return this.signWith('/api/login', { name, password });
  }

  /** The link's token (from `#confirm=`): the email confirmed. */
  confirm(token: string): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/confirm', { token });
  }

  confirmAgain(back: string): Promise<Answer<{ ok: true }>> {
    return this.call('POST', '/api/confirm/again', { back });
  }

  /** A link to set a new password, sent to `email` if it has an account (the answer is the same if not). */
  forgot(email: string, back: string): Promise<Answer<{ ok: true }>> {
    const why = emailWhy(email.trim());
    if (why) return Promise.resolve({ ok: false, why });
    return this.call('POST', '/api/forgot', { email: email.trim(), back });
  }

  /** The link's token (from `#reset=`) and a new password: signed in with it. */
  async reset(token: string, password: string): Promise<Answer<Me>> {
    const why = passwordWhy(password);
    if (why) return { ok: false, why };
    const r = await this.call<{ token: string }>('POST', '/api/reset', { token, password });
    if (!r.ok) return r;
    this.set(r.value.token);
    return this.me();
  }

  async signOut(): Promise<void> {
    if (this.token) await this.call('POST', '/api/logout').catch(() => null);
    this.set(null);
  }

  /** Who is signed in, and their profile (a session that no longer holds is dropped). */
  async me(): Promise<Answer<Me>> {
    if (!this.token) return { ok: false, why: 'not signed in' };
    const r = await this.call<Me>('GET', '/api/me');
    if (!r.ok && r.why === 'not signed in') this.set(null);
    return r;
  }

  saveTeams(teams: Readonly<Record<string, readonly string[]>>): Promise<Answer<{ profile: Me['profile'] }>> {
    return this.call('PUT', '/api/profile', { teams });
  }

  private async signWith(path: string, body: Record<string, string>): Promise<Answer<Me>> {
    const r = await this.call<{ token: string }>('POST', path, body);
    if (!r.ok) return r;
    this.set(r.value.token);
    return this.me();
  }

  private set(token: string | null): void {
    this.token = token;
    this.keep(token);
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<Answer<T>> {
    try {
      const r = await fetch(`${this.base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const v = (await r.json().catch(() => ({}))) as T & { error?: string };
      return r.ok ? { ok: true, value: v } : { ok: false, why: v.error ?? `the server said ${r.status}` };
    } catch {
      return { ok: false, why: 'the room server is out of reach' };
    }
  }
}
