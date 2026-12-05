import { SPECIES } from '../../game/species';
import { MAX_TEAMS } from '../../game/sides';
import type { GoalView } from '../../net/account';
import { CHAT_LINES } from '../../net/chat';
import type { Answer, OnlineSession } from '../../net/onlineSession';
import type { OptionsChange, RoomState, TeamPick, ToServer2 } from '../../net/protocol2';
import { changeLines, lobbyView, nextSkill, pickNextClass, pickNextSpecial, pickSpecies, skillName, type LobbyView, type SeatView } from '../../online/lobbyView';
import { alone, notStandard, quickRules, saidColour, saidLine, saidParts, SOLO_LINE, truthLine, type AloneWay, type Social } from '../../online/finding';
import { inviteWord, type Friends } from '../../online/friends';
import { failText, MAP_SOON } from '../../online/texts';
import { OptionsPanel } from '../pickers/optionsPanel';
import type { SetupChoice } from '../pickers/picks';
import { TeamCard } from '../pickers/teamCard';
import { button, el } from './dom';
import { personActs } from './people';

export interface LobbyHooks {
  /** The room's link, to send to someone. */
  link(code: string): string;
  /** A control was used (a sound). */
  onPick(strong: boolean): void;
  /** Out of the room. */
  onLeave(): void;
  /** The names this player gives the bugs of a species (a guest's go with its pick). */
  names(species: string): readonly string[] | undefined;
  /** What the server said the last match was worth to this player ('': nothing said). */
  result(): string;
  /** The open goals a match may move, for the player's own seat card (§8.4; none: a guest, or not known yet). */
  ahead?(): readonly GoalView[];
  /** Whom this player mutes (for this visit). */
  social: Social;
  /** The player's friends, blocks and reports. */
  friends: Friends;
  /** Whether this player has an account behind it. */
  signedIn(): boolean;
  /** To the Friends page. */
  onFriends(): void;
  /** Invite a friend into this room; what it resolves with says why not ('': sent). */
  invite(name: string): Promise<string>;
  /** The controls, a line each (what, with which keys), with the player's own keys (§5). */
  controls(): readonly (readonly [string, string])[];
}

type Body = ToServer2 extends infer M ? (M extends unknown ? Omit<M, 'n'> : never) : never;

/** The lines the lobby keeps in sight: the last ones said. */
const LOG_MOST = 5;

/**
 * The lobby (online plan, §4 and §5): the hub's Room page. The room's options (the host's to change, text for the
 * others), a card for each seat (who is in it, what it plays, what may be done with it), who is in the room and what
 * changed, the room's code and link, who may join, and the one main button: Ready, or the host's Start with what it
 * waits for. It draws the room as the server last told it and asks for changes; it decides nothing (`lobbyView` asks
 * the lobby's own rules what may be pressed).
 */
export class LobbyPage {
  readonly root = el('div', 'hub-part lobby');
  private readonly title = el('h3');
  private readonly about = el('small', 'lobby-about');
  private readonly optionsBox = el('div', 'lobby-options');
  private readonly people = el('div', 'lobby-people');
  private readonly log = el('div', 'lobby-log');
  private readonly results = el('div', 'lobby-results');
  /** A ranked room's own line: what it plays by, and whether the next match will be rated. */
  private readonly rankedBox = el('div', 'lobby-ranked');
  /** A Quick Match room's own lines (it is listed, who is there, the ways on when alone), or what a hosted room plays that is not standard. */
  private readonly quickBox = el('div', 'lobby-quick');
  /** The room whose "keep waiting" was pressed (its code; '': none): its ways on are folded away. */
  private waiting = '';
  private readonly controlsBox = el('div', 'lobby-controls');
  private readonly chatBox = el('div', 'lobby-chat');
  private readonly chatLines = el('div', 'chat-lines');
  /** Invite friends: the friends who are online, a press each, and how each invite stands (§7.3). */
  private readonly inviteBox = el('div', 'lobby-invite');
  private inviteOpen = false;
  private chatOpen = false;
  private readonly seatsBox = el('div', 'lobby-seats');
  private readonly joinBox = el('div', 'lobby-join');
  private readonly line = el('p', 'lobby-line');
  private readonly go = button('', 'hub-go lobby-go', () => this.press());
  private readonly copyCode: HTMLButtonElement;
  private readonly copyLink: HTMLButtonElement;
  /** The options as the panel shows them: the room's, and what the host has just asked for. */
  private readonly choice: SetupChoice;
  private boxes = true;
  private panel: OptionsPanel | null = null;
  private panelEditable: boolean | null = null;
  /** Each seat's box, and its two cards (one to pick with, one that only shows). */
  private readonly seats: { root: HTMLElement; head: HTMLElement; body: HTMLElement; goals: HTMLElement; acts: HTMLElement; pick: TeamCard; show: TeamCard }[] = [];
  private readonly lines: { text: string; colour: string }[] = [];
  private was: RoomState | null = null;
  private view: LobbyView | null = null;
  private timer = 0;
  private open_ = false;
  /** The species this guest last sent its bugs' names for (in which room). */
  private named = '';
  private readonly off: () => void;

