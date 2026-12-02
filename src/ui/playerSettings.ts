/**
 * What a player sets for themselves on the settings page (beside the sound and the keys, kept on their own): how the
 * view and the picture behave. Pure: read from what the client's data kept, every value checked, so a stale or broken
 * record falls back to the default rather than breaking the game.
 */
export interface PlayerSettings {
  /** The mouse's up and down on the aim, turned round. */
  readonly invertAim: boolean;
  /** How fast the view turns as the right button drags (1: as shipped). */
  readonly cameraSpeed: number;
  /** The view shakes with blasts and hard landings. */
  readonly shake: boolean;
  /** A gag's moment is seen up close (a balloon's pop, a sneeze, a decoy opened, a dizzy turn). */
  readonly closeUps: boolean;
  /** How much of the screen's own resolution the picture is drawn at (1, 0.75 or 0.5): less for a slower computer. */
  readonly renderScale: number;
  /** The frames a second, in the corner. */
  readonly showFps: boolean;
}

export const PLAYER_DEFAULTS: PlayerSettings = Object.freeze({ invertAim: false, cameraSpeed: 1, shake: true, closeUps: true, renderScale: 1, showFps: false });

/** The view's turning speed may go from this to this. */
export const CAMERA_SPEED: readonly [number, number] = [0.4, 2.5];
/** The picture's scales on offer. */
export const RENDER_SCALES: readonly number[] = [1, 0.75, 0.5];

/** The settings in a record kept before (anything: missing, old or broken parts are the defaults). */
export function readPlayerSettings(raw: unknown): PlayerSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const flag = (k: keyof PlayerSettings): boolean => (typeof r[k] === 'boolean' ? (r[k] as boolean) : (PLAYER_DEFAULTS[k] as boolean));
  const speed = typeof r.cameraSpeed === 'number' && Number.isFinite(r.cameraSpeed) ? Math.min(CAMERA_SPEED[1], Math.max(CAMERA_SPEED[0], r.cameraSpeed)) : PLAYER_DEFAULTS.cameraSpeed;
  const scale = typeof r.renderScale === 'number' && RENDER_SCALES.includes(r.renderScale) ? r.renderScale : PLAYER_DEFAULTS.renderScale;
  return Object.freeze({ invertAim: flag('invertAim'), cameraSpeed: speed, shake: flag('shake'), closeUps: flag('closeUps'), renderScale: scale, showFps: flag('showFps') });
}

/** `s` with one setting changed, checked as a kept one is. */
export function withSetting<K extends keyof PlayerSettings>(s: PlayerSettings, key: K, value: PlayerSettings[K]): PlayerSettings {
  return readPlayerSettings({ ...s, [key]: value });
}
