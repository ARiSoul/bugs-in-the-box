/**
 * The sides a match may have, in order: a name, the colour its team is drawn in, and the colours its HUD and menus use.
 * Data only (a team's colour is for the render; the rules never read it). A match has from two to `MAX_TEAMS` teams,
 * every one on its own (the last one with bugs left wins).
 */
export interface Side {
  readonly name: string;
  /** Its bugs, its marks (0xRRGGBB). */
  readonly color: number;
  /** Its HUD (CSS): its bars and words, and a lighter one for its names. */
  readonly css: string;
  readonly light: string;
}

export const SIDES: readonly Side[] = [
  { name: 'Red', color: 0xff6b5e, css: '#ff7a68', light: '#ff8676' },
  { name: 'Blue', color: 0x5fb0ff, css: '#8ccaff', light: '#8ccaff' },
  { name: 'Green', color: 0x5fd88a, css: '#72e39a', light: '#8cf0b0' },
  { name: 'Gold', color: 0xffc23a, css: '#ffcc55', light: '#ffd877' },
];

/** The most teams a match may have. */
export const MAX_TEAMS = SIDES.length;
