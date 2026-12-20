import type { MapPlan, Point2D, SelectedItemRef } from '../types/planner';
import {
  sharedZoneVertices,
  onZoneEdge,
  deriveRoadPath,
  deriveZonePolygon,
  validPath,
  type PathPoint,
} from './plan-geometry';
export { validPath } from './plan-geometry';

const INSERT = Object.freeze({
  samePointSquared: 1e-8,
  endpointGapSquared: 0.25,
});

export type VertexHandleRef = NonNullable<SelectedItemRef> & { pointIndex: number };
const squared = (a: Point2D, b: Point2D): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export function limitPoint(p: Point2D): Point2D {
  const round = (v: number): number => Math.round(Math.max(0, Math.min(1000, v)) * 10) / 10;
  return { x: round(p.x), y: round(p.y) };
}
export function coordinateList(plan: MapPlan, selection: SelectedItemRef): Point2D[] {
  if (!selection) return [];
  const { kind, id } = selection;
  if (kind === 'road') return plan.roads.find((r) => r.id === id)?.points ?? [];
  if (kind === 'zone') return plan.zones.find((z) => z.id === id)?.polygon ?? [];
  if (kind === 'transit') return plan.transit.find((l) => l.id === id)?.stops ?? [];
  const single = (kind === 'note' ? plan.notes : plan.interchanges).find((o) => o.id === id);
  return single ? [single.position] : [];
}
/**
 * 将点投影到有限线段，重合端点直接作为投影位置。
 * @throws 无。
 */
export function projectPoint(p: Point2D, a: Point2D, b: Point2D): Point2D {
  const x = b.x - a.x,
    y = b.y - a.y,
    length = x * x + y * y;
  if (!length) {
    return { x: a.x, y: a.y };
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.y - a.y) * y) / length));
  return { x: a.x + t * x, y: a.y + t * y };
}
export function nearestPoint(
  pt: Point2D,
  candidates: Point2D[],
  tolerance: number,
): Point2D | undefined {
  let radius = tolerance ** 2,
    nearest: Point2D | undefined;
  for (const q of candidates) {
    const d = squared(pt, q);
    if (d <= radius) {
      radius = d;
      nearest = q;
    }
  }
  return nearest;
}
/**
 * 在显示轮廓上寻找最近投影，段号指向控制点列表，不能把临时弧线采样点当作编辑节点。
 * @throws 无。未命中或接近原控制点时返回空值。
 */
export function insertionAt(
  plan: MapPlan,
  sel: SelectedItemRef,
  pt: Point2D,
  tolerance: number,
): { at: number; point: Point2D; distance: number } | undefined {
  const line = coordinateList(plan, sel);
  if (line.length < 2) {
    return;
  }

  let samples: PathPoint[] | undefined;
  if (sel?.kind === 'road') {
    const road = plan.roads.find((item) => item.id === sel.id)!;
    samples = deriveRoadPath(road, plan);
  } else if (sel?.kind === 'zone') {
    const zone = plan.zones.find((item) => item.id === sel.id)!;
    samples = deriveZonePolygon(zone, sharedZoneVertices(plan.zones));
  }

  const path = samples ?? line;
  const count = path.length - Number(sel?.kind !== 'zone');
  let best = tolerance ** 2;
  let result;
  for (let i = 0; i < count; i++) {
    const point = projectPoint(pt, path[i]!, path[(i + 1) % path.length]!);
    const d = squared(point, pt);
    if (d > best) {
      continue;
    }
    const index = samples?.[i]?.segmentIndex ?? i;
    best = d;
    result = { at: index + 1, point, distance: Math.sqrt(d) };
  }
  if (
    !result ||
    squared(result.point, line[result.at - 1]!) <= INSERT.endpointGapSquared ||
    squared(result.point, line[result.at % line.length]!) <= INSERT.endpointGapSquared
  ) {
    return;
  }
  return result;
}

/**
 * 在原始段和所有重合的分区边上同步插点，写回前逐一检查自交。
 * @throws 无。未命中或插入后路径无效时保留原数据。
 */
