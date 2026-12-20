import { readArchive } from './archive';
import { readWorld } from './world';
import { topography, gameDepth, gameWind, gameResources } from './terrain';
import { network } from './network';
import { depthOverlay } from '../carto/water-surface';
import { encodeHeight } from '../terrain/height-png';
import { crc32, pngURL } from '../protocol/png';
import { newProject } from '../projects';
import { projectSchema, type Project } from '../schema';
import type { HeightGrid } from '../terrain/grid';
import type { MapSurvey } from '../survey';

const COK_PROJECT_CONSTANTS = Object.freeze({
  MAP_ID_SLUG_MAX: 32,
  MAP_ID_SAMPLE_STRIDE: 256,
  CS2_TILE_GRID_SIDE: 23,
  CS2_TOTAL_TILES: 529,
  CS2_VANILLA_UNLOCK_LIMIT: 441,
  CANVAS_SPAN: 1000,
});

export interface ReadGameMapOptions {
  /** 是否把 4096² 外围大世界高程 PNG 一并嵌入工程（默认 false，减轻日常规划工程体积）。 */
  includeWorld?: boolean;
}

function slugifyMapName(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, COK_PROJECT_CONSTANTS.MAP_ID_SLUG_MAX);
  if (ascii.length > 0) {
    return ascii;
  }
  return 'map';
}

/**
 * 基于地图名称与可建区高程特征派生确定性 mapId。
 * 同一张未修改地形的 .cok 无论由网页还是 CLI 读取都会生成一致的 mapId。
 */
export function deriveCokMapId(
  label: string,
  inner: HeightGrid,
  elevation: NonNullable<Project['elevation']>,
): string {
  const sampleCount = COK_PROJECT_CONSTANTS.MAP_ID_SAMPLE_STRIDE;
  const fingerprint = new Uint8Array(sampleCount * 2 + 16);
  const dv = new DataView(fingerprint.buffer);

  // 在整张可建区上均匀取 16×16 个格心采样。旧算法按一维步长取样，
  // 4096² 高程图的步长恰为 16 行，只会落在同一列上，改动其他区域的地形无法被识别。
  const rows = Math.round(Math.sqrt(sampleCount));
  const side = inner.side;
  for (let row = 0; row < rows; row++) {
    const y = Math.min(side - 1, Math.floor(((row + 0.5) * side) / rows));
    for (let col = 0; col < rows; col++) {
      const x = Math.min(side - 1, Math.floor(((col + 0.5) * side) / rows));
      dv.setUint16((row * rows + col) * 2, inner.samples[y * side + x] ?? 0, true);
    }
  }
  dv.setFloat32(sampleCount * 2, elevation.minM, true);
  dv.setFloat32(sampleCount * 2 + 4, elevation.maxM, true);
  dv.setUint32(sampleCount * 2 + 8, inner.side, true);

  const labelBytes = new TextEncoder().encode(label.trim().toLowerCase());
  const combined = new Uint8Array(fingerprint.length + labelBytes.length);
  combined.set(fingerprint, 0);
  combined.set(labelBytes, fingerprint.length);

  const hashHex = crc32(combined).toString(16).padStart(8, '0');
  return 'cok-cs2-' + slugifyMapName(label) + '-' + hashHex;
}

function resolveDisplayLabel(kind: 'map' | 'save', archiveName: string, filename?: string): string {
  const isUuidLike = /^[\da-f-]{32,36}$/i.test(archiveName);
  const isDefaultName = archiveName === 'CS2 地图' || archiveName === 'CS2 存档';

  if (kind !== 'save' && !isUuidLike && !isDefaultName) {
    return archiveName;
  }

  const fromFilename = filename
    ?.split(/[/\\]/)
    .pop()
    ?.replace(/\.cok$/i, '')
    .trim()
    .slice(0, 72);

  if (fromFilename) {
    return fromFilename;
  }

  if (!isUuidLike && !isDefaultName) {
    return archiveName;
  }

  if (kind === 'map') {
    return 'CS2 地图';
  }
  return 'CS2 存档';
}

/**
 * 读取本地 CS2 .cok 官方地图或存档，解析为完整标准工程（含高程、原始水域掩膜、风场、自然资源、既有路网与确定性 mapId）。
 *
 * @throws 当 .cok 容器损坏、版本不受支持或校验失败时抛出错误
 */
