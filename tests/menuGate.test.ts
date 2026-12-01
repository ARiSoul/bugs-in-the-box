import { describe, expect, it } from 'vitest';
import { canStartMatch } from '../src/ui/menuGate';

const ready = { mapIn: -1, meshed: true, warm: true, warming: false };

describe('canStartMatch', () => {
  it('allows a match on a map that is made, meshed and warm', () => {
    expect(canStartMatch(ready, false)).toBe(true);
  });
  it('refuses while a map change is going on', () => {
    expect(canStartMatch(ready, true)).toBe(false);
    expect(canStartMatch({ ...ready, mapIn: 0.3 }, false)).toBe(false);
  });
  it('refuses until the new map is meshed and warm', () => {
    expect(canStartMatch({ ...ready, meshed: false }, false)).toBe(false);
    expect(canStartMatch({ ...ready, warm: false }, false)).toBe(false);
    expect(canStartMatch({ ...ready, warming: true }, false)).toBe(false);
  });
});
