import type {
  GeoJsonLine,
  GeoJsonOverlay,
  MapPlan,
  Point2D,
  RoadFeature,
} from '../../types/planner';
import { simplifyRoad } from '../carto/vectors';
import { projectPoint } from '../geometry-edit';
import { derivePlanGeometry } from '../plan-geometry';
import { metresPerUnit, ROAD_WIDTH_M } from '../scale';
import type { Project } from '../schema';

const NATIVE = Object.freeze({
  join: 1,
  parallel: Math.cos(Math.PI / 9),
  epsilonM: 1e-7,
  minGapM: 10,
  maxGapM: 32,
  simplifyM: 1.5,
  stepM: 12,
  minSamples: 2,
  deviationM: 3,
  minOverlapM: 64,
  clusterM: 240,
  minOffsetM: 18,
  maxOffsetM: 220,
  minShare: 0.3,
  half: 0.5,
});

interface NativeAnchor {
  position: Point2D;
  radiusM: number;
  segments: number;
}

interface NativeNetwork {
  highways: RoadFeature[];
  interchanges: NativeAnchor[];
  railways: Point2D[][];
}

interface Chain {
  points: Point2D[];
  length: number;
}

interface End {
  index: number;
  p: Point2D;
  next: Point2D;
}

const distance = (a: Point2D, b: Point2D): number => Math.hypot(b.x - a.x, b.y - a.y);
const middle = (a: Point2D, b: Point2D): Point2D => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});

/**
 * 查找容差范围内的候选端点，包含落在相邻桶中的边界点。
 * @throws 无。
 */
function nearby(buckets: Map<string, End[]>, x: number, y: number): End[] {
  const result: End[] = [];
  for (let i = x - 1; i <= x + 1; i++) {
    for (let j = y - 1; j <= y + 1; j++) {
      result.push(...(buckets.get(i + ',' + j) ?? []));
    }
  }
  return result;
}

/**
 * 端点按容差分桶。岔路先接原位、切向最连续的两臂，未配对的支臂另起一条线。
 * @throws 无。
 */
function stitch(lines: GeoJsonLine[]): Chain[] {
  const ends: End[] = [];
  for (const { points } of lines) {
    const n = points.length;
    ends.push({ index: ends.length, p: points[0]!, next: points[1]! });
    ends.push({ index: ends.length, p: points[n - 1]!, next: points[n - 2]! });
  }
  const buckets = new Map<string, End[]>();
  const pairs: { a: number; b: number; cost: number }[] = [];
  for (const end of ends) {
    const { p, next, index } = end;
    const x = Math.floor(p.x / NATIVE.join);
    const y = Math.floor(p.y / NATIVE.join);
    for (const e of nearby(buckets, x, y)) {
      const gap = distance(p, e.p);
      if (gap > NATIVE.join || (index ^ 1) === e.index) {
        continue;
      }
      const dot = (next.x - p.x) * (e.next.x - e.p.x) + (next.y - p.y) * (e.next.y - e.p.y);
      const cosine = dot / (distance(p, next) * distance(e.p, e.next));
      if (cosine <= 0) {
        pairs.push({ a: index, b: e.index, cost: gap / NATIVE.join + cosine });
      }
    }
    const key = x + ',' + y;
    const list = buckets.get(key) ?? [];
    list.push(end);
    buckets.set(key, list);
  }
  const links = new Map<number, number>();
  for (const { a, b } of pairs.sort((u, v) => u.cost - v.cost)) {
    if (!links.has(a) && !links.has(b)) {
      links.set(a, b);
      links.set(b, a);
    }
  }
  const chains: Chain[] = [];
  const used = new Set<GeoJsonLine>();
  // 先走开链，最后再收闭环，避免从中间一刀切断贯通线路。
  for (const { index } of [...ends.filter((e) => !links.has(e.index)), ...ends]) {
    let start: number | undefined = index;
    const chain: Chain = { points: [], length: 0 };
    while (start !== undefined) {
      const line = lines[Math.floor(start / 2)]!;
      if (used.has(line)) {
        break;
      }
      used.add(line);

      const points = line.points.map(({ x, y }) => ({ x, y }));
      if (start % 2) {
        points.reverse();
      }
      if (chain.points.length) {
        points[0] = middle(chain.points.pop()!, points[0]!);
      }
      chain.points.push(...points);
      start = links.get(start ^ 1);
    }
    if (chain.points.length) {
      chain.length = chain.points.reduce(
        (sum, q, i) => sum + (i && distance(q, chain.points[i - 1]!)),
        0,
      );
      chains.push(chain);
    }
  }
  return chains;
}

interface Segment {
  a: Point2D;
  b: Point2D;
  chain: number;
}

/**
 * 按检索半径分带索引。先投影到原生折线再量间距，允许两幅车道的控制点不同步。
 * @throws 无。
 */
