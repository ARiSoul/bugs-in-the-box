
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;

};
/**
 * Playing online, what a room's page still shows in this phase (the hub has the rest): the box a room waits in for its
 * other players (its code and its link), and a line over a match: the room, who is there, whose turn, who it waits for.
 */

/** The box a room waits in: its code, its link to send, and the way out. */
export function waitingBox(code: string, link: string, onLeave: () => void): { root: HTMLElement; say(text: string): void } {
  const root = make('div', 'online-wait');
  const text = make('p', '', 'Waiting for the other player…');
  const big = make('div', 'online-code', code);
  const copy = make('button', '', 'Copy the link');
  copy.addEventListener('click', () => {
    void navigator.clipboard?.writeText(link).then(() => (copy.textContent = 'Link copied'));
  });
  const leave = make('button', '', 'Leave');
  leave.addEventListener('click', onLeave);
  const row = make('div', 'online-row');
  row.append(copy, leave);
  root.append(make('h2', '', 'Online room'), big, make('small', '', link), text, row);
  return { root, say: (t) => (text.textContent = t) };
}

/** The line over a match played online. */
export class OnlineStatus {
  readonly root = make('div', 'online-status');

  show(text: string, warn = false): void {
    if (this.root.textContent !== text) this.root.textContent = text;
    this.root.classList.toggle('warn', warn);
  }
}
