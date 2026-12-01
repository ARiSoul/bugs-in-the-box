import type { Weapon } from '../game/weapons';

/** The emblems of the special attacks (48 by 48, drawn in the current colour). */
const EMBLEMS: Record<string, string> = {
  // a bow of silk, its string drawn, a dart on it
  'web-bow':
    '<path d="M14 5c17 6 17 32 0 38" fill="none" stroke-width="3.4"/><path d="M14 5 6 24l8 19" fill="none" stroke-width="1.6"/><path d="M6 24h35" stroke-width="2.4"/><path d="m36 18 8 6-8 6" fill="none" stroke-width="2.4"/><path d="M18 12c5 8 5 16 0 24M14 17l12 4M14 31l12-4" fill="none" stroke-width="1.1" opacity=".75"/>',
  // an egg sac, split open, spiderlings running out of it
  'egg-sac':
    '<path d="M24 6c8 0 13 8 13 17 0 6-3 10-7 12l-3-5-3 5-3-5-3 5c-4-2-7-6-7-12C11 14 16 6 24 6z" stroke="none" fill="currentColor"/><path d="M24 4v-2" stroke-width="2"/><g stroke="none" fill="currentColor"><circle cx="9" cy="40" r="2.6"/><circle cx="24" cy="43" r="2.6"/><circle cx="39" cy="40" r="2.6"/></g><path d="M6 37l-3-2m3 6-4 1m10-5 3-2m-3 6 4 1M21 40l-3-2m3 6-4 1m10-5 3-2m-3 6 4 1M36 37l-3-2m3 6-4 1m10-5 3-2m-3 6 4 1" stroke-width="1.4"/>',
  // a thread from a ceiling, the arc of the swing, a spider at its end
  'silk-swing':
    '<path d="M4 4h40" stroke-width="3.4"/><path d="M24 5 36 32" stroke-width="1.8"/><path d="M8 26c6 12 22 14 34 4" fill="none" stroke-width="1.6" stroke-dasharray="3 3" opacity=".8"/><circle cx="37" cy="35" r="5" stroke="none" fill="currentColor"/><path d="M33 32l-5-3m5 6-6 1m7 3-4 5m8-12 5-3m-4 6 6 1m-6 3 4 5" stroke-width="1.8"/>',
  // ants in a column, coming
  'ant-column':
    '<g><circle cx="24" cy="9" r="3.4" stroke="none" fill="currentColor"/><ellipse cx="24" cy="17" rx="3.2" ry="4.6" stroke="none" fill="currentColor"/><path d="m21 8-4-4m10 4 4-4M21 14l-6-2m6 5h-7m13-3 6-2m-6 5h7" stroke-width="1.7"/></g><g transform="translate(-13 18) scale(.95)"><circle cx="24" cy="9" r="3.4" stroke="none" fill="currentColor"/><ellipse cx="24" cy="17" rx="3.2" ry="4.6" stroke="none" fill="currentColor"/><path d="M21 14l-6-2m6 5h-7m13-3 6-2m-6 5h7" stroke-width="1.7"/></g><g transform="translate(15 18) scale(.95)"><circle cx="24" cy="9" r="3.4" stroke="none" fill="currentColor"/><ellipse cx="24" cy="17" rx="3.2" ry="4.6" stroke="none" fill="currentColor"/><path d="M21 14l-6-2m6 5h-7m13-3 6-2m-6 5h7" stroke-width="1.7"/></g><path d="m17 43 7 4 7-4" fill="none" stroke-width="2"/>',
  // a block held high over an ant, cracks in it
  'titan-lift':
    '<path d="M9 6h30l-3 15H12z" stroke="none" fill="currentColor"/><path d="M18 9l3 5-2 4M30 8l-2 6 3 4" stroke="#000" stroke-width="1.4"/><path d="M17 22v6m14-6v6" stroke-width="2.6"/><ellipse cx="24" cy="34" rx="5" ry="4" stroke="none" fill="currentColor"/><circle cx="24" cy="27" r="3" stroke="none" fill="currentColor"/><path d="m19 34-7 4m17-4 7 4m-17 0-5 7m15-7 5 7" stroke-width="2"/><path d="M4 46h40" stroke-width="2.4"/>',
  // a crown over a comb's cell, bees about it
  'queens-flight':
    '<path d="M24 20l11 6.4v12.8L24 45.6l-11-6.4V26.4z" fill="none" stroke-width="2.6"/><path d="M24 26.5l5.6 3.2v6.4L24 39.3l-5.6-3.2v-6.4z" stroke="none" fill="currentColor"/><path d="M14 15 12 4l6.5 5L24 2l5.5 7L36 4l-2 11z" stroke="none" fill="currentColor"/><g stroke="none" fill="currentColor"><circle cx="5" cy="24" r="1.8"/><circle cx="43" cy="24" r="1.8"/><circle cx="6" cy="37" r="1.5"/><circle cx="42" cy="37" r="1.5"/><circle cx="4" cy="13" r="1.4"/><circle cx="44" cy="13" r="1.4"/></g>',
  // wings spread wide, the gale they send off
  'wing-storm':
    '<path d="M24 14c-6-8-16-9-21-5 4 2 7 6 8 11 4-3 9-5 13-6zM24 14c6-8 16-9 21-5-4 2-7 6-8 11-4-3-9-5-13-6z" stroke="none" fill="currentColor"/><ellipse cx="24" cy="21" rx="3.4" ry="6" stroke="none" fill="currentColor"/><path d="M8 32h24M5 38h31M10 44h20" stroke-width="2.6"/><path d="m32 32 6-3m-2 9 7-2m-13 8 5-1" stroke-width="2"/>',
  // a comb falling, drops of honey under it, a puddle
  'honey-fall':
    '<path d="M17 3l7 4v8l-7 4-7-4V7zM31 3l7 4v8l-7 4-7-4V7zM24 15l7 4v8l-7 4-7-4v-8z" stroke-width="2.2"/><path d="M24 19.5l3.5 2v4l-3.5 2-3.5-2v-4z" stroke="none" fill="currentColor"/><path d="M14 31c0 3 3 4 3 7M34 31c0 3-3 4-3 7M24 34v5" stroke-width="2"/><path d="M6 45c6-3 30-3 36 0" stroke-width="3"/>',
  // eyes in the dark
  'blackout-swarm':
    '<g stroke="none" fill="currentColor"><ellipse cx="17" cy="24" rx="5" ry="6.5"/><ellipse cx="31" cy="24" rx="5" ry="6.5"/><circle cx="6" cy="10" r="1.7"/><circle cx="11" cy="10" r="1.7"/><circle cx="34" cy="8" r="1.5"/><circle cx="38.5" cy="8" r="1.5"/><circle cx="40" cy="38" r="1.8"/><circle cx="45" cy="38" r="1.8"/><circle cx="7" cy="39" r="1.4"/><circle cx="11" cy="39" r="1.4"/><circle cx="22" cy="43" r="1.4"/><circle cx="26" cy="43" r="1.4"/><circle cx="20" cy="5" r="1.2"/><circle cx="24" cy="5" r="1.2"/></g>',
};

