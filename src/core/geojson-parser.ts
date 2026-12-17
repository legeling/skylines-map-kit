import { SPAN_M } from './protocol/coordinates';
import { clipLine, clipRing } from './carto/clip';
import type {
  GeoJsonLine,
  GeoJsonOverlay,
  GeoJsonPolygon,
  Point2D,
  SurveyPoint,
} from '../types/planner';

interface RawCoordinateBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface RawLineRecord {
  coords: [number, number][];
  kind: GeoJsonLine['kind'];
  transport?: GeoJsonLine['transport'];
  structure?: GeoJsonLine['structure'];
  widthM?: number;
}

interface RawPolygonRecord {
  building?: GeoJsonPolygon['building'];
  rings: [number, number][][];
  kind: GeoJsonPolygon['kind'];
}

export class GeoJsonParseError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'GeoJsonParseError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCoordPair(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === 'number' &&
    Number.isFinite(value[0]) &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[1])
  );
}

function infrastructure(
  properties: Record<string, unknown> | null,
): Pick<RawLineRecord, 'transport' | 'structure' | 'widthM'> {
  let transport: GeoJsonLine['transport'];
  switch (properties?.Object) {
    case 'Road':
      transport = 'road';
      break;
    case 'Track':
      transport = 'rail';
      break;
    case 'Pathway':
      transport = 'path';
      break;
    case 'Waterway':
      return { transport: 'navigation' };
    case 'Taxiway':
    case 'Runway':
      transport = 'air';
      break;
    default:
      return {};
  }
  const { Width, Form } = properties;
  return {
    transport,
    widthM: typeof Width === 'number' && Width > 0 && Width <= 300 ? Width : undefined,
    structure: Form === 'Tunnel' ? 'tunnel' : Form === 'Elevated' ? 'elevated' : undefined,
  };
}
function inferLineKind(properties: Record<string, unknown> | null): GeoJsonLine['kind'] {
  // A Waterway in Carto is the centre line of a navigation channel, not a river bank.
  if (properties?.Object === 'Waterway') return 'boundary';
  const joined = String(properties?.Object ?? JSON.stringify(properties ?? {})).toLowerCase();
  if (joined.includes('water') || joined.includes('river') || joined.includes('stream')) {
    return 'water';
  }
  if (joined.includes('boundary') || joined.includes('tile') || joined.includes('district')) {
    return 'boundary';
  }
  return 'road';
}

// Carto's Elevation means ground altitude and Level is a development level.
// Neither is the height of the roof. Keep just a visual class for land parcels.
function lotClass(p: Record<string, unknown> | null): GeoJsonPolygon['building'] {
  if (
    p?.Object !== 'Building' ||
    typeof p.Category !== 'string' ||
    !p.Category.split(/,\s*/).includes('Property')
  )
    return;
  const tag = [p.Zone, p.Zoning, p.Asset].filter((s) => typeof s === 'string').join(' ');
  if (/industrial|industry|工业/i.test(tag)) return 'industry';
  if (/high|高密/i.test(tag)) return 'high';
  if (/medium|mixed|midrise|中密|混合/i.test(tag)) return 'mid';
  return 'low';
}
function inferPolygonKind(properties: Record<string, unknown> | null): GeoJsonPolygon['kind'] {
  const joined = String(properties?.Object ?? JSON.stringify(properties ?? {})).toLowerCase();
  if (joined.includes('water') || joined.includes('sea') || joined.includes('lake')) {
    return 'water';
  }
  if (joined.includes('zone') || joined.includes('building') || joined.includes('district')) {
    return 'zone';
  }
  return 'land';
}

function updateBounds(bounds: RawCoordinateBounds, coord: [number, number]): void {
  if (coord[0] < bounds.minX) bounds.minX = coord[0];
  if (coord[0] > bounds.maxX) bounds.maxX = coord[0];
  if (coord[1] < bounds.minY) bounds.minY = coord[1];
  if (coord[1] > bounds.maxY) bounds.maxY = coord[1];
}

