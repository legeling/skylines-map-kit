import type { MapPlan, Point2D, RoadFeature, ZoneCategory, ZoneFeature } from '../../types/planner';
import { metresPerUnit, physicalRoadWidthM, ROAD_WIDTH_M } from '../scale';
import { pointInPolygon, projectPoint } from '../geometry-edit';
import { derivePlanGeometry, districtGroups, STANDARD_LANES, validPath } from '../plan-geometry';
import { sampleTerrainField } from '../sample-relief';
import type { Project } from '../schema';
import { isSample, type SampleKind } from '../surfaces';
import { decodeWaterMask } from '../survey';
import { atUV, clamp, toMetres } from '../terrain/grid';
import { buildRelief, units } from './analyze';
import { intersection, polygonInfo } from './probe';
import { HILL, sharedEdges, slopeAt } from './terrain-streets';
import {
  SpatialIndex,
  streetGraph,
  pointKey,
  mix,
  distance,
  type Edge,
  type JunctionPoint,
  type Line,
} from './street-graph';
import {
  STREET,
  clearPath,
  streetBarriers,
  intrudes,
  overlaps,
  railTracks,
  roadConflicts,
  accessNodes,
  highwayLinks,
  hillLoop,
  hillAccess,
  hillFrontage,
  type Site,
  type Terrain,
  type Style,
  type Candidate,
  type Barrier,
} from './street-skeleton';
import { morphology } from './street-morphology';
export { streetBarriers, intrudes } from './street-skeleton';

const LAYOUT = Object.freeze({
  sample: 2,
  shoreGapM: 8,
  shorelineM: 115,
  cellM: 16,
  midpoint: 0.5,
  minEdgeM: 19,
  accessNote: '由支路生成器补齐的园区对外接入，穿越相邻绿地，需复核生态影响。',
  bridgeNote: '跨越地面铁路，桥下保持铁路净空。',
  localWidthM: physicalRoadWidthM({ tier: 'local', lanes: STANDARD_LANES.local }),
});
const GAME_STREETS = Object.freeze({
  cs2: Object.freeze({
    pitchM: Object.freeze<Partial<Record<ZoneCategory, readonly [number, number]>>>({
      residential_low: [128, 224],
      residential_medium: [112, 192],
      residential_high: [112, 192],
      commercial: [112, 192],
      mixed_use: [112, 192],
      office: [112, 208],
      industrial: [128, 240],
      university: [112, 208],
    }),
    minimumM: 64,
    gardenM: 112,
    coastStartM: 72,
  }),
  cs1: Object.freeze({
    pitchM: Object.freeze<Partial<Record<ZoneCategory, readonly [number, number]>>>({
      residential_low: [96, 192],
      residential_medium: [88, 176],
      residential_high: [112, 152],
      commercial: [80, 160],
      mixed_use: [88, 176],
      office: [104, 152],
      industrial: [96, 208],
      university: [96, 192],
    }),
    minimumM: 48,
    gardenM: 80,
    coastStartM: 56,
  }),
});
type StreetScale = (typeof GAME_STREETS)[MapPlan['gameVersion']];
export interface StreetOptions {
  /** 重算指定分片或逻辑片区所属的连续地形单元，保留无关片区。 */
  zoneIds?: string[];
  terrainKind?: SampleKind;
  /** 接点间的最短成街长度，单位为千分图幅。 */
  minimumLength?: number;
  /** 默认重建支路，关闭后保留既有支路及其接点。 */
  replaceExisting?: boolean;
}

interface StreetStats {
  accessCollectors?: string[];
  generated: number;
  byStyle: Record<Style, number>;
  byZone: { id: string; name: string; style: Style; generated: number; partIds?: string[] }[];
}
/**
 * 水掩膜可独立于高程存在。检验用原始像元，等距线用较稀的工作网格。
 * @throws 工程高度图或水掩膜损坏时透传解码错误。
 */
function terrain(project: Project | undefined, km: number, kind?: SampleKind): Terrain {
  const relief = project && buildRelief(project);
  const encoded = project?.landscape?.survey?.waterMask;
  let mask = relief?.waterMask;
  if (!mask && encoded) {
    mask = decodeWaterMask(encoded);
  }
  const data: Terrain = {
    wet: () => false,
    step: LAYOUT.sample,
  };
  if (relief) {
    data.height = (p) => toMetres(relief, atUV(relief, p.x / units.side, p.y / units.side));
  }
  if (mask) {
    const { side, cells } = mask;
    const index = (n: number): number => Math.floor(clamp((n * side) / units.side, side - 1));
    data.maskSide = side;
    data.step = Math.min(data.step, units.side / side);
    data.wet = (p) => cells[index(p.y) * side + index(p.x)] === 1;
  } else if (relief?.waterM !== undefined) {
    const sea = relief.waterM;
    data.step = Math.min(data.step, units.side / relief.side / 2);
    data.wet = (p) => data.height!(p) <= sea;
  } else {
    if (!kind && isSample(project?.terrainMode)) {
      kind = project.terrainMode;
    }
    if (kind) {
      const field = sampleTerrainField(kind);
      data.wet = (p) => field.shore(p.x, p.y) < LAYOUT.shoreGapM / km;
    }
  }
  return data;
}
/**
 * 沿边界采样探测近岸关系，不以质心距离误判纵深较大的滨海区。
 * @throws 无。
 */
