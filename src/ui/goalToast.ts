import type { GoalMoved } from '../net/protocol';

/** How long a notice stays (ms), and how many are shown at once (more wait their turn). */
const STAY_MS = 4800;
const SHOWN = 3;
const KIND: Readonly<Record<string, string>> = { boon: 'Boon', title: 'Title', badge: 'Badge', colour: 'Name colour' };

/**
 * A goal the match has just finished (online, the server's word): a notice at the side of the screen, with what it
 * gives, that slides in and goes after a while. In the HUD; the match goes on under it.
 */
export class GoalToasts {
  readonly root = document.createElement('div');
  private readonly waiting: GoalMoved[] = [];

  constructor() {
    this.root.className = 'goal-toasts';
    this.root.setAttribute('aria-live', 'polite');
  }

  show(goal: GoalMoved): void {
    if (this.root.childElementCount >= SHOWN) {
      this.waiting.push(goal);
      return;
    }
    const card = document.createElement('div');
    card.className = 'goal-toast';
    const head = document.createElement('em');
    head.textContent = goal.kind === 'achievement' ? 'Achievement' : goal.kind === 'quest' ? 'Quest step done' : goal.kind === 'weekly' ? 'Weekly goal done' : 'Daily goal done';
    const text = document.createElement('b');
    text.textContent = `✓ ${goal.text}`;
    card.append(head, text);
    if (goal.reward) {
      const r = document.createElement('small');
      r.textContent = `${KIND[goal.reward.kind] ?? 'Reward'}: ${goal.reward.text}${goal.reward.kind === 'boon' && goal.reward.games ? ` (${goal.reward.games} games)` : ''}`;
      card.append(r);
    }
    this.root.append(card);
    setTimeout(() => card.classList.add('out'), STAY_MS);
    setTimeout(() => {
      card.remove();
      const next = this.waiting.shift();
      if (next) this.show(next);
    }, STAY_MS + 400);
  }
}
