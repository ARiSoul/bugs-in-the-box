/**
 * Names (docs/ONLINE_PLAN.md, D48): one check for the names of accounts, of guests and of bugs. The rules of form are
 * the game's own (`src/net/accounts.ts`); here are what only the server knows: the word list (`server/words.ts`),
 * matched on the name with its separators and look-alike digits folded, and the names kept for the game. An account's
 * name is unique on its folded key (`nameKey`), so that "Ana_1" cannot sit next to "ana l" to pass for them. Pure.
 */
import { SIDES } from '../src/game/sides';
import { nameWhy } from '../src/net/accounts';
import { ANYWHERE, WHOLE } from './words';

/** What stands between the words of a name (an account's, a guest's or a bug's). */
const SEPARATORS = /[ _\-'.]+/g;

/**
 * An account's key: its name in lower case, spaces, `_` and `-` removed, `0` as `o` and `1` as `l`. Two names with one
 * key are one name to a reader, so only one account may have it.
 */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/[ _-]/g, '').replace(/0/g, 'o').replace(/1/g, 'l');
}

/** The key kept for an account whose own key another account has (a file made before keys), or that was deleted: no name folds to it. */
export const spareKey = (id: number): string => `#${id}`;

/** Look-alike digits as the letters they are read as (`1`: an `i` or an `l`, so both are tried). */
const DIGITS: Readonly<Record<string, string>> = { '0': 'o', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g' };

/** A name as the lists are matched on it: lower case, no accents, look-alike digits as letters; `one`: what a `1` is read as. */
function folded(name: string, one: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/1/g, one)
    .replace(/[03-57-9]/g, (d) => DIGITS[d] ?? d);
}

/** Every reading of a name: its words, and the name with nothing between them. */
function readings(name: string): { words: string[]; whole: string }[] {
  return ['i', 'l'].map((one) => {
    const words = folded(name, one).split(SEPARATORS).filter(Boolean);
    return { words, whole: words.join('') };
  });
}

/** Whether a name carries a word of the list. */
export function hasBadWord(name: string): boolean {
  return readings(name).some((r) => ANYWHERE.some((w) => r.whole.includes(w)) || WHOLE.some((w) => r.whole === w || r.words.includes(w)));
}

/** The names kept for the game: its own, those of who runs it, the computer's, a guest's mark, the sides', a deleted account's. */
export const RESERVED: readonly string[] = ['bugsinthebox', 'admin', 'moderator', 'computer', 'guest', 'system', 'deletedplayer', ...SIDES.map((s) => s.name.toLowerCase())];

/** Whether a name is one kept for the game (whatever its case, its separators and its look-alike digits). */
export function isReserved(name: string): boolean {
  return readings(name).some((r) => RESERVED.includes(r.whole));
}

/** What a player reads when the lists refuse a name (never which word). */
export const NAME_REFUSED = 'that name is not allowed: choose another';

/** Why a player's name (an account's, a guest's) will not do (null: it will): its form, the names kept, the word list. */
export function playerNameWhy(name: string): string | null {
  return nameWhy(name) ?? (isReserved(name) || hasBadWord(name) ? NAME_REFUSED : null);
}

/** Whether a bug's name passes the word list (its form is the reader's to check; '' is no name). */
export const bugNameOk = (name: string): boolean => name === '' || !hasBadWord(name);

/** A name an admin gives an account whose own will not do: "Player 48213" (`n`: any number). */
export const spareName = (n: number): string => `Player ${10000 + (Math.abs(Math.floor(n)) % 90000)}`;
