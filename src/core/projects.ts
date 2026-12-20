import type { GameVersion, GeoJsonOverlay, MapPlan } from '../types/planner';
import { createDefaultLayers, type SamplePreset } from './preset-index';
import type { Project } from './schema';
import { SPAN_M } from './protocol/coordinates';
import type { TerrainMode } from './surfaces';

// A version token selects the actual frame even if a legacy label mentions both games.
export function matchesMap(query: string, game: GameVersion, labels: string[]): boolean {
  const words = query.trim().toLowerCase().split(/\s+/);
  const haystack = labels.join(' ').toLowerCase();
  return words.every((word) =>
    word === 'cs1' || word === 'cs2' ? word === game : haystack.includes(word),
  );
}

export function newIdentity(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

export function layerSettings(layers = createDefaultLayers()): Project['layers'] {
  return Object.fromEntries(
    Object.values(layers).map(({ id, visible, opacity }) => [id, { visible, opacity }]),
  ) as Project['layers'];
}

export function blankPlan(gameVersion: GameVersion, title: string): MapPlan {
  return {
    schemaVersion: '1.0',
    title,
    summary: '依据当前底图绘制路网和功能区，按施工阶段切换描红图层。',
    gameVersion,
    mapSizeKm: SPAN_M[gameVersion] / 1000,
    roads: [],
    interchanges: [],
    zones: [],
    transit: [],
    notes: [],
  };
}

export function newProject(
  game: GameVersion,
  name: string,
  terrain: string | null,
  terrainMode: TerrainMode,
  geojson: GeoJsonOverlay | null,
  mapId = newIdentity(),
): Project {
  const title =
    name
      .replace(/\.(jpe?g|png|webp|tiff?|geojson|json)$/i, '')
      .trim()
      .slice(0, 80) || '我的城市';
  return {
    projectVersion: 1,
    mapId,
    projectName: title,
    plan: blankPlan(game, title),
    terrain,
    terrainLabel: name,
    terrainMode,
    geojson,
    layers: layerSettings(),
  };
}
export function presetProject(p: SamplePreset, png: string, empty = false): Project {
  const doc = newProject(p.plan.gameVersion, p.label, png, p.terrainKind, null, 'smp-' + p.id);
  doc.projectName = p.label.split('（')[0]! + (empty ? ' · 地形' : '');
  doc.plan = empty ? blankPlan(p.plan.gameVersion, doc.projectName) : structuredClone(p.plan);
  return doc;
}
