import { ACTIONS, keyName, type Controls } from '../input/controls';

const el = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`Missing element #${id}`);
  return e as T;
};

/**
 * The key settings in the menu: one row per action with its key; click it, then press the new key
 * (Escape keeps the old one). Saved in the browser by `Controls`. Also writes the help line.
 */
export function setupKeysMenu(controls: Controls): void {
  const hint = el('hint');
  const reset = el<HTMLButtonElement>('keyReset');
  const render = keyRows(controls, el('keyList'), () => {
    hint.textContent = keysHelp(controls);
  });
  reset.addEventListener('click', () => {
    controls.resetKeys();
    render();
    reset.blur();
  });
  render();
}

/** What the keys do, in one line, with the player's own keys. */
export function keysHelp(controls: Controls): string {
  const k = (action: Parameters<Controls['keysOf']>[0]): string => keyName(controls.keysOf(action)[0]);
  return (
    `${k('forward')}/${k('back')} walk · ${k('run')} run · ${k('left')}/${k('right')} or ←/→ turn · ${k('jump')} jump · ` +
    `hold the left mouse button to aim with the mouse (or ${k('aimUp')}/${k('aimDown')}, tap for fine steps) · hold ${k('fire')} to charge, release to fire · 1–6 weapon · ` +
    'N new match · M map · K sound on/off · right drag to turn the view (the bug turns with it; A/D turn it too) · scroll to zoom'
  );
}

/** The controls in a few lines, for one who is about to play a first match: what, and with which of the player's own keys. */
export function controlLines(controls: Controls): [string, string][] {
  const k = (action: Parameters<Controls['keysOf']>[0]): string => keyName(controls.keysOf(action)[0]);
  return [
    ['Move', `${k('forward')}/${k('back')} walk · ${k('left')}/${k('right')} turn`],
    ['Jump, run', `${k('jump')} · ${k('run')}`],
    ['Aim', `left mouse held, or ${k('aimUp')}/${k('aimDown')}`],
    ['Fire', `hold ${k('fire')} to charge, release`],
    ['Weapons', '1–6 · I: all you carry'],
    ['The special', 'its slot, once it has loaded'],
  ];
}

/**
 * The rows of `list`, one per action with its key: click it, then press the new key (Escape keeps the old one).
 * Returns the function that draws them again (after a reset, or when they are shown); `drawn` runs after each.
 */
export function keyRows(controls: Controls, list: HTMLElement, drawn: () => void = () => {}): () => void {
  const render = (): void => {
    drawn();
    list.replaceChildren(
      ...ACTIONS.flatMap(({ action, label }) => {
        const name = document.createElement('span');
        name.textContent = label;
        const button = document.createElement('button');
        button.textContent = keyName(controls.keysOf(action)[0]);
        button.title = 'click, then press the new key (Escape: keep this one)';
        button.addEventListener('click', () => {
          button.textContent = 'press a key…';
          button.classList.add('waiting');
          controls.captureNextKey((code) => {
            if (code !== 'Escape' && !controls.rebind(action, code)) {
              button.textContent = `${keyName(code)} is taken by the game`;
              setTimeout(render, 1200);
              return;
            }
            render();
          });
          button.blur();
        });
        return [name, button];
      }),
    );
  };
  return render;
}
