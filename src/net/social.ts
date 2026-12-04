/**
 * Friends, as the game and the server both know them (docs/ONLINE_PLAN.md, §7): the limits, the reasons a report may
 * give, how a friend stands (its presence), and what the friends' calls give. Pure data, shared by the two sides.
 */

/** The limits of §7.5, the lives of §7.1 and §7.3 (ms), and how often a friend's presence is told (§7.2). */
export const SOCIAL = {
  friendsMost: 100,
  /** Requests waiting, sent by one account. */
  waitingMost: 20,
  /** Requests sent a day: by name, by email. */
  byNameDaily: 20,
  byEmailDaily: 5,
  blocksMost: 200,
  /** A request waits this long; one declined keeps its sender from asking that account again for as long. */
  requestMs: 30 * 24 * 3600 * 1000,
  /** An invite lives this long, or until its room starts or closes. */
  inviteMs: 2 * 60 * 1000,
  /** One invite to the same friend for the same room each so long; so many an hour by one account. */
  inviteAgainMs: 30 * 1000,
  invitesHourly: 20,
  /** A friend's presence is told at most once in this long; it is kept for this long after its connection is lost. */
  presenceEveryMs: 5000,
  presenceGraceMs: 10_000,
  /** Reports an account may make a day (the plan gives no number: enough for a bad evening, too few to flood). */
  reportsDaily: 20,
  /** The accounts met in so many online matches are kept as recent players (on the client). */
  recentMatches: 20,
} as const;

/** Why a player is reported: one of a short list, never free text (§11.4). */
export const REPORT_REASONS = [
  { id: 'name', text: 'An offensive or misleading name' },
  { id: 'cheating', text: 'Cheating' },
  { id: 'stalling', text: 'Stalling or leaving to spoil matches' },
  { id: 'harassment', text: 'Harassment' },
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number]['id'];
export const isReason = (v: unknown): v is ReportReason => REPORT_REASONS.some((r) => r.id === v);

/**
 * How a friend stands, as only its friends are told (§7.2). Offline: how many whole days ago it was last online (null:
 * never), never the hour. In a lobby: the map and the seats; `code` only where the friend may join from there (a
 * public room, or a `friends` room this friend hosts).
 */
export type Presence =
  | { readonly status: 'offline'; readonly days: number | null }
  | { readonly status: 'online' }
  | { readonly status: 'lobby'; readonly scenario: string; readonly players: readonly [number, number]; readonly code?: string }
  | { readonly status: 'match'; readonly ranked: boolean; readonly scenario: string };

export const OFFLINE: Presence = { status: 'offline', days: null };

/** An invite as its sender sees it on the friend's row (§7.3). A friend who dismissed it shows as `expired`. */
export type InviteState = 'sent' | 'seen' | 'joined' | 'expired';

/** Who may invite a player (§7.3). */
export type InvitesFrom = 'friends' | 'nobody';

/** A friend: the friendship's id (never the account's), the name, how it stands. */
export interface FriendView {
  readonly id: number;
  readonly name: string;
  readonly presence: Presence;
}

/** A request that came in: who asks (they chose to be seen), and whether they found this account by its email. */
export interface RequestIn {
  readonly id: number;
  readonly name: string;
  readonly byEmail: boolean;
}

/** A request that went out: to a name, or by an email (which the server does not keep, and whose account it never says). */
export interface RequestOut {
  readonly id: number;
  readonly name?: string;
  readonly byEmail: boolean;
}

/** What `GET /api/friends` gives its own account. */
export interface FriendsData {
  readonly friends: readonly FriendView[];
  readonly incoming: readonly RequestIn[];
  readonly outgoing: readonly RequestOut[];
  readonly blocked: readonly string[];
  readonly prefs: { readonly offline: boolean; readonly invites: InvitesFrom };
}

/** The one sentence a request by email is answered with, whatever became of it (§7.1). */
export const EMAIL_SENT = 'Request sent. If a player uses that email, they will see it.';
export const NAME_SENT = 'Request sent.';
export const NO_SUCH_NAME = 'No player with that name';