function extractCoordLine(raw: unknown): [number, number][] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: [number, number][] = [];
  for (const item of raw) {
    if (isCoordPair(item)) {
      // Keep the optional Z component until the Carto frame is known.
      result.push(item);
    }
  }
  return result;
}

function collectGeometry(
  geometry: unknown,
  properties: Record<string, unknown> | null,
  lines: RawLineRecord[],
  polygons: RawPolygonRecord[],
  bounds: RawCoordinateBounds,
): void {
  if (!isRecord(geometry) || typeof geometry.type !== 'string') {
    return;
  }
  const coords = geometry.coordinates;
  if (geometry.type === 'LineString') {
    const line = extractCoordLine(coords);
    if (line.length >= 2) {
      line.forEach((pt) => updateBounds(bounds, pt));
      lines.push({ coords: line, kind: inferLineKind(properties), ...infrastructure(properties) });
    }
  } else if (geometry.type === 'MultiLineString' && Array.isArray(coords)) {
    const kind = inferLineKind(properties);
    for (const part of coords) {
      const line = extractCoordLine(part);
      if (line.length >= 2) {
        line.forEach((pt) => updateBounds(bounds, pt));
        lines.push({ coords: line, kind, ...infrastructure(properties) });
      }
    }
  } else if (geometry.type === 'Polygon' && Array.isArray(coords)) {
    const rings = coords.map((ring) => extractCoordLine(ring)).filter((ring) => ring.length >= 3);
    if (rings.length > 0) {
      rings.forEach((ring) => ring.forEach((pt) => updateBounds(bounds, pt)));
      polygons.push({ rings, kind: inferPolygonKind(properties), building: lotClass(properties) });
    }
  } else if (geometry.type === 'MultiPolygon' && Array.isArray(coords)) {
    const kind = inferPolygonKind(properties);
    for (const poly of coords) {
      if (!Array.isArray(poly)) continue;
      const rings = poly.map((ring) => extractCoordLine(ring)).filter((ring) => ring.length >= 3);
      if (rings.length > 0) {
        rings.forEach((ring) => ring.forEach((pt) => updateBounds(bounds, pt)));
        polygons.push({ rings, kind, building: lotClass(properties) });
      }
    }
  } else if (geometry.type === 'GeometryCollection' && Array.isArray(geometry.geometries)) {
    for (const child of geometry.geometries) {
      collectGeometry(child, properties, lines, polygons, bounds);
    }
  }
}

/**
 * Parses a Carto or QGIS GeoJSON string and normalizes geometries into the 0..1000 canvas space.
 */
