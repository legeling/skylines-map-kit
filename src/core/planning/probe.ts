import { z } from 'zod';
import type { Point2D } from '../../types/planner';
import { projectPoint, validPath } from '../geometry-edit';
import { connectionSchema, planSchema, type Project } from '../schema';
import { probeAt } from '../terrain/analysis';
import { atUV, isWet, toMetres, type Relief } from '../terrain/grid';
import {
  cuts,
  isRoad,
  LandSamples,
  surveyData,
  units,
  type Channel,
  type SurveyData,
  type LandSummary,
} from './analyze';

const sampling = Object.freeze({
  steepGrade: 0.1,
  samplesPerCell: 2,
  maxSteps: 4096,
  fractionTolerance: 1e-12,
});
export const probeSchema = z
  .strictObject({
    point: connectionSchema.shape.position.optional(),
    polyline: planSchema.shape.roads.element.shape.points.optional(),
    polygon: planSchema.shape.zones.element.shape.polygon.optional(),
  })
  .refine(
    (q) => [q.point, q.polyline, q.polygon].filter(Boolean).length === 1,
    '请指定且仅指定一种探测几何',
  );
export type ProbeQuery = z.infer<typeof probeSchema>;
type RoadAccess = {
  nearestRoadPoint: Point2D | null;
  distanceM: number | null;
};
type PointReport = RoadAccess & {
  point: Point2D;
  heightM: number | null;
  gradePct: number | null;
  kind: ReturnType<typeof probeAt>['kind'] | null;
  resources: Partial<Record<Channel, number>> | null;
  unknowns: string[];
};
type Route = {
  lengthM: number;
  overWaterM: number | null;
  crossings: Crossing[] | null;
  steepM: number | null;
  minM: number | null;
  maxM: number | null;
  maxGradePct: number | null;
  steepest: Point2D | null;
};
type RouteReport = Route & {
  start: RoadAccess;
  end: RoadAccess;
  unknowns: string[];
};
export type PolygonInfo = {
  polygon: Point2D[];
  area: number;
  center: Point2D;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
};
type Coverage = Partial<Record<Channel, { mean: number; coveragePct: number }>>;
type PolygonReport = LandSummary & {
  areaKm2: number;
  resources: Coverage | null;
  roadSegments: number;
  unknowns: string[];
};

/**
 * 把探测点正交投影到各段，返回最近点与米制距离，端点之外取最近端点。
 * @throws 无，空路网返回空值。
 */
export function nearestRoad(point: Point2D, paths: Point2D[][], metresPerUnit: number): RoadAccess {
  let nearestRoadPoint: Point2D | null = null;
  let distanceM: number | null = null;
  for (const points of paths) {
    for (let i = 1; i < points.length; i++) {
      const candidate = projectPoint(point, points[i - 1]!, points[i]!);
      const distance = Math.hypot(point.x - candidate.x, point.y - candidate.y) * metresPerUnit;
      if (distanceM === null || distance < distanceM) {
        nearestRoadPoint = candidate;
        distanceM = distance;
      }
    }
  }
  return {
    nearestRoadPoint,
    distanceM,
  };
}

/**
 * 读取点位量化强度和真实坡度，右、下边界归入最后一个像元。
 * @throws 无，缺失通道不参与采样。
 */
function probePoint(data: SurveyData, point: Point2D, roads: Point2D[][]): PointReport {
  const u = point.x / units.side;
  const v = point.y / units.side;
  const side = data.resourceSide;
  let resources: Partial<Record<Channel, number>> | null = null;
  if (data.available.length) {
    resources = {};
    const index =
      Math.min(side - 1, Math.floor(v * side)) * side + Math.min(side - 1, Math.floor(u * side));
    for (const key of data.available) {
      resources[key] = data.data[key]![index]!;
    }
  }
  let sample = null;
  let gradePct = null;
  if (data.relief) {
    sample = probeAt(data.relief, data.spanM, u, v);
    gradePct = sample.grade * units.percent;
  }
  return {
    point,
    heightM: sample?.height ?? null,
    gradePct,
    kind: sample?.kind ?? null,
    resources,
    ...nearestRoad(point, roads, data.spanM / units.side),
    unknowns: data.unknowns,
  };
}

