# Online plan

## Owner decisions at a glance

The eighteen decisions that wait for the owner. Each has its reasons in §16; the plan assumes the recommendation.

| # | Decision | Recommended | Alternative |
|---|---|---|---|
| O1 | Guests make rooms, public too | Yes | Guests only join |
| O2 | Creature levels in ranked | No: the same kit for all | Keep levels (as today) |
| O3 | Ranked team count | Two players only | 2 to 4, rated by pairs (as today) |
| O4 | Chat | Quick chat only, with a remembered "mute all" | None; or free text in private rooms |
| O5 | Make a Room's default | Public, chosen before the room exists | Private by default |
| O6 | Solo against the computer, online | Its own tile, saying what it counts for | Only through Make a Room |
| O7 | Experience against the computer | Scaled by skill, capped a day, cap shown | Full, always |
| O8 | Friend request to an email with no account | No email sent; waits 30 days | One invitation email a month |
| O9 | Ranked in private rooms | Allowed (daily cap per opponent) | Public rooms and Quick Match only |
| O10 | Local and online progress | Apart, and labelled | One progress (needs the server for local) |
| O11 | Room codes | Four characters, join limit, lock | Five or six characters |
| O12 | Who picks the teams | Each player its own | The host picks all |
| O13 | The two person-timers before Start | Keep both, public rooms only, no number shown | No timers |
| O14 | Ranked picks hidden | Yes, until the match starts | Visible as made |
| O15 | Play Online before a server exists | Disabled, "coming soon" | Hidden |
| O16 | Alone in casual Quick Match: "Play the computer now" | Yes | No button |
| O17 | A guest who signs up on the results gets that match | Yes: one match, held 30 minutes | No: from the next match |
| O18 | Creature levels in casual Quick Match rooms | Off | On |

---

The plan for the online side of Bugs in the Box: the screens a player goes through, the lobby, matchmaking, friends,
progression, the server and its protocol, security, the client's architecture and the order of delivery.

Status: **draft 3. Approved by design review (round 3); waiting for the owner's review.** Nothing here is built yet unless section 2 says so. What
changed since draft 1 is listed in §19 and §20.

How to refer to things: sections are numbered (`§7.3`), design decisions are `D1`…`D69` (each in the section it
belongs to; `D54`…`D68` were added by draft 2 and `D69` by draft 3; the numbers `D44` and `D60` are not used), the owner's open decisions are
`O1`…`O18` (§16), things left out are `X1`…`X14` (§17), phases are `P0`…`P6` (§15), with `P0` and `P2` each in two parts.

---

## 1. Goals and constraints

### 1.1 What the owner asked for (the brief)

1. Full screens in the style of modern multiplayer games, not a box over the local setup.
2. A first page: **Play Local** or **Play Online**. Local is the setup screen as it is. Online is a complete menu.
3. What is online only (goals, rankings, friends, account) is never shown outside the online side.
4. Signed in, the game never asks for the player's name.
5. A room is made inside the online side (map, teams and rules chosen there), and making it enters a **lobby**: alone at
   first, players gather, the match starts when they are there and it is started. Nothing counts down before that. No
   endless loading wheel.
6. Find rooms, make a room, join by code, friends (requests by account name and by email), invites to a lobby, goals,
   rankings.
7. Later: allies (four teams as two against two). The lobby and the protocol must not need redoing for it.
8. Already decided: solo matches against the computer count for goals and experience only when played through the
   server, never for rankings; boons only in matches that are not ranked; daily resets at 00:00 UTC; the word "Boon"
   stays; hosting comes last; a local match never goes through the server silently.
9. Solid, robust, secure, modern, intuitive, appealing.

### 1.2 Constraints from the project

- Determinism and lockstep by inputs stay as they are (`src/net/lockstep.ts`, `src/sim/`). The server keeps simulating
  every match itself.
- Performance first. Anything a match can show is compiled in the map's warm-up; a lobby must not add a stall at Start.
- PC demo first. Screens are designed for a desktop browser, keyboard and mouse; they must not break on a phone, but
  phone layouts are not part of this plan.
- A small indie game with few concurrent players. One Node process, one SQLite file. No design that needs a crowd to
  work (see §6).
- Original names only. Mechanisms are taken from the genre; no names, modes or wording of other games.
- Layer rules hold: `src/net/` imports only `game/`, `sim/`, `terrain/`; `src/game/` knows nothing of the network.

### 1.3 Principles of this plan

- **The lobby is the waiting room.** Every wait before a match happens in a lobby where the player can do something
  (pick a creature, invite, read who is there). There is no screen that only spins.
- **One pool of rooms.** Quick play, the room browser, codes, links and invites all lead into the same rooms. A small
  player base is never split between a queue and a list.
- **The server decides, the client shows.** Every rule in this document is enforced by the server; the client only
  hides what would be refused.
- **Small snapshots, not deltas.** A lobby's state is under 2 KB. The server sends it whole on every change.
- **Fail to a named screen.** Every failure ends on a screen that says what happened and has one obvious way on.

### 1.4 Words (one word for one thing)

| Word | Means |
|---|---|
| **Player level** | 1 to 50, from all the experience the server gave an account. Shown on the player card. Never called just "level". |
| **Creature level** | An account's level with one species (the server's, online) or the local profile's (in Local, where it is called "local creature level"). It opens passives and the second special. |
| **Levels on / off** | A room's option: whether creature levels apply in its matches. |
| **Room** | The thing with a code that players are in, from its making to its closing. |
| **Lobby** | A room's state before a match, and the page that shows it. |
| **Seat** (slot) | A team's place in a room. |
| **Member** | Someone connected to a room, seated or not. |
| **Host** | The member who may change the room. |
| **Casual / Ranked** | A room's kind. Ranked is rated. |
| **Mode** | How teams stand to each other. Shown as "1 v 1" for two teams, "Free for all" for three or four; later "2 v 2", "Co-op". In data: `ffa`. |
| **Solo room** | A room with one player and the computer on the other seats, played on the server. |
| **Guest** | A player with no account. |
| **Boon** | A temporary bonus a goal gave, for some matches that are not ranked. |

---

## 2. What exists today (read from the code)

### 2.1 Server (`server/`)

- `index.ts`: one HTTP server and one `ws` server on `PORT` (8787). `maxPayload` 256 KB. Sweeps rooms that nobody has
  been in for 30 minutes. A 100 ms pulse drives the rooms' clocks. No origin check on the WebSocket, no limit of
  connections, no rate limit of messages, no heartbeat.