  constructor(
    private readonly session: OnlineSession,
    private readonly hooks: LobbyHooks,
  ) {
    this.choice = { scenario: '', teams: 2, species: [], specials: [], members: [], players: [], size: 3, seconds: 30, wind: 1, seed: 0, equal: false };
    // ---- the head: the room's code, what it is, its link, the way out
    const head = el('div', 'lobby-head');
    this.copyCode = button('Copy code', 'hub-small', () => this.copy(this.copyCode, this.session.room?.state.code ?? '', 'Copy code'));
    this.copyLink = button('Copy link', 'hub-small', () => this.copy(this.copyLink, hooks.link(this.session.room?.state.code ?? ''), 'Copy link'));
    const leave = button('Leave', 'hub-small lobby-leave', () => hooks.onLeave());
    head.append(this.title, this.about, this.copyCode, this.copyLink, leave);
    // ---- the options, and who is here
    const top = el('div', 'lobby-top');
    const side = el('div', 'lobby-side');
    this.log.setAttribute('role', 'log');
    // (who is here and whom to invite are one part of the side: the rows under it stay where they were)
    const who = el('div', 'lobby-who');
    who.append(this.people, this.inviteBox);
    side.append(el('em', '', 'In the room'), who, this.log, this.chatBox, this.controlsBox);
    this.inviteBox.hidden = true;
    this.controlsBox.hidden = true;
    this.quickBox.hidden = true;
    this.quickBox.setAttribute('role', 'note');
    this.chatLines.hidden = true;
    top.append(this.optionsBox, side);
    // ---- the seats
    for (let i = 0; i < MAX_TEAMS; i++) {
      const root = el('div', 'lobby-seat');
      const headBox = el('div', 'seat-head');
      const body = el('div', 'seat-body');
      const acts = el('div', 'seat-acts');
      const goals = el('div', 'seat-goals');
      goals.hidden = true;
      const hooksOf = {
        onSpecies: (k: number) => this.pick(i, (slot) => pickSpecies(SPECIES[((k % SPECIES.length) + SPECIES.length) % SPECIES.length].id, slot), true),
        onSpecial: () => this.pick(i, (slot) => (this.slot(i) ? pickNextSpecial(this.slot(i) as RoomState['slots'][number], this.session.room?.state.options.levels ?? false, slot) : null), true),
        onClass: (k: number) => this.pick(i, (slot) => (this.slot(i) ? pickNextClass(this.slot(i) as RoomState['slots'][number], k, slot) : null), false),
        onPlayer: () => undefined,
      };
      const pick = new TeamCard(i, hooksOf, { compact: true, players: [] });
      const show = new TeamCard(i, hooksOf, { compact: true, players: [], editable: false });
      root.append(headBox, body, goals, acts);
      this.seats.push({ root, head: headBox, body, goals, acts, pick, show });
      this.seatsBox.append(root);
    }
    // ---- the foot: who may join, what it waits for, the main button
    const foot = el('div', 'lobby-foot');
    this.line.setAttribute('role', 'status');
    foot.append(this.joinBox, this.line, this.go);
    this.results.hidden = true;
    this.rankedBox.hidden = true;
    this.rankedBox.setAttribute('role', 'note');
    this.root.append(head, this.rankedBox, this.quickBox, top, this.results, this.seatsBox, foot);
    this.off = session.watch(() => {
      if (this.open_) this.refresh();
      else this.note();
    });
    hooks.friends.watch(() => {
      if (this.open_) this.refresh();
    });
    session.on((m) => {
      if (m.t === 'notice' && m.code === 'room-idle') this.sayIdle();
      else if (m.t === 'notice' && m.code === 'broken') this.say(failText('broken'));
      else if (m.t === 'said') this.heard(m.member, m.line);
    });
  }

