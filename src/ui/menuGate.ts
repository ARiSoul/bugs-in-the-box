/** What the menu knows about the map under it. */
export interface MapState {
  /** The old map is closing (seconds left), and the new one is not started: -1 when neither. */
  mapIn: number;
  /** The new map's chunks are on the screen. */
  meshed: boolean;
  /** The new map's shaders are compiled. */
  warm: boolean;
  /** Its shaders are being compiled. */
  warming: boolean;
}

/**
 * A match may start only on a map that is made, meshed and warm. A request to play before that is ignored
 * (the player presses Play again): it would otherwise run on the old ground, or on a half-built one.
 */
export function canStartMatch(m: MapState, loading: boolean): boolean {
  return !loading && m.mapIn < 0 && m.meshed && m.warm && !m.warming;
}