- `room.ts`: `Lobby` (a registry of rooms by code; not a lobby in the sense of this plan) and `Room`.
  - A room is created with a **complete `MatchSetup` sent by the client** (`create`), cast without validation of its
    fields (map size, seed, teams, tuning changes).
  - A seat per team (2 to 4). Computer seats are the server's from the start (a solo room). The first seat is the
    maker's.
  - The match **starts by itself when the last seat is taken** (`sit` calls `start`). There is no lobby phase, no
    ready, no host role, no kick. Until then the client shows a wheel and the code.
  - In the match: lockstep, each batch only from the seat whose turn it is, checkpoints compared, stand-in by the
    computer for a seat gone 10 s or silent 12 s (beyond its reading and pause allowances), a 90 s loading allowance,
    seats that come back with a token, goals told as they are reached, results kept and rated at the end.
  - A room plays **one match**. Its per-match counters are fields of the room. After the end the clients leave.
  - Ranked rooms: the maker and every joiner need a confirmed account, one seat per account, tuning forced to shipped
    values. Levels still apply in ranked (the server's growth for each account).
  - A guest's growth and bug names are taken from what the client brings.
- `api.ts`: accounts (name + email + scrypt password, or Discord), sessions (30 days, a bearer token, kept hashed),
  email confirmation and password reset by links that only lead back to allowed origins, profile, rankings, a
  player's public page, matches, goals, look, admin settings, `GET /api/rooms`. CORS is `*` (no cookies are used).
  Rate limits: 12 tries a minute per address on the sign-in routes, 3 unconfirmed accounts a day per address.
- `results.ts`, `goals.ts`, `glicko.ts`, `store.ts`, `config.ts`: results, Glicko-2 ratings overall and per species,
  a daily cap of rated games against the same player, experience, goals, rewards, boons, server settings.

### 2.2 Client

- `src/net/`: `protocol.ts` (`PROTOCOL = 1`), `lockstep.ts`, `client.ts` (`NetClient`), `account.ts` (HTTP client),
  `accounts.ts` (shared validation rules).
- `src/ui/online.ts`: `OnlineBox` (a dialog over the setup screen: name field, ranked and listed checkboxes, "Make a
  room" from the local setup, join by code, list of rooms, buttons to Goals, Rankings, Account), `waitingBox`,
  `OnlineStatus` (the line over an online match).
- `src/main.ts` (4031 lines, one module with top-level `await`):
  - `?room=CODE` is a **page load**. `enterRoom` runs before the terrain and the stage exist; `online` is a constant
    for the life of the page. Making or joining a room sets `location.href`; leaving a room does too.
  - A local match starts **in the page**: the menu already has the map generated, meshed and warmed under it
    (`canStartMatch`), and a map change in the menu goes through the generate worker.
  - The session token is kept in the client's data (`data.settings`, IndexedDB) and sent inside `create` and `join`.
  - Goals and Rankings are `.page` overlays; the account is a tab of the settings page, together with the names the
    player gives its bugs.
- `scripts/online-e2e.ts`: the room server plus a headless Chrome per seat, each played by the computer (`?bot=`),
  with a leave-and-return variant.

### 2.3 Weak points found while reading (fixed by this plan; each is referenced later)

| # | Finding | Where fixed |
|---|---|---|
| W1 | `create` accepts any `MatchSetup` from the client; the server then generates that map. A hostile setup can stall or exhaust the server. | D31, §11.3 |
| W2 | No message rate limit, connection limit, handshake timeout or heartbeat on the WebSocket. | §11.6 |
| W3 | No rate limit on `join`: a four-character code of a private room can be searched for. | D46 |
| W4 | Per-address limits use `req.socket.remoteAddress`: behind the reverse proxy that is the proxy's address for everyone. | D47 |
| W5 | Sign-up answers "that email has an account": it reveals whether an email is registered. | D49 |
| W6 | `forgot` awaits the mail only when the account exists: the answer's time reveals it. | D49 |
| W7 | `scryptSync` runs on the event loop: sign-in attempts stall every room for their duration. | D50 |
| W8 | A guest's name is any 24 characters, unchecked: a guest can show an account's name. | D8 |
| W9 | The session token travels in every `create` and `join`; there is no notion of a connection's identity. | D28 |
| W10 | A room cannot play a second match; its counters are per room. | D30 |
| W11 | A guest's growth is whatever the client brings. | D17 |
| W12 | Casual rooms take the maker's changed tuning (119 settings): goals and experience can be farmed with it. | D32 |

---

## 3. The player's journey

```
Home ──► Local setup ──► match ──► end screen ──► Local setup
  │
  └────► Online gate (first time, or signed out) ──► Hub
                                                      ├─ Play ──► Lobby ──► countdown ──► loading ──► match ──► results ─┐
                                                      │              ▲                                                   │
                                                      │              └──────────────── back to lobby ◄───────────────────┘
                                                      ├─ Goals
                                                      ├─ Rankings
                                                      ├─ Friends
                                                      └─ Account
```

All screens are DOM over the game's canvas, which keeps showing the 3D menu layer (the map at rest, the fighters).
There is **one page load** for the whole journey (D52). `Esc` and the browser's Back go one screen back; where that
would leave a room, the game asks first.

### 3.1 Home

Shows: the game's title, two large choices and a small row.

| Control | Does |
|---|---|
| **Play Local** | Opens the local setup screen as it is today (less its "Go Online" button, see §13.5). |
| **Play Online** | Opens the online side: the gate (§3.2) if nobody is signed in and no guest name is kept, else the hub. In a build with no server it is not a way in (D58). |
| Settings (gear) | Sound, keys, camera, display. No account here (D2). |
| Mute | As today. |

- D1. **Home is the first screen.** It replaces the setup screen as what a visitor sees. `?play=1`, the debug cameras
  and `?perf` still skip all menus. `?room=CODE` skips Home and goes to the online side (§3.9).
- D2. **Nothing of the server appears on Home or in Local.** No account, no goals, no rankings, no sign-in state, no
  request to the server. The game is fully usable with no server at all, as it is today.
- The 3D layer: the default map and two fighters, as the setup shows today. No connection is opened on Home.
- D58. **Whether there is an online side is a fact of the build, known with no request.** The build carries the
  server's address (`VITE_ONLINE_SERVER`, read by `serverUrl`). The rule, in order: `?server=` in the address, **only where D69
  allows it**; else the build's address; else, **in development only** (`import.meta.env.DEV`), this host on port 8787
  as today, so `npm run dev` with `npm run server` reaches Play Online on localhost with nothing to set; else there
  is no online side. A production build with no address shows Play Online **disabled, with one line: "Online play is
  coming soon."** (O15). It is never a button that leads to an error. (In development with the server not started,
  the hub's "does not answer" state of §3.3 is the right answer: a developer wants to be told.)
- D59. **Default focus on Home.** A visitor with no kept data: Play Local. Afterwards: the choice made last time
  (kept in the client's data). Never Play Online when D58 says there is none.

### 3.2 Online gate (only when needed)

Shown when Play Online is pressed and there is neither a valid session nor a kept guest name.

| Control | Does |
|---|---|
| **Sign in** | Name and password, or Discord if the server offers it. Then the hub. |
| **Create an account** | Name, email, password. Then the hub, with a notice to confirm the email. |
| **Play as a guest** | Asks for a name **once**, says in one line what a guest does not get (no goals, no experience, no rankings, no friends). Then the hub. |
| Back | Home. |

- D3. **Signed in, a name is never asked for.** The name field exists only in "Play as a guest" and in "Create an
  account". A session that is still valid goes straight to the hub. A guest's name is kept in the client's data and
  not asked for again; the guest changes it on the Account page.
- D4. **A guest is a first-class casual player**, not a wall. A friend who opens a link must be in the lobby in two
  clicks (name, join). What a guest may do is in §11.2.

States: server not reachable (the gate still shows, with "The game server does not answer" and Retry; guest play needs
the server too, so there is nothing to continue to); a link from an email (`#confirm=`, `#reset=`) opens the Account
page of the hub directly, as the settings tab does today.

### 3.3 Hub (the online side's frame)

A full screen with three fixed parts and one changing page.

- **Top bar**: Back (to Home; asks first if in a lobby), the **player card** (§8.1), the connection light (connected,
  reconnecting, offline; the round-trip time on hover), the Friends button with a count of friends online and a dot
  for pending requests and invites.
- **Side menu**: Play, Goals, Rankings, Friends, Account. A guest sees Goals and Friends with a lock and one line
  ("with an account"); pressing them opens the sign-in pane, it does not open an empty page.
- **Page**: the chosen entry.
- **Notices**: toasts at the bottom right (an invite, a friend request, a goal done, "signed in elsewhere"). An invite
  toast has Join and Dismiss.

Entering the hub opens the connection (§10.2) and keeps it for as long as the player is on the online side.

- D57. **The hub's frame stays around the lobby.** A room is not a closed screen: it is a page of the hub (**Room**,
  the first entry of the side menu while the player is in one). While the player is on any other page (Goals,
  Rankings, Friends, Account, the look editor), a **room bar** stays under the top bar: "Room K7QF · Tower Case ·
  1/2 · waiting for players  [Return]", with the player's own Ready button on it. The Play page, in a room, shows the
  room's card in place of the tiles ("You are in room K7QF: Return, Leave").
  - Browsing never takes Ready back; only the rules of D20 do.
  - The player is called back by a sound, a toast and the tab's title ("(1) Ana joined · Bugs in the Box") when
    someone joins, when everyone is ready (the host), when the countdown starts (everyone: the router then shows the
    Room page by itself), and when the host changes an option (Ready was taken back).
  - Back in the top bar goes to Home and asks first, as leaving the online side leaves the room.

Hub states:

| State | What the player sees |
|---|---|
| Connecting | The frame at once, the page as a skeleton, "Connecting…" by the light. No blocking wheel. |
| Server not reachable | In the page: "The game server does not answer." Retry (also retried by itself after 1, 2, 4, 8, then every 15 s), Back to Home. In development the line adds `npm run server`. |
| Connection lost (was connected) | A bar under the top bar: "Connection lost. Reconnecting…". Pages stay readable; actions that need the server are disabled. |
| Version mismatch | A blocking pane: "The game was updated. Reload to play online." One button: Reload. Local play is offered as the other way out. |
| Session ended (expired, or signed out elsewhere) | A **blocking pane**, never a silent fall: "You were signed out." Two buttons: **Sign in again**, and **Continue as a guest (no experience, no goals, no rankings)**. The guest's name is the kept guest name, or asked once if there is none; it is never the account's name (D8 forbids it). What happens to a seat is in D61. |
| Signed in from another tab or device | "This account is now playing in another window." Buttons: Play here instead, Home. |
| Server full | "The server is full. Try again in a moment." Retry. |
| Server about to restart | A bar: "The server restarts in N minutes. Matches that are not over by then are lost." No new match can start in the last minutes (D45). |
| Banned | "This account cannot play online." and the reason, if one was given. |

### 3.4 Play page

The default page. Top to bottom:

0. A line of truth: **"7 players online · 2 rooms waiting"** (D55). With nobody else: "You are the only one online
   right now."
1. Three large tiles.

| Tile | Does |
|---|---|
| **Quick Match** | A switch Casual / Ranked, then one button. Puts the player in the best open room, or makes one (§6.2). Always ends in a lobby. On Ranked the tile says when no rated opponent is left today ("Everyone online has played you 3 times today: a match now would not be rated", from `rankings.sameOpponentDaily`). |
| **Make a Room** | A small pane with only the two things that must be right before the room exists: **who may join** (public, friends, private) and **Ranked**. Then Create, into the lobby with default options. Map, teams and rules are chosen in the lobby. A room meant for friends is therefore never listed first. |
| **Solo against the computer** | Makes a private room with the computer on the other seats and enters its lobby. The tile says: "Played on the server: counts for goals and experience, not for rankings." (O6) and shows the day's cap ("Experience against the computer today: 300 / 500", O7). An account with no online match yet sees "A good first match" on this tile. |

2. **Join by code**: one field and a button, always visible. Four characters; lower case is raised; characters that
   are not in the code alphabet are dropped as typed (as today).
3. **Rooms**: the list of rooms that wait for players (§6.3), kept up to date by the connection, with filters (All,
   Casual, Ranked) and a row per room. A row's Join enters the lobby.
4. A strip **Today**: the three daily goals with their progress and "resets in 5 h 12 min (00:00 UTC)", and the boons
   in effect. Guests see one line that says what an account adds.

States: no rooms ("No room is waiting right now. Make one: it shows here, and your friends can join it."), the list
loading (skeleton rows), nobody to meet (§6.2), the code not found ("No room with that code. It may have started or closed."), the room full
("That room is full." with Watch offered once spectators exist), the room locked, kicked earlier from it, ranked
without a confirmed account (the tile explains and links to the Account page), already in a room in another window.

### 3.5 Lobby

Section 4 is the lobby's full specification. In short: the hub's **Room** page (D57), inside the hub's frame, with
the room's options on the left, the seats across the middle (each seat a card with its player, creature, special and classes), a list of who is there and quick
chat on the right, and at the bottom the room's code and link, Invite, Ready, and for the host Start. Behind it, the
3D layer shows the room's map and a fighter for each seat.

### 3.6 Countdown and loading

- **Countdown** (3 seconds, after the host starts it, D21): "Starting in 3…" over the lobby (a player on another hub
  page is brought to the Room page). The host may cancel; a
  player who leaves or takes Ready back cancels it. Controls of the options are frozen.
- **Loading**: the menu's colours close and rip open over the match, as a local match starts today. Normally the map
  is already generated, meshed and warmed, because the lobby showed it (D53): loading is the rip and nothing else. A
  machine that is still warming shows "warming up the box" with each seat's state (ready, loading) and waits. A seat
  that is not loaded after 90 s is played by the computer until it is (as today, `LOAD_MS`).

### 3.7 Match

As today, with these differences:

- The online line shows the room, whose turn it is and who is waited for (as today). Names carry their colour.
- The pause box's Leave says what leaving means: in a ranked match "You lose this match and rating; the other player
  wins at once" (D64); in a casual one "The computer plays your team; you can come back while the match lasts." Then it leaves to the hub.
- Quick chat (§4.11) is available. An invite or a friend request that arrives shows as a count on a small badge, not
  as a toast, while a match is played.
- Connection lost: the line says "Connection lost. Reconnecting…" (as today), the client retries with back-off, and
  on return it catches up from the room's inputs. If the room is gone (server restart): "The match was lost: the
  server restarted. It does not count." and Back to the hub.
- Out of step (a desync): only the client that differs from the server is told ("Your game went out of step:
  catching up…"); it plays the match again from the server's inputs and goes on. The match stands for everyone
  (D36). Only when the server itself differs from every client is the match void: "This match hit a fault of the
  game and does not count. It was reported."

### 3.8 Results

The end screen of today, extended:

- Places, the numbers of each side, the experience gained, the goals that moved (with what a finished one gives), the
  rating before and after in a ranked match, boons that were spent. (All of this is already sent in `result`.)
- **Back to the lobby** (the main button): the same room, the same players and options, everyone not ready, a new
  seed (D25).
- **Leave**: to the Play page.
- After a match begun with "Play the computer now" (D56): **Look for a player again** beside Back to the lobby. It
  makes the room public and `auto` again with its seat open, which is what the player first asked for.
- A line per other player: Add friend (if not one), Block, Report.
- **A guest's results tell the truth** (D65, O17): "This match is worth 120 experience. Create an account, or sign in, and it is yours, with any goals it moves."
  Signing up or in from there counts that match for the account (D65). Nowhere does the game tell a guest that an account "keeps" progress the guest does not have.
- If the room closed meanwhile (everyone else left and the room was swept), "Back to the lobby" becomes "Make a room
  like this one".

### 3.9 Links

- `?room=CODE` opens the online side and joins that room's lobby (through the gate if needed). If the room is in a
  match and the visitor has a seat there (a token or the same account), the visitor goes back into the match.
  Otherwise: "That match has started." with Watch (once spectators exist) and Back.
- `?server=` is honoured only in development, or for a server the build lists (D69); anywhere else it is ignored
  and the game says so once ("This link names another server. It was not used."). `#session=`, `#confirm=`,
  `#reset=` keep their meaning and open the hub's Account page.
- D5. **The address does not change while moving through the menus**, except that being in a room puts `?room=CODE`
  in it (so the address bar is the invite link, and a reload comes back to the room). Back and forward work through
  `history.pushState` with a state object, not through paths or the hash (the hash is taken by the links above).

---

## 4. The lobby

### 4.1 Roles

| Role | Who | May |
|---|---|---|
| **Host** | Exactly one member. The maker at first. | Everything a player may, plus the room's options, the seats, kick (not in ranked, D63), lock, pass the host role, Start. |
| **Player** | A member in a seat. Account or guest. | Pick its own creature, special, classes; Ready; quick chat; invite (if the host allows); leave. |
| **Guest** | Not a role: a kind of member (no account). | The same as a player, within §11.2. Shown with a "guest" mark. |
| **Spectator** | A member with no seat. **Later (P6).** | Watch, quick chat in the lobby only. The data model has it from the start (D7). |
| **Computer** | Not a member: a state of a seat. | Nothing. The host sets its skill, creature, special and classes. |

- D6. **The host is a member, not a seat.** The host role does not depend on sitting in the first seat.
- D7. **Members and seats are two lists.** A room has `members` (who is connected to the room) and `slots` (the
  teams). A slot points at a member, or is open, closed, or the computer's. This one separation is what later allows
  spectators and allies without a new protocol.

### 4.2 Seats (slots)

A room has 2 to 4 slots, one per team, in the order of the sides (Red, Blue, Green, Gold: `game/sides.ts`).

| Slot state | Meaning | Who sets it |
|---|---|---|
| `open` | Waits for a player. | The host; also by a player leaving. |
| `player` | A member sits here. | The member (sit, move to an open slot); the host (swap two slots). |
| `computer` | The server plays it, at a skill (easy, normal, hard). | The host. Not in a ranked room. |
| `closed` | Not in the match. | The host. A closed slot lowers the number of teams; at least two slots stay not closed. |

Each slot also carries what it plays: `species`, `special`, `classes` (a class per bug), and `side` (D40).

- A joiner takes the first open slot. In a room with no open slot the join is refused as full (until spectators).
- A player may move to another open slot. The host may swap any two slots (to arrange the turn order).
- D8. **Names shown in a room.** An account shows its account name with its look (§8.1). A guest shows the name it
  chose, checked by the same rule as account names plus the word list (D48), with a "guest" mark; a guest's name may
  not equal an existing account's name (case ignored): the server answers "that name belongs to an account" (names
  are public on the rankings, so this reveals nothing new). Fixes W8.

### 4.3 Who may change what, and when

In the `lobby` state:

| Thing | Host | Player (own seat) | Notes |
|---|---|---|---|
| Map (scenario) | yes | no | Ranked: nobody; the server draws it (D35). |
| Another seed of the map ("Shuffle") | yes | no | The seed is always the server's (D33). |
| Number of teams (open, close a slot) | yes | no | Ranked: fixed at 2 (O3). |
| Bugs per team, turn time, wind, boxes | yes | no | The values the local setup offers. Ranked: the preset (D34). |
| Levels on or off | yes | no | Ranked: see O2. |
| Ranked | yes, if the room qualifies | no | §6.4. Turning it on applies the preset and shows what it changed. |
| Who may join (public, friends, private), Locked | yes | no | §4.7. |
| Computer in a slot, its skill and picks | yes | no | |
| Own creature, special, classes | yes (own) | yes | Changing a pick takes Ready back (D20). Ranked: hidden from the opponent (D62). |
| Ready | not needed (D19) | yes | |
| Swap seats, kick, pass host | yes | no | Ranked: no kick, no swap (D63, D37). |
| Quick chat, invite | yes | yes | Invite: if "players may invite" is on (default on). |

- D9. **Each player picks its own team** (creature, special, classes). The host never picks for a player. This answers
  the lead engineer's first open question.
- D10. **Two teams may be the same creature.** Teams differ by side colour, as locally.
- D11. **Any change of the options by the host takes every player's Ready back**, except the changes that cannot hurt
  a player who agreed: who may join, Locked, "players may invite". The lobby shows a short line of what changed
  ("Turn time: 30 s → 45 s") so that nobody agrees to rules they did not see.
- In `countdown`, `loading`, `match`: nothing of the above can change. Messages that try are refused with `state`.

### 4.4 Ready and Start

- D12. **Nothing counts down until the host presses Start.** There is no timer that starts a match in a hosted room.
- D13. **Start is enabled when**: at least two slots are not closed; no slot is `open`; every slot that is `player`
  is Ready (the host's own seat does not need it); every member's client reports the same game build (it always does:
  §10.6). The Start button says why it is disabled ("Waiting for Blue to be ready", "Close the empty seat, or give it
  to the computer").
- D14. **An empty seat blocks Start.** The host closes it or gives it to the computer. One click each, on the seat.
- D15. **The solo room** (one player, the rest computers) has no Ready: its Start is enabled at once.
- D16. **Rooms made by Quick Match have no host on purpose** (the role exists, but nobody chose to be it). In such a
  room (`auto` is true) the match starts when the room is full and the last player presses Ready; each player's Ready
  is their Start. There is still no timer. The host of an `auto` room can press Start as in any room, and can turn
  `auto` off by changing any option.
  - **An `auto` room's defaults** (server settings, `quick.*`): casual: public, 2 teams (1 v 1), the map drawn by the
    server, 3 bugs a team, 30 s a turn, wind Windy, boxes on, **levels off** (O18: a first match against a person
    must not be against their creature level); ranked: the ranked preset (D34).
  - D56. **Alone in a casual `auto` room, the player may always play at once**: a visible button on the open seat
    and by Ready, **"Play the computer now"**, with its line: "Counts for goals and experience, not for rankings."
    It makes the open seat a computer (normal), the room private, and starts. The player waits as long as they
    choose to, and no longer (O16).
- D17. **Levels.** With levels on, an account plays with the growth the server keeps for it (as today:
  `Results.growthOf`), and a **guest plays at level 1** with no passives (fixes W11). With levels off, nobody has
  growth (`growth` is absent, as today's "equal").
- D18. **Boons** apply as today: only the server gives them, never in ranked. The lobby shows each player's boons in
  effect on their seat card in a casual room, so that the others see them before agreeing.
- D19. **The host does not press Ready.** Pressing Start is the host's Ready.
- D20. **Ready is taken back** when the player changes a pick, when the host changes an option (D11), when a slot's
  player changes, and after every match.
- D21. **Countdown: 3 seconds**, started by Start (or by the last Ready in an `auto` room). It exists so that a
  player can still say "wait": taking Ready back, leaving, or the host's Cancel returns the room to `lobby`. It is
  the only countdown in the lobby and it starts only by a person's action (D12).

### 4.5 The host leaves

- D22. **The room survives its host.** If the host leaves, or its connection is gone for 30 s in the lobby, the host
  role passes to the member who has been in the room longest, accounts before guests. Everyone is told ("Ana is the
  host now"). If nobody is left, the room closes.
- In a match the host role matters to nothing; it is passed on when the room is back in the lobby if the host is not
  there.
- The host may pass the role to a member on purpose.
- In a **public** room, a host who does nothing for 60 s while everyone else is ready is asked once, alone ("Everyone
  is ready. Start the match, or the host role passes on."), and 30 s later loses the role to the next member. This
  is one of the two person-timers of D66 (O13).

### 4.6 Kick

- Host only, lobby only (not in countdown, loading, match). The kicked member goes to the Play page with "The host
  removed you from the room."
- A kicked member cannot join that room again while it exists: by account, or for a guest by its guest key alone.
  The address is not used for a kick (two players in one house share it); only when kicked guests come back with new
  guest keys from the same address twice is that address refused for that room.
- D63. **No kick in a ranked room**, and no swap of seats. A ranked host cannot choose its opponent: whoever joins
  plays, or the host leaves. The lobby of a ranked room does not show ratings before Start (they show in the
  loading step and on the results). A name can still be looked up on the public rankings; the game does not help.
- There is no kick in a match: the stand-in rules cover a player who is gone or silent. There is no vote-kick (X6).
- A kick is logged with the room, the host and the target (for reports).

### 4.7 Who may join; lock

- D23. **Three visibilities**: `public` (in the list, in Quick Match, by code), `friends` (not in the list; the
  host's friends see "Join" on the host in their friends list; by code), `private` (only by code, link or invite).
  The default for Make a Room is `public` (O5); for the solo room it is `private`.
- **Locked** (any visibility): nobody new may join, not even with the code. A member who lost its connection may
  still come back. Locked is turned on by itself when a match starts and off when the room is back in the lobby
  unless the host had locked it.
- The code is always shown in the lobby with Copy code and Copy link. In a public room on a stream or a recording
  the host may hide it (a toggle that only changes what is drawn).

### 4.8 Away from the keyboard

- A member whose connection is lost keeps its seat for **60 s** in the lobby, shown as "reconnecting". Then the seat
  opens (in a ranked or `auto` room) or stays the member's until the host frees it (a private room: friends wait for
  each other).
- In an `auto` room, **and in every public ranked room**, that is full, a player who is not Ready after 90 s is asked "Still there?" and after 30 s more is
  moved out to the Play page. In hosted casual rooms nobody is removed by a timer: the host kicks. A ranked room has no kick (D63), which is why
  the rule covers it: without it a member who never readies would hold a public ranked room. The member's row also
  has **Block** (the two are then never put together again by Quick Match). This is the second person-timer of D66
  (O13); if the owner chooses no timers, Block and leaving are what is left.
- D66. **The two person-timers** (the idle public host of §4.5, and "Still there?" here) exist so that one absent
  person cannot hold others in a public room for ever. They run only in public rooms, only when everyone else is
  ready, and only against one person. **No ticking number is ever shown to the room**, and none to the person
  either: they get a plain question with a button ("I am here"), a sound and the tab's title. The others see at most
  "Blue is away". They do not start a match, so D12 holds; but they are timers before a match that remove a person,
  which the brief's point 5 may be read to refuse. The alternative (no timers at all: the others leave when they
  tire of waiting, and the room list makes that cheap) is O13.
- A room in the lobby where nothing happened for **20 minutes** (no message other than heartbeats) shows "Is anyone
  here?" to its members; with no answer in 2 minutes it closes ("The room was closed: nobody was there").
- In a match: as today (10 s gone, 12 s silent beyond the allowances, then the computer plays the seat until its
  player is back).

### 4.9 After a match

- D24. **A room plays any number of matches.** When a match ends the room goes to `results`, then back to `lobby`
  (§10.1).
- D25. **Back to the lobby keeps everything but the seed and Ready.** Same members, seats, picks and options. The
  server draws a new seed (and, in ranked, a new map), so that the lobby's background becomes the next match's map
  while the players are still reading the results.
- A member still on the results screen is shown in the lobby as "reading the results". A member who does not come
  back within 3 minutes of the end leaves the room.
- A seat whose player left during the match (the computer ended it for them) is `open` again in the lobby.
- **Rematch in ranked**: the lobby says before Start whether the next match will be rated. Against the same player
  only the first games of a day are (`rankings.sameOpponentDaily`, as today): "You have played Ana 3 times today:
  this match will not be rated." The server already knows this at lobby time, and the Quick Match tile says it before
  the player even looks (§3.4).

### 4.10 Sizes

| Limit | Value |
|---|---|
| Teams (slots) | 2 to 4 (`MAX_TEAMS`) |
| Members of a room | 4 players now; 4 spectators more later (8 in all) |
| Rooms a connection may be in | 1 |
| Connections per account | 1 (a newer one replaces the older, §11.2) |
| Bugs per team, turn time, wind | What the local setup offers today |

### 4.11 Chat

- D26. **Quick chat only, no free text.** A member sends one of about 24 fixed lines ("Ready when you are", "Good
  game", "Nice shot", "One more?", "Wait a moment", "Change the map?"…) and a few emotes. The lines are data in the
  client and travel as an id. Lobby and match (O4).
- Why: free text needs moderation, reports that someone reads, filters in several languages, and care for minors. A
  small team cannot do that well, and bad chat is the fastest way to lose new players. Friends who want to talk have
  a voice chat already.
- Limits: 1 line each 2 s, 10 a minute, per member. Each player may mute any member (client side) and "mute all"; "mute all" is remembered from match to match.
  A blocked player's lines are never shown.
- What this leaves as the only user-written text that others see: **account names, guest names and bug names**.
  All three pass the same checks (D48).

---

## 5. Lobby screen layout (for the designer)

```
┌ Back   ROOM K7QF  [Copy link]  Casual · Public · Tower Case                       player card   ● 23 ms ┐
├──────────────┬──────────────────────────────────────────────────────────┬───────────────────────────────┤
│ ROOM         │   RED                BLUE               GREEN     GOLD   │ IN THE ROOM                   │
│ Map      ◄ ► │ ┌──────────────┐  ┌──────────────┐  ┌─────────┐ ┌──────┐ │ ★ Ricardo (host)              │
│ Shuffle      │ │ Ricardo  ★   │  │ Ana    READY │  │ + open  │ │closed│ │   Ana            ready        │
│ Teams    ◄ ► │ │ Ants  lvl 4  │  │ Spiders lvl 2│  │ [close] │ │[open]│ │                               │
│ Bugs     ◄ ► │ │ special ◄ ►  │  │ Web Bow      │  │ [comp.] │ │      │ │ QUICK CHAT                    │
│ Turn     ◄ ► │ │ classes ...  │  │ classes ...  │  │ [invite]│ │      │ │ Ana: Ready when you are       │
│ Wind     ◄ ► │ └──────────────┘  └──────────────┘  └─────────┘ └──────┘ │ [lines…]                      │
│ Levels   on  │                                                          │                               │
│ Ranked   off │              (the 3D fighters stand above the cards)     │                               │
│ Who joins ▾  │                                                          │                               │
│ Locked   off │                                                          │                               │
├──────────────┴──────────────────────────────────────────────────────────┴───────────────────────────────┤
│ [Invite friends]                 Waiting for Green: close the seat or give it to the computer   [START] │
└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- This is the hub's Room page: the hub's top bar and side menu are around it (D57); the first line of the drawing is
  the hub's top bar with the room's header in it.
- A non-host sees the left column as text (no steppers) and **READY** in place of START.
- While the player waits alone, the right column shows a **controls card** (move, aim, charge, weapons, the special)
  until someone joins; an account with no online match yet sees it in every lobby until its first match ends.
- In a ranked room the opponent's card shows the player and "picking…" or "ready", not the creature (D62).
- The player's own seat card has the same pickers as a team card of the local setup (the components are shared, §13.3).
- The options column and the seat cards are the same components as the local setup's (§13.3). Make a Room's own
  pane has only "who may join" and Ranked (§3.4).

---

## 6. Matchmaking

### 6.1 Recommendation for a small player base

- D27. **Both a room browser and Quick Match, over one pool of rooms.** No separate queue.

Why not a queue alone: a queue hides how many people are there. With five players online a queue is a wheel that
never ends, which is exactly what the owner refuses. A list of rooms shows the truth and lets a player choose to wait
in a room that others can see. Why not a browser alone: a new player wants one button.

### 6.2 Quick Match (mechanism)

Input: Casual or Ranked. The server, in one step:

1. Looks for rooms in `lobby` that are `public`, not locked, of that kind, with an open slot, whose host and members
   the player has not blocked and is not blocked by, from which the player was not kicked, and which the player did
   not leave in the last 5 minutes.
2. Picks the fullest; among equals the oldest. In ranked, among rooms that qualify, the one whose host's rating is
   nearest.
3. If there is none, makes a `public` room with the default options (ranked: the preset), `auto` on, the player as
   its host, and puts the player in it.

Either way the player is **in a lobby**. If the player made the room, the lobby says: "Your room is listed. The next
player who looks for a match lands here." with Invite friends beside it, and the player can already pick a creature
or change the options. A sound plays and the tab's title changes when someone joins.

Landing in a **hosted** room (not `auto`), the lobby marks what differs from the standard rules ("Not the standard
rules: 5 bugs a team · 60 s a turn · levels on") in one line over the options, so that nobody agrees blind.

**Nobody there** is a named state, not an endless wait (the brief's point 5 is about waiting, not only about wheels):

- D55. **The server says how many are there.** The list pushed to the Play page carries `online` (connections on the
  online side) and `waiting` (public rooms in the lobby); the Play page and an `auto` room's lobby show them.
- Casual, alone: "You are the only one looking right now." with the ways on, as buttons: **Play the computer now**
  (D56), **Invite friends**, **Keep waiting** (the room stays listed; the player may browse the hub meanwhile, D57).
- Ranked, alone: "Nobody is looking for a ranked match right now." with: **Wait here** (the room stays listed, the
  room bar follows the player through the hub), **Switch to Casual** (the room becomes a casual `auto` room in
  place), **Invite a friend to a ranked match**. A ranked room never offers the computer.

There is no skill window that widens over time and no estimated wait: with a few players they would be fiction (X4).

### 6.3 Room browser

A row shows: the host's name with its look, the map, the mode ("1 v 1" for two teams, "Free for all" for more), teams taken of teams for players
(for example 1/2), bugs per team, turn time, Casual or Ranked, a mark if the computer plays seats, and how long the
room has waited. Sorted: rooms with friends in them first, then fullest, then newest. Only `public` rooms in `lobby`
with an open slot. At most 50 rows.

The list comes over the connection (the client subscribes while the Play page is open; the server pushes at most one
list each 2 s). `GET /api/rooms` stays for tools and for a page with no connection.

### 6.4 Ranked and casual

| | Casual | Ranked |
|---|---|---|
| Who | Anyone, guests too | Accounts with a confirmed email (as today) |
| Options | The host's | **The ranked preset**, the server's (D34) |
| Map | The host's | **Drawn by the server** from every map, a new one each match (D35) |
| Teams | 2 to 4, computers allowed | 2 players, no computers (O3) |
| Seats and first turn | As seated | **Drawn by the server** at Start (D37) |
| Levels | The host's choice | O2 |
| Boons | Yes | No (as today) |
| Tuning | Shipped (D32) | Shipped (as today) |
| Rated | No | Yes: Glicko-2 overall and for the species played (as today) |
| Leaving | The computer plays on; no penalty | The match ends at once: the leaver loses, the other wins (D64) |
| Picks | Seen by all as they are made | Hidden until the match starts (D62) |
| Kick, seat swap | Yes | No (D63) |
| Ratings in the lobby | n/a | Not shown before Start (D63) |
| Goals and experience | Yes (accounts) | Yes (accounts) |

- D34. **The ranked preset** is a set of server settings (`ranked.bugs`, `ranked.turnSeconds`, `ranked.wind`,
  `ranked.boxes`), by default the shipped defaults of the local setup. A ranked lobby shows them greyed, with "Ranked
  rules" over them. The host of a ranked room chooses nothing about the match; each player chooses only its team.
- D35. **In ranked the server draws the map** when the room is made and again after each match. Players see it in the
  lobby (it is the background). A player who dislikes it may leave before Start at no cost; at this scale that is
  acceptable and simpler than vetoes.
- D36. **The server's simulation is the truth; a client cannot void a match.** (Rewritten in draft 2: the first
  version let a loser erase a loss by sending one wrong checkpoint.)
  - One client's checkpoint differs from the server's, and the server agrees with at least one other client (or
    there is no other client, as in a solo room): **the match stands**, rated and counted for everyone. Only that
    client is told (`desync` goes to it alone, not to the room as today). It starts again from the server's inputs
    (the path a client that lost its place takes today) and plays on. A second difference in the same match: its seat
    is treated as gone (casual: the computer plays it; ranked 1 v 1: it is a leave, D64).
  - The server differs from **every** connected client, and at least two clients agree with each other: a real
    fault of determinism. The match is kept, **not rated, no goals**, flagged for the admin with its record (setup
    and inputs: it can be replayed). Everyone is told (§3.7).
  - The clients differ from the server **and from each other** (no two agree): the server's result stands, rated
    and counted, and every client that differed is counted by D54 and the match is flagged for the admin. Nobody
    can make a void by disagreeing alone, however many disagree.
  - A player whose second difference ends their part of a ranked match is told why, on the results: "Your game went
    out of step twice. The match was ended as a loss for you. If you did not change the game, please report this:
    it is a fault of ours." The other player sees a win by forfeit.
  - D54. **One-sided differences are counted per account.** Three in a week put the account on the admin's list
    (a changed client, or a machine whose arithmetic differs: both are worth knowing).
- D37. **In ranked the server draws who sits where at Start** (so who shoots first is not the host's privilege). The
  loading screen says "You are Blue."
- D38. **Win trading** stays limited by what exists (a daily cap of rated games against the same player, a minimum
  of games before one is listed) plus an **asymmetric** rule for early leaves (rewritten in draft 2: the first
  version made an early leave a free dodge). When a ranked match ends by a leave before `ranked.minTurns` turns (a
  server setting, default 4): **the leaver always takes the full loss**, and the leave counts for the "three leaves"
  rule (§11.4); **only the stayer's gain is withheld** (the stayer's rating does not move; the match is in their
  history as a win). So leaving early never pays, and two accounts cannot feed each other with instant wins.
- D62. **In ranked, picks are hidden until the match starts** (O14). (Rewritten in draft 3: a reveal in the
  countdown could be undone by cancelling it, so it leaked.) The ladder is rated per creature, and visible picks
  would let each player answer the other's without end.
  - The server sends each member the other's slot with no species, special or classes (the server masks it; the
    client cannot peek), through the lobby **and through the countdown**.
  - A member's pick **locks at Ready**; **the host's pick locks at Start** (the host has no Ready, D19). A cancelled
    countdown unlocks nothing that was seen, because nothing was.
  - The picks are revealed by `start`, in the loading step, with the seat ("You are Blue. Ana plays Spiders.").
    From that moment a leave is a forfeit (D64), so seeing the pick can no longer be used.
  - The countdown is cancellable in ranked as in any room (D21): there is no special case.
  - The 3D layer shows the opponent's fighter as a dark shape until the match starts.
- D64. **A two-player ranked match never has to be won against a stand-in.**
  - An explicit leave (`room.leave`, the pause box's Leave): the match **ends at once**. The stayer wins, the
    leaver loses (D38 decides the stayer's gain if it was early).
  - A lost connection: the match **waits** (the clock holds; the stayer sees "Ana lost the connection: the match
    waits for her, up to 60 s"). Each player has 120 s of this in a match. Back in time: the match goes on. Not
    back: it ends as a leave.
  - A connected player who is silent beyond what they may hold the match for: the same wait, then the same end.
  - The computer never plays a ranked seat. The end is the room's, not the simulation's: the kept record ends as
    `left` with its winner, which `MatchRecord` already allows. Casual matches keep today's stand-in.
- D39. **Ranked may be played in private rooms** (two friends who want a rated game). The daily cap is what stops
  abuse. Alternative in O9.

---

## 7. Friends and invites

Friends need accounts on both sides. The requester needs a **confirmed** email (or a Discord account).

### 7.1 Requests

One field on the Friends page: "Account name or email".

- **By name.** The server looks the name up (case ignored). No such name: "No player with that name" (names are
  public). Found: the target gets a request.
- **By email.** The answer is **always the same sentence, after the same work**: "Request sent. If a player uses that
  email, they will see it." Whether or not an account has that email, whether or not it is confirmed, blocked, a
  friend already, or at its limit.
  - Only a **confirmed** email of an account matches.
  - The target sees "Ana found you by your email address" on the request, so they know that accepting tells Ana which
    account is theirs.
  - The requester's list of sent requests shows the email they typed, never a name, until the request is accepted.
  - No match: the request is kept for 30 days as a keyed hash of the email (HMAC with a server secret, never the
    email). If an account confirms that email in that time, the request appears to it.
  - D41. **No email is sent to an address that has no account** (O8). The server must not be a tool for sending mail
    to strangers; it would also harm the sending domain's reputation.
- A request to someone who blocked the requester looks sent and is dropped.
- A request **by name** to someone who already sent one to the requester makes them friends at once. A request **by
  email never does**: it stays a request like any other, answered by a person. (Otherwise A, holding a request from
  B, could type an email and learn from the instant friendship that it is B's.)
- Requests are answered Accept, Decline (silent: the requester is not told), or Block.
- (Added after P5, the owner's wish.) A sender may **cancel** a request it sent, by name or by email: it goes from
  its list, and from the target's. Only its sender may; anyone else's id is "No such request". The answer is the same
  whatever became of the request and whoever the email is of (nobody is looked up). One that was declined stays kept
  (the 30 days still hold), out of the sender's list only.
- (Added after P5.) A friend may be **removed** (Friends page, behind a confirm). The other is not told: they are no
  longer friends at its next fetch, as with Block. Nothing else changes; either may ask again.

### 7.2 Presence

Shown only to friends, in the Friends page and the Friends button's panel:

| Status | Shown as | Extra |
|---|---|---|
| Offline | "Last online 3 days ago" (days, not minutes) | |
| Online | "In the menus" | Invite (if I am in a lobby) |
| In a lobby | "In a lobby · Tower Case · 1/2" | Join, if the room is `public`, or `friends` and they are its host |
| In a match | "In a match · Casual · Desk" | Watch, later |

- Presence follows the connection of the online side. It is given up 10 s after the connection is lost (a reload or
  a short drop is not "offline").
- An account may choose **Appear offline** (Account page): friends see Offline; invites still arrive.
- Presence is pushed to a friend's connection only when it changes, at most once each 5 s per friend.

### 7.3 Invites

- From the lobby: **Invite friends** lists friends who are online; one click sends. A seat card's "invite" does the
  same. The invited friend gets a toast with the room's summary and Join. Join leaves their current lobby (asked
  first if they are in one).
- An invite is not kept: it lives for 2 minutes or until the room starts or closes. It is the room's code delivered
  to one person; a `private` room needs nothing more than that code.
- For someone who is not a friend, or not online: Copy link.
- **The inviter sees each invite's state** on the friend's row: sent, seen (the toast was shown), joined, expired.
  A friend who pressed Dismiss shows as "expired" (a silent no), so nobody is put on the spot.
- Limits: one invite to the same friend for the same room each 30 s; 20 invites an hour per account.
- A player may set "Invites: from friends" (the default) or "nobody".

### 7.4 Blocking

- Block by name, from a lobby's member list, from the results, from a request. Stored on the account.
- Effects, both ways: no requests, no invites, no presence, quick chat lines not shown, Quick Match does not put the
  two in the same room. A blocked player can still enter a room by its code if the blocker is only a member; if the
  blocker is the **host**, the join is refused as "That room is full" (not as "you are blocked").
- Blocking a friend removes the friendship. The other side is never told.

### 7.5 Limits

| | |
|---|---|
| Friends per account | 100 |
| Requests waiting, sent by one account | 20 |
| Requests sent a day | 20 by name, 5 by email |
| Blocks per account | 200 |

### 7.6 Friends page

Sections: Requests (in, out), Online, Offline, **Recent players** (the accounts met in the last 20 online matches,
kept on the client: Add friend, Block, Report), Blocked (folded). The add field on top. Empty state: "No friends yet.
Add one by their account name or email, or add the players you meet from the results screen."

---

## 8. Progression in the hub

Everything here exists on the server today; this section is where it is shown.

### 8.1 Player card

In the hub's top bar, on every seat card of a lobby, in the browser's rows (compact), on the rankings and on a
player's page.

- The name in its chosen colour, the title under it, up to three badges, the **player level** (1 to 50, from all the
  experience the server gave) with its bar.
- For the player's own card: a click opens the look editor (what is on the Goals page today).
- A guest's card: the name, "guest", and "Create an account to earn experience, goals and a place in the rankings"
  (a guest has no progress to keep; the card does not say it has).

What **others** see of a player: name, look (title, colour, badges), player level, the creature level with the
creature they picked (in a lobby with levels on; in ranked only after the reveal, D62), their rating and rank (on
the rankings, in the loading step and on the results of a ranked match; not in the lobby, D63). Never: email, whether the email is confirmed, friends, sign-in method, presence (friends only).

### 8.2 Goals page

As today's Goals page, as a hub page instead of an overlay: today's and this week's goals with their reset times in
UTC and as a countdown, the daily swap, each creature's quest, achievements, rewards owned, boons in effect with the
games left. A line on top says where goals count: "Goals count in online matches, the solo room included. Boons work
in matches that are not ranked."

### 8.3 Rankings page

As today's Rankings page, as a hub page: overall and per creature, the player's own row pinned, a player's page with
their last matches. Each row shows the player card. A line says how one gets listed ("after 5 rated games").

### 8.4 Around a match

- In the lobby: the goals this match can move (the server already computes them at the start: `Goals.ahead`; the
  lobby asks for the same list earlier) as a small strip on the player's own seat card.
- In the match: the notice when a goal is reached (as today).
- On the results: experience, goals moved, rewards given, rating change (as today), plus the player level bar moving.

### 8.5 Account page

Sign in, sign up, Discord, sign out; the name; the email and its confirmation; a new password; **the names of the
bugs** for online play (the profile's teams); Appear offline; who may invite; blocked players; Sign out everywhere;
Delete my account (§11.7). For a guest: the guest name and the sign-in and sign-up forms.

- D42. **Local and online progress stay apart, and say so.** A local match gives local experience (the client's
  profile, as today); an online match gives the server's. The local setup keeps the species page with the local
  level. The hub shows only the server's levels. They are never mixed in one number (O10).

---

## 9. Allies (two against two): later, but shaped now

Not built in the first delivery. What must already be true so that it is an addition and not a rewrite:

- D40. **Every slot has a `side`** (0 to 3) in the lobby's state and in the `start` message. In the first build the
  server sets `side = slot index` and refuses anything else. The room list's rows carry `mode: 'ffa'` (shown as
  "1 v 1" or "Free for all" by the number of teams, §1.4).
- **A team keeps one controller.** With allies, each team is still played by one member on its own turn, so the
  lockstep (`source` = the team of the active bug) does not change. Sharing one team between two players is a
  different feature and is left out (X9).
- **Places are computed per side** on the server (`Room.places` returns a place per team today; it becomes "a place
  per side, given to each of its teams"). With `side = slot` the result is identical.
- **Ratings by pairs** already work on places; allies would be rated in their own scope (`2v2`), never mixed into the
  1v1 ratings. The scope is a string in the store already.
- **The lobby screen lays slots out grouped by side.** With every side of one slot it looks as drawn in §5.
- **The match rules** (who is an enemy, friendly fire, the last *side* standing wins, the computer's choice of
  targets, the mini-map's sight) are game work in `src/game/` (`Match` tests `q.team === u.team` in some twenty
  places). That is the real cost of allies and belongs to the mechanics roadmap, not to this plan. `MatchSetup` gains
  an optional `side` per team; absent means "every team its own", so old records and golden replays stay valid.
- **Co-op against the computer** (two players allied against two computer teams) needs nothing more from the lobby:
  it is two `player` slots on side 0 and two `computer` slots on side 1.

---

## 10. Server and protocol

### 10.1 A room's states

```
            create
              │
              ▼
          ┌────────┐  start (host) / last ready (auto)   ┌───────────┐  3 s   ┌─────────┐
   ┌─────►│ lobby  ├────────────────────────────────────►│ countdown ├───────►│ loading │
   │      └───┬────┘◄────────────────────────────────────┴───────────┘        └────┬────┘
   │          │        cancel / unready / leave                                    │ all loaded, or 90 s
   │          │ nobody left, idle                                                  ▼
   │          ▼                                                               ┌─────────┐
   │      ┌────────┐                                                          │  match  │
   │      │ closed │◄──── nobody left, server restart ────────────────────────┴────┬────┘
   │      └────────┘                                                               │ over
   │                                                                               ▼
   │   first member back, or 60 s                                             ┌─────────┐
   └──────────────────────────────────────────────────────────────────────────┤ results │
                                                                              └─────────┘
```

| State | The server | Leaves it when |
|---|---|---|
| `lobby` | Takes option, slot, pick, ready, kick, invite messages. Holds the next match's scenario and seed. | Start (D13) → `countdown`. Nobody connected for 60 s, or idle (§4.8) → `closed`. |
| `countdown` | Freezes options. | 3 s → `loading`. Cancel, a Ready taken back, a seated member leaving → `lobby`. |
| `loading` | Builds the `MatchSetup` itself (D31), makes its own match (`setUp`), sends `start`. Waits for each seat's `loaded`. | The match's clock simply does not count a seat that is still loading, for 90 s at most (as today). The state is `match` for the protocol as soon as `start` is sent; "loading" is a per-seat flag. |
| `match` | As today: inputs from the seat whose turn it is, checkpoints (D36), holds, stand-in (casual) or the wait (ranked, D64), goals told. | The match is over, or ended by a leave in ranked (D64) → `results`. Every player gone for 5 minutes → the match is dropped, not kept → `closed`. |
| `results` | Keeps the match, rates it, sends `result`. Draws the next seed (and map, in ranked). Resets Ready. | The first member says it is back, or 60 s → `lobby`. |
| `closed` | Tells whoever is connected why. Frees the code. | — |

- D30. **A match is an object of its own inside the room** (`MatchRun`): the lockstep, the stand-ins, the holds, the
  counters for goals, the clock. A room makes a new one for each match. Today these are fields of `Room` (W10).
- D29. **The registry is renamed.** Today's `Lobby` class (all rooms by code) becomes `Rooms`. "Lobby" means, from
  now on, only the state of a room before its match.

### 10.2 The connection

- D28. **One WebSocket for the whole online side, and it has an identity.** It is opened when the player enters the
  online side and closed when they go back to Home. Its first message says who it is; the server remembers that for
  the connection. No later message carries the session (fixes W9).

Envelope: JSON objects with `t` (the type). A message from the client that expects an answer carries `n` (a number
that grows); the server answers `{ t: 'ok', n, … }` or `{ t: 'no', n, code, message }`. `code` is a fixed word the
client turns into its own text; `message` is English for logs.

Client to server, connection:

| `t` | Payload | Notes |
|---|---|---|
| `hello` | `protocol`, `build` (the tuning's version and hash, and the client's build id), `session?`, `guest?: { key, name }`, `resume?: { code, token }` | Must be the first message, within 5 s. `guest.key`: 128 random bits the client keeps. |
| `pong` | `n` | The answer to the server's `ping`, sent from the message handler (D68). |
| `bye` | | Leaving the online side. |
| `identify` | `session`, or `guest: { key, name }` | The connection changes who it is without closing: a guest signed in or up, or an account goes on as a guest (D61). Answered by `welcome` again. |

Server to client, connection:

| `t` | Payload |
|---|---|
| `welcome` | `you: { kind: 'account' \| 'guest', id, name, look, level, confirmed }`, `time` (server ms), `limits`, `room?` (the room's state if `resume` worked), `draining?` (minutes) |
| `bye` | `code`: `protocol`, `build`, `full`, `banned`, `replaced`, `idle`, `flood`, `restart`; `message`. The server closes after it. |
| `ping` | `n` | Each 15 s, **from the server**. With no `pong` for 45 s the server closes the connection. |
| `notice` | `code`, `message` (session ended, server restarts in N minutes) |

### 10.3 Rooms and the lobby

Client to server:

| `t` | Payload | Who | Checked |
|---|---|---|---|
| `rooms.watch` | `on: boolean` | anyone | |
| `room.create` | `options` (§10.5), `visibility`, `ranked`, `solo?: skill` | anyone not in a room | options whitelist; ranked needs a confirmed account; guest limits; rate limit |
| `room.quick` | `ranked` | anyone not in a room | as create and join |
| `room.join` | `code` | anyone not in a room | code form; rate limit (D46); locked, full, kicked, blocked by host, ranked rules, one seat per account |
| `room.leave` | | member | In a match this is "leave the match" (the seat's player is gone at once). |
| `lobby.options` | a partial `options` | host, `lobby` | each field against its whitelist and range; ranked: refused |
| `lobby.shuffle` | | host, `lobby` | not ranked; at most one each 2 s |
| `lobby.visibility` | `visibility?`, `locked?`, `invites?` | host, `lobby` | |
| `lobby.ranked` | `on` | host, `lobby` | every member a confirmed account, no computers, 2 slots |
| `lobby.slot` | `slot`, `set: 'open' \| 'closed' \| { computer: skill }` | host, `lobby` | not a slot a player sits in (kick first); at least two not closed |
| `lobby.sit` | `slot` | member, `lobby` | the slot is open |
| `lobby.swap` | `a`, `b` | host, `lobby` | |
| `lobby.pick` | `slot?`, `species?`, `special?`, `classes?`, `names?` | the slot's member; the host for a computer's slot | species exists; the special is one of that species' at the level it will play at; classes are that species', as many as bugs; names by `BUG_NAME_RULE` and D48 |
| `lobby.ready` | `on` | seated member, `lobby` | |
| `lobby.warm` | `rev` | member | "my map for this revision is ready"; only shown, never required |
| `lobby.start` | | host, `lobby` | D13 |
| `lobby.cancel` | | host, `countdown` | |
| `lobby.kick` | `member` | host, `lobby` | not self |
| `lobby.host` | `member` | host | |
| `lobby.invite` | `user` | member (if allowed) | a friend, online, not blocked either way; rate limit |
| `lobby.back` | | member, `results` or `lobby` | "I am in the room again" (on any hub page, D57) |
| `lobby.solo` | | the only member of a casual `auto` room | D56: the open seat becomes a computer, the room private, the match starts |
| `lobby.casual` | | the only member of a ranked `auto` room | §6.2: the room becomes casual in place |
| `here` | | the member asked by `away` | D66 |
| `invite.seen` | `code`, `how: 'seen' \| 'dismissed'` | the invited | for the inviter's view (§7.3) |
| `say` | `line` (an id) | member | a known id; rate limit; the member's state allows it |

Server to client:

| `t` | Payload |
|---|---|
| `rooms` | `list: RoomListed[]`, `online`, `waiting` (D55), `rated?: boolean` (whether a rated opponent is there today, §3.4); to connections that watch |
| `room` | `rev`, `state: RoomState`, `you: memberId`, `token` (once, on entering) | 
| `room.changed` | `rev`, `state`, `what?: string[]` (which options changed, for the line of D11) |
| `countdown` | `endsAt` (server ms), or `null` when cancelled |
| `start` | `setup: MatchSetup`, `inputs`, `known`, `seat` (this member's team, -1 for a spectator), `sides` |
| `closed` | `code`: `empty`, `idle`, `restart`, `broken` |
| `kicked` | |
| `said` | `member`, `line` |
| `invite` | `from: { name, look }`, `code`, `room: RoomListed`, `until` |
| `invite.state` | `friend` (a friendship id), `state`; to the inviter |
| `away` | `ask: 'host' \| 'ready'`; to one member only (D66) |

`RoomState` (all of it public to the room's members):

```ts
interface RoomState {
  code: string;
  state: 'lobby' | 'countdown' | 'match' | 'results';
  host: number;                      // a member id
  auto: boolean;                     // made by Quick Match: the last Ready starts it
  ranked: boolean;
  rated: { on: boolean; why?: string };   // whether the next match will be rated, and why not
  visibility: 'public' | 'friends' | 'private';
  locked: boolean;
  invites: boolean;                  // players may invite
  mode: 'ffa';                       // later: '2v2', 'coop'
  options: { scenario: string; seed: number; bugs: number; turnSeconds: number; wind: number; boxes: boolean; levels: boolean };
  slots: {
    state: 'open' | 'closed' | 'player' | 'computer';
    member?: number;                 // for 'player'
    skill?: 'easy' | 'normal' | 'hard';
    side: number;                    // = its index, for now (D40)
    species: string; special: string; classes: string[];   // empty for another's slot in ranked until `start` (D62)
    level?: number;                  // the creature level it will play at, if levels are on
    boons?: string[];                // casual only
    ready: boolean; warm: boolean;
  }[];
  members: {
    id: number;                      // small, per room; never the account's id
    name: string; guest: boolean; look?: Look; level?: number;   // level: the player level
    here: boolean;                   // connected
    at: 'lobby' | 'results' | 'match';
    role: 'player' | 'spectator';
  }[];
}
```

`RoomListed` (the browser's row): `code`, `host: { name, look }`, `scenario`, `mode`, `players: [taken, of]`,
`computers`, `bugs`, `turnSeconds`, `ranked`, `since`. A `friends` or `private` room is never in it.

### 10.4 The match (unchanged but for names)

`inputs`, `check`, `hold`, `held`, `standIn`, `desync`, `goal`, `result`, `refused` keep their payloads and their
rules. Changes:

- The client's `ready` (my match is made) is renamed **`loaded`**, so that "ready" means only the lobby's Ready.
- `presence` is gone: `room.changed` carries who is there.
- `leave` becomes `room.leave`.
- `desync` goes only to the client that differs (D36); a fault of the server's own goes to all as `fault`.
- `result` adds, per player, `rated: boolean` and `why?` (a fault, an early leave, the daily cap); `ended: 'over' |
  'left'`; for a guest `would: { xp }` (D65); and `next: rev` (the lobby's revision that holds the next seed).

### 10.5 What the server builds and validates

- D31. **The client never sends a `MatchSetup`.** It sends choices; the server builds the setup (fixes W1):
  - `scenario`: an id of `SCENARIOS`. `size`: that scenario's own map size (never from the client).
  - `seed`: drawn by the server (D33).
  - `teams`: from the slots that are not closed, in order; `name` and `color` from `SIDES` and the species; `species`,
    `special`, `members` (classes) as validated at `lobby.pick`; `names` from the member's profile (an account) or
    its pick (a guest), checked; `size` from `options.bugs`; `growth` by D17.
  - `rules`: `turnSeconds`, `wind`, `items` from the options, each from a fixed list of values.
  - `tuning`: the server's shipped values, always (D32). `fresh: true`.
- D32. **Online matches are always played with the shipped tuning.** Changed tuning is a tool of local play and
  development (fixes W12). A client whose shipped tuning differs from the server's is another build and is refused at
  `hello` (§10.6).
- D33. **The seed is the server's.** It is drawn when the room is made, on Shuffle, on a change of map, and after
  every match; it is part of the lobby's state so that every client shows and warms the same map (D53). Nobody types
  a seed online.
- **Authority**:

| Thing | Authority |
|---|---|
| Who a connection is | The server (the session, or the guest key) |
| A room's options, slots, host, state | The server; clients send requests |
| The match's setup and seed | The server |
| A tick's input | The client whose turn it is; the server checks whose turn it is and steps its own match |
| The match's outcome, places, numbers | The server's own simulation |
| Time (turn clock, holds, stand-in, countdown) | The server's clock |
| Growth, boons, goals, ratings, experience | The server's store |
| What is drawn, camera, effects | The client |

### 10.6 Versions

- `PROTOCOL` becomes **2**. The server accepts exactly its own protocol.
- `build` in `hello` is the pair (tuning version, tuning hash) plus the client's build id. Protocol or tuning
  different from the server's: `bye` with `protocol` or `build`, and the client shows the Reload pane (§3.3). The
  build id alone differing is allowed (a client fix that changes nothing of the game).
- Because every member of a room passed the same check against the same server, **members of one room always have
  the same game rules**. The per-match check stays as the safety net: checkpoints every `EVERY` ticks.
- `GET /api/info` adds `protocol`, `tuning`, `draining`: the hub can say "reload" before it even connects.

### 10.7 Reconnection, state by state

A member is recognised when it comes back by its room token (kept in `sessionStorage`, as today) **or** by its
account (the same account from a tab that lost its storage, or from another device).

| State | A member whose connection is lost | When it comes back |
|---|---|---|
| `lobby` | Shown "reconnecting". Seat kept 60 s (§4.8). Ready is taken back at once, so a match cannot start on someone who is not there. | `welcome` carries the room; the lobby screen is as it was. |
| `countdown` | The countdown is cancelled; then as `lobby`. | |
| `match`, still loading | Not counted silent for 90 s (as today). | `start` again, with every input so far. |
| `match` | Casual: on its turn, the computer after 10 s (as today); not its turn: nothing happens until it is. Ranked 1 v 1: the match waits, then ends (D64). | `start` with every input so far; the client catches up, the computer hands the seat back (as today). |
| `results` | Its result is kept on the server whatever happens. | The room's state, and the result again if it asks (`GET /api/matches/<id>`). |
| the server restarted | Every room is gone (they live in memory). | `resume` fails: "The room is gone: the server restarted." The match is not kept. |

The client retries with back-off (1, 2, 4, 8, 15 s, then every 15 s) for 2 minutes, then shows "Connection lost"
with Retry and Home.

### 10.8 Clean-up

| What | When |
|---|---|
| A connection with no `hello` | closed after 5 s |
| A connection silent for 45 s | closed |
| A room with nobody connected, in `lobby` or `results` | closed after 60 s |
| A room with nobody connected, in a casual `match` | the computer plays on for 5 minutes (someone may return), then the match is dropped and the room closed |
| A ranked `match`, both players gone | the match waits as for one (D64); when the first wait runs out with neither back, the match ends with **no result**: kept as `left` with no winner, not rated, no leave counted for either, the room closed. One back in time and the other not: the one who came back wins. |
| A room idle in `lobby` | asked at 20 minutes, closed at 22 (§4.8) |
| A match longer than 90 minutes | ended as a draw, kept, not rated |
| Expired sessions, links, requests by email hash | deleted by a sweep each hour |

- D45. **Draining.** An admin call sets the server to drain: no new room and no new match after N minutes, a bar on
  every hub, `bye` with `restart` at the end. Rooms are in memory by design (X12); a restart is announced instead.

### 10.9 Store

New tables (SQLite, behind the `Store` interface as the others):

- `friends (a, b, since)` with `a < b`.
- `friend_requests (id, from_user, to_user NULL, to_email_hash NULL, by_email, created, expires)`.
- `blocks (user, blocked, since)`.
- `reports (id, by_user, about_user, about_name, room, match NULL, reason, created, handled)`.
- `bans (user, until NULL, reason, by, created)`; `users` gains `name_key` (D48) and `deleted`.
- `profiles.json` gains `prefs: { offline, invites }`.

---

## 11. Security

### 11.1 Authentication

- HTTP: a bearer token (`Authorization`), as today. Tokens are random, kept as SHA-256 hashes, 30 days.
- D69. **A session belongs to the server that issued it, and a link cannot choose the server.** Today the session
  is one kept value, sent to whichever server the address names (`?server=`): a room link with another host in it
  would hand the player's session to a stranger's server, and opening room links is the game's own habit.
  - The client keeps sessions **by server origin** (`sessions[origin]`), and `net/session.ts` gives a token only to
    the origin it is kept under: in `hello`, in `identify`, and as the HTTP calls' bearer. A server with no entry
    gets none; the player is a guest there until they sign in **to that server**.
  - `?server=` is honoured only when (a) the build is a development build (`import.meta.env.DEV`), or (b) the
    address is in the build's own list (`VITE_ONLINE_SERVERS`, origins by commas: the main server, a test server).
    Otherwise it is ignored (§3.9). A production player can therefore never be pointed at an unknown server at all,
    and even a listed test server never sees the main server's session.
  - A Discord sign-in comes back with `#session=`: the client remembers (in `sessionStorage`) which server it began
    the sign-in with, and keeps the token under that origin only; with nothing remembered the token is dropped.
  - The one kept `session` of today is moved under the build's own server once, then deleted.
  - Guest keys and room tokens are kept by server origin too (they are worth little, but the rule is one rule).
- WebSocket: the session in `hello`, once (D28). Never in the address (addresses end up in logs).
- D43. **The session stays a bearer token in the client's data (IndexedDB), not a cookie.** No cookie means no
  cross-site request forgery and no cross-site WebSocket hijacking by design, and it works when the game's pages and
  the server are on different origins, which is the likely hosting. The cost is that a script injected into the page
  could read the token; the defences are in §11.5. To be looked at again when hosting is decided (same origin would
  allow an `HttpOnly` cookie).
- A session's expiry slides: each use within its last 15 days renews it to 30. "Sign out everywhere" ends all of an
  account's sessions (the store has `endSessions`).
- Signing out, a new password, or a ban closes the account's live connection with `notice` or `bye`.

### 11.2 Authorization: every action

Every message is checked on the server against the sender's connection: who it is, which room it is in, its role
there, and the room's state. The tables of §10.3 list the rule for each message. The client's hiding of a button is
never the check.

What a **guest** may and may not do:

| May | May not |
|---|---|
| Join any casual room by list, code, link or Quick Match | Play ranked |
| Make a casual room (public too, O1) | Have friends, send or receive invites other than links |
| Pick a team, name its bugs (checked), Ready, quick chat | Earn experience, goals, rewards, boons |
| Be host | Appear on the rankings or have a public page |
| Play with levels on, at level 1 | Report (a report needs an account behind it); a guest may block for the session |

One **account**: one live connection. A second `hello` with the same account makes the first receive `bye` with
`replaced`; if the first was in a room, the second takes its place there (it is a reconnection). One **guest key**:
the same rule.

- D61. **Changing who one is while in a room.**
  - **A guest signs in or creates an account in a casual lobby** (from a locked Goals, from the player card, from
    the Account page; all reachable with the room bar up, D57): the client sends `identify`; the server changes the
    member's identity in place. **The seat is kept.** The name, the look and the creature level change, Ready is
    taken back, the others see "Guest Ana is now Ana". **`identify` runs the join's checks again** for the new identity (already seated here, kicked from this room,
    blocked by the host, the room's kind): an account that was kicked cannot come back as a guest and sign in. A
    refusal leaves the guest seated as a guest and says why ("That account cannot join this room"). This
    is the main way a guest becomes an account, so it must never cost the seat.
  - **In a match**, a seat belongs to whoever it belonged to at Start, to the end. A guest may sign up during a
    match (the pane says "Your account gets this match at its results", D65). An account whose session ends during
    a match keeps playing it, and the match counts for that account: the blocking pane of §3.3 comes at the results,
    not over the match.
  - **A session ends in a casual lobby**: the blocking pane. The seat is held for 60 s as for a lost connection.
    Sign in again: nothing changed. Continue as a guest: the seat is kept, as a guest (level 1, no experience), and
    the pane has said so.
  - **A session ends in a ranked lobby**: the same pane, with "A ranked room needs your account." Continue as a
    guest leaves the room.
  - A guest cannot enter a ranked room, so there is no guest to carry over there.
  - **A kept guest name that has since become an account's name** (D8) is refused at `hello`: the gate asks for
    another, once. This is the one case where a guest is asked again, and it says why.
- D65. **A guest's match is held for a short while, and counted when it is claimed** (O17). At the end of a match
  the server keeps, against the guest key, **the match's facts** for that seat (species, map, place, numbers; what
  `Goals.count` and `worth` read) for 30 minutes, one match at most. The results show the experience it is worth
  (that number depends only on the match). If the guest signs up or in on that connection within that time, the
  server counts it **then, for that account**: the experience, and whatever of that account's open goals it moves
  (an existing account has other goals than a new one). Once; never rating; never a second account. Otherwise it is
  dropped. The promise is worded so that it stays true: "experience and any goals it moves".

An **unconfirmed** account may do what a guest may, plus earn experience and goals (as today). Ranked and friend
requests need the confirmed email (as today for ranked).

### 11.3 Input validation

- Every message goes through one reader per type (`readToServer`, as today), which returns a typed value or nothing.
  Unknown types and extra fields are dropped. Strings have a maximum length; numbers are integers within ranges;
  ids are checked against the game's own lists (scenarios, species, weapons, classes, skills, chat lines).
- The reader never throws (a property test feeds it random JSON).
- `maxPayload` goes down from 256 KB to **16 KB** from client to server (a batch of inputs is a few hundred bytes).
- An input batch is checked as today (ticks in order, inside the batch, from the seat whose turn it is). In addition
  each change's fields are checked against the fields of `MatchInput` and their types before the match steps on them
  (today a change is any object).
- Nothing a player wrote is ever put into the page with `innerHTML`. Names, bug names and anything from the server
  go in with `textContent`. (`ui/online.ts` uses `innerHTML` for its own fixed strings and `textContent` for names
  today; the rule is written down and a lint test in `tests/architecture.test.ts` forbids `innerHTML` with a template
  that contains a variable in `src/ui/`.)

### 11.4 Abuse

| Abuse | Defence |
|---|---|
| Room spam | One room per connection; `room.create` 6 a minute and 30 an hour per address and per account; at most 200 rooms on the server, then "The server is full". Empty rooms close in 60 s. |
| Code guessing (W3) | D46. `room.join` failures: 10 a minute per connection and per address, then refused for a minute. The host can lock. Codes stay four characters (O11). |
| Invite spam | Friends only; per-friend and per-hour limits (§7.3); "Invites: nobody"; block. |
| Friend request spam | Confirmed email needed; daily limits; a declined requester cannot ask the same account again for 30 days; block. |
| Chat spam | No free text (D26); rate limit; mute. |
| Offensive or misleading names | D48. |
| Leaving to spoil matches | Casual: the computer takes over. Ranked: the leaver loses at once (D64), always in full (D38). Three ranked leaves of a match in a UTC day: no ranked for an hour (server settings). |
| Farming goals and experience against the computer | Shipped tuning only (D32); experience against the computer scaled by its skill and capped per day (O7). |
| Win trading | The daily cap per opponent, the minimum of games to be listed, D38. |
| Cheating in a match | The server simulates every match and takes inputs only from the seat whose turn it is; a client that computes another outcome is told it is out of step, and the match stands by the server's outcome (D36, D54). What is left is aim assistance on the cheater's own turn, which a deterministic game cannot prevent and which matters little in a turn-based game (X13). |

- D48. **Names.** One check for account names, guest names and bug names: the existing rules of form, plus a word
  list (a small file on the server, matched on the name with separators and look-alike digits folded), plus reserved
  names (the game's, "admin", "moderator", "computer", "guest", "system", the sides' names). Account names are unique
  on a **folded key** (`name_key`: lower case, spaces, `_` and `-` removed, `0→o`, `1→l`), so "Ana_1" cannot sit next
  to "ana l" to pass for them. An admin can rename an account ("Player 48213") and ban.
- **Reports.** From the results and the lobby's member list: a reason from a short list, no free text. Stored with
  the room, the match id and both names. Three reports from different accounts in a week put the account on the
  admin's list; nothing is automatic. The admin API gains `GET /api/admin/reports`, `POST /api/admin/ban`,
  `POST /api/admin/rename`.

### 11.5 The browser

- A Content-Security-Policy on the game's page when it is hosted: `default-src 'self'`; `script-src 'self'` (plus
  what WebGPU/WASM and the workers need: `worker-src 'self' blob:`); `connect-src` the server's origin only; no
  third-party scripts, ever. `index.html` has no inline script today; it stays that way.
- The session token is read by one module (`net/session.ts`) and never put in the address, the DOM, a log or an
  error report.
- The room token (a seat's way back) stays in `sessionStorage` (per tab), as today.
- Links from emails carry a one-use token in the hash and only lead to allowed origins (as today).

### 11.6 Origins and denial of service

For one small Node process the aim is: cheap to refuse, bounded memory, no single request that stalls the loop.

- **CORS**: when `GAME_ORIGINS` is set, `access-control-allow-origin` is the request's origin if it is in the list,
  not `*`. With none set (development) it stays `*`.
- **WebSocket origin**: the upgrade is refused unless `Origin` is in `GAME_ORIGINS` (when set). Tools without an
  origin connect only when `ALLOW_NO_ORIGIN=1`.
- D47. **The client's address behind the proxy**: with `TRUST_PROXY=1` the server takes the last address the proxy
  appended to `X-Forwarded-For`; otherwise the socket's. Every per-address limit uses this (fixes W4). The proxy
  must overwrite, not pass on, what the client sent.
- D67. **The target, and caps as server settings.** The first hosting is sized for **100 players online at once and
  50 matches in play** on one small VPS core. Every cap is a server setting in `server/config.ts` (an admin changes
  it with no restart), shipped as: connections per address 8 (`limits.perAddress`), connections in all 500
  (`limits.connections`), rooms 200 (`limits.rooms`), matches in play 100 (`limits.matches`). P5's load test checks
  the target with room to spare and writes the measured numbers here.

  **Measured in P5** (`npm run load:online`: a room server of its own, Node 26 on Windows, a Ryzen 7 7700X; the
  clients in six other processes, so that playing them does not take the server's core). **200 connections** (100
  idle on a hub with the list of rooms watched, 100 playing) and **50 rooms**, made and started one a second, on
  the six maps in turn, each match played by the computer opponent at the game's pace (60 ticks a second) by its
  two clients, each of which simulates it and sends its checkpoints. Measured by the server itself
  (`GET /api/admin/stats`): how late a 10 ms timer ran on the loop, how long each match took to make, the
  processor's time, the memory.

  | Run, window | Matches in play | Loop stall, ms: p50 / p95 / p99 / max | A match made, ms: p50 / p95 / max | One core | Memory, MB: rss / JS heap |
  |---|---|---|---|---|---|
  | Long matches (3 bugs, 30 s turns): the ramp, 60 s | 0 to 50 | 5.5 / 6.6 / 68 / 314 | 111 / 276 / 307 (50 made) | 4.8 % | 1171 / 29 |
  | Long matches: every match in play, 120 s | 50 | 5.5 / 6.2 / 6.6 / 10.8 | none made | 0.9 % | 1186 / 49 |
  | Short matches (1 bug, 15 s turns): the ramp, 60 s | 0 to 50 | 5.5 / 6.6 / 64 / 313 | 107 / 235 / 307 (50 made) | 3.8 % | 1184 / 48 |
  | Short matches: ending and beginning again, 300 s | 47 to 50 | 5.5 / 6.3 / 11.1 / 225 | 109 / 210 / 218 (118 made) | 2.6 % | 1203 / 39 |

  In both runs: every connection welcomed, no match out of step, no batch refused, no fault, no connection lost,
  the clients never more than 5 ticks behind the game's clock; in the second, 171 matches were started and 122
  played to their end. What the numbers say:

  - **The loop.** The 5.5 ms at the median is not a stall: on Windows a 10 ms timer fires every 15.6 ms. The 95th
    percentile is **6.6 ms** at worst, against the 250 ms that would move matches to worker threads: **they stay
    on the loop**. The only stalls worth the name are the making of a match (its map generated: 110 ms at the
    median, 310 ms for the Car Dashboard), once a match, and never two in a row (starts are spaced: one a pulse).
    A match in play costs the loop almost nothing: 50 of them take 1 to 3 % of one core.
  - **Memory is the limit, not the processor.** A match in play keeps its map: 6 bytes a sample, so about 15 MB for
    a standard map, 30 MB for the Desk and 39 MB for the Car Dashboard; **21 MB a match on average, 1.03 GB for
    50**, outside the JavaScript heap (which stays under 50 MB). It is given back when matches end (the second run
    held 1.2 GB through 171 matches). So the target of 50 matches needs a server with **2 GB of memory**, and
    `limits.matches` (shipped as 100) must be set to what the memory holds: about (memory - 200 MB) / 21 MB, which
    is 39 matches on 1 GB and 87 on 2 GB; or / 39 MB to be safe whatever maps are played: 21 and 47.
  - **The start.** The server listens 8 ms after its code is loaded (the database opened, an older file checked)
    and answers 0.4 s after the process is started.

  The numbers are this computer's: a small VPS core is several times slower, which the loop's numbers leave room
  for (a 310 ms start becomes about a second, once a match); run the test again on the host before opening it.
- **Connections**: over a cap, `bye` with `full`. `hello` within 5 s. Heartbeat (§10.2).
- **Messages**: a token bucket per connection: 30 a second, bursts of 60 (a player's own turn sends about 10 batches
  a second). Over it: `bye` with `flood`. Lobby messages have their own smaller buckets (5 a second).
- **Outgoing**: a connection whose send buffer grows beyond 1 MB is closed (a client that does not read).
- **HTTP**: every route 120 requests a minute per address; the sign-in routes 12 (as today); bodies 16 KB (as today);
  a 10 s timeout on reading a body.
- D50. **Password hashing off the event loop** (fixes W7): `crypto.scrypt` (asynchronous, on the thread pool), at
  most two at a time, the rest queued up to 20 and then refused with 429. Sign-in failures are also counted **per
  account name**: after 10 in 15 minutes, further tries for that name are delayed (the answer stays the same
  sentence, so a name's existence is not revealed).
- D49. **No account enumeration** (fixes W5, W6):
  - Sign-up with an email that has an account: the same answer as a new sign-up ("Check your email to confirm"), and
    the email's owner gets a mail "Someone tried to make an account with your email; if it was you, sign in or set a
    new password". The name's uniqueness may be said (names are public).
  - `forgot`: the mail is queued, not awaited, so both cases take the same time.
  - Friend requests by email: §7.1.
  - Sign-in: one sentence for a wrong name and a wrong password (as today).
- **The cost of starting a match**: the server generates the map itself (`setUp`), 30 to 850 ms on one core
  depending on the map, on the event loop. With few rooms this is a short stall for the other rooms of a turn-based
  game. It is measured in P2 (a log line per start with its milliseconds). If the 95th percentile of the loop's
  stall passes 250 ms, `setUp` and the stepping of matches move to a pool of `worker_threads`, one match per worker
  message; the room's interface (`MatchRun`) is drawn so that this is a change inside it.
- **Starts are spaced**: at most one `setUp` running at a time; others wait in order (their countdown covers it).
- **Limits of size**: at most 100 matches in play. Above: "The server is full: try in a moment" at Start.

### 11.7 Privacy

- Emails are seen only by their owner (`ownUser`), with one exception (D70): an admin, on the admin page's Players
  tab (the rows of a search and a player's card), for support and security. Nowhere else: no list, page, room or
  message of the protocol carries one, nor a ranking, the export of another account, another admin call (the
  accounts in numbers, the history), or a line of the server's log.
- D70. **An admin may see an account's email, and find accounts by a part of a name or of an email** (the owner's
  decisions, 2026-12-05; before them, nobody but the owner saw one). The first form of it found by the whole name or
  the whole email only; the owner then made the search by a part his mandatory requirement, the same day: "the search
  by email and by name must allow partials (contains)". So: `POST /api/admin/player {find}` answers the accounts
  whose name or email holds the text (case-folded; `%` and `_` are letters like any other; 2 characters at least; 25
  rows at most, with "more than 25: narrow the search" said; the one that is it whole first, then those that begin
  with it, then the rest, by name), each row with the name, the email, confirmed, banned, online, last seen; and
  `{name}` answers one player's card, by its whole name. Asked in a body, so that no address holds an email. No
  index helps a search by a part: every account's name and email are read (measured: 7 to 16 ms at 100 000 accounts,
  on the developer's PC; an admin's call, counted by the limit on calls as every call is). An admin's reading of
  personal data leaves a trace in the admin history, with no undo: a card that shows an email is an entry (who, when,
  the account's name; once in 10 minutes for the same admin and account, since the page reads a card again after
  each thing done to it), and an admin's searches that showed emails are one entry for each 10 minutes, which counts
  the searches and the rows they showed. Never what was typed, never an email.
- D71. **An admin may reset an account's password; an admin never changes an account's email, and never makes a
  recovery link** (the owner's design, 2026-12-05). Refused by the owner, and not built: an admin changing an
  account's email ("a high-risk security action, I would not do it... maybe in the future, migration between accounts
  with strong proof"), and a recovery link made by an admin ("high risk... no links travelling who knows where").
  What there is, in his words: "an action that resets the password: it closes every active session and makes the
  user, at the next sign-in, set a new password with confirmation in their own email; the action is wholly the user's
  responsibility. Reset of the password, with a log in the history, is the safest action." So `POST /api/admin/reset
  {name}`: every session of the account ends (its live connection as "Sign out everywhere" ends it: a match in play
  keeps its seat to its end, D61), its password signs in no more, and an entry is written (who, when, which account),
  with no undo. Nothing is sent and nothing is made that an admin could see or pass on: no link, no token, no
  password. The account sets a new password by the flow there already was ("Forgot your password?": a link to its
  own email, good once, for an hour), and is signed in by it.
  - The password is marked, not dropped (`reset:` before what is kept): the server can then tell the account's owner
    from anyone else. Signing in with that very password answers "your password was reset: set a new one, by your
    email", and the game goes to the form that asks the email (which the server never names). Any other password,
    and a name that is nobody's, get the one sentence they always got, in the same time: who does not know the
    password learns nothing, not even that the account is there. The kept hash signs nobody in, and goes when the
    new password is set.
  - Not for an account made by Discord (it has no password), nor for an admin's, one's own included (an admin uses
    "Forgot your password?"; no admin locks another out). An email that is not confirmed is said in the question the
    page asks first: if the address is not the player's, they cannot come back, since nobody changes it for them.
  - With no mail provider set (development), the link is written in the server's log as every mail is; in production
    `RESEND_API_KEY` and `MAIL_FROM` must be set (docs/ARCHITECTURE.md, the server's settings).
- D72. **The accounts in numbers** (approved by the owner, 2026-12-05): `GET /api/admin/accounts`, the admin page's
  Accounts tab. How many accounts, confirmed or not, by how they sign in (a password, Discord), online now, banned
  now, active in the last 1, 7 and 30 days, not active for more than 30, 90 and 365 days, never online, and the new
  accounts of each of the last 14 days (UTC). An account is active when it was last on the online side (`seen`,
  written when a connection says who it is and when it ends, not at each message); one that never was counts by the
  day it was made. Deleted accounts are in none of it. Nothing of any one account is in it, so reading it is no entry
  of the history.
- Account ids never leave the server in room messages (members have small per-room ids); friends are referred to by
  a friendship id.
- Matches are public by id as today (no setup, no inputs, no account ids).
- **Delete my account** (the owner is in the EU): the account's email, password, sessions, profile, friends,
  requests, blocks are deleted; its rows in kept matches keep the result but the name becomes "Deleted player"; its
  ratings are removed from the rankings. Asked for on the Account page, confirmed by password, done at once.
- **My data**: `GET /api/me/export` returns what the server keeps about the account as JSON.
- Logs: no tokens, no emails, no message bodies; addresses kept at most 14 days.

---

## 12. Messages for people: the full list of failure texts

One place for every text a failure shows, by the server's `code` (the client owns the wording):

| Code | Text | Where the player lands |
|---|---|---|
| `offline` | The game server does not answer. | Hub page with Retry and Home |
| `protocol`, `build` | The game was updated. Reload to play online. | Blocking pane, Reload |
| `full` | The server is full. Try again in a moment. | Hub |
| `banned` | This account cannot play online. | Hub, Home |
| `replaced` | This account is now playing in another window. | Pane: Play here instead, Home |
| `session` | You were signed out. | Blocking pane: Sign in again, or Continue as a guest (D61) |
| `flood` | Too many requests. Wait a moment. | Hub |
| `no-room` | No room with that code. It may have started or closed. | Play page |
| `room-full` | That room is full. | Play page |
| `room-locked` | That room is locked. | Play page |
| `room-started` | That match has started. | Play page (Watch, later) |
| `room-ranked` | Ranked needs an account with a confirmed email. | Play page, link to Account |
| `kicked` | The host removed you from the room. | Play page |
| `closed-idle` | The room was closed: nobody was there. | Play page |
| `closed-restart` | The room is gone: the server restarted. The match does not count. | Play page |
| `broken` | This match could not be made. (and the server's reason, in development) | Lobby, stays open |
| `desync` | Your game went out of step: catching up… | The match, which goes on |
| `fault` | This match hit a fault of the game and does not count. It was reported. | Results |
| `forfeit` | Ana left the match: you win. | Results |
| `waiting` | Ana lost the connection: the match waits for her, up to 60 s. | The match |
| `alone` | Nobody is looking for a ranked match right now. | The lobby, with the ways on (§6.2) |
| `no-online` | Online play is coming soon. | Home (the button is disabled, D58) |
| `lost` | Connection lost. Reconnecting… | Where the player is; after 2 minutes Retry, Home |

---

## 13. Client architecture

### 13.1 Where things go

```
src/net/
  protocol.ts        v2: the messages of §10 and their readers (pure, shared with the server)
  lobby.ts           NEW, pure: RoomState, the options' lists and ranges, the checks of §10.3 and D13, buildSetup(state, growths) → MatchSetup
  lines.ts           NEW, pure: the quick chat lines (ids and text)
  client.ts          NetClient: kept; gains request/answer by `n`, heartbeat, back-off reconnect
  session.ts         NEW: OnlineSession (one per page): hello, identity, the stores below, reconnection; the only reader of the session token
  account.ts         kept (HTTP); gains friends, blocks, reports, export, delete
  lockstep.ts        kept as it is
src/online/          NEW: the online match's glue, taken out of main.ts
  onlineMatch.ts     what `Online` and its listeners are in main.ts today (inputs in and out, checks, holds, stand-in, the status line's text)
src/ui/
  screens/           NEW
    router.ts        which screen is up; back; history state; the 3D layer's mode for each screen
    home.ts          §3.1
    gate.ts          §3.2
    hub.ts           the frame of §3.3: top bar, side menu, notices, the page's slot
    playPage.ts      §3.4
    roomPage.ts      §4, §5: the lobby, as a page of the hub (D57)
    roomBar.ts       the room's bar on the other pages (D57)
    friendsPage.ts   §7.6
    accountPage.ts   hosts today's AccountPane, plus §8.5
  pickers/           NEW: taken out of setup.ts
    optionsPanel.ts  map, shuffle, teams, bugs, turn, wind, levels (the steppers of setup.ts)
    teamCard.ts      a side's card: species, special, classes (setup.ts `side`, `fill`, `squad`)
    playerCard.ts    §8.1
  setup.ts           the local setup: composes pickers; loses Go Online
  goalsPage.ts, rankingsPage.ts   kept; rendered into the hub's page instead of a `.page` overlay
  online.ts          OnlineBox and waitingBox removed; OnlineStatus kept (moves to src/online/)
server/
  rooms.ts           the registry (today's `Lobby` class), the connection's identity, quick match, the list
  room.ts            a room: members, slots, states, the lobby's rules (uses src/net/lobby.ts)
  matchRun.ts        one match in a room: today's Room match logic, per match (D30)
  social.ts          friends, presence, invites, blocks
  limits.ts          token buckets, per-address counters, the client's address (D47)
  names.ts           D48
```

- D51. **Stores, not callbacks into main.** `OnlineSession` holds small observable stores (`me`, `connection`,
  `room`, `rooms`, `friends`, `invites`). Screens subscribe and render; they send requests through the session.
  `main.ts` subscribes to `room` for two things only: the 3D layer (which map, which fighters) and the start of a
  match. No screen imports `main.ts`; `main.ts` builds the router and hands it the few hooks it needs (as it does
  for `SetupScreen` today).
- `src/net/lobby.ts` is the same code on both sides: the client uses its checks to disable buttons and explain why,
  the server uses them to decide. One set of unit tests covers both.

### 13.2 One page load (the biggest change in the client)

- D52. **The online side lives in one page load, like local play.** Today a room is another page (`?room=CODE`) and
  `online` is a constant decided before the terrain exists. With a lobby that cannot stand: the connection would
  drop at every step (hub → lobby → match → results → lobby), presence would flicker, and every match would pay a
  full reload (the sound worker, the stage, the warm-up).

  What changes in `main.ts`:
  - `online` becomes a variable set when a room's match starts and cleared when it ends. The dozen places that read
    it already do so at the time they run, not at load.
  - Starting an online match becomes the local `startMatch` path with another source of truth: the teams, rules and
    tuning come from the server's `MatchSetup` instead of `choice`, then `newMatch(seed)`, then the lockstep is
    attached (what the block at line ~980 does today). A match joined late (`known > 0`) plays the inputs so far
    before the first frame, as today.
  - Leaving a match goes to the results or the hub through the router, not through `location.href`.
  - `enterRoom` and its top-level `await` go. A page opened with `?room=CODE` boots the menu as any page, then the
    router opens the online side and joins. If the room is in a match with a seat for this player, the match starts
    through the same path with `known > 0`.
- This is done **first, on protocol 1, with no visible change** (phase P0), because it is the riskiest part and
  `npm run e2e:online` already tests exactly it.
- The alternative (keep the reload between lobby and match, and come back by the seat's token) reuses more of today's
  code but keeps a loading page in the middle of every match's start and loses the warmed map. Not recommended; it is
  the fallback if P0 proves harder than it looks.

### 13.3 Reusing the setup's pickers

`setup.ts` builds each team's card and the rules' steppers inside `SetupScreen`. They move to `ui/pickers/` as
components that take a small model and an `onChange`, and render themselves:

- `teamCard(model, { editable, compact })`: used four times by the local setup (all editable) and once per slot by
  the lobby (only the player's own is editable; the host's view of a computer's slot is editable).
- `optionsPanel(model, { editable })`: used by the local setup and by the lobby (editable for the host, text for
  the others). Make a Room does not use it from P2a on (its pane has two controls, §3.4); for the one phase P1 it
  does (§15).

The local setup keeps its `SetupChoice`; the lobby maps `RoomState` to the same models. The local setup must look and
behave exactly as today after the extraction (its screenshots are compared in P0).

### 13.4 The 3D layer under the screens

The menu layer exists (`MenuLayer`, `Heroes`): the map at rest, tinted in the teams' colours, the fighters in front.
Each screen sets its mode through the router:

| Screen | Map | Fighters | Tint |
|---|---|---|---|
| Home | the default map | two, as the setup's | Red, Blue |
| Local setup | as today | as today | as today |
| Gate, hub pages | the map that is there (no change, no work) | one: the creature the player last played, to the right | neutral |
| In a room, on any hub page (D57) | **the room's map and seed** | one per slot that is not closed, in the slot's creature; a computer's dimmed; an open slot empty; a hidden pick a dark shape until the match starts (D62) | the first and last sides' colours |
| Results | the match's map as it ended | as the end screen today | |

Fighters follow `room.changed`: a pick changes one fighter (`heroes.set`), a slot opened or closed changes the count
(`heroes.count`), as the setup does on a species or teams change.

### 13.5 What changes on the local side

- The setup's **Go Online** button and `SetupHooks.onOnline` go. The setup gains **Back** (to Home).
- The settings page loses its **Account** tab. The names a player gives its bugs move to a tab **Names** (they are
  kept locally, as today, and used by local matches); the hub's Account page edits the account's copy.
- Nothing in Local asks the server anything (`account.me()` at load goes; it moves into the session).

### 13.6 Performance

- D53. **The lobby's map is generated, meshed and warmed while the players gather.** The lobby's state holds the
  scenario and the seed (D33). On entering a lobby, and on each change of map or seed, the client loads that map
  under the menu through the path a map change in the local setup takes today (the generate worker, the mesh
  workers, then `stage.warm()`), and tells the room `lobby.warm`. When Start comes, the match begins as a local one
  does: on a map that is already compiled. The pipelines' rule (nothing compiled in a drawn frame) holds because it
  is the same path.
- A change of map is the only costly thing in a lobby. Guards: the server takes at most one map or seed change each
  2 s from a host; the client waits 400 ms after the last `room.changed` that changed the map before it starts
  loading, and drops a load that was overtaken (the generate worker's requests carry a token today).
- D68. **A hidden tab is a case of its own.** Browsers stop frames and slow timers in a background tab, and the
  warm-up waits for frames. So: the calls to the player (a join, all ready, the countdown, "Still there?") are made
  from the connection's message handler with a sound and the tab's title, never from a frame; the client says
  `lobby.warm` only when it is true, so a hidden tab shows "loading the map" to the others; when Start comes for a
  tab that is not warm, the loading step of §3.6 covers it (the tab is called, and warms as soon as it is seen).
  - **The heartbeat must not depend on the page's timers.** (Rewritten in draft 3.) Chrome throttles a hidden
    tab's chained timers to once a minute after it has been hidden 5 minutes and silent 30 seconds; a WebSocket does
    not exempt it, and playing audio does but the game has Mute. A client-timed ping would stop, the server would
    close at 45 s, and the seat of the player who waits in a background tab (the main case with few players) would
    open. So: **the server sends `ping`; the client answers `pong` from the message handler**, which is not
    throttled.
  - The client's own clocks (noticing that the server went silent for 45 s, the reconnect's back-off, the countdown
    it draws) run on **a small dedicated worker** that posts a tick each second (`net/ticker.worker.ts`; worker
    timers are not throttled with the page). The first reconnect attempt is made at once from the socket's `close`
    event, and again at once on `visibilitychange` (shown) and on the browser's `online` event; only the later
    attempts wait for the ticker.
  - Nothing in the session uses `setTimeout`, `setInterval` or a frame for a deadline (a test in
    `tests/architecture.test.ts` forbids them in `src/net/session.ts`).
- Ready does not wait for the map. A slow machine shows a small "loading the map" on its member's row; if it is still
  loading at Start, the loading step of §3.6 covers it.
- The server generates the map at Start, not in the lobby (a lobby may change maps many times; the server would pay
  each time). Its cost is in §11.6.
- The hub's screens are DOM only. While a hub page covers most of the picture, the 3D layer keeps drawing (it is
  cheap at rest) but no map work starts unless a lobby asks for it. `npm run perf:steady -- <port> menu` must not
  get worse with the hub open; a `perf:lobby` script measures a lobby with two map changes (frames, long tasks,
  `[warm]` lines).
- Lists (rooms, friends, rankings) render at most 100 rows and update by key, not by rebuilding.
- The connection's messages are small JSON; no change to the match's traffic.

### 13.7 Accessibility and input (PC first)

Every screen works with the keyboard alone (Tab, arrows in steppers, Enter, Esc for back). Focus goes to the main
action of each screen (on Home by D59, Quick Match on Play, Ready or Start in a lobby). Ready and Start have
their own sounds. Text sizes and contrasts follow the setup screen's. Touch works because everything is a button, but
no phone layout is designed here.

---

## 14. Testing

| Layer | What | How |
|---|---|---|
| Unit (pure) | `net/lobby.ts`: every rule of §4 as a table of cases (who may change what in which state, D13, ranked preset, `buildSetup` gives a setup that `setUp` accepts for every scenario and team count) | Vitest |
| Unit (pure) | `protocol.ts` readers: each message; random JSON never throws and never yields a value outside its type | Vitest, property test |
| Unit | `limits.ts` (buckets with a test clock), `names.ts` (folding, the list, reserved), friend requests by email (same answer and same writes for every case) | Vitest |
| Integration through rooms | The whole life with fake peers and a test clock, as `tests/net.test.ts` does today: create → join → picks → ready → start → countdown → match played to its end by brains → result kept → back to lobby → a second match kept. Host leaves (migration). Kick and the ban from the room. Lock. Reconnection in each state (§10.7). Idle and empty clean-up. Ranked: preset forced, seats drawn, the daily cap said in the lobby (what a difference of checkpoints does is in the fairness row). Solo room: goals and experience, no rating. Guests: level 1, no experience. | Vitest |
| Integration, API | Friends, blocks, presence visibility, invites' limits, enumeration (sign-up, forgot, requests: same status, same body), CORS and origin rules, the proxy's address, delete and export | Vitest against `Api` with a memory store, as `tests/accounts.test.ts` |
| Sessions by server (D69) | Unit: a token kept under origin A is never returned for origin B (`hello`, `identify`, HTTP bearer); `?server=` is ignored in a production build unless listed, honoured in development; a `#session=` with no remembered sign-in is dropped; today's one kept session moves under the build's server. End to end: a page opened with `?room=K7QF&server=ws://<a second test server>` while signed in to the first: the second server receives no session (it logs every `hello`), in a production build it receives no connection at all. | Vitest; headless Chrome with two servers |
| Architecture | `net/lobby.ts` and `net/lines.ts` are pure; `ui/screens/` does not import `main`; no `innerHTML` with variables in `src/ui/` | `tests/architecture.test.ts` |
| Determinism | Golden replays unchanged by every phase (nothing here changes the game) | `npm run test` |
| End to end, two browsers | `scripts/online-e2e.ts`, extended: page A goes Home → Online → guest → Make a Room; page B opens the link; both pick, Ready, Start; bots play (`?bot=`); results; Back to the lobby; a second match. Variants: `LEAVE` in the lobby, in the match (as today), host leaves, reload in each state, three and four seats, an account on each side for ranked. It fails on any `[warm]` line, console error, desync or stuck page. | headless Chrome over CDP, muted |
| End to end, hidden tab (D68) | Page B's tab is put in the background (over CDP). A joins: B's title changes and its join sound is asked for. Start with B hidden: B is counted loading, then shown, then plays. "Still there?" reaches a hidden tab (title and sound) and its answer is taken. **The run is muted (`--mute-audio` and the game's Mute) and keeps B hidden for 7 minutes** (past the 5-minute throttle): the connection holds, the seat is kept, a join still calls. The server is then stopped and started: B reconnects while hidden. | headless Chrome over CDP |
| Integration, fairness | One client sends a wrong checkpoint: the match stands and is rated, only it is told (D36). The server differs from all: void, flagged. Early ranked leave: the leaver loses, the stayer's rating does not move (D38). A ranked leave and a lost connection end the match with the stayer's win and no stand-in (D64). Masked picks never reach the other client before `start`, through a cancelled countdown and a leave-and-return included (D62). No kick in ranked (D63). A guest's seat survives `identify`; a guest's held match is given once (D61, D65). A request by email never auto-accepts (§7.1). | Vitest |
| Performance | `perf:steady` with the hub open; `perf:lobby`; the server's start time per map logged | scripts |
| Manual, with real input | Each phase is played by hand through its screens before it is called done (keyboard and mouse, two windows) | the owner's rule |

---

## 15. Delivery, in phases

Each phase ends with the game working, `npm run typecheck && npm run test` green, the golden replays untouched, and
`npm run e2e:online` green.

**Order of work**: **P0a → P1 → P0b → P2a → P2b → P3 → P4 → P5**. P1 needs only P0a, so the first
visible result (Home and the hub) comes early, and the risky groundwork (P0b) follows it.

### P0. Groundwork (nothing visible changes), in two parts

- **P0a**: (a) `ui/pickers/` taken out of `setup.ts`. Done first, before P1.
- **P0b**: (b) the online glue taken out of `main.ts` into `src/online/onlineMatch.ts`, and **an online match
  started and left inside the page** (D52), still on protocol 1; (c) on the server, `Room`'s match logic into
  `MatchRun` (D30) and `Lobby` renamed `Rooms` (D29). Done after P1, before P2a.
- Tests: existing unit and room tests unchanged and green; `e2e:online` in all its variants; screenshots of the
  local setup before and after; `perf:map`, `perf:steady` unchanged.
- Risks: `main.ts` state that survives from one match to the next in a way local play never exercised (the online
  listeners, the status line, tuning from the setup). Mitigation: `e2e:online` gains "two matches in one page".
  This is the phase most likely to take longer than planned; nothing else depends on its date but P2.

### P1. Home and the hub

- Scope: Home (§3.1) with the build's fact and the focus rule (D58, D59); the gate (§3.2); the hub's frame with Play,
  Goals, Rankings, Account as pages (§3.3, §8); guests named once; the blocking pane for a session that ended; **sessions kept by server origin and `?server=`
  limited (D69)**, since this is the first phase that sends a session from the new screens;
  Local cleaned of everything online (§13.5). Friends shows "to come".
- **What can be played online at the end of P1** (all of it on protocol 1 and today's server, so P1 is a whole game):
  - **Join by code** and **the list of rooms** on the Play page (both final).
  - **Make a Room, as a temporary pane for this phase only**: the options panel (map, teams, each team's creature
    and who plays it, rules) and "who may join", then Create. It builds the `MatchSetup` on the client and sends
    today's `create`, exactly as the old box did, but from choices made **inside the online side**, never from the
    local setup. In P2a this pane is replaced by the two-control pane of §3.4 and the lobby. **In P1 only**, the maker
    picks every team's creature here, as today's box does (protocol 1 has no way for a joiner to pick); from P2a
    each player picks its own (D9, O12).
  - **A solo room** from the same pane (the computer on the other seats), as today.
  - **Not ranked.** The Play page of P1 and of P2a does not offer ranked at all; it comes with P2b, complete. (The
    server still has today's ranked rooms; nothing in the hub makes one. Nothing appears and then vanishes.)
- **Entering and leaving a room is still a page load in P1** (P0b comes after). Create or Join goes to `?room=CODE`
  as today, to today's waiting box with the code (the wheel's last phase), then the match. When the match ends, or
  the player leaves, the page loads again and **lands on the hub's Play page**, not on Home: the client keeps "came
  from the online side" in `sessionStorage` for that. No name is asked (the session or the guest name is kept).
  A failed join lands there too, with its text (§12).
- Server: none, except D49 and D50 (small, independent, overdue).
- Thrown away later (in P2a): the temporary Make a Room pane and its client-built `MatchSetup`; the waiting box;
  the page load into and out of a room with its "came from the online side" mark.
- Tests: screens by the keyboard; e2e path through Home → Online → Make a Room → join by link; no request to the
  server from Home or Local (a test watches the network in headless Chrome).
- Risks: low. Mostly layout.

### P2. The lobby (the heart), in two parts

- **P2a, hosted casual rooms**: protocol 2 with `hello`, `identify` and identity; the room's states; the server
  builds the setup (D31 to D33); the Room page inside the hub with the room bar and the calls back (D57, D68); roles,
  slots, picks, Ready, Start, countdown, computers, visibility, lock, kick, host passing; the map warmed in the lobby
  (D53); a guest's seat carried into an account (D61); one-sided desync handling (D36, D54); results where Back to
  the lobby already returns to the same room; reconnection and clean-up; the socket's limits; the failure texts;
  **a block list kept on the client** (hide a player's chat and refuse to be put with them by Quick Match later;
  the account's block list replaces it in P4), so that the first public test already has it.
- **P2b, ranked and replay**: the ranked preset, the drawn map and seats (D34, D35, D37), hidden picks (D62), no
  kick (D63), the leave and wait rules (D64), the asymmetric early leave (D38), the rated-or-not line and tile
  (§4.9, §3.4), the person-timers if the owner keeps them (D66, O13), a guest's held match (D65).

The whole of P2, for reference:

- Scope: protocol 2 (§10.2 to §10.6): `hello`, identity, `room.*`, `lobby.*`, `start`, `loaded`; the room's states;
  the server builds the setup (D31 to D33); the lobby screen (§4, §5) with roles, slots, picks, Ready, Start,
  countdown, computers, visibility, lock, kick, host passing; the map warmed in the lobby (D53); results with Back
  to the lobby (D24, D25); reconnection in every state (§10.7); clean-up (§10.8); the limits of §11.6 that concern
  the socket; the failure texts of §12.
- Thrown away: `OnlineBox`, `waitingBox`, `create` with a setup, `join` with growths and session, `presence`,
  `goToRoom`, `enterRoom`, protocol 1.
- Tests: all of §14's unit and room rows for the lobby; e2e as described; `perf:lobby`.
- Risks: the size of the phase, which is why it is two parts by plan. P2a alone leaves a complete casual game
  online. Ranked is not offered in the hub in P1 or P2a and arrives whole in P2b (§15, P1); the Quick Match tile's
  Casual / Ranked switch arrives with it.

### P3. Finding matches

- Scope: Quick Match and `auto` rooms with their defaults (§6.2, D16); the counts of players and rooms (D55); "Play
  the computer now" and the named states of being alone (D56); the solo tile with the cap shown (D15, O7); the list
  pushed over the connection with filters (§6.3); quick chat (§4.11); the controls card and the first-match hint
  (§5, §3.4); the strip of goals on the Play page and in the lobby (§8.4).
- Tests: room tests for quick match's choice (fullest, oldest, blocked, kicked), `auto` start, chat limits; e2e:
  two pages press Quick Match and meet.
- Risks: low.

### P4. Friends

- Scope: §7 whole: tables, the HTTP calls, requests by name and email, presence, invites and their states, blocks
  on the account (taking in the client's list of P2a), Recent players, the Friends page and button, Add friend / Block / Report on the results and in the lobby; `friends` visibility of rooms; reports
  stored (§11.4).
- Tests: the enumeration tests; presence visibility (never to a non-friend, never when blocked, Appear offline);
  invite limits; e2e: A adds B by name, B accepts, A invites B into a lobby, they play.
- Risks: privacy mistakes. Every answer of a friends call is reviewed against §7.1 and §11.7 before it ships.

### P5. Hardening (before hosting, which is last)

- Scope: `GAME_ORIGINS` for CORS and the socket; `TRUST_PROXY`; CSP; all limits tuned; names' word list and folded
  key (with a migration of existing names); bans, rename, reports in the admin API; draining (D45); delete and
  export of an account; the server's start time measured and, only if needed, matches moved to worker threads; a
  load test (a script that opens 200 connections and 50 rooms played by brains) with the loop's stall measured.
- Tests: the load test's numbers written into this document; a pass with a hostile client script (malformed
  messages, floods, every host-only message sent by a non-host, every lobby message sent in every state).
- Risks: none to the game; this phase can run beside others.

### P6. Later (each its own decision)

Spectators (join a room as a member with no seat; `start` with the inputs so far already gives a late client the
match). Allies and co-op (§9; first the game rules). A party that stays together from room to room (in practice,
"Back to the lobby" already keeps a group together; a party only adds moving the group to another room). Seasons.

### What is kept and what goes

| Kept as it is | Kept, moved or reshaped | Thrown away |
|---|---|---|
| `Lockstep`; the input, check, hold, stand-in, desync, goal, result messages; `Results`, `Goals`, `glicko`, `Store`, `Config`; accounts, sessions, email links, Discord; `AccountClient`; room codes; the stand-in and clock rules; `e2e:online`'s method | `Room`'s match logic → `MatchRun`; `Lobby` → `Rooms`; `GoalsPage`, `RankingsPage`, `AccountPane` → hub pages; `OnlineStatus`; `RoomListed` (new fields); `NetClient` (request/answer, heartbeat, reconnect); `setup.ts` (pickers out); `main.ts` (online glue out, in-page start); the settings page (Account tab → Names) | `OnlineBox`, `waitingBox` and their CSS; the Go Online button; `create` carrying a `MatchSetup`; growths and the session inside `join`; `presence`; `goToRoom`, `enterRoom`, the reload between menu and room; a room that starts by itself when full; client tuning in online rooms; protocol 1 |

---

## 16. Decisions for the owner

Each has a recommendation; the plan above assumes it.

| # | Decision | Recommended | Alternative |
|---|---|---|---|
| O1 | May **guests** make rooms, public ones too? | **Yes.** The fastest way in for a friend with a link; names are checked (D48) and the host can be reported by accounts. | Guests only join; making a room needs an account. Safer for the public list, but a wall in front of the first match. |
| O2 | **Levels in ranked?** Today ranked uses each account's level with its creature. | **No: ranked is played level, everyone with the same kit** (a fixed level set by the server, so that every special is open; to be checked against what a match without growth opens today). A ladder should measure play, not hours. | Keep levels in ranked (today's behaviour): progress matters everywhere, new players start behind. |
| O3 | **Ranked team count.** | **Two players only** for now. Free-for-all with three or four invites two to gang up on one, and the ratings cannot tell. | Keep 2 to 4 rated by pairs, as the server does today. |
| O4 | **Chat.** | **Quick chat only** (fixed lines and emotes), in the lobby and the match (D26), with a "mute all" that is remembered. | None at all (simplest); or free text in private rooms only (needs a filter and reports with text). |
| O5 | **Default visibility of Make a Room.** | **Public**, chosen on the one small pane before the room exists (§3.4), so a room for friends is never listed first. With few players, every hidden room is a room nobody finds. | Private by default (friends first), public by choice. |
| O6 | **Where the solo match against the computer is offered online, and its name.** | A third tile on the Play page, "Solo against the computer", with the line that it is played on the server and counts for goals and experience, not rankings. Explicit, never silent. | Only as "Make a Room" with computer seats (no tile): fewer choices on the page, harder to find. |
| O7 | **Experience against the computer.** | Scaled by the computer's skill (easy less, hard full) and capped per UTC day; both server settings. The cap is shown ("Experience against the computer today: 300 / 500") on the solo tile and the results. Goals count in full. | Full experience always (simplest; invites farming on easy). |
| O8 | **A friend request to an email with no account.** | **No email is sent**; the request waits 30 days for that email to sign up (D41). | Send one invitation email per address per month: growth, at the cost of being a way to mail strangers. |
| O9 | **Ranked in private rooms** (two friends, rated). | **Allowed**, limited by the daily cap per opponent that exists. | Ranked only in public rooms and Quick Match. |
| O10 | **Local and online progress.** | **Apart, and labelled** (D42): local levels on the local side, the server's online. | One progress: local matches would then have to go through the server, which was refused. |
| O11 | **Room codes.** | **Stay four characters**, with the join limit (D46), lock and kick. Easy to say aloud. | Five or six characters: harder to guess, harder to dictate. |
| O12 | **Who picks the teams.** | **Each player its own** (D9); the host picks the map and rules and the computers' teams. | The host picks all (as the local setup does). Not recommended: nobody wants their creature chosen for them. |
| O13 | **The two person-timers before Start** (D66): an idle public host loses the role after 60 s + 30 s; in a full Quick Match room a player not Ready after 90 s is asked "Still there?" and moved out 30 s later. | **Keep both**, in public rooms only, never with a ticking number, never shown to the room. Without them one absent stranger holds a public room until the others give up, and with few players each lost room matters. | **No timers at all** (the strict reading of "nothing counts down before that"): the host kicks, the others leave and find another room. |
| O14 | **Ranked picks hidden until the match starts** (D62). | **Yes.** A pick locks at Ready (the host's at Start) and shows in the loading step, when a leave is already a forfeit. | Picks visible as made (simpler; invites endless counter-picking on a ladder rated per creature). |
| O15 | **What Home shows for Play Online before a server exists** (D58). | **The button, disabled, with "Online play is coming soon."** It tells visitors of the demo what is coming. | Hide it: Home then has one choice and goes straight to the local setup. |
| O16 | **Alone in a casual Quick Match room: "Play the computer now"** (D56). | **Yes**, with its line that it counts for goals and experience and not for rankings. It is the player's own click, so it is not the silent routing that was refused. | No button: the player goes back and picks the solo tile themselves. |
| O17 | **A guest who signs up or in on the results gets that match's experience and any goals it moves** (D65). | **Yes**: one match, held 30 minutes, counted at the claim. The best moment to ask for an account is right after a good match. | No: an account starts from its next match (simpler; the results then only say what an account would give). |
| O18 | **Creature levels in casual Quick Match rooms** (D16). | **Off.** The first match against a person is on equal terms; hosted casual rooms keep the host's choice (default on), and the solo room keeps levels on. | On (as hosted rooms): progress shows everywhere, and a new player or a guest at creature level 1 meets levelled accounts in their first human match. |
| O19 | **May an admin see an account's email?** (decided 2026-12-05) | **Yes, on the admin page's Players tab only, for support and security** (D70): the search finds by a part of a name or of an email ("must allow partials (contains)", the owner's mandatory requirement, the same day), shows the emails, and every such reading is written in the admin history. | Nobody but the owner sees it (the plan until this date): support cannot find an account by the address its owner writes from. Or by the whole name or email only (the first form, replaced the same day). |
| O20 | **What may an admin do about an account its owner cannot get into?** (decided 2026-12-05) | **Reset its password, and nothing else** (D71): the sessions end, the password signs in no more, the owner sets a new one by their own email; written in the history, no undo. | Change the account's email (refused: "a high-risk security action"; maybe later, a migration between accounts with strong proof). Make a recovery link to hand to the player (refused: "no links travelling who knows where"). |
| O21 | **An Accounts tab on the admin page?** (decided 2026-12-05) | **Yes** (D72): the accounts in numbers, nothing of any one account. | None. |

---

## 17. Deliberately left out

| # | Left out | Why |
|---|---|---|
| X1 | Free text chat and voice | Moderation cost (D26). |
| X2 | Spectators in the first build | Shaped for (D7, `role`, `seat: -1`); built in P6. This answers the lead engineer's second open question: later. |
| X3 | Allies, co-op | Shaped for (§9); the cost is in the game's rules. |
| X4 | A skill-matched queue, estimated waits, widening windows | Fiction with a small player base (§6.1). |
| X5 | Parties that move between rooms | "Back to the lobby" keeps a group together already. |
| X6 | Vote-kick, vote on the map, map vetoes | The host decides; in ranked the server does. Votes need crowds. |
| X7 | Seasons, ranked tiers and their names, rewards for rank | The rating and the list are enough until there are players to rank. |
| X8 | Clans, tournaments, a news feed, a shop | Out of the demo's reach. |
| X9 | Two players sharing one team | A different input model; not needed for allies. |
| X10 | Push notifications, email notices of requests and invites | Opt-in work and mail reputation; in-game notices only. |
| X11 | Friends lists from Discord | Would need more Discord permissions than "identify". |
| X12 | Rooms that survive a server restart; more than one server process | Rooms live in memory by design; draining covers restarts. A second process needs a shared registry, not worth it at this size. |
| X13 | Anti-cheat beyond the server's simulation | Out-of-turn and impossible inputs are already refused; aim help on one's own turn cannot be detected in a deterministic game and matters little here. |
| X14 | Phone layouts of the online screens | PC demo first. |

---

## 18. Answers to the lead engineer's draft

- **Home with Play Local / Play Online**: kept (§3.1).
- **A hub with a side menu (Play, Goals, Rankings, Friends, Account)**: kept, with a top bar for the player card,
  the connection and friends (§3.3). "Find a room", "Make a room" and "Join by code" are not three menus: the Play
  page shows the tiles, the code field and the list at once (§3.4), and adds Quick Match and the solo tile.
- **Guests asked for a name once**: kept (D3), with the name checked and barred from account names (D8).
- **Lobby: the host picks map, teams, rules, ranked, open or private; each player its own team; Ready; the host
  starts; empty seats block Start; code and link visible**: kept (§4), with these changes:
  - the host is a member, not the first seat; members and seats are two lists (D6, D7);
  - three visibilities and a lock, not open/private (D23);
  - in ranked the host chooses nothing of the match: preset, map and seats are the server's (D34, D35, D37);
  - a 3-second countdown after Start, cancellable (D21);
  - Quick Match rooms start on the last Ready (D16);
  - the room survives its host and plays match after match (D22, D24).
- **"The map is generated only after Start"**: **changed.** The server draws the seed when the lobby is made, and
  every client generates and warms that map while the players gather (D33, D53). Start is then instant, and the
  lobby shows the real battlefield. Only the server's own generation waits for Start.
- **"A room gets a lobby phase before the match; protocol version bump"**: kept, and more: the client stops sending
  the match's setup at all (D31), the connection gets an identity (D28), tuning is the server's (D32).
- **Order "1+2, then 3, then friends"**: kept, with a groundwork phase before it (P0: the online match inside one
  page load, D52) and a hardening phase after it (P5).
- **Open question: who picks the creature**: each player (D9, O12).
- **Open question: spectators joining a started match**: later (X2), with the data shaped for it now.

---

## 19. What changed in draft 2 (the designer's first review)

| Item | Change | Where |
|---|---|---|
| B1 | A client cannot void a match: the server is the truth; a one-sided difference is told to that client only; void only when the server differs from every client; repeats go to the admin. | D36 (rewritten), D54, §3.7, §10.4, §12 |
| B2 | An early ranked leave is asymmetric: the leaver always loses in full and it counts as a leave; only the stayer's gain is withheld. | D38 (rewritten), §11.4 |
| B3 | Being alone is a named state: counts of players and rooms, "Play the computer now", the ranked ways on, the `auto` room's defaults stated. | D55, D56, D16, §3.4, §6.2 |
| B4 | The lobby is a page of the hub, with a room bar on the other pages and calls back; browsing never takes Ready back. | D57, §3.5, §5, §13.1, §13.4 |
| B5 | Online is a fact of the build (the address; in development, localhost by default); "coming soon" without it; focus on Home. | D58, D59, §3.1 |
| B6 | A guest's seat is carried into an account; a session's end is a blocking pane, never a silent guest; the rule for each state. | D61, §3.3, §10.2 (`identify`), §11.2 |
| B7 | Ranked: picks hidden until both Ready; no kick, no swap, no ratings in the lobby; a leave ends the match with the stayer's win, a lost connection after a wait; no stand-in. | D62, D63, D64, §6.4 |
| B8 | The two person-timers are an owner decision; no ticking number is ever shown. | D66, O13 |
| S1 | Make a Room: one small pane (who may join, Ranked), then the lobby. | §3.4 |
| S2 | Guests are told the truth; the results say what the match would have given and give it on sign-up. | D65, O17, §3.8, §8.1 |
| S3 | Quick Match skips rooms just left; a hosted room marks what is not standard. | §6.2 |
| S4 | Two fixed names for the two levels; "1 v 1"; a glossary. | §1.4 |
| S5 | Order P0a → P1 → P0b → P2a → P2b; a block list on the client from P2a. | §15 |
| S6 | A request by email never auto-accepts. | §7.1 |
| S7 | Recent players; the inviter sees each invite's state. | §7.3, §7.6 |
| S8 | The hidden tab: designed for and tested. | D68, §14 |
| S9 | Caps as server settings; the target stated. | D67 |
| S10 | The Quick Match tile says when no rated opponent is left today. | §3.4, §4.9 |
| S11 | A controls card while waiting; a hint to the solo tile for a first match. | §5, §3.4 |
| S12 | A kick bans a guest by its key, not by its address. | §4.6 |
| S13 | The cap of experience against the computer is shown. | O7, §3.4 |

---

## 20. What changed in draft 3 (the designer's second review)

| Item | Change | Where |
|---|---|---|
| B9 | Ranked picks are revealed by `start`, in the loading step, not in the countdown; the host's pick locks at Start; the countdown is cancellable in ranked as anywhere; leaving a countdown is no longer a counted leave. | D62 (rewritten), D21, §6.4, §11.4, O14 |
| B10 | P1 is specified as playable on protocol 1: a temporary Make a Room pane (thrown away in P2a), entering and leaving a room by a page load that lands on the Play page, no ranked in the hub until P2b; §5 and §13.3 corrected. | §15 (P1, P2), §5, §13.3 |
| B11 | The server sends the ping and the client answers from the message handler; the client's deadlines run on a worker's ticker; first reconnect from events; the hidden-tab test is muted and lasts 7 minutes. | D68, §10.2, §14 |
| B12 | Sessions are kept by server origin and sent only to the origin that issued them; `?server=` only in development or for servers the build lists; a test. | D69, D58, §3.9, §11.1, §14 |
| S14 | Casual Quick Match rooms: creature levels off; an owner decision. | D16, O18 |
| S15 | Clients that differ from the server and from each other: the server stands, all flagged; the player ended by a second difference is told why; the stale test line corrected. | D36, §14 |
| S16 | "Still there?" covers every public ranked room; Block on the member's row. | §4.8 |
| S17 | A ranked match with both players gone: no result, not rated, no leave counted, the room closed. | §10.8 |
| S18 | `identify` runs the join's checks again; a kept guest name that became an account's is asked for again, once. | D61 |
| S19 | A guest's match is kept as facts and counted at the claim, for the account that claims it; the promise reworded. | D65, §3.8, O17 |
| S20 | "Look for a player again" on the results after "Play the computer now". | §3.8 |
