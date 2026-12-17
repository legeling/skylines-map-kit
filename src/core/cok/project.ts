import { readArchive } from './archive';
import { readWorld } from './world';
import { topography, gameDepth } from './terrain';
import { network } from './network';
import { depthOverlay } from '../carto/water-surface';
import { encodeHeight } from '../terrain/height-png';
import { pngURL } from '../protocol/png';
import { newProject } from '../projects';
import { projectSchema, type Project } from '../schema';

export async function readGameMap(bytes: Uint8Array, filename?: string): Promise<Project> {
  const { content, kind, name } = readArchive(bytes);
  const world = await readWorld(content);
  const { inner, outer, elevation } = topography(world);
  const depth = gameDepth(world);
  const { lines, connections } = network(world.tables);
  const { polygons, surface } = depth
    ? depthOverlay(
        Float32Array.from(
          inner.samples,
          (h) => elevation.minM + (h * (elevation.maxM - elevation.minM)) / 65535,
        ),
        depth,
        null,
      )
    : { polygons: [], surface: undefined };
  const label =
    kind === 'save' || /^[\da-f-]{32,36}$/i.test(name) || name === 'CS2 地图'
      ? filename
          ?.split(/[/\\]/)
          .pop()
          ?.replace(/\.cok$/i, '')
          .trim()
          .slice(0, 72) || (kind === 'map' ? 'CS2 地图' : 'CS2 存档')
      : name;
  const doc = newProject('cs2', label, pngURL(encodeHeight(inner)), 'height', {
    sourceName: 'CS2 ' + (kind === 'map' ? '原图' : '存档') + ' · ' + label,
    featureCount: lines.length + polygons.length,
    lines,
    connections,
    polygons,
  });
  doc.elevation = elevation;
  doc.landscape = {
    cok: { kind },
    waterSurface: surface,
    derivedPolygons: polygons.length,
    world: outer ? pngURL(encodeHeight(outer)) : undefined,
  };
  doc.terrainLabel = label + ' · CS2 ' + (kind === 'map' ? '原图' : '存档') + ' · 16 位';
  return projectSchema.parse(doc);
}