function nearWater(zone: ZoneFeature, km: number, wet: Terrain['wet']): boolean {
  const run = LAYOUT.shorelineM / km;
  return zone.polygon.some((a, i) => {
    const b = zone.polygon[(i + 1) % zone.polygon.length]!;
    const span = distance(a, b);
    const count = Math.ceil(span / run);
    for (let j = 0; j < count; j++) {
      const p = mix(a, b, j / count);
      if (
        wet(p) ||
        wet({ x: p.x + ((b.y - a.y) * run) / span, y: p.y - ((b.x - a.x) * run) / span }) ||
        wet({ x: p.x - ((b.y - a.y) * run) / span, y: p.y + ((b.x - a.x) * run) / span })
      ) {
        return true;
      }
    }
    return false;
  });
}

/**
 * 显式风貌优先，未指定时组合用地功能与岸线条件。
 * @throws 无。
 */
function styleFor(zone: ZoneFeature, coast: boolean, km: number, data: Terrain): Style {
  if (zone.style) {
    return zone.style;
  }
  switch (zone.category) {
    case 'commercial':
    case 'residential_high':
    case 'industrial':
      return 'grid';
    case 'university':
      return 'campus';
    case 'residential_low': {
      const center = polygonInfo(zone.polygon).center;
      const height = data.height;
      if (
        height &&
        zone.polygon.some((p) => slopeAt(mix(p, center, LAYOUT.midpoint), km, height) > HILL.flat)
      ) {
        return 'organic';
      }
      if (coast) {
        return 'waterfront';
      }
      return 'grid';
    }
    default:
      if (coast) {
        return 'waterfront';
      }
      return 'grid';
  }
}
/**
 * 同一滨水种子只提取一次岸线。其余风貌仍逐面生成，避免只给最大面铺街。
 * @throws 分区退化时由轮廓测量报告。
 */
function coastParts(zones: ZoneFeature[], km: number, data: Terrain): ZoneFeature[][] {
  const result: ZoneFeature[][] = [];
  for (const parts of districtGroups(zones)) {
    const zone = parts[0]!;
    if (parts.length === 1) {
      result.push(parts);
      continue;
    }
    const uniform = parts.every((part) => part.style === zone.style);
    const coast = parts.some((part) => nearWater(part, km, data.wet));
    if (uniform && styleFor(zone, coast, km, data) === 'waterfront') {
      result.push(parts);
      continue;
    }
    for (const part of parts) {
      result.push([part]);
    }
  }
  return result;
}
/**
 * 规划边界不是障碍。对共享的可通行边建立连通组，按最大地块确定街距及整组方向。
 * @throws 分区无有效面积时抛出错误。
 */
function flatClusters(
  targets: ZoneFeature[][],
  data: Terrain,
  km: number,
  obstacles: Barrier[],
  scale: StreetScale,
): ZoneFeature[][] {
  const urban: ZoneFeature[] = [];
  const grids = new Set<ZoneFeature>();
  const groups: ZoneFeature[][] = [];
  for (const parts of targets) {
    const z = parts[0]!;
    const style = styleFor(z, nearWater(z, km, data.wet), km, data);
    const height = data.height;
    let flat = style === 'waterfront' || style === 'grid';
    if (style === 'organic' && height) {
      const center = polygonInfo(z.polygon).center;
      flat = z.polygon.every(
        (p) => slopeAt(mix(p, center, LAYOUT.midpoint), km, height) <= HILL.flat,
      );
    }
    if (flat && scale.pitchM[z.category]) {
      urban.push(...parts);
      if (style === 'grid') {
        grids.add(z);
      }
    } else {
      groups.push(parts);
    }
  }
  const bounds = new Map(urban.map((z) => [z, polygonInfo(z.polygon)]));
  const adjacent = (left: ZoneFeature, right: ZoneFeature): boolean => {
    const a = bounds.get(left)!,
      b = bounds.get(right)!;
    if (a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY) {
      return false;
    }
    const open = (p: Point2D): boolean =>
      !data.wet(p) &&
      (!data.height || slopeAt(p, km, data.height) <= HILL.maximum) &&
      !obstacles.some((limit) => !limit.rail && intrudes(p, p, limit));
    for (const [start, end] of sharedEdges(left, right)) {
      const steps = Math.ceil((distance(start, end) * km) / LAYOUT.cellM);
      for (let i = 0; i < steps; i++) {
        if (open(mix(start, end, (i + LAYOUT.midpoint) / steps))) {
          return true;
        }
      }
    }
    return false;
  };
  const remaining = new Set(urban);
  for (const root of remaining) {
    remaining.delete(root);
    const group = [root];
    for (const part of group) {
      for (const other of remaining) {
        if (adjacent(part, other)) {
          group.push(other);
          remaining.delete(other);
        }
      }
    }
    groups.push(
      group.sort(
        (a, b) =>
          Number(grids.has(b)) - Number(grids.has(a)) || bounds.get(b)!.area - bounds.get(a)!.area,
      ),
    );
  }
  const index = new Map(targets.flat().map((part, i) => [part, i]));
  return groups.sort((a, b) => index.get(a[0]!)! - index.get(b[0]!)!);
}
/**
 * 记录线段穿越地块边界的参数，保留凹岸和绿带间的窄缺口。
 * @throws 无。
 */