export const art = (id: string): string => `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${EMBLEMS[id] ?? '<circle cx="24" cy="24" r="14" stroke-width="3"/>'}</svg>`;

/**
 * A special attack's card: it fills with colour clockwise behind a hand of light as its team loads it, and glows when
 * it is ready. Writes to the DOM only when what it shows changes.
 */
export class SkillCard {
  readonly root = document.createElement('div');
  private readonly hot = document.createElement('div');
  private readonly hand = document.createElement('div');
  private readonly cold = document.createElement('div');
  private shown = -1;
  private weapon = '';
  private key = '';

  constructor(
    private readonly wide: number,
    private readonly high: number,
    private readonly named: boolean,
  ) {
    this.root.className = named ? 'skill' : 'skill small';
    // (0: its box decides, and is measured)
    if (wide > 0) {
      this.root.style.width = `${wide}px`;
      this.root.style.height = `${high}px`;
    }
    this.cold.className = 'face cold';
    this.hot.className = 'face hot';
    this.hand.className = 'hand';
    this.root.append(this.cold, this.hot, this.hand);
  }

  /** Show weapon `w` loaded to `load` (0..1), eased; `key`: what picks it. */
  show(w: Weapon, load: number, key: string): void {
    if (w.id !== this.weapon || key !== this.key) {
      this.weapon = w.id;
      this.key = key;
      const face = art(w.id) + (this.named ? `<b>${w.name}</b><i>${key}</i>` : '');
      this.cold.innerHTML = face;
      this.hot.innerHTML = face;
      this.hot.style.color = `#${w.color.toString(16).padStart(6, '0')}`;
      this.root.setAttribute('aria-label', w.name);
      this.shown = -1;
    }
    const was = this.shown;
    this.shown = was < 0 || Math.abs(load - was) < 0.002 ? load : was + (load - was) * 0.07;
    if (this.shown === was) return;
    const full = this.shown >= 0.999;
    this.root.classList.toggle('ready', full);
    this.root.title = full ? `${w.name}: ready` : `${w.name}: ${Math.floor(this.shown * 100)}%`;
    this.hand.style.opacity = full || this.shown < 0.004 ? '0' : '1';
    this.hand.style.transform = `rotate(${(this.shown * 360).toFixed(1)}deg)`;
    this.root.style.setProperty('--load', this.shown.toFixed(3));
    this.hot.style.clipPath = full ? 'none' : this.wedge(this.shown);
  }

  /** The part of the card clockwise from twelve o'clock to `f` of the way round. */
  private wedge(f: number): string {
    const w = this.wide || this.root.clientWidth || 80;
    const h = this.high || this.root.clientHeight || 130;
    const a = f * Math.PI * 2;
    const x = Math.sin(a);
    const y = -Math.cos(a);
    const k = Math.min(w / 2 / Math.max(1e-6, Math.abs(x)), h / 2 / Math.max(1e-6, Math.abs(y)));
    const p = [`${w / 2}px ${h / 2}px`, `${w / 2}px 0px`];
    const corner = Math.atan2(w, h);
    for (const [at, cx, cy] of [
      [corner, w, 0],
      [Math.PI - corner, w, h],
      [Math.PI + corner, 0, h],
      [Math.PI * 2 - corner, 0, 0],
    ])
      if (a > at) p.push(`${cx}px ${cy}px`);
    p.push(`${(w / 2 + x * k).toFixed(1)}px ${(h / 2 + y * k).toFixed(1)}px`);
    return `polygon(${p.join(',')})`;
  }
}