/**
 * 叠加高度采样点与穿过的掩膜网格边界，斜穿单格河道时也保留实际入水、出水位置。
 * @throws 无，调用方跳过零长段。
 */
function segmentCuts(a: Point2D, b: Point2D, relief: Relief): number[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.min(
    sampling.maxSteps,
    Math.ceil((length / units.side) * relief.side * sampling.samplesPerCell),
  );
  const fractions = new Set<number>();
  for (let i = 0; i <= steps; i++) {
    fractions.add(i / steps);
  }
  if (relief.waterMask) {
    for (const axis of ['x', 'y'] as const) {
      const start = a[axis];
      const end = b[axis];
      const edges = cuts(Math.min(start, end), Math.max(start, end), relief.waterMask.side);
      for (const edge of edges.slice(1, -1)) {
        fractions.add((edge - start) / (end - start));
      }
    }
  }
  // 均匀采样和掩膜边界可能落在同一点，消除舍入产生的极短段以免放大纵坡。
  const ordered = [...fractions].sort((x, y) => x - y);
  return ordered.filter((value, i) => {
    if (value === 0 || value === 1) {
      return true;
    }
    return (
      value - ordered[i - 1]! > sampling.fractionTolerance && 1 - value > sampling.fractionTolerance
    );
  });
}

type Crossing = {
  start: Point2D;
  end: Point2D;
  widthM: number;
};

/**
 * 按路线纵向高差计算坡度，连续跨水区间跨折点合并。统一水位按端点高差插值岸线。
 * @throws 无，缺高程或水系时相应测量返回空值。
 */
export function measureRoute(data: SurveyData, path: Point2D[]): Route {
  const { relief, spanM, hasWater } = data;
  const crossings: Crossing[] = [];
  let current: Crossing | undefined;
  let lengthM = 0;
  let steepM = 0;
  let overWaterM = 0;
  let minM = Infinity;
  let maxM = -Infinity;
  let maxGradePct = 0;
  let steepest = path[0]!;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const metres = (Math.hypot(dx, dy) * spanM) / units.side;
    lengthM += metres;
    if (!relief || !metres) {
      continue;
    }

    const at = (t: number): Point2D => ({
      x: a.x + dx * t,
      y: a.y + dy * t,
    });
    const height = (p: Point2D): number =>
      toMetres(relief, atUV(relief, p.x / units.side, p.y / units.side));
    const ts = segmentCuts(a, b, relief);
    let previous = height(a);
    minM = Math.min(minM, previous);
    maxM = Math.max(maxM, previous);
    for (let j = 1; j < ts.length; j++) {
      const t0 = ts[j - 1]!;
      const t1 = ts[j]!;
      const middle = at((t0 + t1) / 2);
      const next = height(at(t1));
      const distance = (t1 - t0) * metres;
      minM = Math.min(minM, next);
      maxM = Math.max(maxM, next);
      const grade = Math.abs(next - previous) / distance;
      let start = t0;
      let end = t1;
      const level = relief.waterM;
      if (
        level !== undefined &&
        Math.min(previous, next) <= level &&
        Math.max(previous, next) > level
      ) {
        const shore = t0 + ((t1 - t0) * (level - previous)) / (next - previous);
        if (previous > level) {
          start = shore;
        } else {
          end = shore;
        }
      } else if (
        !isWet(relief, middle.x / units.side, middle.y / units.side, (previous + next) / 2)
      ) {
        end = start;
      }
      const wet = (end - start) * metres;
      if (wet > 0) {
        if (!current || start > t0) {
          current = {
            start: at(start),
            end: at(end),
            widthM: 0,
          };
          crossings.push(current);
        }
        current.widthM += wet;
        current.end = at(end);
        overWaterM += wet;
      }
      if (end < t1 || !wet) {
        current = undefined;
      }
      // 桥下河床不参与地面道路的超坡统计。
      if (wet < distance && grade + sampling.fractionTolerance >= sampling.steepGrade) {
        steepM += distance - wet;
      }
      if (wet < distance && grade * units.percent > maxGradePct) {
        maxGradePct = grade * units.percent;
        steepest = middle;
      }
      previous = next;
    }
  }

  let terrain = null;
  if (relief) {
    terrain = {
      steepM,
      minM,
      maxM,
      maxGradePct,
      steepest,
    };
  }
  let water = null;
  if (hasWater) {
    water = {
      overWaterM,
      crossings,
    };
  }
  return {
    lengthM,
    overWaterM: water?.overWaterM ?? null,
    crossings: water?.crossings ?? null,
    steepM: terrain?.steepM ?? null,
    minM: terrain?.minM ?? null,
    maxM: terrain?.maxM ?? null,
    maxGradePct: terrain?.maxGradePct ?? null,
    steepest: terrain?.steepest ?? null,
  };
}

