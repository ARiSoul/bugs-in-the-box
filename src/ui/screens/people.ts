import type { Friends } from '../../online/friends';
import { REPORT_REASONS } from '../../net/social';
import { button, el } from './dom';

/** What the buttons by a player's name need of where they stand. */
export interface PersonHooks {
  friends: Friends;
  /** Whether this player has an account behind it (friends and reports need one). */
  signedIn(): boolean;
  /** A line for the player: what came of a press. */
  say(text: string): void;
  /** Something changed: what holds the buttons draws them again. */
  redraw(): void;
  /** Where a report is made from: the room's code, the match's id (null: none yet). */
  where(): { room: string; match: number | null };
  onPick?(): void;
}

/**
 * The buttons by another player's name (docs/ONLINE_PLAN.md, §3.8, §7.4, §11.4): Add friend (an account, of an account
 * that is not a friend yet), Block or Unblock (anyone: a guest's block is for the session), Report (an account's: a
 * reason from a short list, never free text). `guest`: the other player is a guest. `cls`: the buttons' class.
 */
export function personActs(name: string, guest: boolean, cls: string, h: PersonHooks): HTMLElement[] {
  const out: HTMLElement[] = [];
  const f = h.friends;
  const small = (text: string, label: string, act: () => void): HTMLButtonElement => {
    const b = button(text, cls, () => {
      h.onPick?.();
      act();
    });
    b.setAttribute('aria-label', label);
    return b;
  };
  const blocked = f.blocked(name);
  if (h.signedIn() && !guest && !blocked && !f.friend(name)) {
    const asked = f.asked_(name);
    const add = small(asked ? 'Request sent' : 'Add friend', asked ? `A friend request to ${name} waits` : `Send ${name} a friend request`, () => {
      add.disabled = true;
      void f.add(name).then((r) => {
        h.say(r.ok ? `${name}: ${r.text}` : r.text);
        h.redraw();
      });
    });
    add.disabled = asked;
    out.push(add);
  }
  out.push(
    small(blocked ? 'Unblock' : 'Block', blocked ? `Unblock ${name}` : `Block ${name}: no chat from them, no requests or invites, and Quick Match never puts you together`, () => {
      void f.block(name, !blocked).then((text) => {
        h.say(text);
        h.redraw();
      });
    }),
  );
  if (h.signedIn()) {
    const box = el('div', 'report-box');
    const report = small('Report', `Report ${name}`, () => {
      // (the reasons, in place of the button: one press sends, and there is a way back)
      box.replaceChildren(
        el('em', '', `Report ${name}:`),
        ...REPORT_REASONS.map((r) =>
          small(r.text, `Report ${name}: ${r.text}`, () => {
            const w = h.where();
            box.replaceChildren(el('em', '', 'Sending…'));
            void f.report(name, r.id, w.room, w.match).then((text) => {
              h.say(text);
              h.redraw();
            });
          }),
        ),
        small('Cancel', 'Do not report', () => box.replaceChildren(report)),
      );
    });
    box.append(report);
    out.push(box);
  }
  return out;
}
