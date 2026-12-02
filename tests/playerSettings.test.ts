import { describe, expect, it } from 'vitest';
import { CAMERA_SPEED, PLAYER_DEFAULTS, readPlayerSettings, withSetting } from '../src/ui/playerSettings';

describe('player settings', () => {
  it('nothing kept, or something broken: the defaults', () => {
    expect(readPlayerSettings(undefined)).toEqual(PLAYER_DEFAULTS);
    expect(readPlayerSettings('x')).toEqual(PLAYER_DEFAULTS);
    expect(readPlayerSettings({ invertAim: 'yes', cameraSpeed: Number.NaN, renderScale: 0.6, shake: 1 })).toEqual(PLAYER_DEFAULTS);
  });

  it('what was kept is read back; the view speed is kept within its range', () => {
    const s = readPlayerSettings({ invertAim: true, cameraSpeed: 1.5, shake: false, closeUps: false, renderScale: 0.5, showFps: true });
    expect(s).toEqual({ invertAim: true, cameraSpeed: 1.5, shake: false, closeUps: false, renderScale: 0.5, showFps: true });
    expect(readPlayerSettings({ cameraSpeed: 99 }).cameraSpeed).toBe(CAMERA_SPEED[1]);
    expect(readPlayerSettings({ cameraSpeed: 0 }).cameraSpeed).toBe(CAMERA_SPEED[0]);
  });

  it('one changed at a time, checked the same way; the rest as they were', () => {
    const s = withSetting(PLAYER_DEFAULTS, 'renderScale', 0.75);
    expect(s.renderScale).toBe(0.75);
    expect(withSetting(s, 'renderScale', 0.3).renderScale).toBe(1);
    expect(withSetting(s, 'shake', false)).toEqual({ ...PLAYER_DEFAULTS, renderScale: 0.75, shake: false });
  });
});