export function insertVertex(
  plan: MapPlan,
  sel: SelectedItemRef,
  pt: Point2D,
  tolerance: number,
  hit = insertionAt(plan, sel, pt, tolerance),
): boolean {
  if (!hit) {
    return false;
  }
  const line = coordinateList(plan, sel);
  const point = limitPoint(hit.point);
  if (sel?.kind === 'zone') {
    const a = line[hit.at - 1]!;
    const b = line[hit.at % line.length]!;
    const edits = [{ line, at: hit.at }];
    for (const { polygon } of plan.zones) {
      if (
        polygon === line ||
        polygon.some((p) => squared(p, hit.point) < INSERT.samePointSquared)
      ) {
        continue;
      }
      // 必须沿同一边界，单纯穿过点击位置的另一条边不应产生新节点。
      const i = polygon.findIndex((p, i) => {
        const q = polygon[(i + 1) % polygon.length]!;
        return (
          onZoneEdge(hit.point, p, q) &&
          onZoneEdge(hit.point, a, b) &&
          (onZoneEdge(a, p, q) || onZoneEdge(b, p, q) || onZoneEdge(p, a, b) || onZoneEdge(q, a, b))
        );
      });
      if (i >= 0) {
        edits.push({ line: polygon, at: i + 1 });
      }
    }
    for (const edit of edits) {
      const copy = edit.line.slice();
      copy.splice(edit.at, 0, point);
      if (!validPath(copy, true)) {
        return false;
      }
    }
    for (const edit of edits) {
      edit.line.splice(edit.at, 0, { ...point });
    }
    return true;
  }
  const next = line.slice();
  next.splice(hit.at, 0, point);
  if (!validPath(next, false)) {
    return false;
  }
  line.splice(hit.at, 0, point);
  return true;
}
/**
 * 在手势开始时固定关联点。丁字边缺少对应顶点时只在首次合法移动时插入，
 * 所有受影响轮廓通过校验后才一起提交，避免半边生效或拖过其它节点时误吸附。
 * @throws 无。非法移动不会改变任一要素。
 */
export function vertexMove(
  plan: MapPlan,
  handle: VertexHandleRef,
  linked: boolean,
): (pt: Point2D) => boolean {
  const line = coordinateList(plan, handle);
  const origin = line[handle.pointIndex];
  if (!origin) {
    return () => false;
  }
  const targets = new Set<Point2D>([origin]);
  const roads = handle.kind === 'road' || handle.kind === 'interchange';
  const zones = handle.kind === 'zone';
  let lines: Point2D[][] = [];
  if (roads) {
    lines = plan.roads.map((r) => r.points);
  } else if (zones) {
    lines = plan.zones.map((z) => z.polygon);
  } else if (handle.kind === 'transit') {
    lines = plan.transit.map((t) => t.stops);
  }

  const affected: Point2D[][] = [];
  const pending = new Map<Point2D[], number>();
  for (const points of lines) {
    const matches = points.filter(
      (p) => p === origin || (linked && squared(p, origin) < INSERT.samePointSquared),
    );
    if (matches.length) {
      matches.forEach((p) => targets.add(p));
      affected.push(points);
    } else if (linked && zones) {
      const edge = points.findIndex((a, i) =>
        onZoneEdge(origin, a, points[(i + 1) % points.length]!),
      );
      if (edge >= 0) {
        pending.set(points, edge + 1);
        affected.push(points);
      }
    }
  }
  if (linked && roads) {
    for (const ic of plan.interchanges) {
      if (squared(ic.position, origin) < INSERT.samePointSquared) {
        targets.add(ic.position);
      }
    }
  }

  return (pt) => {
    const next = limitPoint(pt);
    if (!Number.isFinite(next.x + next.y) || !squared(origin, next)) {
      return false;
    }
    for (const points of affected) {
      const copy = points.map((p) => {
        if (targets.has(p)) {
          return next;
        }
        return p;
      });
      const at = pending.get(points);
      if (at !== undefined) {
        copy.splice(at, 0, next);
      }
      if (!validPath(copy, zones)) {
        return false;
      }
    }
    for (const [points, at] of pending) {
      const p = { ...next };
      points.splice(at, 0, p);
      // Vue 会包装新插入的点，后续拖动必须使用数组中读回的同一对象。
      targets.add(points[at]!);
    }
    pending.clear();
    for (const point of targets) {
      Object.assign(point, next);
    }
    return true;
  };
}

export function pointInPolygon(p: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const pi = poly[i];
    const pj = poly[j];
    if (!pi || !pj) continue;
    const intersect =
      pi.y > p.y !== pj.y > p.y &&
      p.x < ((pj.x - pi.x) * (p.y - pi.y)) / (pj.y - pi.y + 1e-9) + pi.x;
    if (intersect) inside = !inside;
  }
  return inside;
}