function boundaryCuts(a: Point2D, b: Point2D, zone: ZoneFeature, values: number[]): void {
  let prev = zone.polygon[zone.polygon.length - 1]!;
  for (const p of zone.polygon) {
    const t = intersection(a, b, prev, p);
    if (t !== null && t > 0 && t < 1) {
      values.push(t);
    }
    prev = p;
  }
}
/**
 * 将已经求交、退让的路段写回各自分区。相邻输出共用同一个切点，不分别舍入。
 * @throws 无。
 */
function ownership(
  points: Point2D[],
  parts: ZoneFeature[],
): { zone: ZoneFeature; points: Point2D[] }[] {
  const result: { zone: ZoneFeature; points: Point2D[] }[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    const cuts = [1];
    if (parts.length > 1) {
      for (const zone of parts) {
        boundaryCuts(a, b, zone, cuts);
      }
    }
    let start = a;
    for (const t of cuts.sort((x, y) => x - y)) {
      let end = b;
      if (t < 1 && (1 - t) * distance(a, b) > STREET.epsilon) {
        end = mix(a, b, t);
      }
      if (distance(start, end) < STREET.epsilon) {
        continue;
      }
      const mid = mix(start, end, LAYOUT.midpoint);
      const zone = parts.find((part) => pointInPolygon(mid, part.polygon)) ?? parts[0]!;
      const prev = result.at(-1);
      if (prev && prev.zone === zone) {
        prev.points.push(end);
      } else {
        result.push({ zone, points: [start, end] });
      }
      start = end;
    }
  }
  return result;
}
/**
 * 按原段里程写入精确交点，原始道路、车道属性及输入工程保持不变。
 * @throws 无。
 */
function splitRoad(road: RoadFeature, added: Map<number, Point2D[]> | undefined): RoadFeature {
  if (!added) {
    return road;
  }
  const points: Point2D[] = [];
  for (const [i, p] of road.points.entries()) {
    points.push(p);
    const nodes = added.get(i);
    if (nodes) {
      points.push(
        ...nodes
          .sort((a, b) => distance(p, a) - distance(p, b))
          .filter((q, j, arr) => !j || distance(q, arr[j - 1]!) > STREET.epsilon),
      );
    }
  }
  return { ...road, points };
}

/**
 * 将已固化的街坊中心线还原为与生成器相同的双车道支路。
 * @throws 无。
 */
export function localStreet(id: string, name: string, points: Point2D[]): RoadFeature {
  return {
    id,
    name,
    tier: 'local',
    lanes: STANDARD_LANES.local,
    curve: 'fillet',
    points,
  };
}

/**
 * 还原样板城中已固化的正交长街。每行只存一次固定坐标，其余为沿线各真实路口的坐标。
 * @throws 无，调用方传入按里程排列的接点。
 */
export function streetGrid(
  zoneId: string,
  name: string,
  lines: readonly (readonly ['x' | 'y', number, number, number, ...number[]])[],
): RoadFeature[] {
  return lines.map(([fixed, axis, ...stations], i) => {
    const points = stations.map((value) => {
      if (fixed === 'x') {
        return { x: axis, y: value };
      }
      return { x: value, y: axis };
    });
    return localStreet('local-' + zoneId + '-' + (i + 1), name + '支路' + (i + 1), points);
  });
}

/** 自动道路由专属前缀及末尾序号共同标识，保留用户自命名的道路。
 * @throws 无。
 */
function owner(road: RoadFeature): string | undefined {
  if (
    road.tier === 'collector' &&
    road.note === LAYOUT.accessNote &&
    road.id.startsWith('access-')
  ) {
    return road.id.slice('access-'.length);
  }
  if (road.tier === 'collector') {
    return /^collector-auto-(.+)-\d+$/.exec(road.id)?.[1];
  }
  if (road.tier === 'local') {
    return /^local-(.+)-\d+$/.exec(road.id)?.[1];
  }
}
/**
 * 重建前撤下上轮生成的支路及其写回干道的共线插点。保留弯点和其他骨架路口，
 * 否则同一条干道被切成不同长度后，近距筛选会在第二轮改变结果。
 * @throws 无。
 */
