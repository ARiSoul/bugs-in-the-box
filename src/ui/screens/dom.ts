/** An element with a class and its text (never HTML: what a screen says of a player or a server goes through here). */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

/** A button with its text, what a click does, and its class. */
export function button(text: string, cls: string, act: () => void): HTMLButtonElement {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', act);
  return b;
}

/** A large choice: a name, and a line under it. */
export function tile(name: string, about: string, cls: string, act: () => void): HTMLButtonElement {
  const b = button('', cls, act);
  b.append(el('b', '', name), el('span', '', about));
  return b;
}