function nearestSegment(paths: Point2D[][], radius: number) {
  const bands = new Map<number, Segment[]>();
  const band = (y: number): number => Math.floor(y / radius);
  for (const [chain, path] of paths.entries()) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      if (!distance(a, b)) {
        continue;
      }
      const last = band(Math.max(a.y, b.y) + radius);
      for (let j = band(Math.min(a.y, b.y) - radius); j <= last; j++) {
        const bucket = bands.get(j) ?? [];
        bucket.push({ a, b, chain });
        bands.set(j, bucket);
      }
    }
  }
  return (p: Point2D, from: Point2D, to: Point2D, skip?: number) => {
    let gap = radius;
    let hit: { point: Point2D; chain: number; gap: number } | undefined;
    const length = distance(from, to);
    for (const { a, b, chain } of bands.get(band(p.y)) ?? []) {
      if (chain === skip || p.x < Math.min(a.x, b.x) - gap || p.x > Math.max(a.x, b.x) + gap) {
        continue;
      }
      const dot = (b.x - a.x) * (to.x - from.x) + (b.y - a.y) * (to.y - from.y);
      if (Math.abs(dot) < NATIVE.parallel * length * distance(a, b)) {
        continue;
      }
      const point = projectPoint(p, a, b);
      const d = distance(p, point);
      if (d > gap) {
        continue;
      }
      // 端到端的断开道路不是并排车道，不能把纵向间隔误作中央隔离带。
      const along = Math.abs((point.x - p.x) * (to.x - from.x) + (point.y - p.y) * (to.y - from.y));
      if (along > d * length * NATIVE.half) {
        continue;
      }
      gap = d;
      hit = { point, chain, gap };
    }
    return hit;
  };
}

/**
 * 逐弦加密并保留全部折点，避免稀疏直段只有两端被道路投影命中。
 * @throws 无。
 */
function densify(path: Point2D[], step: number): Point2D[] {
  const points: Point2D[] = [];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const count = Math.ceil(distance(a, b) / step);
    for (let j = 0; j < count; j++) {
      points.push({ x: a.x + ((b.x - a.x) * j) / count, y: a.y + ((b.y - a.y) * j) / count });
    }
  }
  points.push(path[path.length - 1]!);
  return points;
}

/**
 * 长链优先，每对车行道只由先匹配的一侧出线。跨越分合流时，缺失对幅就断开，
 * 不在匝道和主线之间虚构连接。边界两幅各有外接点时使用两点中线。
 * @throws 无。
 */
function centerlines(chains: Chain[], geo: GeoJsonOverlay, km: number): RoadFeature[] {
  const paths = chains.map((c) => c.points);
  const nearest = nearestSegment(paths, (NATIVE.maxGapM + NATIVE.epsilonM) / km);
  const exits = (geo.connections ?? []).filter((c) => c.kind === 'road').map((c) => c.position);
  const roads: RoadFeature[] = [];
  const snap = (p: Point2D): Point2D => {
    const near = exits.filter((q) => distance(q, p) * km <= NATIVE.maxGapM / 2);
    if (near.length === 2) {
      const center = middle(near[0]!, near[1]!);
      // 斜穿图幅的两幅道路到边框的里程不同，边界处使用成对外接点的中点。
      return center;
    }
    const single = near[0];
    if (single && distance(single, p) * km <= NATIVE.deviationM) {
      return single;
    }
    return p;
  };
  for (const [index, path] of paths.entries()) {
    const samples = densify(path, NATIVE.stepM / km);
    let row: Point2D[] = [];
    let side = 0;
    const finish = (): void => {
      // 分合流的短暂并排不构成独立双幅主线，完整的短路段仍然保留。
      const line = row;
      row = [];
      if (line.length < NATIVE.minSamples) {
        return;
      }
      const span = line.reduce((sum, p, i) => sum + (i && distance(p, line[i - 1]!)), 0);
      if (line.length !== samples.length && span * km < NATIVE.minOverlapM) {
        return;
      }
      // 先固定外接点再抽稀，保证边界的短斜段也计入弦高误差。
      line[0] = snap(line[0]!);
      line[line.length - 1] = snap(line[line.length - 1]!);
      const points = simplifyRoad(line, NATIVE.simplifyM / km);
      if (points.length === NATIVE.minSamples && !distance(points[0]!, points[1]!)) {
        return;
      }
      roads.push({
        id: 'native-highway-' + (roads.length + 1),
        name: '原生高速 ' + (roads.length + 1),
        tier: 'highway',
        lanes: ROAD_WIDTH_M.standardLanes.highway,
        curve: 'fillet',
        note: '原生高速（锁定基准）',
        points,
      });
    };
    for (const [i, p] of samples.entries()) {
      const match = nearest(p, samples[i - 1] ?? p, samples[i + 1] ?? p, index);
      if (!match || match.chain < index || match.gap * km < NATIVE.minGapM - NATIVE.epsilonM) {
        finish();
        continue;
      }
      // 分流处最近的平行匝道可能换到另一侧。此时必须断链，不能横跳过中央隔离带。
      const a = samples[i - 1] ?? p;
      const b = samples[i + 1] ?? p;
      const sign = Math.sign(
        (b.x - a.x) * (match.point.y - p.y) - (b.y - a.y) * (match.point.x - p.x),
      );
      if (row.length && sign !== side) {
        finish();
      }
      side = sign;
      row.push(middle(p, match.point));
    }
    finish();
  }
  return roads;
}