function skeletonRoads(plan: MapPlan, selected?: Set<string>): RoadFeature[] {
  const inserted = new Set<string>();
  const key = (p: Point2D): string => p.x + ',' + p.y;
  const skeleton = plan.roads.filter((road) => {
    const zoneId = owner(road);
    if (!zoneId || (selected && !selected.has(zoneId))) {
      return true;
    }
    for (const p of road.points) {
      inserted.add(key(p));
    }
    return false;
  });
  if (!inserted.size) {
    return skeleton;
  }
  const seen = new Set<string>();
  for (const road of skeleton) {
    for (const p of road.points) {
      const id = key(p);
      if (seen.has(id)) {
        inserted.delete(id);
      }
      seen.add(id);
    }
  }
  return skeleton.map((road) => {
    if (road.tier === 'local' || owner(road) || road.curve === 'spline' || road.scenic) {
      return road;
    }
    const points = road.points.filter((p, i, line) => {
      if (!i || i === line.length - 1 || !inserted.has(key(p))) {
        return true;
      }
      return distance(p, projectPoint(p, line[i - 1]!, line[i + 1]!)) > STREET.epsilon;
    });
    return { ...road, points };
  });
}

interface StreetRun {
  route: Candidate;
  points: Line;
  bridge: boolean;
}

/** 以度数剥去不成街的散头，再从真实接入口遍历，孤立的环也不能保留。
 * @throws 无。
 */
function connected(
  active: Set<Edge>,
  ports: Set<JunctionPoint>,
  terminals: Set<JunctionPoint>,
): Set<Edge> {
  const todo = [...active].flatMap((e) => [e.from, e.to]);
  while (todo.length) {
    const n = todo.pop()!;
    if (ports.has(n) || terminals.has(n)) {
      continue;
    }
    const attached = n.edges.filter((e) => active.has(e));
    if (attached.length === 1) {
      const edge = attached[0]!;
      active.delete(edge);
      todo.push(edge.from, edge.to);
    }
  }
  const reached = new Set<Edge>(),
    stack = [...ports];
  while (stack.length) {
    for (const edge of stack.pop()!.edges) {
      if (active.has(edge) && !reached.has(edge)) {
        reached.add(edge);
        stack.push(edge.from, edge.to);
      }
    }
  }
  return reached;
}

/** 判断与障碍相交的整条边能否由两个服务路口支承。禁止只画半座桥。
 * @throws 无。
 */
function bridgeEdge(
  site: Site,
  edge: Edge,
  route: Candidate,
  source: (edge: Edge) => Candidate | undefined,
): boolean {
  if (
    !route.bridge ||
    ![edge.from, edge.to].every((n) => n.edges.some((e) => source(e)?.role === 'rail'))
  ) {
    return false;
  }
  for (let i = 1; i < edge.points.length; i++) {
    const a = edge.points[i - 1]!,
      b = edge.points[i]!;
    for (const { rail, a: c, b: d } of site.barriers.query(a, b)) {
      if (rail && intersection(a, b, c, d) !== null) {
        const dot = Math.abs((b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y));
        return dot <= distance(a, b) * distance(c, d) * STREET.bridgeCos;
      }
    }
  }
  return false;
}

/** 在统一道路图上筛选候选，路网等级写进真实道路属性，分区只影响归属。
 * @throws 无。
 */
function solve(site: Site, reserved: Map<string, Line>): StreetRun[] {
  const routes = morphology(site);
  const lines = [...site.hosts, ...routes];
  const { nodes, edges } = streetGraph(lines);
  const source = (e: Edge): Candidate | undefined => routes[e.index - site.hosts.length];
  const valid = new Set<Edge>(),
    bridges = new Set<Edge>(),
    tails = new Set<JunctionPoint>();
  const seen = new Set<string>();
  for (const e of edges) {
    const r = source(e);
    if (!r) {
      continue;
    }
    const bridge = bridgeEdge(site, e, r, source);
    if (!clearPath(site, e.points, bridge)) {
      continue;
    }
    const key = [
      pointKey(e.from),
      pointKey(e.to),
      pointKey(e.points[Math.floor(e.points.length / 2)]!),
    ].join('/');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (bridge) {
      bridges.add(e);
    }
    if (r.role === 'tail' && distance(e.to, r.points.at(-1)!) < STREET.epsilon) {
      tails.add(e.to);
    }
    valid.add(e);
  }
  const isHost = (n: JunctionPoint): boolean => n.edges.some((e) => !source(e));
  const ports = accessNodes(site, nodes, routes, valid, reserved);
  for (const e of valid) {
    const route = source(e)!;
    if ([e.from, e.to].some((n) => isHost(n) && !ports.has(n))) {
      valid.delete(e);
      continue;
    }
    if (!route.bridge && (route.role === 'row' || route.role === 'column')) {
      if (e.end - e.start < LAYOUT.minEdgeM / site.km || nearBoundary(e, source, site)) {
        valid.delete(e);
      }
    }
  }
  const active = connected(valid, ports, tails);
  const result: StreetRun[] = [];
  const ringRoutes = new Map<Candidate, Candidate>();
  let loop = new Set<Edge>();
  if (site.style === 'organic') {
    const gate = hillAccess(site, active, reserved);
    if (gate) {
      result.push({ route: gate, points: gate.points, bridge: false });
      const frontage = hillFrontage(site, gate, active);
      if (frontage) {
        result.push({ route: frontage, points: frontage.points, bridge: false });
      }
    }
    loop = hillLoop([...active], source, site.km);
    for (const edge of loop) {
      const r = source(edge)!;
      if (!r.major) {
        ringRoutes.set(r, { ...r, major: true });
      }
    }
  }
  for (const edge of edges) {
    if (!active.has(edge)) {
      continue;
    }
    // 仅环上的实际区间提级，保留原图索引，分叉后的住宅街仍为双车道。
    let route = source(edge)!;
    if (loop.has(edge)) {
      route = ringRoutes.get(route) ?? route;
    }
    const bridge = bridges.has(edge);
    const prev = result.at(-1);
    if (
      prev &&
      prev.route === route &&
      prev.bridge === bridge &&
      distance(prev.points.at(-1)!, edge.from) < STREET.epsilon
    ) {
      prev.points.push(...edge.points.slice(1));
    } else {
      result.push({ route, points: edge.points.slice(), bridge });
    }
  }
  return result;
}