  /** The page is shown. */
  open(): void {
    this.open_ = true;
    this.refresh();
    this.go.focus({ preventScroll: true });
    window.clearInterval(this.timer);
    // (the countdown's number)
    this.timer = window.setInterval(() => {
      if (this.session.room?.state.state === 'countdown') this.drawMain();
    }, 200);
  }

  close(): void {
    this.open_ = false;
    window.clearInterval(this.timer);
  }

  dispose(): void {
    this.close();
    this.off();
  }

  private slot(i: number): RoomState['slots'][number] | undefined {
    return this.session.room?.state.slots[i];
  }

  /** A line in the lobby's log (the last few stay in sight). */
  say(text: string, colour = ''): void {
    if (!text) return;
    this.lines.push({ text, colour });
    while (this.lines.length > LOG_MOST) this.lines.shift();
    this.log.replaceChildren(
      ...this.lines.map((l) => {
        // (a chat line's speaker, in its side's colour)
        const { who, rest } = saidParts(l.text, l.colour);
        const p = el('p', '', rest);
        if (who) {
          const name = el('b', '', who);
          name.style.color = l.colour;
          p.prepend(name);
        }
        return p;
      }),
    );
  }

  /** A member said a quick chat line: into the log, unless that player is muted or blocked (§4.11). */
  private heard(member: number, line: string): void {
    const room = this.session.room;
    if (!room) return;
    const who = room.state.members.find((m) => m.id === member);
    if (who && member !== room.me && !this.hooks.social.hears(who.name)) return;
    this.say(saidLine(room.state, member, line, room.me), saidColour(room.state, member));
  }

  /** The quick chat: a button that opens the lines (each a button: no free text, D26), and "mute all". */
  private drawChat(): void {
    const social = this.hooks.social;
    const open = button(this.chatOpen ? 'Close chat' : 'Chat', 'lobby-small', () => {
      this.chatOpen = !this.chatOpen;
      this.drawChat();
    });
    open.setAttribute('aria-expanded', String(this.chatOpen));
    const mute = button(social.muteAll ? 'Chat muted' : 'Mute all', `lobby-small${social.muteAll ? ' on' : ''}`, () => {
      social.muteAll = !social.muteAll;
      this.drawChat();
    });
    mute.setAttribute('aria-pressed', String(social.muteAll));
    mute.title = "nobody's chat lines are shown; remembered from match to match";
    const row = el('div', 'chat-row');
    row.append(open, mute);
    this.chatLines.hidden = !this.chatOpen;
    if (this.chatOpen && this.chatLines.childElementCount === 0) {
      for (const l of CHAT_LINES) {
        const b = button(l.text, `lobby-small${l.kind === 'emote' ? ' emote' : ''}`, () => void this.ask({ t: 'say', line: l.id }));
        this.chatLines.append(b);
      }
    }
    this.chatBox.replaceChildren(row, this.chatLines);
  }

  /** One of the ways on of one who waits alone in a Quick Match room (D56, §6.2). */
  private way(way: AloneWay): void {
    const code = this.session.room?.state.code ?? '';
    this.hooks.onPick(way === 'solo');
    if (way === 'solo') void this.ask({ t: 'lobby.solo' });
    else if (way === 'casual') void this.ask({ t: 'lobby.casual' });
    else if (way === 'wait') {
      this.waiting = code;
      this.refresh();
    } else this.inviting(true);
  }