/**
 * 由有向鞋带和计算多边形面积、质心与包围盒，顺逆时针等价。
 * @throws 面积为零时拒绝返回无效质心。
 */
export function polygonInfo(polygon: Point2D[]): PolygonInfo {
  let sum = 0;
  let x = 0;
  let y = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let prev = polygon[polygon.length - 1]!;
  for (const p of polygon) {
    const cross = prev.x * p.y - p.x * prev.y;
    sum += cross;
    x += (prev.x + p.x) * cross;
    y += (prev.y + p.y) * cross;
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    prev = p;
  }
  if (!sum) {
    throw new Error('多边形面积为零');
  }
  return {
    polygon,
    area: Math.abs(sum) / 2,
    center: {
      x: x / (3 * sum),
      y: y / (3 * sum),
    },
    minX,
    minY,
    maxX,
    maxY,
  };
}

/**
 * 用奇偶规则计算水平扫描线在凹多边形内的各段，顶点只计一次。
 * @throws 无。
 */
export function spans(polygon: Point2D[], y: number): number[] {
  const xs = [];
  let p = polygon[polygon.length - 1]!;
  for (const q of polygon) {
    if (p.y > y !== q.y > y) {
      xs.push(p.x + ((y - p.y) * (q.x - p.x)) / (q.y - p.y));
    }
    p = q;
  }
  return xs.sort((a, b) => a - b);
}

/**
 * 在像元边界和多边形顶点处分行，按行内真实宽度加权，避免细长地块采样为空。
 * @throws 无，调用方传入非退化多边形。
 */
export function scanPolygon(
  info: PolygonInfo,
  side: number,
  visit: (x: number, y: number, area: number) => void,
): void {
  const rows = new Set(cuts(info.minY, info.maxY, side));
  for (const p of info.polygon) {
    rows.add(p.y);
  }
  const ys = [...rows].sort((a, b) => a - b);
  for (let j = 1; j < ys.length; j++) {
    const y = (ys[j - 1]! + ys[j]!) / 2;
    const dy = ys[j]! - ys[j - 1]!;
    const xs = spans(info.polygon, y);
    for (let i = 1; i < xs.length; i += 2) {
      const edges = cuts(xs[i - 1]!, xs[i]!, side);
      for (let k = 1; k < edges.length; k++) {
        const x = (edges[k - 1]! + edges[k]!) / 2;
        visit(x, y, dy * (edges[k]! - edges[k - 1]!));
      }
    }
  }
}

/**
 * 按原始地形和水域分辨率采集地块，体检复用同一组分类与面积。
 * @throws 无。
 */
export function measureLand(
  data: SurveyData,
  info: PolygonInfo,
): LandSummary & { areaKm2: number } {
  const samples = new LandSamples();
  const { relief, spanM, side } = data;
  if (relief) {
    scanPolygon(info, side, (x, y, area) => {
      samples.add(probeAt(relief, spanM, x / units.side, y / units.side), area);
    });
  }
  return {
    areaKm2: info.area * (spanM / units.metresPerKm / units.side) ** 2,
    ...samples.summary(data.hasWater),
  };
}

/**
 * 分资源通道给出面积加权平均强度和非零覆盖率。
 * @throws 无，缺失栅格时返回空值。
 */
