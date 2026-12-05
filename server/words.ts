/**
 * The words no name may carry (docs/ONLINE_PLAN.md, D48): a small list, kept on the server only (the game does not
 * ship it). Each is written folded, as `server/names.ts` folds a name before it looks: lower case, no separators, no
 * accents, look-alike digits as their letters.
 *
 * `ANYWHERE`: refused wherever they stand in a name (long enough not to sit inside ordinary words).
 * `WHOLE`: refused only as a whole word of the name, or as the whole name (short ones, which ordinary words contain:
 * "Cassandra" is a name).
 */
export const ANYWHERE: readonly string[] = [
  'asshole',
  'bastard',
  'bitch',
  'bullshit',
  'blowjob',
  'bollocks',
  'cocksuck',
  'cunt',
  'dickhead',
  'faggot',
  'fuck',
  'gangbang',
  'hitler',
  'jackoff',
  'jerkoff',
  'motherfuck',
  'nigga',
  'nigger',
  'paedo',
  'pedophil',
  'penis',
  'pussy',
  'retard',
  'shithead',
  'slut',
  'tranny',
  'vagina',
  'wanker',
  'whore',
  // (the owner's language too)
  'cabrao',
  'caralho',
  'fodase',
  'merda',
  'paneleiro',
  'putaquepariu',
];

export const WHOLE: readonly string[] = ['anus', 'arse', 'ass', 'cock', 'coon', 'cum', 'dick', 'dyke', 'fag', 'fdp', 'gook', 'homo', 'jizz', 'kkk', 'piss', 'porn', 'puta', 'rape', 'sex', 'spic', 'tit', 'tits', 'wank', 'cona', 'pila', 'foda', 'kike', 'nazi', 'rapist', 'shit', 'twat'];
