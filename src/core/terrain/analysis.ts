import { atUV, isWet, toMetres, type Relief } from './grid';
import { pointInPolygon } from '../geometry-edit';
import type { Point2D } from '../../types/planner';

// Mean gradients on the source heightfield. A 10% slope means 10 m of rise
// in 100 m horizontally. These thresholds are planning aids, not game rules.
export type Suitability = 'water' | 'flat' | 'incline' | 'steep';
export const colors: Record<Suitability, readonly [number, number, number]> = {
  water: [49, 153, 192],
  flat: [66, 174, 121],
  incline: [240, 180, 68],
  steep: [220, 92, 66],
};
export interface LandStats {
  highest: number;
  gentlePct: number;
  waterPct: number;
}
export interface Probe {
  height: number;
  grade: number;
  kind: Suitability;
}
export function probeAt(g: Relief, spanM: number, u: number, v: number): Probe {
  const d = 1 / g.side;
  const level = atUV(g, u, v);
  const dx = atUV(g, u + d, v) - atUV(g, u - d, v);
  const dy = atUV(g, u, v + d) - atUV(g, u, v - d);
  const grade = (Math.hypot(dx, dy) * (g.maxM - g.minM)) / 65535 / (d * spanM * 2);
  const wet = isWet(g, u, v, toMetres(g, level));
  return {
    height: toMetres(g, level),
    grade,
    kind: wet ? 'water' : grade < 0.1 ? 'flat' : grade < 0.2 ? 'incline' : 'steep',
  };
}
export function landStats(g: Relief, spanM: number, overlay?: Uint8ClampedArray): LandStats {
  let water = 0,
    gentle = 0,
    high = -Infinity;
  const n = g.side;
  for (let i = 0; i < n * n; i++) {
    const { kind, height } = probeAt(g, spanM, ((i % n) + 0.5) / n, (Math.floor(i / n) + 0.5) / n);
    high = Math.max(high, height);
    if (kind === 'water') water++;
    if (kind === 'flat') gentle++;
    if (overlay) {
      overlay.set(colors[kind], i * 4);
      overlay[i * 4 + 3] = kind === 'water' ? 0 : kind === 'flat' ? 137 : 190;
    }
  }
  const pct = (count: number): number => Math.round((count * 1000) / (n * n)) / 10;
  return { highest: Math.round(high), waterPct: pct(water), gentlePct: pct(gentle) };
}
interface Section {
  distance: number;
  height: number;
  wet: boolean;
}
export interface Profile {
  lengthM: number;
  overWaterM: number;
  steepM: number;
  points: Section[];
  maxM: number;
  minM: number;
}
export function routeProfile(g: Relief, path: Point2D[], spanM: number): Profile | null {
  if (path.length < 2 || spanM <= 0) return null;
  const metres = (a: Point2D, b: Point2D): number =>
    (Math.hypot(a.x - b.x, a.y - b.y) * spanM) / 1000;
  let lengthM = 0;
  for (let i = 1; i < path.length; i++) lengthM += metres(path[i - 1]!, path[i]!);
  if (lengthM === 0) return null;
  // Equal-distance samples, even on a polyline with short and long segments.
  const count = Math.max(40, Math.min(960, Math.ceil(lengthM / (spanM / g.side / 2))));
  const stride = lengthM / count;
  let index = 1,
    offset = 0,
    current = metres(path[0]!, path[1]!);
  let overWaterM = 0,
    steepM = 0,
    minM = Infinity,
    maxM = -Infinity;
  const points: Section[] = [];
  for (let i = 0; i <= count; i++) {
    const distance = i * stride;
    while (index < path.length - 1 && (current === 0 || distance > offset + current)) {
      offset += current;
      index++;
      current = metres(path[index - 1]!, path[index]!);
    }
    const a = path[index - 1]!,
      b = path[index]!;
    const t = current ? Math.min(1, Math.max(0, (distance - offset) / current)) : 0;
    const u = (a.x + (b.x - a.x) * t) / 1000,
      v = (a.y + (b.y - a.y) * t) / 1000;
    const height = toMetres(g, atUV(g, u, v));
    const wet = isWet(g, u, v, height);
    const prev = points[i - 1];
    if (prev) {
      if (wet || prev.wet) {
        const fraction =
          wet && prev.wet
            ? 1
            : g.waterM === undefined
              ? 0.5
              : (g.waterM - Math.min(height, prev.height)) / Math.abs(height - prev.height);
        overWaterM += stride * fraction;
      } else if (Math.abs(height - prev.height) / stride >= 0.1) steepM += stride;
    }
    minM = Math.min(minM, height);
    maxM = Math.max(maxM, height);
    points.push({ distance, height, wet });
  }
  return { points, lengthM, overWaterM, steepM, minM, maxM };
}

export interface DistrictStats {
  areaKm2: number;
  gentlePct: number;
  waterPct: number;
}
export function districtStats(g: Relief, path: Point2D[], spanM: number): DistrictStats | null {
  if (path.length < 3 || spanM <= 0) return null;
  let area = 0,
    left = 1000,
    right = 0,
    top = 1000,
    bottom = 0;
  for (let i = 0; i < path.length; i++) {
    const a = path[i]!,
      b = path[(i + 1) % path.length]!;
    left = Math.min(a.x, left);
    right = Math.max(a.x, right);
    top = Math.min(a.y, top);
    bottom = Math.max(a.y, bottom);
    area += a.x * b.y - a.y * b.x;
  }
  if (!area) return null;
  // Exact shoelace area, terrain fractions estimated on an evenly spaced sample grid.
  let samples = 0,
    gentle = 0,
    water = 0;
  const step = Math.max(8, Math.min(64, Math.floor(Math.sqrt(160000 / path.length))));
  for (let i = 0; i < step * step; i++) {
    const x = left + ((right - left) * ((i % step) + 0.5)) / step;
    const y = top + ((bottom - top) * (Math.floor(i / step) + 0.5)) / step;
    if (!pointInPolygon({ x, y }, path)) continue;
    samples++;
    const probe = probeAt(g, spanM, x / 1000, y / 1000);
    if (probe.kind === 'flat') gentle++;
    if (probe.kind === 'water') water++;
  }
  return samples
    ? {
        areaKm2: Math.abs(area) * 0.5 * (spanM / 1000000) ** 2,
        gentlePct: (100 * gentle) / samples,
        waterPct: (100 * water) / samples,
      }
    : null;
}
