import type { MapPlan, Point2D } from '../../types/planner';
import { groups } from '../schema';
import { routeProfile } from './analysis';
import type { Relief } from './grid';

export interface Audit {
  lengthKm: number;
  crossingKm?: number;
  steepKm?: number;
  zonesKm2: number;
  transitKm: number;
  roads: { id: string; name: string; crossing: number; steep: number; km: number }[];
}

function length(path: Point2D[]): number {
  let result = 0;
  for (let i = 1; i < path.length; i++)
    result += Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y);
  return result;
}
function area(path: Point2D[]): number {
  let sum = 0;
  for (const [i, a] of path.entries()) {
    const b = path[(i + 1) % path.length]!;
    sum += a.x * b.y - a.y * b.x;
  }
  return Math.abs(sum) / 2;
}

// Use the same heightfield for both layouts, keeping the terrain constant.
// These are centreline lengths, not costs, bridge spans or traffic predictions.
export function measurePlan(plan: MapPlan, grid?: Relief): Audit {
  const unit = plan.mapSizeKm / 1000;
  const roads = plan.roads.map((r) => {
    const section = grid ? routeProfile(grid, r.points, plan.mapSizeKm * 1000) : undefined;
    return {
      id: r.id,
      name: r.name,
      km: length(r.points) * unit,
      crossing: (section?.overWaterM ?? 0) / 1000,
      steep: (section?.steepM ?? 0) / 1000,
    };
  });
  return {
    lengthKm: roads.reduce((n, v) => n + v.km, 0),
    crossingKm:
      grid?.waterM === undefined && !grid?.waterMask
        ? undefined
        : roads.reduce((n, v) => n + v.crossing, 0),
    steepKm: grid ? roads.reduce((n, v) => n + v.steep, 0) : undefined,
    transitKm: plan.transit.reduce((sum, t) => sum + length(t.stops) * unit, 0),
    zonesKm2: plan.zones.reduce((sum, z) => sum + area(z.polygon) * unit * unit, 0),
    roads,
  };
}

// Stable IDs allow edits to be counted separately from additions or removals.
// The public plan schema normalizes property order on both sides.
export function diffPlan(
  a: MapPlan,
  b: MapPlan,
): { added: number; removed: number; changed: number } {
  if (a.gameVersion !== b.gameVersion || a.mapSizeKm !== b.mapSizeKm)
    throw new Error('两份方案的游戏或图幅不同');
  let added = 0,
    removed = 0,
    changed = 0;
  for (const group of groups) {
    const previous = new Map<string, string>();
    for (const item of a[group]) previous.set(item.id, JSON.stringify(item));
    for (const item of b[group]) {
      const old = previous.get(item.id);
      if (old === undefined) added++;
      else if (old !== JSON.stringify(item)) changed++;
      previous.delete(item.id);
    }
    removed += previous.size;
  }
  return { added, removed, changed };
}

type Feature = MapPlan[(typeof groups)[number]][number];

function coordinates(feature: Feature): Point2D[] {
  if ('points' in feature) return feature.points;
  if ('polygon' in feature) return [...feature.polygon, feature.polygon[0]!];
  if ('stops' in feature) return feature.stops;
  return [feature.position];
}

function lines(feature: Feature): Map<string, Point2D[]> {
  const result = new Map<string, Point2D[]>();
  const points = coordinates(feature);
  if (points.length === 1) result.set('pin:' + points[0]!.x + ',' + points[0]!.y, points);
  for (let i = 1; i < points.length; i++) {
    const segment = [points[i - 1]!, points[i]!];
    const key = segment
      .map((p) => p.x + ',' + p.y)
      .sort()
      .join(':');
    result.set(key, segment);
  }
  return result;
}

export interface Trace {
  before: Point2D[][];
  after: Point2D[][];
}
export function changeTrace(previous: MapPlan, current: MapPlan): Trace {
  const trace: Trace = { before: [], after: [] };
  // Suppress unchanged stretches, including the opposite direction on the same centreline.
  for (const group of groups) {
    const left = new Map<string, Feature>(previous[group].map((item) => [item.id, item]));
    const right = new Map<string, Feature>(current[group].map((item) => [item.id, item]));
    for (const id of new Set([...left.keys(), ...right.keys()])) {
      const old = left.get(id),
        now = right.get(id);
      if (old && now && JSON.stringify(old) === JSON.stringify(now)) continue;
      const a = old ? lines(old) : new Map<string, Point2D[]>();
      const b = now ? lines(now) : new Map<string, Point2D[]>();
      for (const [key, segment] of a) if (!b.has(key)) trace.before.push(segment);
      for (const [key, segment] of b) if (!a.has(key)) trace.after.push(segment);
    }
  }
  return trace;
}