export async function readGameMap(
  bytes: Uint8Array,
  filename?: string,
  options?: ReadGameMapOptions,
): Promise<Project> {
  const { content, kind, name, metadata } = readArchive(bytes);
  const world = await readWorld(content);
  const { inner, outer, elevation } = topography(world);
  const waterData = gameDepth(world);
  const { lines, connections } = network(world.tables);
  const wind = gameWind(world);
  const resources = gameResources(world, metadata?.resources);

  let polygons: ReturnType<typeof depthOverlay>['polygons'] = [];
  let surface: ReturnType<typeof depthOverlay>['surface'];
  if (waterData) {
    const bedMetres = Float32Array.from(
      inner.samples,
      (h) => elevation.minM + (h * (elevation.maxM - elevation.minM)) / 65535,
    );
    const overlayResult = depthOverlay(bedMetres, waterData.depth, null);
    polygons = overlayResult.polygons;
    surface = overlayResult.surface;
  }

  const label = resolveDisplayLabel(kind, name, filename);
  const mapId = deriveCokMapId(label, inner, elevation);

  let kindLabel = '原图';
  if (kind === 'save') {
    kindLabel = '存档';
  }

  let totalTiles: number = COK_PROJECT_CONSTANTS.CS2_TOTAL_TILES;
  if (world.mapTileCount > 0) {
    totalTiles = world.mapTileCount;
  }

  let startTiles: { col: number; row: number }[] | undefined;
  let startRegion: { minX: number; minY: number; maxX: number; maxY: number } | undefined;
  if (world.startTiles && world.startTiles.length > 0) {
    startTiles = world.startTiles;
    const tileStep = COK_PROJECT_CONSTANTS.CANVAS_SPAN / COK_PROJECT_CONSTANTS.CS2_TILE_GRID_SIDE;
    let minCol: number = COK_PROJECT_CONSTANTS.CS2_TILE_GRID_SIDE;
    let maxCol = 0;
    let minRow: number = COK_PROJECT_CONSTANTS.CS2_TILE_GRID_SIDE;
    let maxRow = 0;
    for (const tile of world.startTiles) {
      minCol = Math.min(minCol, tile.col);
      maxCol = Math.max(maxCol, tile.col);
      minRow = Math.min(minRow, tile.row);
      maxRow = Math.max(maxRow, tile.row);
    }
    startRegion = {
      minX: Number((minCol * tileStep).toFixed(2)),
      minY: Number((minRow * tileStep).toFixed(2)),
      maxX: Number(((maxCol + 1) * tileStep).toFixed(2)),
      maxY: Number(((maxRow + 1) * tileStep).toFixed(2)),
    };
  }

  const survey: MapSurvey = {
    waterMask: waterData?.waterMask,
    seaLevelM: waterData?.seaLevelM,
    waterSurface: surface,
    wind,
    resources,
    tiles: {
      gridSide: COK_PROJECT_CONSTANTS.CS2_TILE_GRID_SIDE,
      total: totalTiles,
      vanillaLimit: COK_PROJECT_CONSTANTS.CS2_VANILLA_UNLOCK_LIMIT,
      startTiles,
      startRegion,
    },
    source: {
      method: 'cok-offline',
      theme: metadata?.theme,
      buildableAreaPct: metadata?.buildableAreaPct,
      available: {
        elevation: true,
        waterMask: Boolean(waterData?.waterMask),
        wind: Boolean(wind),
        resources: Boolean(resources),
        connections: connections.length > 0,
      },
    },
  };

  const doc = newProject(
    'cs2',
    label,
    pngURL(encodeHeight(inner)),
    'height',
    {
      sourceName: 'CS2 ' + kindLabel + ' · ' + label,
      featureCount: lines.length + polygons.length + connections.length,
      lines,
      connections,
      polygons,
    },
    mapId,
  );

  doc.elevation = elevation;
  let worldPng: string | undefined;
  if (options?.includeWorld === true && outer) {
    worldPng = pngURL(encodeHeight(outer));
  }

  doc.landscape = {
    cok: { kind },
    waterSurface: surface,
    derivedPolygons: polygons.length,
    survey,
    world: worldPng,
  };
  doc.terrainLabel = label + ' · CS2 ' + kindLabel + ' · 16 位';

  return projectSchema.parse(doc);
}
