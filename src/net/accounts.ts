/**
 * The rules of accounts, shared by the game and the server: what a name and a password may be, and what a profile
 * holds (the names a player gives the bugs of each species). Pure: the server checks with them, the game says why early.
 */

/** An account's name: 3 to 20 letters, digits, spaces, `_` or `-`, starting with a letter or a digit. */
export const NAME_RULE = /^[A-Za-z0-9][A-Za-z0-9 _-]{2,19}$/;
export const PASSWORD_LEAST = 8;
export const PASSWORD_MOST = 128;
/** A bug's name: 1 to 16 letters (any language's), digits, spaces, `'`, `-` or `.`. */
export const BUG_NAME_RULE = /^[\p{L}\p{N}][\p{L}\p{N} '.-]{0,15}$/u;
/** The most names a species keeps (the largest team). */
export const TEAM_MOST = 6;

/** Why a name will not do (null: it will). */
export function nameWhy(name: string): string | null {
  if (name.trim() !== name) return 'no spaces at its start or end';
  return NAME_RULE.test(name) ? null : '3 to 20 letters, digits, spaces, _ or -';
}

/** An email: something@somewhere.tld, no spaces, at most 254 characters (the server checks it is theirs by a link). */
export const EMAIL_RULE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Why an email will not do (null: it will). */
export function emailWhy(email: string): string | null {
  return email.length <= 254 && EMAIL_RULE.test(email) ? null : 'an email, as name@example.com';
}

/** Why a password will not do (null: it will). */
export function passwordWhy(pass: string): string | null {
  if (pass.length < PASSWORD_LEAST) return `at least ${PASSWORD_LEAST} characters`;
  return pass.length > PASSWORD_MOST ? `at most ${PASSWORD_MOST} characters` : null;
}

/** A profile's teams as sent (anything): only known species, only good names, at most `TEAM_MOST` each. Null: none of it would do. */
export function readTeams(raw: unknown, species: readonly string[]): Record<string, string[]> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!species.includes(k) || !Array.isArray(v)) return null;
    if (v.length > TEAM_MOST || !v.every((n) => typeof n === 'string' && (n === '' || BUG_NAME_RULE.test(n)))) return null;
    out[k] = v as string[];
  }
  return out;
}