export function parseGeoJsonOverlay(rawText: string, sourceName: string): GeoJsonOverlay {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText.trim());
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new GeoJsonParseError(`GeoJSON 解析失败：${detail}`);
  }

  return readGeoJsonOverlay(parsed, sourceName);
}
export function readGeoJsonOverlay(
  parsed: unknown,
  sourceName: string,
  project?: (coord: [number, number]) => Point2D,
): GeoJsonOverlay {
  if (!isRecord(parsed) || typeof parsed.type !== 'string') {
    throw new GeoJsonParseError('无效的 GeoJSON 文件：缺少 type 字段');
  }

  const rawLines: RawLineRecord[] = [];
  const rawPolygons: RawPolygonRecord[] = [];
  const bounds: RawCoordinateBounds = {
    minX: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  };

  if (parsed.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
    for (const feature of parsed.features) {
      if (!isRecord(feature)) continue;
      const props = isRecord(feature.properties) ? feature.properties : null;
      collectGeometry(feature.geometry, props, rawLines, rawPolygons, bounds);
    }
  } else if (parsed.type === 'Feature') {
    const props = isRecord(parsed.properties) ? parsed.properties : null;
    collectGeometry(parsed.geometry, props, rawLines, rawPolygons, bounds);
  } else {
    collectGeometry(parsed, null, rawLines, rawPolygons, bounds);
  }

  const featureCount = rawLines.length + rawPolygons.length;
  if (featureCount === 0 || !Number.isFinite(bounds.minX)) {
    throw new GeoJsonParseError('GeoJSON 中未找到可渲染的线或面要素（LineString / Polygon）');
  }

  if (project) {
    const lines = rawLines.flatMap(({ kind, coords, transport, structure, widthM }) => {
      const path = coords.map((pair): SurveyPoint => {
        const point: SurveyPoint = project(pair);
        const values: readonly number[] = pair;
        const z = values[2];
        if (structure === 'elevated' && typeof z === 'number' && Math.abs(z) <= 10000)
          point.deckM = z;
        return point;
      });
      const width = widthM === undefined ? undefined : (widthM * 1000) / SPAN_M.cs2;
      return clipLine(path).map((points) => ({ kind, points, transport, structure, width }));
    });
    const polygons = rawPolygons.flatMap((poly) => {
      const [outer, ...holes] = poly.rings.map((r) => clipRing(r.map(project)));
      return outer?.length
        ? [
            {
              kind: poly.kind,
              building: poly.building,
              rings: [outer, ...holes.filter((r) => r.length)],
            },
          ]
        : [];
    });
    if (!lines.length && !polygons.length)
      throw new GeoJsonParseError(
        '图幅内没有矢量。请用同一存档、同一投影重新导出 Carto 的高程和矢量。',
      );
    return { sourceName, lines, polygons, featureCount: lines.length + polygons.length };
  }

  const spanX = Math.max(bounds.maxX - bounds.minX, 1e-6);
  const spanY = Math.max(bounds.maxY - bounds.minY, 1e-6);
  const maxSpan = Math.max(spanX, spanY);
  const padding = 36;
  const usable = 1000 - padding * 2;
  const offsetX = padding + ((maxSpan - spanX) / maxSpan) * (usable / 2);
  const offsetY = padding + ((maxSpan - spanY) / maxSpan) * (usable / 2);

  const normalize = (coord: [number, number]): Point2D => ({
    x: Math.round((offsetX + ((coord[0] - bounds.minX) / maxSpan) * usable) * 10) / 10,
    y: Math.round((1000 - (offsetY + ((coord[1] - bounds.minY) / maxSpan) * usable)) * 10) / 10,
  });

  return {
    sourceName,
    lines: rawLines.map((line) => ({
      kind: line.kind,
      ...(line.transport && { transport: line.transport, structure: line.structure }),
      points: line.coords.map(normalize),
    })),
    polygons: rawPolygons.map((poly) => ({
      kind: poly.kind,
      building: poly.building,
      rings: poly.rings.map((ring) => ring.map(normalize)),
    })),
    featureCount,
  };
}

// Keep the prompt bounded and omit filenames, raw coordinates and feature properties.
export function cartoPrompt(overlay: GeoJsonOverlay): string {
  const sample = (points: Point2D[]): number[][] => {
    const count = Math.min(12, points.length);
    return Array.from({ length: count }, (_, i) => {
      const point = points[Math.round((i * (points.length - 1)) / (count - 1))]!;
      return [Math.round(point.x), Math.round(point.y)];
    });
  };
  const lines = overlay.lines.slice(0, 24).map((l) => [l.kind, sample(l.points)]);
  const areas = overlay.polygons.slice(0, 16).map((p) => [p.kind, sample(p.rings[0]!)]);
  return (
    '\nCarto 参考（坐标 0..1000，需对照底图校准，仅抽样部分线及面外环，不能据此推断其余区域可建）' +
    JSON.stringify({
      total: overlay.featureCount,
      lines,
      areas,
      connections: overlay.connections
        ?.slice(0, 64)
        .map((c) => [c.kind, c.position.x, c.position.y]),
    })
  );
}