  /** "Invite friends" is opened: the friends who are online, a press each; with none online (or for a guest), the room's link is copied, to send. */
  private inviting(on: boolean): void {
    this.inviteOpen = on;
    this.refresh();
    if (!on || this.mayInvite().length > 0) return;
    const code = this.session.room?.state.code ?? '';
    void navigator.clipboard?.writeText(this.hooks.link(code)).then(
      () => this.say(`${this.hooks.signedIn() ? 'No friend of yours is online. ' : ''}The room's link is copied: send it to a friend.`),
      () => this.say(`Send a friend the room's code: ${code}`),
    );
  }

  /** The friends this player may invite now: those online, if it has an account and the room lets it invite. */
  private mayInvite(): ReturnType<Friends['online']['slice']> {
    const room = this.session.room;
    if (!room || !this.hooks.signedIn()) return [];
    const s = room.state;
    if ((s.state !== 'lobby' && s.state !== 'countdown') || !(s.invites || s.host === room.me)) return [];
    return this.hooks.friends.online.filter((f) => !s.members.some((m) => m.name === f.name));
  }

  private drawInvite(s: RoomState): void {
    const friends = this.mayInvite();
    const full = !s.slots.some((q) => q.state === 'open');
    this.inviteBox.hidden = friends.length === 0 || (!this.inviteOpen && full);
    if (this.inviteBox.hidden) return;
    const f = this.hooks.friends;
    // (the list is of friends who are not in the room: one who joined by an invite and left may be invited again)
    for (const q of friends) f.notHere(q.id);
    this.inviteBox.replaceChildren(
      el('em', '', 'Invite friends'),
      ...friends.map((q) => {
        const row = el('div', 'lobby-person');
        const sent = f.inviteOf(q.id);
        row.append(el('b', '', q.name), el('span', '', sent ? inviteWord(sent) : q.presence.status === 'online' ? 'in the menus' : q.presence.status === 'lobby' ? 'in a lobby' : 'in a match'));
        const b = this.small(sent === 'expired' ? 'Invite again' : 'Invite', `Invite ${q.name} into this room`, () => {
          b.disabled = true;
          void this.hooks.invite(q.name).then((why) => {
            if (why) this.say(why);
            this.refresh();
          });
        });
        b.disabled = sent === 'sent' || sent === 'seen' || sent === 'joined';
        row.append(b);
        return row;
      }),
    );
  }

  /** A Quick Match room's lines, or what a hosted room plays that is not the standard rules (§6.2). */
  private drawQuick(s: RoomState): void {
    const room = this.session.room;
    if (!room) return;
    const state = alone(room);
    const odd = s.state === 'lobby' && s.host !== room.me ? notStandard(s, quickRules(this.session.limits)) : '';
    this.quickBox.hidden = !state && odd === '';
    if (this.quickBox.hidden) return;
    if (!state) return void this.quickBox.replaceChildren(el('b', 'odd', odd));
    const counts = this.session.rooms;
    const text = el('div', 'quick-text');
    // (who is there, D55: alone online, that says it all)
    text.append(el('b', '', state.listed), el('span', '', !counts ? state.line : counts.online <= 1 ? truthLine(counts.online, counts.waiting) : `${state.line} ${truthLine(counts.online, counts.waiting)}.`));
    this.quickBox.replaceChildren(text);
    if (this.waiting === s.code) return;
    const ways = el('div', 'quick-ways');
    for (const w of state.ways) {
      const b = button(w.label, w.way === 'solo' ? 'hub-go' : 'hub-small', () => this.way(w.way));
      b.title = w.about;
      ways.append(b);
    }
    this.quickBox.append(ways);
    if (state.kind === 'casual') this.quickBox.append(el('small', '', `Play the computer now: ${SOLO_LINE.charAt(0).toLowerCase()}${SOLO_LINE.slice(1)}`));
  }

  /** The controls, while the player waits alone, and for an account with no online match yet (§5). */
  private drawControls(s: RoomState): void {
    const waitsAlone = s.state === 'lobby' && s.members.length === 1 && s.slots.some((q) => q.state === 'open');
    const show = waitsAlone || (this.session.you?.first ?? false);
    this.controlsBox.hidden = !show;
    if (!show || this.controlsBox.childElementCount > 0) return;
    this.controlsBox.append(el('em', '', 'How to play'));
    for (const [what, keys] of this.hooks.controls()) {
      const row = el('div', 'control');
      row.append(el('span', '', what), el('b', '', keys));
      this.controlsBox.append(row);
    }
  }

