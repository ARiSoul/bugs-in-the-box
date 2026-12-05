import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lookName } from '../src/ui/goalsPage';
import { letters } from '../src/ui/lettering';

/**
 * The layers and who may see whom. The game's core (`terrain`, `game`) must run anywhere: in a Worker, and on a server
 * that checks matches. The client's data (`data`) is its own layer, under the UI, never under the game.
 */
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.ts$/.test(p) ? [p] : [];
  });

/** The modules a file imports (relative ones as paths under src, packages by name). */
function imports(file: string): string[] {
  const code = readFileSync(file, 'utf8');
  const out: string[] = [];
  for (const m of code.matchAll(/(?:^|\n)\s*(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    out.push(spec.startsWith('.') ? relative('src', resolve(join(file, '..'), spec)).replace(/\\/g, '/') : spec);
  }
  return out;
}

/** What each layer may not import (paths under src, or package names). */
const RULES: Record<string, readonly RegExp[]> = {
  'src/terrain': [/^(game|render|ui|input|audio|data|debug|workers)\//, /^three/, /^dexie/],
  'src/game': [/^(render|ui|input|audio|data|debug|workers)\//, /^three/, /^dexie/],
  'src/data': [/^(render|ui|input|audio|debug|workers|game|terrain)\//, /^three/],
  'src/sim': [/^(render|ui|input|audio|data|debug|workers)\//, /^three/, /^dexie/],
  'src/net': [/^(render|ui|input|audio|data|debug|workers)\//, /^three/, /^dexie/],
};

describe('architecture', () => {
  it('reads imports (the checks below are not empty)', () => {
    expect(imports('src/game/bug.ts')).toContain('game/engine/attributes');
    expect(imports('src/data/dexie.ts')).toContain('dexie');
  });

  for (const [layer, banned] of Object.entries(RULES)) {
    it(`${layer} imports only what its layer may`, () => {
      const offenders: string[] = [];
      for (const f of files(layer)) for (const i of imports(f)) if (banned.some((b) => b.test(i))) offenders.push(`${f} -> ${i}`);
      expect(offenders).toEqual([]);
    });
  }

  it('the game core uses no DOM or browser storage', () => {
    const offenders: string[] = [];
    for (const f of [...files('src/game'), ...files('src/terrain'), ...files('src/sim')]) {
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      const m = code.match(/\b(document|window|localStorage|indexedDB|navigator)\./);
      if (m) offenders.push(`${f}: ${m[0]}`);
    }
    expect(offenders).toEqual([]);
  });

  it('no page text is made of HTML with a variable in it, but where it was read and found safe (online plan, §11.3)', () => {
    // What a player wrote (a name, a bug's name) and what a server sent go into the page with `textContent`, never as
    // HTML. Every place in `src/ui/` that sets HTML from anything but one plain string is counted here, by file: each
    // was read, and holds only the game's own text and numbers, or text passed through an escape (`escape`,
    // `lookName`, `letters`). A new one fails this test: use `textContent`, or build the elements; if it must be HTML
    // of the game's own, escape what is not, and count it here.
    const REVIEWED: Record<string, number> = {
      'src/ui/accountPane.ts': 6,
      'src/ui/goalsPage.ts': 4,
      'src/ui/hud.ts': 9,
      'src/ui/inventory.ts': 4,
      'src/ui/pause.ts': 5,
      'src/ui/pickers/optionsPanel.ts': 2,
      'src/ui/pickers/teamCard.ts': 5,
      'src/ui/rankingsPage.ts': 4,
      'src/ui/screens/home.ts': 1,
      'src/ui/screens/hub.ts': 1,
      'src/ui/settingsPage.ts': 3,
      'src/ui/setup.ts': 5,
      'src/ui/skillCard.ts': 2,
      'src/ui/sound.ts': 2,
      'src/ui/species.ts': 1,
      'src/ui/tuning.ts': 2,
    };
    const SINK = /\.(?:innerHTML|outerHTML)\s*\+?=|insertAdjacentHTML\(/;
    const PLAIN = /^(?:'(?:[^'\\]|\\.)*'|"[^"]*"|`[^`$]*`)\)?;?$/;
    const found: Record<string, number> = {};
    for (const f of files('src/ui')) {
      const name = f.replace(/\\/g, '/');
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        if (!SINK.test(line)) continue;
        const set = line.split(SINK)[1].replace(/\s*\/\/.*$/, '').trim();
        if (!PLAIN.test(set)) found[name] = (found[name] ?? 0) + 1;
      }
    }
    expect(found).toEqual(REVIEWED);
    // (and the two helpers that make HTML of a name escape it)
    expect(letters('A"><b>', {})).not.toMatch(/"><b>/);
    expect(lookName('<i>"x', undefined)).not.toMatch(/<i>"x/);
  });

  it('only the data layer touches browser storage', () => {
    const offenders: string[] = [];
    for (const f of files('src')) {
      if (f.replace(/\\/g, '/').startsWith('src/data/')) continue;
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      if (/\b(localStorage|indexedDB)\b/.test(code)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });
});
