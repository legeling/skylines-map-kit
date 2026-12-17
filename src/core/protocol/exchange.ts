import type { MapPlan } from '../../types/planner';
import { createDefaultLayers } from '../presets';
import { newProject } from '../projects';
import { projectSchema, type Project } from '../schema';
import { isSample, waterFor } from '../surfaces';
import { drawInk } from './draw-ink';
import { frame, SPAN_M } from './coordinates';
import {
  mapBundleSchema,
  overlayBundleSchema,
  bundleSchema,
  bundleLimit,
  paintOrder,
  occupied,
  type Bundle,
  type PaintId,
  type Size,
  type OverlayBundle,
  type MapBundle,
} from './schema';

export interface Surface {
  context: CanvasRenderingContext2D;
  png: () => string;
  release: () => void;
}
export interface RasterIO {
  create: (size: Size) => Surface;
  // Decodes the bytes with the host image codec and validates alpha when given a target size.
  read: (dataUrl: string, size?: Size) => Promise<string>;
}

function header(p: Project): Pick<Bundle, 'protocol' | 'version' | 'mapId' | 'frame'> {
  if (p.plan.mapSizeKm !== SPAN_M[p.plan.gameVersion] / 1000)
    throw new Error('工程图幅与游戏版本不符，无法打包');
  if (!p.mapId) throw new Error('请指定地图 ID，或先以网页保存新版工程');
  return {
    protocol: 'smp-bundle',
    version: 1,
    mapId: p.mapId,
    frame: frame(p.plan.gameVersion),
  } as const;
}

export function encodeBundle(bundle: Bundle): string {
  const text = JSON.stringify(bundleSchema.parse(bundle));
  if (new Blob([text]).size > bundleLimit)
    throw new Error('交换包超过 96 MiB，请缩小地图或分批导出');
  return text;
}
export async function decodeBundle(input: unknown, io: RasterIO): Promise<Bundle> {
  const doc = bundleSchema.parse(input);
  if (doc.kind === 'map-bundle') {
    if (doc.raster) await io.read(doc.raster.png);
  } else for (const layer of doc.layers) await io.read(layer.png, doc.size);
  return doc;
}

export async function packMap(doc: Project, io: RasterIO): Promise<MapBundle> {
  const p = projectSchema.parse(doc);
  const head = header(p);
  const mode = p.terrainMode ?? 'photo';
  let vectors = p.geojson;
  if (isSample(mode)) {
    const water = waterFor(mode);
    const lines = [...water.lines, ...(vectors?.lines ?? [])],
      polygons = [...water.polygons, ...(vectors?.polygons ?? [])];
    vectors = {
      lines,
      polygons,
      connections: vectors?.connections,
      sourceName: vectors?.sourceName ?? p.terrainLabel,
      featureCount: lines.length + polygons.length + (vectors?.connections?.length ?? 0),
    };
  }
  if (vectors) {
    vectors = {
      ...vectors,
      lines: vectors.lines.map(({ kind, width, points }) => ({
        kind,
        width,
        points: points.map(({ x, y }) => ({ x, y })),
      })),
      polygons: vectors.polygons.map(({ kind, rings }) => ({ kind, rings })),
    };
  }
  const raster = p.terrain
    ? {
        mode: isSample(mode) ? ('diagram' as const) : mode,
        png: await io.read(p.terrain),
        elevation: p.elevation,
      }
    : null;
  return mapBundleSchema.parse({
    ...head,
    kind: 'map-bundle',
    name: p.terrainLabel,
    raster,
    vectors,
  });
}

function isolate(plan: MapPlan, ids: PaintId[]): MapPlan {
  return {
    ...plan,
    roads: plan.roads.filter((r) => ids.includes(r.tier === 'highway' ? 'highways' : 'arterials')),
    interchanges: ids.includes('highways') ? plan.interchanges : [],
    transit: ids.includes('transit') ? plan.transit : [],
    zones: ids.includes('zones') ? plan.zones : [],
    notes: ids.includes('notes') ? plan.notes : [],
  };
}
export function packOverlay(
  doc: Project,
  size: Size,
  io: RasterIO,
  selection?: PaintId[],
): OverlayBundle {
  const p = projectSchema.parse(doc);
  const head = header(p);
  const ids = paintOrder.filter(
    (id) =>
      (selection ? selection.includes(id) : p.layers[id].visible) &&
      p.layers[id].opacity > 0 &&
      occupied(p.plan, id),
  );
  if (!ids.length) throw new Error('没有可见的蓝图要素');
  if (selection && selection.length !== ids.length)
    throw new Error('选中的图层重复、为空或透明度为零');
  const plan = isolate(p.plan, ids);
  const layers = ids.map((id) => {
    const selection = createDefaultLayers();
    for (const layer of Object.values(selection)) layer.visible = layer.id === id;
    const opacity = (selection[id].opacity = p.layers[id].opacity);
    return { id, opacity, png: drawInk(io, plan, selection, size) };
  });
  return overlayBundleSchema.parse({ ...head, kind: 'overlay-bundle', plan, layers, size });
}

export function unpack(doc: Bundle, base?: Project): Project {
  const {
    mapId,
    frame: { game },
  } = doc;
  if (doc.kind === 'map-bundle') {
    if (base) throw new Error('地图包应作为新工程导入');
    const p = newProject(
      game,
      doc.name,
      doc.raster?.png ?? null,
      doc.raster?.mode ?? 'photo',
      doc.vectors,
      mapId,
    );
    // Map-bundle geometry shares the heightmap's frame, unlike a standalone
    // GeoJSON that may only have been centred by its bounds. Keep surveyed
    // water last so replacing roads or brushing terrain preserves the coast.
    if (doc.raster?.mode === 'height' && doc.raster.elevation && p.geojson) {
      const water = p.geojson.polygons.filter((poly) => poly.kind === 'water');
      if (water.length) {
        const other = p.geojson.polygons.filter((poly) => poly.kind !== 'water');
        p.geojson = { ...p.geojson, polygons: [...other, ...water] };
        p.landscape = { derivedPolygons: water.length };
      }
    }
    return projectSchema.parse({ ...p, elevation: doc.raster?.elevation });
  }
  if (
    base &&
    (base.mapId !== mapId ||
      base.plan.gameVersion !== game ||
      base.plan.mapSizeKm !== doc.plan.mapSizeKm)
  )
    throw new Error('回传包的地图 ID 或图幅不同，请先打开配套地图');
  const p = base ?? newProject(game, doc.plan.title, null, 'photo', null, mapId);
  const layers = structuredClone(p.layers);
  for (const id of paintOrder) layers[id].visible = false;
  for (const { id, opacity } of doc.layers) layers[id] = { visible: true, opacity };
  return projectSchema.parse({
    ...p,
    projectName: doc.plan.title.slice(0, 80),
    layers,
    plan: doc.plan,
  });
}
export function inspectBundle(doc: Bundle): Record<string, unknown> {
  const { protocol, version, mapId, kind, frame } = doc;
  const summary = { protocol, version, mapId, kind, frame };
  return doc.kind === 'map-bundle'
    ? {
        ...summary,
        name: doc.name,
        terrain: doc.raster?.mode ?? null,
        features: doc.vectors?.featureCount ?? 0,
        connections: doc.vectors?.connections ?? [],
      }
    : {
        ...summary,
        title: doc.plan.title,
        size: doc.size,
        layers: doc.layers.map(({ id, opacity }) => ({ id, opacity })),
      };
}