/** 在弯曲服务路与正交网格相切处退让最后一段，避免同向双路挤成针尖地块。
 * @throws 无。
 */
function nearBoundary(e: Edge, source: (e: Edge) => Candidate | undefined, site: Site): boolean {
  const a = e.from,
    b = e.to;
  for (const n of [a, b]) {
    for (const other of n.edges) {
      const role = source(other)?.role;
      if (e.index === other.index || role === 'row' || role === 'column' || !role) {
        continue;
      }
      let p = other.points[1]!;
      if (n === other.to) {
        p = other.points.at(-2)!;
      }
      // 扇形支路在岸边已转向。以最后一段切向量交角，不能用整条斜弦代替。
      let q = e.points[1]!;
      if (n === e.to) {
        q = e.points.at(-2)!;
      }
      const dot = Math.abs((n.x - q.x) * (n.x - p.x) + (n.y - q.y) * (n.y - p.y));
      let cosine: number = STREET.parallelCos;
      if (role === 'coast') {
        cosine = STREET.bridgeCos;
      }
      if (
        dot > cosine * distance(n, q) * distance(n, p) ||
        distance(a, b) * site.km < STREET.contactM
      ) {
        return true;
      }
    }
  }
  return false;
}

/** 只对直线骨架补点。曲线的控制点不能替换成派生采样点，否则会改变原始线形。
 * @throws 无。
 */
function insertHosts(plan: MapPlan, roads: RoadFeature[]): RoadFeature[] {
  const points = new SpatialIndex<Point2D>();
  for (const road of roads) {
    for (const p of road.points) {
      points.add(p, p, p);
    }
  }
  return plan.roads.map((road) => {
    if (
      road.curve === 'spline' ||
      road.scenic ||
      road.tier === 'local' ||
      road.tier === 'highway' ||
      owner(road) ||
      road.points.some(
        (p) => distance(p, projectPoint(p, road.points[0]!, road.points.at(-1)!)) > HILL.epsilon,
      )
    ) {
      return road;
    }
    const added = new Map<number, Line>();
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1]!,
        b = road.points[i]!;
      const hits = [...points.query(a, b)].filter(
        (p) =>
          distance(a, p) > STREET.epsilon &&
          distance(b, p) > STREET.epsilon &&
          distance(p, projectPoint(p, a, b)) < HILL.epsilon,
      );
      if (hits.length) {
        added.set(i - 1, hits);
      }
    }
    return splitRoad(road, added);
  });
}

/**
 * 计算点到折线所有线段的最小距离，用于精确定位冲突落在哪一条拓扑边上。
 * @throws 无。
 */
function pointToLineDistance(point: Point2D, line: Line): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const d = distance(point, projectPoint(point, a, b));
    if (d < best) {
      best = d;
    }
  }
  return best;
}

/**
 * 将一条道路上存活的拓扑边合并为若干连续折线段，避免局部冲突时整条误删或跨空洞错连。
 * @throws 无。
 */
function mergeLiveEdgeRuns(edges: Edge[]): Line[] {
  const ordered = edges.slice().sort((a, b) => a.start - b.start);
  const runs: Line[] = [];
  for (const edge of ordered) {
    const prev = runs.at(-1);
    if (prev && distance(prev.at(-1)!, edge.from) < STREET.epsilon) {
      prev.push(...edge.points.slice(1));
    } else {
      runs.push(edge.points.slice());
    }
  }
  return runs;
}

/** 在最终派生曲线上复核坡度、水体和真实接入，防止圆角绕过控制点检查。
 * 局部擦边冲突优先只剔除受影响的拓扑边并保留其余健康街段，避免整条误删掏空街坊。
 * @throws 无。
 */