  private sayIdle(): void {
    this.say(failText('room-idle'));
    const here = button('I am here', 'hub-small', () => {
      void this.session.request({ t: 'here' });
      here.remove();
    });
    this.log.append(here);
  }

  /** What changed since the room was last seen goes into the log (also while another page is up). */
  private note(): void {
    const room = this.session.room;
    if (!room) {
      this.was = null;
      this.lines.length = 0;
      this.log.replaceChildren();
      this.named = '';
      return;
    }
    if (this.was && this.was.code === room.state.code) for (const l of changeLines(this.was, room.state, room.me)) this.say(l);
    else {
      this.lines.length = 0;
      this.log.replaceChildren();
    }
    this.was = room.state;
    this.sendNames();
  }

  /** A guest's bugs take the names it gave them on this device: sent with its pick (an account's are its profile's). */
  private sendNames(): void {
    const room = this.session.room;
    if (!room || this.session.you?.kind !== 'guest' || room.state.state !== 'lobby') return;
    const mine = room.state.slots.find((s) => s.state === 'player' && s.member === room.me);
    if (!mine || !mine.species) return;
    const key = `${room.state.code}:${mine.species}`;
    if (this.named === key) return;
    this.named = key;
    const names = (this.hooks.names(mine.species) ?? []).slice(0, room.state.options.bugs);
    if (names.some((n) => n !== '')) this.session.send({ t: 'lobby.pick', names });
  }

  /** Ask the server; a refusal is said in the log. */
  private ask(m: Body, soon = ''): Promise<Answer> {
    return this.session.request(m).then((a) => {
      if (!a.ok) {
        this.say(a.code === 'flood' && soon ? soon : failText(a.code, a.message));
        this.refresh();
      }
      return a;
    });
  }

  private pick(i: number, make: (slot: number | undefined) => TeamPick | null, strong: boolean): void {
    const v = this.view?.seats[i];
    if (!v || !v.may.pick) return;
    const p = make(v.mine ? undefined : i);
    if (!p) return;
    this.hooks.onPick(strong);
    void this.ask({ t: 'lobby.pick', ...p });
  }

  private press(): void {
    const a = this.view?.main.ask;
    if (!a) return;
    this.hooks.onPick(true);
    if (a === 'start') void this.ask({ t: 'lobby.start' });
    else if (a === 'cancel') void this.ask({ t: 'lobby.cancel' });
    else void this.ask({ t: 'lobby.ready', on: a === 'ready' });
  }

  private copy(b: HTMLButtonElement, text: string, label: string): void {
    void navigator.clipboard?.writeText(text).then(
      () => {
        b.textContent = 'Copied';
        window.setTimeout(() => (b.textContent = label), 1600);
      },
      () => undefined,
    );
  }

  /** The options the host changed in the panel, asked of the server (what it refuses is put back). */
  private optionsChanged(): void {
    const o = this.session.room?.state.options;
    if (!o) return;
    const c = this.choice;
    const change: { -readonly [K in keyof OptionsChange]: OptionsChange[K] } = {};
    if (c.scenario !== o.scenario) change.scenario = c.scenario;
    if (c.size !== o.bugs) change.bugs = c.size;
    if (c.seconds !== o.turnSeconds) change.turnSeconds = c.seconds;
    if (c.wind !== o.wind) change.wind = c.wind;
    if (c.equal !== !o.levels) change.levels = !c.equal;
    if (this.boxes !== o.boxes) change.boxes = this.boxes;
    if (Object.keys(change).length > 0) void this.ask({ t: 'lobby.options', options: change }, MAP_SOON);
  }

