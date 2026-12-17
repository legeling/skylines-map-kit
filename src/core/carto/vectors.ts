import { SPAN_M } from '../protocol/coordinates';
import { readGeoJsonOverlay } from '../geojson-parser';
import type { SurveyPoint, GeoJsonOverlay } from '../../types/planner';
import type { CartoFrame } from './reference';

// Preserve junctions and endpoints. Limit perpendicular displacement to 0.025 plan units
// (0.36 m across a CS2 map), far smaller than the 3.5 m terrain cell.
export function simplifyRoad(path: SurveyPoint[], epsilon = 0.025): SurveyPoint[] {
  if (path.length < 3) return path;
  const keep = new Uint8Array(path.length);
  const stack = [0, path.length - 1];
  keep[0] = keep[path.length - 1] = 1;
  while (stack.length) {
    const end = stack.pop()!,
      start = stack.pop()!,
      a = path[start]!,
      b = path[end]!;
    const dx = b.x - a.x,
      dy = b.y - a.y,
      l = dx * dx + dy * dy;
    let best = epsilon * epsilon,
      mid = 0;
    for (let i = start + 1; i < end; i++) {
      const x = path[i]!.x - a.x,
        y = path[i]!.y - a.y;
      const t = Math.min(1, Math.max(0, (x * dx + y * dy) / (l || 1)));
      // A straight section in plan view can still have a crest. Bound
      // vertical loss separately to the precision of the height survey.
      const deck = path[i]!.deckM;
      const lift =
        deck != null && a.deckM != null && b.deckM != null
          ? ((deck - (a.deckM + (b.deckM - a.deckM) * t)) * 1000) / SPAN_M.cs2
          : 0;
      const dist = (x - dx * t) ** 2 + (y - dy * t) ** 2 + lift ** 2;
      if (dist > best) {
        best = dist;
        mid = i;
      }
    }
    if (mid) {
      keep[mid] = 1;
      stack.push(start, mid, mid, end);
    }
  }
  return path.filter((_, i) => keep[i]);
}
export function reduceNetwork(overlay: GeoJsonOverlay): GeoJsonOverlay {
  if (overlay.lines.reduce((n, l) => n + l.points.length, 0) < 20000) return overlay;
  for (const line of overlay.lines) line.points = simplifyRoad(line.points);
  return overlay;
}
export async function readVectors(files: File[], reference?: CartoFrame): Promise<GeoJsonOverlay> {
  if (!files.length || files.reduce((sum, f) => sum + f.size, 0) > 192 * 1024 * 1024)
    throw new Error('请选择总计 192 MiB 以内的 Carto 线或面图层。大型分区文件请先在 GIS 中裁剪。');
  const project = reference ? (await import('./project')).toCartoGrid(reference) : undefined;
  const features: unknown[] = [];
  for (const file of files) {
    const raw: unknown = JSON.parse((await file.text()).trim());
    if (!raw || typeof raw !== 'object' || !('type' in raw))
      throw new Error(file.name + ' 不是矢量图层，请单独导入工程或地图交换包。');
    if (raw.type === 'FeatureCollection' && 'features' in raw && Array.isArray(raw.features)) {
      for (const f of raw.features) features.push(f);
    } else features.push(raw.type === 'Feature' ? raw : { type: 'Feature', geometry: raw });
  }
  const name = files
    .map((f) => f.name)
    .join(' + ')
    .slice(0, 1024);
  return reduceNetwork(readGeoJsonOverlay({ type: 'FeatureCollection', features }, name, project));
}