function finalize(
  plan: MapPlan,
  generated: Map<RoadFeature, Site>,
  allocateId: (template: RoadFeature) => string,
): RoadFeature[] {
  let roads = [...generated.keys()];
  const base = derivePlanGeometry(plan).roads.filter(
    (r) => r.tier !== 'highway' && (!r.grade || r.grade === 'ground'),
  );
  const km = metresPerUnit(plan);
  while (roads.length) {
    const all = { ...plan, roads: plan.roads.concat(roads) };
    const derived = derivePlanGeometry(all).roads;
    const paths = derived.slice(plan.roads.length);
    const graph = streetGraph([...base, ...paths]);
    const ports = new Set<JunctionPoint>();
    const terminals = new Set<JunctionPoint>();
    const valid = new Set<Edge>();
    const rejected = new Set<RoadFeature>();
    const badEdges = new Set<Edge>();
    const edgesByRoad = new Map<RoadFeature, Edge[]>();

    for (const edge of graph.edges) {
      if (edge.index < base.length) {
        continue;
      }
      const road = roads[edge.index - base.length]!;
      const list = edgesByRoad.get(road) ?? [];
      list.push(edge);
      edgesByRoad.set(road, list);
    }

    for (const [i, path] of paths.entries()) {
      const road = roads[i]!;
      const site = generated.get(road)!;
      if (
        !validPath(path.points, false) ||
        !clearPath(site, path.points, road.grade === 'elevated')
      ) {
        rejected.add(road);
      }
    }

    for (const hit of roadConflicts(derived, km)) {
      const later = roads[hit.second - plan.roads.length];
      const earlier = roads[hit.first - plan.roads.length];
      if (!later || rejected.has(later) || (earlier && rejected.has(earlier))) {
        continue;
      }
      let victim = later;
      if (earlier?.tier === 'local' && later.tier === 'collector') {
        victim = earlier;
      }
      const victimEdges = edgesByRoad.get(victim) ?? [];
      const canTrimLocally = !victim.grade && victim.curve !== 'spline' && victimEdges.length > 1;
      if (!canTrimLocally) {
        rejected.add(victim);
        continue;
      }
      const hitRadius =
        (physicalRoadWidthM(victim) + Math.abs(hit.clearanceM) + STREET.clearanceToleranceM) / km;
      let marked = 0;
      for (const edge of victimEdges) {
        if (pointToLineDistance(hit.position, edge.points) <= hitRadius) {
          badEdges.add(edge);
          marked++;
        }
      }
      if (marked === 0 || marked >= victimEdges.length) {
        rejected.add(victim);
      }
    }

    for (const node of graph.nodes) {
      if (node.edges.some((e) => e.index < base.length)) {
        ports.add(node);
      }
      for (const e of node.edges) {
        const road = roads[e.index - base.length];
        if (!road || rejected.has(road) || badEdges.has(e)) {
          continue;
        }
        if (road.note === STREET.tailNote && distance(node, road.points.at(-1)!) < STREET.epsilon) {
          terminals.add(node);
        }
        valid.add(e);
      }
    }

    const live = connected(valid, ports, terminals);
    const liveByRoad = new Map<RoadFeature, Edge[]>();
    const partial = new Set<RoadFeature>();
    for (const edge of graph.edges) {
      if (edge.index < base.length) {
        continue;
      }
      const road = roads[edge.index - base.length]!;
      if (!live.has(edge)) {
        partial.add(road);
        continue;
      }
      const list = liveByRoad.get(road) ?? [];
      list.push(edge);
      liveByRoad.set(road, list);
    }

    // 只修剪剥离出的树枝或冲突边。删掉整条长街会连锁拆掉仍然相连的街坊。
    const next: RoadFeature[] = [];
    let changed = false;
    for (const road of roads) {
      const surviving = liveByRoad.get(road);
      if (!surviving || surviving.length === 0) {
        changed = true;
        continue;
      }
      if (!partial.has(road)) {
        next.push(road);
        continue;
      }
      changed = true;
      if (road.grade) {
        continue;
      }
      if (road.curve === 'spline') {
        const ordered = surviving.slice().sort((a, b) => a.start - b.start);
        const startPt = ordered[0]!.from;
        const endPt = ordered.at(-1)!.to;
        const first = road.points.findIndex((p) => distance(p, startPt) < STREET.epsilon);
        let last = -1;
        for (let i = road.points.length - 1; i >= 0; i--) {
          if (distance(road.points[i]!, endPt) < STREET.epsilon) {
            last = i;
            break;
          }
        }
        if (first >= 0 && last > first && last < road.points.length) {
          road.points = road.points.slice(first, last + 1);
          next.push(road);
        }
        continue;
      }
      const runs = mergeLiveEdgeRuns(surviving);
      const site = generated.get(road)!;
      for (const [idx, runPoints] of runs.entries()) {
        if (runPoints.length < 2) {
          continue;
        }
        if (idx === 0) {
          road.points = runPoints;
          next.push(road);
        } else {
          const piece: RoadFeature = {
            ...road,
            id: allocateId(road),
            points: runPoints,
          };
          generated.set(piece, site);
          next.push(piece);
        }
      }
    }
    if (!changed) {
      break;
    }
    roads = next;
  }
  return roads;
}