  /** The panel shows the room's options (`force`: also what the host asked for and was refused). */
  private syncOptions(v: LobbyView, o: RoomState['options']): void {
    Object.assign(this.choice, { scenario: o.scenario, size: o.bugs, seconds: o.turnSeconds, wind: o.wind, equal: !o.levels, seed: o.seed });
    this.boxes = o.boxes;
    if (!this.panel || this.panelEditable !== v.mayOptions) {
      this.panelEditable = v.mayOptions;
      this.panel = new OptionsPanel(
        this.choice,
        {
          onMap: () => undefined,
          onPick: (strong) => this.hooks.onPick(strong),
          onChange: () => this.optionsChanged(),
          random: () => 0,
        },
        {
          editable: v.mayOptions,
          room: {
            boxes: () => this.boxes,
            onBoxes: () => (this.boxes = !this.boxes),
            onShuffle: () => void this.ask({ t: 'lobby.shuffle' }, MAP_SOON),
          },
        },
      );
      this.optionsBox.replaceChildren(this.panel.shelf, this.panel.place, this.panel.rules);
      this.optionsBox.classList.toggle('fixed', !v.mayOptions);
    }
    this.panel.refresh();
  }

  /** Draw the room as it stands. */
  refresh(): void {
    this.note();
    const room = this.session.room;
    if (!room) return;
    const s = room.state;
    const v = (this.view = lobbyView(room, this.session.you, this.left(), this.session.limits));
    this.title.textContent = `Room ${v.code}`;
    this.about.textContent = v.header;
    // ---- a ranked room: its rules are the server's, and whether the next match counts is said before Start
    this.rankedBox.hidden = !v.ranked;
    if (v.ranked) this.rankedBox.replaceChildren(el('span', '', v.rules), el('b', s.rated.on ? '' : 'off', v.rated));
    this.drawQuick(s);
    this.drawControls(s);
    this.drawInvite(s);
    this.drawChat();
    this.syncOptions(v, s.options);
    // ---- one who reads the results here (the page was loaded again on them): what the match was worth, and the way back
    const me = s.members.find((m) => m.id === room.me);
    const reading = me?.at === 'results';
    this.results.hidden = !reading;
    if (reading) {
      const back = button('Back to the lobby', 'hub-go', () => void this.ask({ t: 'lobby.back' }));
      this.results.replaceChildren(el('b', '', 'The match is over.'), el('p', '', this.hooks.result() || 'Its result is kept by the server.'), back);
      // (after "Play the computer now": the room may be listed again, as it was first asked for, §3.8)
      if (s.soloed && v.isHost) this.results.append(button('Look for a player again', 'hub-small', () => void this.ask({ t: 'lobby.again' })));
    }
    // ---- who is here
    this.people.replaceChildren(
      ...v.members.map((m) => {
        const row = el('div', `lobby-person${m.away ? ' away' : ''}`);
        const name = el('b', '', `${m.isHost ? '★ ' : ''}${m.name}`);
        if (m.css) name.style.color = m.css;
        if (m.isHost) name.title = 'the host';
        row.append(name);
        if (m.guest) row.append(el('i', '', 'guest'));
        row.append(el('span', '', m.me ? `you · ${m.status}` : m.status));
        const seat = v.seats.find((q) => q.member === m.id);
        const may = seat?.may ?? (v.isHost && !m.me && s.state === 'lobby' ? { kick: true, host: true } : { kick: false, host: false });
        if (may.host) row.append(this.small('Make host', `Make ${m.name} the host`, () => void this.ask({ t: 'lobby.host', member: m.id })));
        if (may.kick) row.append(this.small('Remove', `Remove ${m.name} from the room`, () => void this.ask({ t: 'lobby.kick', member: m.id })));
        if (!m.me) {
          // (whose chat is not shown for this visit; then Add friend, Block, Report: §7.4, §11.4)
          const social = this.hooks.social;
          const blocked = social.blocked(m.name);
          const muted = social.isMuted(m.name);
          if (!blocked)
            row.append(
              this.small(muted ? 'Unmute' : 'Mute', `${muted ? 'Show' : 'Hide'} ${m.name}'s chat lines`, () => {
                social.mute(m.name, !muted);
                this.refresh();
              }),
            );
          row.append(
            ...personActs(m.name, m.guest, 'lobby-small', {
              friends: this.hooks.friends,
              signedIn: () => this.hooks.signedIn(),
              say: (text) => this.say(text),
              redraw: () => this.refresh(),
              where: () => ({ room: s.code, match: null }),
              onPick: () => this.hooks.onPick(false),
            }),
          );
        }
        return row;
      }),
    );
    // ---- the seats
    v.seats.forEach((q, i) => this.drawSeat(q, i, s));
    // ---- who may join
    this.joinBox.replaceChildren();
    this.joinBox.setAttribute('role', 'group');
    this.joinBox.setAttribute('aria-label', 'Who may join');
    this.joinBox.append(el('em', '', 'Who may join'));
    if (v.mayVisibility) {
      for (const [id, name, about] of [['public', 'Public', 'in the list of rooms'], ['friends', 'Friends', 'not in the list: your friends see Join by your name; and by its code or its link'], ['private', 'Private', 'only by its code, its link or an invite']] as const) {
        // (a room for friends is an account's to make: a guest has none)
        if (id === 'friends' && s.visibility !== 'friends' && (!this.hooks.signedIn() || s.auto)) continue;
        const b = button(name, s.visibility === id ? 'on' : '', () => void this.ask({ t: 'lobby.visibility', visibility: id }));
        b.title = about;
        b.setAttribute('aria-pressed', String(s.visibility === id));
        this.joinBox.append(b);
      }
      const lock = button(s.locked ? 'Locked' : 'Lock', s.locked ? 'on' : '', () => void this.ask({ t: 'lobby.visibility', locked: !s.locked }));
      lock.title = 'nobody new may join, not even with the code';
      lock.setAttribute('aria-pressed', String(s.locked));
      this.joinBox.append(lock);
      const inv = button('Invites', s.invites ? 'on' : '', () => void this.ask({ t: 'lobby.visibility', invites: !s.invites }));
      inv.title = s.invites ? 'the players of this room may invite their friends into it: press, and only you may' : 'only you may invite into this room: press, and its players may too';
      inv.setAttribute('aria-pressed', String(s.invites));
      this.joinBox.append(inv);
      // ---- casual or ranked (the host's, where the room may be either: two players with confirmed accounts, no computers)
      if (v.rankedSwitch.shown) {
        this.joinBox.append(el('em', 'kind', 'Match'));
        for (const [on, name, about] of [[false, 'Casual', "the host's rules; not rated"], [true, 'Ranked', "rated; the server's rules and map, picks hidden until the match starts"]] as const) {
          const b = button(name, s.ranked === on ? 'on' : '', () => void this.ask({ t: 'lobby.ranked', on }));
          const may = s.ranked === on || v.rankedSwitch.enabled;
          b.disabled = !may;
          b.title = may ? about : v.rankedSwitch.why || about;
          b.setAttribute('aria-pressed', String(s.ranked === on));
          this.joinBox.append(b);
        }
      }
    } else this.joinBox.append(el('b', '', `${s.visibility === 'public' ? 'Public' : s.visibility === 'friends' ? 'Friends' : 'Private'}${s.locked && s.state !== 'match' && s.state !== 'results' ? ' · locked' : ''}`));
    this.drawMain();
  }

