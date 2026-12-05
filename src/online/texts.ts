/**
 * What a player reads when the server says no, by the server's code (docs/ONLINE_PLAN.md, §12: the client owns the
 * wording; the server's own message is English for logs). Pure.
 */

const TEXTS: Readonly<Record<string, string>> = {
  offline: 'The game server does not answer.',
  lost: 'Connection lost. Reconnecting…',
  protocol: 'The game was updated. Reload to play online.',
  build: 'The game was updated. Reload to play online.',
  full: 'The server is full. Try again in a moment.',
  banned: 'This account cannot play online.',
  replaced: 'This account is now playing in another window.',
  session: 'You were signed out.',
  flood: 'Too many requests. Wait a moment.',
  'no-room': 'No room with that code. It may have started or closed.',
  'room-full': 'That room is full.',
  'room-locked': 'That room is locked.',
  'room-started': 'That match has started.',
  'room-ranked': 'Ranked needs an account with a confirmed email.',
  'ranked-leaves': 'You left too many ranked matches today: no ranked for an hour after the last one.',
  'ranked-members': 'Ranked needs every player to have an account with a confirmed email, and none stopped from ranked today.',
  'ranked-computers': 'Ranked is for two players: no computers.',
  'ranked-teams': 'Ranked is for two players: close the other seats.',
  ranked: "Not in a ranked room: its rules, its map and its seats are the server's, and nobody is removed from it.",
  claimed: 'Your last match now counts for your account.',
  kicked: 'The host removed you from the room.',
  'closed-empty': 'The room was closed: nobody was there.',
  'closed-idle': 'The room was closed: nobody was there.',
  'closed-restart': 'The room is gone: it closed, or the server restarted.',
  'closed-broken': 'This match could not be made.',
  broken: 'This match could not be made.',
  desync: 'Your game went out of step: catching up…',
  fault: 'This match hit a fault of the game and does not count. It was reported.',
  'room-left': 'You were away too long: you are out of the room.',
  'room-idle': 'Is anyone here?',
  'in-room': 'You are already in a room.',
  seated: 'That account is in another room.',
  'name-taken': 'That name belongs to an account. Choose another.',
  'name-refused': 'That name is not allowed. Choose another.',
  'friends-guest': 'A room for friends needs an account.',
  restart: 'The server restarts soon: no new room or match for now.',
  unavailable: 'Not on this server yet.',
  state: 'Not now: the room has moved on.',
  'not-host': 'Only the host does that.',
  'not-member': 'You are not in that room any more.',
  'not-seated': 'Sit in a seat first.',
  'not-yours': 'Each player picks its own team.',
  teams: 'At least two seats stay in the match.',
  slot: 'That seat cannot be changed that way.',
  self: 'Not yourself.',
  member: 'That player is not in the room any more.',
  away: 'That player is not connected.',
  'pick-locked': 'Take Ready back to change your team.',
  'start-teams': 'A match needs two teams.',
  'start-open': 'A seat is empty: close it, or give it to the computer.',
  'start-ready': 'A player is not ready.',
  option: "That option is not one of the room's.",
  species: 'That creature is not in the game.',
  special: 'That creature has no such special at its level.',
  classes: 'That creature has no such class.',
  'not-alone': 'Someone else is in the room.',
  'not-soloed': 'Only after a match against the computer in a Quick Match room.',
  'chat-fast': 'One line each 2 seconds, ten a minute.',
  guest: 'Invites need an account.',
  'no-invites': 'The host does not let players invite into this room.',
  'not-friend': 'Only friends are invited. For anyone else: copy the link.',
  'invite-fast': 'That friend was invited a moment ago.',
  'invite-limit': 'Enough invites for this hour.',
  bad: 'The server did not understand that.',
};

/** The text for a refusal's code; `message`: the server's own words, used when the code is not one the client words. */
export function failText(code: string, message = ''): string {
  const known = TEXTS[code];
  if (known) return known;
  if (!message) return 'That could not be done.';
  const m = message.charAt(0).toUpperCase() + message.slice(1);
  return /[.!?…]$/.test(m) ? m : `${m}.`;
}

/**
 * The bar on every hub while the server drains (D45): `ms` till it restarts.
 */
export function drainLine(ms: number): string {
  const min = Math.max(0, Math.ceil(ms / 60_000));
  return `The server restarts in ${min <= 1 ? 'a minute' : `${min} minutes`}. Matches that are not over by then are lost.`;
}

/** The text for a map change asked for too soon after the last one. */
export const MAP_SOON = 'The map was changed a moment ago. Wait a moment.';