/** 以骨架接入能力为先，按真实分区生成可重复编辑、可分期的次干道和支路。
 * @throws 最短成街长度无效、分区退化或原始测绘数据损坏时抛出错误。
 */
export function generateLocalStreets(
  input: MapPlan | Project,
  options: StreetOptions = {},
): { roads: RoadFeature[]; updatedPlan: MapPlan; stats: StreetStats } {
  if (
    options.minimumLength !== undefined &&
    (!Number.isFinite(options.minimumLength) || options.minimumLength <= 0)
  ) {
    throw new Error('最短成街长度必须为正数');
  }
  let project: Project | undefined;
  let source: MapPlan;
  if ('plan' in input) {
    project = input;
    source = input.plan;
  } else {
    source = input;
  }
  const km = metresPerUnit(source);
  const data = terrain(project, km, options.terrainKind);
  const selected =
    options.zoneIds &&
    new Set(
      source.zones
        .filter(
          (z) =>
            options.zoneIds!.includes(z.id) ||
            (!!z.districtId && options.zoneIds!.includes(z.districtId)),
        )
        .map((z) => z.id),
    );
  const scale = GAME_STREETS[source.gameVersion];
  if (selected && options.replaceExisting !== false) {
    const barriers = streetBarriers(source, derivePlanGeometry(source), project);
    const groups = flatClusters(coastParts(source.zones, km, data), data, km, barriers, scale);
    for (const parts of groups) {
      if (parts.some((part) => selected.has(part.id))) {
        for (const part of parts) {
          selected.add(part.id);
        }
      }
    }
  }
  const plan = { ...source };
  if (options.replaceExisting !== false) {
    plan.roads = skeletonRoads(source, selected);
  }
  const existing = new Set(plan.roads.map(owner));
  const targets = coastParts(
    source.zones.filter((z) => (!selected || selected.has(z.id)) && !existing.has(z.id)),
    km,
    data,
  );
  const geometry = derivePlanGeometry(plan);
  const obstacles = streetBarriers(plan, geometry, project);
  const barriers = new SpatialIndex<Barrier>();
  for (const o of obstacles) {
    barriers.add(o.a, o.b, o, o.gap);
  }
  const tracks = railTracks(plan, project);
  const ground = geometry.roads.filter((r) => !r.grade || r.grade === 'ground');
  const ids = new Set(
    [
      ...plan.roads,
      ...plan.zones,
      ...plan.transit,
      ...plan.notes,
      ...plan.interchanges,
      ...(plan.landmarks ?? []),
    ].map((f) => f.id),
  );
  const generated = new Map<RoadFeature, Site>();
  const stats: StreetStats = {
    generated: 0,
    byStyle: { grid: 0, waterfront: 0, organic: 0, campus: 0 },
    byZone: [],
  };
  const reserved = new Map<string, Line>();
  const base = streetGraph(ground);
  for (const n of base.nodes) {
    const indices = new Set(n.edges.map((e) => e.index));
    if (indices.size < 2) {
      continue;
    }
    for (const index of indices) {
      const r = ground[index]!;
      if (r.tier === 'arterial') {
        const list = reserved.get(r.id) ?? [];
        list.push(n);
        reserved.set(r.id, list);
      }
    }
  }
  const serial = new Map<string, number>();
  for (const parts of flatClusters(targets, data, km, obstacles, scale)) {
    const zone = parts[0]!;
    const pitch = scale.pitchM[zone.category];
    if (!pitch) {
      continue;
    }
    const bounds = polygonInfo(zone.polygon);
    for (const part of parts.slice(1)) {
      const box = polygonInfo(part.polygon);
      bounds.minX = Math.min(bounds.minX, box.minX);
      bounds.maxX = Math.max(bounds.maxX, box.maxX);
      bounds.minY = Math.min(bounds.minY, box.minY);
      bounds.maxY = Math.max(bounds.maxY, box.maxY);
    }
    if (parts.length > 1) {
      bounds.center = {
        x: (bounds.minX + bounds.maxX) * LAYOUT.midpoint,
        y: (bounds.minY + bounds.maxY) * LAYOUT.midpoint,
      };
    }
    const lo = { x: bounds.minX, y: bounds.minY },
      hi = { x: bounds.maxX, y: bounds.maxY };
    const near = (points: Line): boolean =>
      points.some((p, i) => i > 0 && overlaps(lo, hi, points[i - 1]!, p, STREET.frontageM / km));
    const hosts = ground.filter((r) => r.tier !== 'highway' && near(r.points));
    const styles = parts.map((z) => styleFor(z, nearWater(z, km, data.wet), km, data));
    let style = styles[0]!;
    if (styles.includes('grid')) {
      style = 'grid';
    } else if (styles.includes('waterfront')) {
      style = 'waterfront';
    }
    const site: Site = {
      zone,
      waterfront: styles.includes('waterfront'),
      areas: project?.developmentAreas,
      style,
      parts,
      bounds,
      km,
      data,
      hosts,
      barriers,
      tracks: tracks.filter(near),
      highways: ground.filter((r) => r.tier === 'highway' && near(r.points)).map((r) => r.points),
      pitch,
      coastM: scale.coastStartM,
      minimum: options.minimumLength ?? scale.minimumM / km,
    };
    if (site.tracks.length && parts.some((z) => z.category === 'residential_high')) {
      site.pitch = scale.pitchM.residential_high!;
    }
    if (styles.every((s) => s === 'waterfront')) {
      site.pitch = [scale.gardenM + LAYOUT.localWidthM, pitch[1]];
    }
    for (const [index, part] of parts.entries()) {
      stats.byZone.push({ id: part.id, name: part.name, style: styles[index]!, generated: 0 });
    }
    if (!hosts.length) {
      continue;
    }
    for (const run of solve(site, reserved)) {
      if (
        (options.minimumLength !== undefined || (!run.route.bridge && style !== 'organic')) &&
        run.points.reduce((s, p, i) => s + (i && distance(p, run.points[i - 1]!)), 0) < site.minimum
      ) {
        continue;
      }
      let owners = parts;
      if (
        style === 'waterfront' &&
        parts.every(
          (p) =>
            p.phase === zone.phase &&
            p.districtId === zone.districtId &&
            p.category === zone.category &&
            p.style === zone.style,
        )
      ) {
        owners = [zone];
      }
      for (const piece of ownership(run.points, owners)) {
        const z = piece.zone;
        let prefix = 'local-',
          kind = '支路';
        if (run.route.major || run.bridge) {
          prefix = 'collector-auto-';
          kind = '集散路';
        }
        const stem = prefix + z.id + '-';
        let number = serial.get(stem) ?? 0;
        do {
          number++;
        } while (ids.has(stem + number));
        serial.set(stem, number);
        ids.add(stem + number);
        const road = localStreet(stem + number, z.name + kind + number, piece.points);
        road.phase = z.phase;
        road.curve = run.route.curve;
        if (run.route.major || run.bridge) {
          road.tier = 'collector';
          road.lanes = ROAD_WIDTH_M.standardLanes.collector;
          if (run.route.bridge) {
            road.lanes = STREET.corridorLanes;
          }
        }
        if (run.bridge) {
          road.grade = 'elevated';
          road.note = LAYOUT.bridgeNote;
        }
        if (run.route.role === 'tail') {
          road.note = STREET.tailNote;
        }
        generated.set(road, site);
      }
    }
  }
  const allocateId = (template: RoadFeature): string => {
    const zoneId = owner(template) ?? 'split';
    let prefix = 'local-';
    if (template.tier === 'collector') {
      prefix = 'collector-auto-';
    }
    const stem = prefix + zoneId + '-';
    let number = serial.get(stem) ?? 0;
    do {
      number++;
    } while (ids.has(stem + number));
    serial.set(stem, number);
    ids.add(stem + number);
    return stem + number;
  };
  const roads = finalize(plan, generated, allocateId);
  if (!selected && roads.length && options.replaceExisting !== false) {
    const derived = derivePlanGeometry({ ...plan, roads: plan.roads.concat(roads) }).roads;
    const elevated: RoadFeature[] = derived.filter((r) => r.grade === 'elevated');
    for (const link of highwayLinks(derived, km, data)) {
      const start = derived[link.from]!,
        end = derived[link.to]!;
      const id = owner(start)!;
      const stem = 'collector-auto-' + id + '-';
      let ordinal = serial.get(stem) ?? 0;
      do {
        ordinal++;
      } while (ids.has(stem + ordinal));
      ids.add(stem + ordinal);
      const bridge = localStreet(stem + ordinal, start.name + '跨高速联络桥', link.points);
      bridge.tier = 'collector';
      bridge.lanes = STREET.corridorLanes;
      bridge.grade = 'elevated';
      bridge.phase = start.phase;
      if (end.phase && (!bridge.phase || end.phase > bridge.phase)) {
        bridge.phase = end.phase;
      }
      if (roadConflicts([...elevated, bridge], km).some((hit) => hit.second === elevated.length)) {
        continue;
      }
      elevated.push(bridge);
      roads.push(bridge);
    }
  }
  const counts = new Map(stats.byZone.map((row) => [row.id, row]));
  for (const road of roads) {
    const row = counts.get(owner(road)!)!;
    row.generated++;
    stats.byStyle[row.style]++;
  }
  stats.generated = roads.length;
  stats.accessCollectors = roads.filter((r) => r.tier === 'collector').map((r) => r.id);
  const updatedPlan = { ...plan, roads: insertHosts(plan, roads).concat(roads) };
  return { roads, updatedPlan, stats };
}