/**
 * 去掉双幅主线的高架桥，按剩余单幅高架段的空间邻近关系归并匝道群。
 * @throws 无。
 */
function anchors(lines: GeoJsonLine[], highways: RoadFeature[], km: number): NativeAnchor[] {
  const nearest = nearestSegment(
    highways.map((r) => r.points),
    NATIVE.maxGapM / km,
  );
  const ramps = lines
    .filter((l) => l.structure === 'elevated')
    .filter(({ points }) => {
      const a = points[0]!;
      const b = points[points.length - 1]!;
      const mid = middle(
        points[Math.floor((points.length - 1) / 2)]!,
        points[Math.floor(points.length / 2)]!,
      );
      return !nearest(mid, a, b);
    });
  const remaining = new Set(ramps);
  const result: NativeAnchor[] = [];
  for (const start of remaining) {
    const group = new Set([start]);
    remaining.delete(start);
    for (const { points } of group) {
      for (const line of remaining) {
        if (line.points.some((q) => points.some((p) => distance(p, q) * km <= NATIVE.clusterM))) {
          group.add(line);
          remaining.delete(line);
        }
      }
    }
    const points = [...group].flatMap((l) => l.points);
    const position = {
      x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
      y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    };
    const radiusM = points.reduce((r, p) => Math.max(r, distance(p, position) * km), 0);
    result.push({ position, radiusM, segments: group.size });
  }
  return result;
}

/**
 * 从原生路网提取双幅高速中心线、单幅高架匝道锚点与连续铁路。保留原始测绘对象不变。
 * @throws 无。缺少路网时各集合为空。
 */
export function extractNativeRoads(project: Project): NativeNetwork {
  const geo = project.geojson;
  const km = metresPerUnit(project.plan);
  const lines = (geo?.lines ?? []).filter((l) => l.points.length >= 2);
  const roads = lines.filter((l) => l.kind === 'road' && (l.transport ?? 'road') === 'road');
  const railways = stitch(lines.filter((l) => l.transport === 'rail')).map((c) => c.points);
  const chains = stitch(roads);
  chains.sort((a, b) => b.length - a.length);
  let highways: RoadFeature[] = [];
  if (geo) {
    highways = centerlines(chains, geo, km);
  }
  return {
    highways,
    interchanges: anchors(roads, highways, km),
    railways,
  };
}

interface Alignment {
  featureId: string;
  featureName: string;
  medianOffsetM: number;
  share: number;
  position: Point2D;
}

/**
 * 在规划高速的派生中心线上按固定里程抽样，只统计平行错位段，
 * 分母包含未匹配的全程样点，垂直相交或局部上下匝道不产生整路误报。
 * @throws 规划几何无效时透传原有几何错误。
 */
export function measureNativeAlignment(
  plan: MapPlan,
  geojson: GeoJsonOverlay | undefined,
): Alignment[] {
  const lines = (geojson?.lines ?? []).filter(
    (l) => l.kind === 'road' && (l.transport ?? 'road') === 'road',
  );
  if (!lines.length) {
    return [];
  }
  const km = metresPerUnit(plan);
  const nearest = nearestSegment(
    lines.map((l) => l.points),
    (NATIVE.maxOffsetM + NATIVE.epsilonM) / km,
  );
  const result: Alignment[] = [];
  for (const road of derivePlanGeometry(plan).roads) {
    if (road.tier !== 'highway') {
      continue;
    }
    const last = road.points[road.points.length - 1]!;
    const count = Math.ceil((last.distance * km) / NATIVE.stepM);
    const offsets: { position: Point2D; metres: number }[] = [];
    let j = 1;
    for (let i = 0; i < count; i++) {
      const d = ((i + NATIVE.half) * last.distance) / count;
      while (road.points[j]!.distance < d) {
        j++;
      }
      const a = road.points[j - 1]!;
      const b = road.points[j]!;
      const t = (d - a.distance) / (b.distance - a.distance);
      const position = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
      const hit = nearest(position, a, b);
      if (hit && hit.gap * km >= NATIVE.minOffsetM - NATIVE.epsilonM) {
        offsets.push({ position, metres: hit.gap * km });
      }
    }
    if (offsets.length && offsets.length >= NATIVE.minShare * count) {
      offsets.sort((a, b) => a.metres - b.metres);
      const mid = Math.floor(offsets.length / 2);
      const upper = offsets[mid]!;
      const lower = offsets[Math.floor((offsets.length - 1) / 2)]!;
      result.push({
        featureId: road.id,
        featureName: road.name,
        medianOffsetM: (upper.metres + lower.metres) / 2,
        share: offsets.length / count,
        position: upper.position,
      });
    }
  }
  return result;
}