  private small(text: string, label: string, act: () => void): HTMLButtonElement {
    const b = button(text, 'lobby-small', () => {
      this.hooks.onPick(false);
      act();
    });
    b.setAttribute('aria-label', label);
    return b;
  }

  private left(): number | null {
    const at = this.session.countdown;
    return at === null ? null : (at - Date.now()) / 1000;
  }

  /** The main button and its line (drawn again each moment of a countdown). */
  private drawMain(): void {
    const room = this.session.room;
    if (!room) return;
    const main = (this.view = lobbyView(room, this.session.you, this.left(), this.session.limits)).main;
    const me = room.state.members.find((m) => m.id === room.me);
    const reading = me?.at === 'results';
    this.go.hidden = main.ask === null || reading;
    if (this.go.textContent !== main.label) this.go.textContent = main.label;
    this.go.disabled = !main.enabled || this.session.link !== 'on';
    this.go.classList.toggle('wait', main.ask === 'unready' || main.ask === 'cancel');
    const line = this.session.link !== 'on' ? failText('lost') : reading ? 'Back to the lobby when you have read the results.' : main.line;
    if (this.line.textContent !== line) this.line.textContent = line;
    this.root.classList.toggle('counting', room.state.state === 'countdown');
  }

  private drawSeat(q: SeatView, i: number, s: RoomState): void {
    const seat = this.seats[i];
    const slot = s.slots[i];
    seat.root.className = `lobby-seat ${q.state}${q.mine ? ' mine' : ''}${q.ready ? ' ready' : ''}${q.away ? ' away' : ''}`;
    seat.root.style.setProperty('--c', q.css);
    // ---- who is in it
    const who = el('b', '', `${q.isHost ? '★ ' : ''}${q.who}`);
    const side = el('em', '', q.side);
    const status = el('span', q.ready ? 'ok' : '', q.state === 'computer' && q.skill ? skillName(q.skill) : q.status);
    seat.head.replaceChildren(side, who);
    if (q.guest) seat.head.append(el('i', '', 'guest'));
    if (q.mine) seat.head.append(el('i', 'you', 'you'));
    seat.head.append(status);
    // ---- what it plays
    const species = SPECIES.find((x) => x.id === slot.species);
    if ((q.state === 'player' || q.state === 'computer') && species) {
      const card = q.may.pick ? seat.pick : seat.show;
      card.fill({ species, special: slot.special, members: slot.classes, player: 'human', size: s.options.bugs, equal: !s.options.levels, level: slot.level ?? 1 });
      if (seat.body.firstChild !== card.root) seat.body.replaceChildren(card.root);
    } else {
      const text = q.hidden && q.state === 'player' ? (q.ready ? 'Ready. Its team shows when the match starts.' : 'Picking its team: hidden until the match starts.') : q.state === 'open' ? 'Waiting for a player' : q.state === 'closed' ? 'Not in the match' : '';
      seat.body.replaceChildren(el('p', 'seat-empty', text));
    }
    // ---- the goals this match can move, on the player's own seat (§8.4)
    const ahead = q.mine && (s.state === 'lobby' || s.state === 'countdown') ? (this.hooks.ahead?.() ?? []).slice(0, 2) : [];
    seat.goals.hidden = ahead.length === 0;
    const goalsKey = ahead.map((g) => `${g.id}:${g.value}`).join();
    if (seat.goals.dataset.key !== goalsKey) {
      seat.goals.dataset.key = goalsKey;
      seat.goals.replaceChildren(...(ahead.length > 0 ? [el('em', '', 'Goals this match can move')] : []), ...ahead.map((g) => el('p', '', `${g.text} · ${g.value}/${g.need}`)));
    }
    // ---- what may be done with it
    seat.acts.replaceChildren();
    const act = (text: string, label: string, m: Body): void => void seat.acts.append(this.small(text, label, () => void this.ask(m)));
    if (q.may.left >= 0) act('‹', `Move ${q.side} one seat to the left`, { t: 'lobby.swap', a: i, b: q.may.left });
    // (alone in a casual Quick Match room: the computer may take the open seat at once, D56)
    const room = this.session.room;
    if (q.state === 'open' && room && alone(room)?.kind === 'casual') seat.acts.append(this.small('Play the computer now', `Play the computer now. ${SOLO_LINE}`, () => this.way('solo')));
    if (q.state === 'open' && this.mayInvite().length > 0 && !this.inviteOpen) seat.acts.append(this.small('Invite', `Invite a friend into the ${q.side} seat`, () => this.inviting(true)));
    if (q.may.sit) act('Sit here', `Sit in the ${q.side} seat`, { t: 'lobby.sit', slot: i });
    if (q.may.skill && q.skill) act(`Skill: ${skillName(q.skill)}`, `The computer's skill: ${skillName(q.skill)}. Another.`, { t: 'lobby.slot', slot: i, set: { computer: nextSkill(q.skill) } });
    if (q.may.computer) act('Computer', `Give the ${q.side} seat to the computer`, { t: 'lobby.slot', slot: i, set: { computer: 'normal' } });
    if (q.may.open) act('Open', `Open the ${q.side} seat to a player`, { t: 'lobby.slot', slot: i, set: 'open' });
    if (q.may.close) act('Close', `Close the ${q.side} seat`, { t: 'lobby.slot', slot: i, set: 'closed' });
    if (q.may.right >= 0) act('›', `Move ${q.side} one seat to the right`, { t: 'lobby.swap', a: i, b: q.may.right });
  }
}