function resourceCoverage(data: SurveyData, info: PolygonInfo): Coverage | null {
  if (!data.available.length) {
    return null;
  }
  const result: Coverage = {};
  const side = data.resourceSide;
  for (const key of data.available) {
    result[key] = {
      mean: 0,
      coveragePct: 0,
    };
  }
  scanPolygon(info, side, (x, y, area) => {
    const i = Math.floor((y * side) / units.side) * side + Math.floor((x * side) / units.side);
    for (const key of data.available) {
      const strength = data.data[key]![i]!;
      result[key]!.mean += (strength * area) / info.area;
      if (strength) {
        result[key]!.coveragePct += (units.percent * area) / info.area;
      }
    }
  });
  return result;
}

/**
 * 计算两段交点在第一段上的参数，平行重叠交由端点距离判断。
 * @throws 无，不相交时返回空值。
 */
export function intersection(a: Point2D, b: Point2D, c: Point2D, d: Point2D): number | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const ex = d.x - c.x;
  const ey = d.y - c.y;
  const det = dx * ey - dy * ex;
  if (!det) {
    return null;
  }
  const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / det;
  const s = ((c.x - a.x) * dy - (c.y - a.y) * dx) / det;
  if (t < 0 || t > 1 || s < 0 || s > 1) {
    return null;
  }
  return t;
}

/**
 * 在每个交点处分段检查内部，避免漏掉两端都在分区外的穿越道路。
 * @throws 无。
 */
function passesThrough(a: Point2D, b: Point2D, info: PolygonInfo): boolean {
  if (
    Math.max(a.x, b.x) <= info.minX ||
    Math.min(a.x, b.x) >= info.maxX ||
    Math.max(a.y, b.y) <= info.minY ||
    Math.min(a.y, b.y) >= info.maxY
  ) {
    return false;
  }
  const ts = [0, 1];
  let prev = info.polygon[info.polygon.length - 1]!;
  for (const p of info.polygon) {
    const t = intersection(a, b, prev, p);
    if (t !== null) {
      ts.push(t);
    }
    prev = p;
  }
  ts.sort((x, y) => x - y);
  for (let i = 1; i < ts.length; i++) {
    if (ts[i] === ts[i - 1]) {
      continue;
    }
    const t = (ts[i]! + ts[i - 1]!) / 2;
    const x = a.x + (b.x - a.x) * t;
    const xs = spans(info.polygon, a.y + (b.y - a.y) * t);
    for (let j = 1; j < xs.length; j += 2) {
      if (xs[j - 1]! < x && x < xs[j]!) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 探测单点、线路或地块，输入坐标以西北角为原点，输出使用米、平方公里和百分比。
 * @throws 几何缺失、越界、退化、自交或栅格损坏时抛出错误。
 */
export function probeMap(project: Project, query: { point: Point2D }): PointReport;
export function probeMap(project: Project, query: { polyline: Point2D[] }): RouteReport;
export function probeMap(project: Project, query: { polygon: Point2D[] }): PolygonReport;
export function probeMap(
  project: Project,
  query: ProbeQuery,
): PointReport | RouteReport | PolygonReport;
export function probeMap(
  project: Project,
  query: ProbeQuery,
): PointReport | RouteReport | PolygonReport {
  const q = probeSchema.parse(query);
  const data = surveyData(project);
  const roads = (project.geojson?.lines ?? []).filter(isRoad).map((line) => line.points);
  if (q.point) {
    return probePoint(data, q.point, roads);
  }
  if (q.polyline) {
    const scale = data.spanM / units.side;
    return {
      ...measureRoute(data, q.polyline),
      start: nearestRoad(q.polyline[0]!, roads, scale),
      end: nearestRoad(q.polyline[q.polyline.length - 1]!, roads, scale),
      unknowns: data.unknowns,
    };
  }

  const polygon = q.polygon!;
  const last = polygon[polygon.length - 1]!;
  if (last.x === polygon[0]!.x && last.y === polygon[0]!.y) {
    polygon.pop();
  }
  if (!validPath(polygon, true)) {
    throw new Error('多边形重复或自交');
  }
  const info = polygonInfo(polygon);
  return {
    ...measureLand(data, info),
    resources: resourceCoverage(data, info),
    roadSegments: roads.filter((path) =>
      path.some((b, i) => i > 0 && passesThrough(path[i - 1]!, b, info)),
    ).length,
    unknowns: data.unknowns,
  };
}
