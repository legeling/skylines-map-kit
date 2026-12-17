import { classic } from '../game-maps/classic';
import { sequel } from '../game-maps/sequel';
import { basePack, type Landscape, type MapEntry } from '../game-maps/entries';
import type { GameVersion } from '../../types/planner';
import { matchesMap } from '../../core/projects';
import { SPAN_M } from '../../core/protocol/coordinates';

export interface GameMap extends MapEntry {
  id: string;
  game: GameVersion;
  spanM: number;
}
function catalog(game: GameVersion, entries: readonly MapEntry[]): GameMap[] {
  return entries.map((item) => ({
    ...item,
    game,
    spanM: SPAN_M[game],
    id: game + '-' + item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  }));
}
export const officialMaps: readonly GameMap[] = [
  ...catalog('cs2', sequel),
  ...catalog('cs1', classic),
];
const byId = new Map(officialMaps.map((m) => [m.id, m]));
export function gameMap(id?: string): GameMap | undefined {
  return id ? byId.get(id) : undefined;
}
// Reference IDs are stable for resuming a drawing. They never grant a local file binding.
export function referenceMap(id?: string): GameMap | undefined {
  return id?.startsWith('sheet-') ? gameMap(id.slice(6)) : undefined;
}
export function filterMaps(
  game: GameVersion,
  terrain: Landscape | '',
  query: string,
  baseOnly = false,
): GameMap[] {
  return officialMaps.filter(
    (m) =>
      m.game === game &&
      (!baseOnly || m.pack === basePack) &&
      (!terrain || m.terrain.includes(terrain)) &&
      matchesMap(query, game, [
        m.name,
        m.name.replace(/ /g, ''),
        m.label,
        m.feature,
        m.pack,
        ...m.terrain,
      ]),
  );
}
