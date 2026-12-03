import type { Growth } from '../../game/progress';
import { MAX_TEAMS, SIDES } from '../../game/sides';
import { SPECIES } from '../../game/species';
import { TUNING } from '../../game/tuning';
import type { MatchSetup } from '../../sim/record';
import { scenarioById } from '../../terrain/scenarios';
import { PLURAL } from '../pickers/teamCard';
import { squadOf, type SetupChoice } from '../pickers/picks';

/** Who may join a room made in the hub: anyone (it is in the list of rooms), or only who has its code or its link. */
export type Joining = 'public' | 'private';

/** What the room server is asked to make: the match's setup, the seats the computer plays, whether it is listed. */
export interface RoomAsk {
  readonly setup: MatchSetup;
  /** Each seat's computer skill (null: a player's seat); none: every seat is a player's. */
  readonly computers: readonly (string | null)[] | undefined;
  readonly listed: boolean;
  /** Only the maker plays in it: the computer has every other seat. */
  readonly solo: boolean;
}

/** What the maker brings to the room. */
export interface Maker {
  /** What the maker has played a species to (protocol 1: the client says it). */
  growth(species: string): Growth;
  /** The names the maker gives the bugs of a species (none: the species and a number). */
  names(species: string): readonly string[] | undefined;
}

/** A choice to start the room pane from: every seat but the first a player's (`solo`: the computer's, at `skill`). */
export function roomChoice(seed: number, solo: boolean, skill = 'normal'): SetupChoice {
  return {
    scenario: scenarioById(null).id,
    teams: 2,
    species: Array.from({ length: MAX_TEAMS }, (_, i) => SPECIES[i % SPECIES.length]),
    specials: Array.from({ length: MAX_TEAMS }, () => ''),
    members: Array.from({ length: MAX_TEAMS }, () => []),
    players: Array.from({ length: MAX_TEAMS }, (_, i) => (i === 0 || !solo ? 'human' : skill)),
    size: 3,
    seconds: 30,
    wind: 1,
    seed,
    equal: false,
  };
}

/** Whether the choice has no seat for another player (the computer has them all). */
export const isSolo = (c: SetupChoice): boolean => c.players.slice(1, c.teams).every((p) => p !== 'human');

/**
 * The room a choice made in the hub asks for, on protocol 1 (online plan, P1: the temporary Make a Room pane): the
 * client builds the match's setup, as the old online box did, but from choices made inside the online side. The first
 * seat is the maker's; the settings are the shipped ones. A solo room is never listed.
 */
export function roomAsk(c: SetupChoice, joining: Joining, maker: Maker): RoomAsk {
  const sc = scenarioById(c.scenario);
  const shipped = TUNING.defaults();
  const grown = (i: number): Growth | undefined => (c.equal ? undefined : i === 0 ? maker.growth(c.species[0].id) : { level: 1, passives: [], items: {} });
  const setup: MatchSetup = {
    scenario: sc.id,
    size: sc.mapSize ?? [5, 3, 5],
    seed: c.seed,
    teams: Array.from({ length: c.teams }, (_, i) => ({
      name: `${SIDES[i].name} ${PLURAL[c.species[i].id]}`,
      species: c.species[i].id,
      special: c.specials[i] || undefined,
      members: squadOf(c.species[i].id, c.size, c.members[i]),
      names: i === 0 ? maker.names(c.species[0].id) : undefined,
      color: SIDES[i].color,
      size: c.size,
      growth: grown(i),
    })),
    rules: { turnSeconds: c.seconds, wind: c.wind },
    tuning: { version: shipped.version, changed: {}, hash: shipped.hash },
    fresh: true,
  };
  // (the computer's seats: the server plays them, from the start; the others are seats for players)
  const computers = Array.from({ length: c.teams }, (_, i) => (i > 0 && c.players[i] !== 'human' ? c.players[i] : null));
  const solo = isSolo(c);
  return { setup, computers: computers.some((q) => q !== null) ? computers : undefined, listed: joining === 'public' && !solo, solo };
}
