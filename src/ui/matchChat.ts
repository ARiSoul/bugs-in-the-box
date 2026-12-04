import { CHAT_LINES } from '../net/chat';

/** How long a line that was said stays in sight (ms). */
const SHOWN_MS = 7000;
const MOST = 4;

/**
 * Quick chat over an online match (online plan, §4.11, D26): a small button that opens the game's fixed lines (each a
 * button; no free text), and the last few lines said, which fade by themselves. It takes no key: the match's keys
 * stay the match's.
 */
export class MatchChat {
  readonly root = document.createElement('div');
  private readonly said = document.createElement('div');
  private readonly lines = document.createElement('div');
  private readonly open: HTMLButtonElement;

  constructor(private readonly say: (line: string) => void) {
    this.root.id = 'match-chat';
    this.root.hidden = true;
    this.said.className = 'said';
    this.said.setAttribute('role', 'log');
    this.lines.className = 'lines';
    this.lines.hidden = true;
    this.open = document.createElement('button');
    this.open.type = 'button';
    this.open.textContent = 'Chat';
    this.open.setAttribute('aria-expanded', 'false');
    this.open.addEventListener('click', () => {
      this.toggle(this.lines.hidden === true);
      this.open.blur();
    });
    for (const l of CHAT_LINES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = l.text;
      if (l.kind === 'emote') b.className = 'emote';
      b.addEventListener('click', () => {
        this.say(l.id);
        this.toggle(false);
        b.blur();
      });
      this.lines.append(b);
    }
    this.root.append(this.said, this.lines, this.open);
    document.body.append(this.root);
  }

  private toggle(on: boolean): void {
    this.lines.hidden = !on;
    this.open.setAttribute('aria-expanded', String(on));
    this.open.textContent = on ? 'Close' : 'Chat';
  }

  /** The match is an online one (the chat is there), or not. */
  show(on: boolean): void {
    this.root.hidden = !on;
    if (!on) {
      this.toggle(false);
      this.said.replaceChildren();
    }
  }

  /** A line was said (already worded: "Rui: Nice shot"). */
  heard(text: string): void {
    if (!text || this.root.hidden) return;
    const p = document.createElement('p');
    p.textContent = text;
    this.said.append(p);
    while (this.said.childElementCount > MOST) this.said.firstElementChild?.remove();
    window.setTimeout(() => p.remove(), SHOWN_MS);
  }
}
