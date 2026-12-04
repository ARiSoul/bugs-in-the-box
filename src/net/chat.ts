/**
 * Quick chat (docs/ONLINE_PLAN.md, §4.11, D26): no free text. A member says one of these fixed lines, or an emote; a
 * line travels as its id (`say`, `said`) and is worded here, on the client. Lobby and match.
 */
export interface ChatLine {
  readonly id: string;
  readonly text: string;
  readonly kind: 'line' | 'emote';
}

const line = (id: string, text: string): ChatLine => ({ id, text, kind: 'line' });
const emote = (id: string, text: string): ChatLine => ({ id, text, kind: 'emote' });

export const CHAT_LINES: readonly ChatLine[] = [
  line('hello', 'Hello!'),
  line('good-luck', 'Good luck, have fun'),
  line('ready', 'Ready when you are'),
  line('wait', 'Wait a moment'),
  line('back', 'I am back'),
  line('map', 'Change the map?'),
  line('map-good', 'This map is fine'),
  line('rules', 'Change the rules?'),
  line('start', 'Shall we start?'),
  line('yes', 'Yes'),
  line('no', 'No'),
  line('thanks', 'Thanks'),
  line('sorry', 'Sorry'),
  line('nice-shot', 'Nice shot'),
  line('close', 'That was close'),
  line('ouch', 'Ouch'),
  line('lucky', 'Lucky!'),
  line('wind', 'That wind...'),
  line('your-turn', 'Your turn'),
  line('well-played', 'Well played'),
  line('good-game', 'Good game'),
  line('one-more', 'One more?'),
  line('last-one', 'Last one for me'),
  line('bye', 'Bye, see you'),
  emote('laugh', ':D'),
  emote('wow', ':O'),
  emote('sad', ':('),
  emote('heart', '<3'),
  emote('thumb', '(y)'),
  emote('think', '(?)'),
];

const BY_ID = new Map(CHAT_LINES.map((l) => [l.id, l]));

/** A line by its id (undefined: not one of the game's). */
export const chatLine = (id: string): ChatLine | undefined => BY_ID.get(id);

/** A member says one line each so long, and no more than so many a minute (§4.11). */
export const CHAT_LIMITS = { everyMs: 2000, aMinute: 10 } as const;

/**
 * A member's chat limits, as the server keeps them: when it said its last lines. `take` says whether a line may be
 * said now, and counts it if so.
 */
export class ChatLimit {
  private readonly said: number[] = [];

  take(now: number): boolean {
    while (this.said.length > 0 && now - this.said[0] >= 60_000) this.said.shift();
    const last = this.said[this.said.length - 1];
    if (last !== undefined && now - last < CHAT_LIMITS.everyMs) return false;
    if (this.said.length >= CHAT_LIMITS.aMinute) return false;
    this.said.push(now);
    return true;
  }
}
