/** The line over a match played online: the room, who is there, whose turn, who it waits for. */
export class OnlineStatus {
  readonly root = document.createElement('div');

  constructor() {
    this.root.className = 'online-status';
  }

  show(text: string, warn = false): void {
    if (this.root.textContent !== text) this.root.textContent = text;
    this.root.classList.toggle('warn', warn);
  }
}
