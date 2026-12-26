import type { MapPlan, Point2D, RoadFeature, ZoneFeature } from '../../types/planner';
import type { Project } from '../schema';
import { derivePlanGeometry, deriveTransitPath } from '../plan-geometry';
import { metresPerUnit, physicalRoadWidthM } from '../scale';
import { projectPoint, pointInPolygon } from '../geometry-edit';
import { simplifyRoad } from '../carto/vectors';
import { intersection, polygonInfo } from './probe';
import {
  distance,
  mix,
  pointKey,
  xy,
  SpatialIndex,
  streetFaces,
  streetGraph,
  type Line,
  type Edge,
  type JunctionPoint,
} from './street-graph';
import { streetGrade, type Height } from './terrain-streets';
import { units } from './analyze';

export const STREET = Object.freeze({
  highwayGapM: 32,
  rampGapM: 18,
  nodeGapM: 22,
  emptyNodeM: 28,
  railGapM: 18,
  frontageM: 72,
  railOffsetM: 44,
  highwayOffsetM: 66,
  accessM: 320,
  hillEntries: 2,
  gateHandle: 0.4,
  gateStepM: 16,
  gateMaxM: 420,
  frontageReachM: 168,
  frontageHandles: [0, 0.15, 0.3, 0.45],
  collectorM: 464,
  bridgeM: 580,
  approachM: 174,
  bridgeCos: Math.cos(Math.PI / 3),
  bridgeAllowance: Math.PI / 45,
  transitionSteps: 10,
  bridgeSine: Math.sin(Math.PI / 3),
  crossSlope: Math.PI / 5,
  angleTolerance: Math.PI / 36,
  serviceStepM: 30,
  serviceOffsetM: 56,
  bendThresholdM: 8,
  smoothM: 4,
  sampleM: 8,
  slopeLimit: 0.079,
  hillLimit: 0.075,
  spanLimitM: 680,
  spanRamp: 0.04,
  spanMinM: 130,
  spanMinAngle: Math.PI / 4,
  minLoopAreaM2: 8500,
  maxLoopAreaM2: 65000,
  contactM: 35,
  parallelCos: 0.93,
  parallelM: 48,
  corridorLanes: 4,
  clearanceToleranceM: 1e-7,
  tailNote: '林缘尽端回转场',
  quarter: Math.PI / 2,
  half: 0.5,
  epsilon: 0.001,
});
export type Style = NonNullable<ZoneFeature['style']>;
export interface Terrain {
  height?: Height;
  wet: (p: Point2D) => boolean;
  step: number;
  maskSide?: number;
}
export interface Candidate {
  points: Line;
  role:
    | 'row'
    | 'column'
    | 'rim'
    | 'rail'
    | 'highway'
    | 'coast'
    | 'hill'
    | 'tail'
    | 'campus'
    | 'service';
  inward?: number;
  major: boolean;
  curve: NonNullable<RoadFeature['curve']>;
  bridge?: boolean;
}
export interface Site {
  km: number;
  zone: ZoneFeature;
  waterfront: boolean;
  areas?: Project['developmentAreas'];
  parts: ZoneFeature[];
  style: Style;
  data: Terrain;
  bounds: ReturnType<typeof polygonInfo>;
  hosts: RoadFeature[];
  barriers: SpatialIndex<Barrier>;
  tracks: Line[];
  highways: Line[];
  pitch: readonly [number, number];
  coastM: number;
  minimum: number;
}
interface Segment {
  a: Point2D;
  b: Point2D;
}
export interface Barrier extends Segment {
  rail?: boolean;
  gap: number;
}

/**
 * 高速、匝道、环岛及立交中心均按实际派生路径留出净空。
 * @throws 无。
 */
export function streetBarriers(
  plan: MapPlan,
  geometry: ReturnType<typeof derivePlanGeometry>,
  project?: Project,
): Barrier[] {
  const km = metresPerUnit(plan);
  const result: Barrier[] = [];
  const add = (points: Point2D[], gap: number, rail = false): void => {
    for (let i = 1; i < points.length; i++) {
      result.push({ a: points[i - 1]!, b: points[i]!, gap, rail });
    }
  };
  for (const road of geometry.roads) {
    if (road.tier === 'highway' && (!road.grade || road.grade === 'ground')) {
      add(road.points, STREET.highwayGapM / km);
    }
  }
  for (const line of railTracks(plan, project)) {
    add(line, STREET.railGapM / km, true);
  }
  for (const { node, ramps, ring } of geometry.junctions) {
    let gap = STREET.nodeGapM / km;
    if (!ring && !ramps.length) {
      gap = STREET.emptyNodeM / km;
    }
    result.push({ a: node.position, b: node.position, gap });
    for (const ramp of ramps) {
      add(ramp.points, STREET.rampGapM / km);
    }
    if (ring) {
      add(ring.points, STREET.rampGapM / km);
    }
  }
  return result;
}

/**
 * 按片区包围盒排除无关道路，保留从区外穿行的长路段。
 * @throws 无。
 */
export function overlaps(a: Point2D, b: Point2D, c: Point2D, d: Point2D, gap = 0): boolean {
  return (
    Math.max(a.x, b.x) + gap >= Math.min(c.x, d.x) &&
    Math.min(a.x, b.x) - gap <= Math.max(c.x, d.x) &&
    Math.max(a.y, b.y) + gap >= Math.min(c.y, d.y) &&
    Math.min(a.y, b.y) - gap <= Math.max(c.y, d.y)
  );
}
/**
 * 对线段和净空带求精确最短距离，包含短臂端点和相切情形。
 * @throws 无。
 */
export function intrudes(a: Point2D, b: Point2D, { a: c, b: d, gap }: Barrier): boolean {
  return (
    overlaps(a, b, c, d, gap) &&
    (intersection(a, b, c, d) !== null ||
      distance(a, projectPoint(a, c, d)) < gap ||
      distance(b, projectPoint(b, c, d)) < gap ||
      distance(c, projectPoint(c, a, b)) < gap ||
      distance(d, projectPoint(d, a, b)) < gap)
  );
}
interface RoadSegment extends Segment {
  index: number;
  radius: number;
}
interface Clearance {
  first: number;
  second: number;
  position: Point2D;
  clearanceM: number;
  centerM: number;
}

/**
 * 量取同层派生线段最小净距。路口附近的曲线采样弦共用同一交点范围，
 * 仅豁免实际交叉或首尾相接处，不豁免同一对道路在其他位置的贴靠。
 * @throws 无，结果按道路对保留最小净距。
 */
export function roadConflicts(roads: RoadFeature[], km: number): Clearance[] {
  const bins = new SpatialIndex<RoadSegment>();
  const conflicts: Clearance[] = [];
  for (const [second, road] of roads.entries()) {
    const radius = (physicalRoadWidthM(road) * STREET.half) / km;
    const contacts = new Map<number, Line>();
    const close = new Map<number, Clearance[]>();
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1]!;
      const b = road.points[i]!;
      for (const other of bins.query(a, b, radius)) {
        const { a: c, b: d, index: first } = other;
        const gap = radius + other.radius;
        if (
          first === second ||
          (road.grade ?? 'ground') !== (roads[first]!.grade ?? 'ground') ||
          !overlaps(a, b, c, d, gap)
        ) {
          continue;
        }
        const t = intersection(a, b, c, d);
        const joints = contacts.get(first) ?? [];
        if (t !== null) {
          joints.push(mix(a, b, t));
          contacts.set(first, joints);
          continue;
        }
        const pairs = [
          [a, projectPoint(a, c, d)],
          [b, projectPoint(b, c, d)],
          [c, projectPoint(c, a, b)],
          [d, projectPoint(d, a, b)],
        ] as const;
        let centerM = Infinity;
        let position = a;
        for (const [p, q] of pairs) {
          const span = distance(p, q) * km;
          if (span < centerM) {
            centerM = span;
            position = mix(p, q, STREET.half);
          }
        }
        const clearanceM = centerM - gap * km;
        if (clearanceM >= -STREET.clearanceToleranceM) {
          continue;
        }
        // 共线的相邻段只允许共用端点，有正长度的重叠仍属于冲突。
        if (centerM <= STREET.clearanceToleranceM) {
          const shared = pairs.filter(
            ([p, q]) => distance(p, q) * km <= STREET.clearanceToleranceM,
          );
          if (shared.every(([p]) => distance(p, position) * km <= STREET.clearanceToleranceM)) {
            joints.push(position);
            contacts.set(first, joints);
            continue;
          }
        }
        const list = close.get(first) ?? [];
        list.push({ first, second, position, centerM, clearanceM });
        close.set(first, list);
      }
      bins.add(a, b, { a, b, index: second, radius }, radius);
    }
    for (const [first, candidates] of close) {
      const joints = contacts.get(first);
      let worst: Clearance | undefined;
      for (const hit of candidates) {
        if (
          hit.centerM > STREET.clearanceToleranceM &&
          joints?.some((p) => distance(p, hit.position) * km <= hit.centerM - hit.clearanceM)
        ) {
          continue;
        }
        if (!worst || hit.clearanceM < worst.clearanceM) {
          worst = hit;
        }
      }
      if (worst) {
        conflicts.push(worst);
      }
    }
  }
  return conflicts;
}

/**
 * 沿主街按累计里程插值，开放路径不能从末端回绕到起点。
 * @throws 无。
 */
export function stationing(points: Point2D[]): { length: number; at: (t: number) => Point2D } {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1]! + distance(points[i - 1]!, points[i]!));
  }
  const length = lengths[lengths.length - 1]!;
  const at = (t: number): Point2D => {
    if (!length) {
      return xy(points[0]!);
    }
    const s = Math.min(length, Math.max(0, t));
    let lo = 0;
    let hi = lengths.length - 1;
    while (hi - lo > 1) {
      const i = Math.floor((lo + hi) / 2);
      if (lengths[i]! > s) {
        hi = i;
      } else {
        lo = i;
      }
    }
    return mix(points[lo]!, points[hi]!, (s - lengths[lo]!) / (lengths[hi]! - lengths[lo]!));
  };
  return { length, at };
}

/** 拼接测绘中首尾共点的铁路碎片。到岔口停止，不能任意跨越支线。
 * @throws 无。
 */
export function railTracks(plan: MapPlan, project?: Pick<Project, 'geojson'>): Line[] {
  const segments = (project?.geojson?.lines ?? [])
    .filter((l) => l.transport === 'rail' && !l.structure)
    .map((l) => l.points.map(xy));
  const ends = new Map<string, Line[]>();
  for (const line of segments) {
    for (const p of [line[0]!, line.at(-1)!]) {
      const key = pointKey(p);
      const list = ends.get(key) ?? [];
      list.push(line);
      ends.set(key, list);
    }
  }
  const groups: Line[] = [],
    remaining = new Set(segments);
  for (const seed of remaining) {
    remaining.delete(seed);
    const track = seed.slice();
    for (let pass = 0; pass < 2; pass++) {
      track.reverse();
      while (true) {
        const key = pointKey(track.at(-1)!);
        const incident = ends.get(key)!;
        const next = incident.find((l) => remaining.has(l));
        if (incident.length !== 2 || !next) {
          break;
        }
        remaining.delete(next);
        let extension = next;
        if (pointKey(next[0]!) !== key) {
          extension = next.slice().reverse();
        }
        track.push(...extension.slice(1));
      }
    }
    groups.push(track);
  }
  const measured = groups.slice();
  for (const line of plan.transit) {
    if (
      (line.mode === 'train' || line.mode === 'freight_rail') &&
      (!line.grade || line.grade === 'ground')
    ) {
      const path = deriveTransitPath(line.stops).map(xy);
      // 运营线路的稀疏站点不是第二条实体铁轨。已有测绘线时只补入独立走廊。
      if (
        !measured.some((track) =>
          line.stops.some((p) =>
            track.some(
              (q, i) =>
                i > 0 &&
                distance(p, projectPoint(p, track[i - 1]!, q)) * plan.mapSizeKm < STREET.approachM,
            ),
          ),
        )
      ) {
        groups.push(path);
      }
    }
  }
  return groups;
}

/** 在局部方向上平移，正距离指向屏幕坐标下的右手侧。
 * @throws 无。
 */
export function move(p: Point2D, angle: number, d: number): Point2D {
  let x = Math.cos(angle);
  let y = Math.sin(angle);
  if (Math.abs(x) < Number.EPSILON) {
    x = 0;
  }
  if (Math.abs(y) < Number.EPSILON) {
    y = 0;
  }
  return { x: p.x + x * d, y: p.y + y * d };
}

/** 用较长弦估计切线，避免把测绘像元的台阶传到服务路。
 * @throws 无。
 */
export function offset(points: Line, gap: number, km: number): Line {
  const path = stationing(points);
  const n = Math.max(1, Math.ceil((path.length * km) / STREET.serviceStepM));
  return simplifyRoad(
    Array.from({ length: n + 1 }, (_, i) => {
      const s = (i * path.length) / n;
      const a = path.at(s - STREET.serviceStepM / km),
        b = path.at(s + STREET.serviceStepM / km);
      return move(path.at(s), Math.atan2(b.y - a.y, b.x - a.x) + STREET.quarter, gap / km);
    }),
    STREET.smoothM / km,
  );
}

/** 仅允许开发面内的无水点，分片接缝不会产生窄空隙。
 * @throws 解码后的地形采样失败时透传错误。
 */
export function inside(site: Site, p: Point2D): boolean {
  return (
    p.x >= 0 &&
    p.y >= 0 &&
    p.x <= units.side &&
    p.y <= units.side &&
    (!site.areas || site.areas.some((area) => pointInPolygon(p, area.polygon))) &&
    site.parts.some((z) => pointInPolygon(p, z.polygon)) &&
    !site.data.wet(p)
  );
}

/** 生成按真实弯道偏移的封边骨架。平直主路由相邻第一条网格街兼作辅路。
 * @throws 无。
 */
export function services(site: Site): Candidate[] {
  const roads: Candidate[] = [];
  for (const [lines, role, gap] of [
    [site.tracks, 'rail', STREET.railOffsetM],
    [site.highways, 'highway', STREET.highwayOffsetM],
  ] as const) {
    for (const line of lines) {
      for (const sign of [-1, 1]) {
        roads.push({
          points: offset(line, sign * gap, site.km),
          major: true,
          curve: 'fillet',
          role,
        });
      }
    }
  }
  for (const host of site.hosts) {
    if (host.tier !== 'arterial' || host.points.length < 3) {
      continue;
    }
    const first = host.points[0]!;
    const last = host.points.at(-1)!;
    if (
      !host.points.some(
        (p) => distance(p, projectPoint(p, first, last)) * site.km > STREET.bendThresholdM,
      )
    ) {
      continue;
    }
    for (const sign of [-1, 1]) {
      const edge = offset(host.points, sign * STREET.serviceOffsetM, site.km);
      const path = stationing(edge);
      const step = STREET.serviceStepM / site.km;
      let run: Line = [];
      const finish = (): void => {
        if (run.length > 1 && stationing(run).length * site.km >= STREET.accessM) {
          roads.push({
            points: simplifyRoad(run, STREET.smoothM / site.km),
            major: true,
            curve: 'spline',
            role: 'service',
            inward: sign,
          });
        }
        run = [];
      };
      for (let s = 0; s < path.length + step; s += step) {
        const p = path.at(s);
        const a = path.at(s - step);
        const b = path.at(s + step);
        const heading = Math.atan2(b.y - a.y, b.x - a.x);
        const back = move(p, heading + STREET.quarter, (sign * site.pitch[0]) / site.km);
        if (!inside(site, p) || !inside(site, back) || !clearPath(site, [p, back])) {
          finish();
          continue;
        }
        const served = site.hosts.some(
          (other) =>
            other !== host &&
            other.points.some((q, i) => {
              if (!i) {
                return false;
              }
              const prev = other.points[i - 1]!;
              const angle = Math.atan2(q.y - prev.y, q.x - prev.x);
              return (
                Math.abs(Math.cos(angle - heading)) >= STREET.parallelCos &&
                distance(p, projectPoint(p, prev, q)) * site.km < STREET.parallelM
              );
            }),
        );
        if (served) {
          finish();
        } else {
          run.push(p);
        }
      }
      finish();
    }
  }
  return roads;
}

/** 在最长连续可用走廊内按里程选桥。只在桥头附近修正切向，腹地保留统一街轴。
 * @throws 无。
 */
export function bridgeRows(site: Site, rows: Candidate[]): void {
  const { km } = site;
  for (const track of site.tracks) {
    const hits: { row: Candidate; s: number; angle: number; p: Point2D }[] = [];
    let station = 0;
    for (let i = 1; i < track.length; i++) {
      const c = track[i - 1]!,
        d = track[i]!;
      for (const row of rows) {
        if (row.points.length !== 2 || row.role !== 'row') {
          continue;
        }
        const [a, b] = row.points;
        const t = intersection(c, d, a!, b!);
        if (t === null) {
          continue;
        }
        const p = mix(c, d, t);
        const dir = Math.atan2(b!.y - a!.y, b!.x - a!.x);
        const skew = Math.atan2(d.y - c.y, d.x - c.x) - dir;
        const delta = Math.atan2(Math.sin(2 * skew), Math.cos(2 * skew)) / 2;
        const turn =
          -Math.sign(delta) *
          Math.max(0, Math.asin(STREET.bridgeSine) + STREET.bridgeAllowance - Math.abs(delta));
        if (
          Math.abs(turn) > STREET.crossSlope ||
          ![-1, 1].every((sign) =>
            inside(site, move(p, dir + turn, (sign * STREET.frontageM) / km)),
          )
        ) {
          continue;
        }
        hits.push({ row, s: station + t * distance(c, d), angle: dir + turn, p });
      }
      station += distance(c, d);
    }
    hits.sort((a, b) => a.s - b.s);
    let last = -Infinity;
    let previous: Point2D | undefined;
    for (const [i, hit] of hits.entries()) {
      const { s, row, p, angle } = hit;
      const next = hits[i + 1];
      // 铁路斜穿城市时，仅控制铁路里程会让桥头投影到同一主线上挤成两个近距口。
      if (previous && distance(previous, row.points[0]!) * km < STREET.accessM) {
        continue;
      }
      if (!row.major && i === 0 && hits.length > 1) {
        continue;
      }
      if ((s - last) * km < STREET.collectorM || row.bridge) {
        continue;
      }
      if (
        next &&
        Number.isFinite(last) &&
        Math.abs((next.s - last) * km - STREET.bridgeM) < Math.abs((s - last) * km - STREET.bridgeM)
      ) {
        continue;
      }
      const [a, b] = row.points;
      const dir = Math.atan2(b!.y - a!.y, b!.x - a!.x);
      const arm = (sign: number): Line => {
        const start = move(p, angle, (sign * STREET.frontageM) / km);
        const end = move(p, dir, (sign * STREET.approachM) / km);
        const span = distance(start, end) / 3;
        return cubic(start, move(start, angle, span * sign), move(end, dir, -span * sign), end);
      };
      if (distance(a!, p) * km < STREET.approachM || distance(b!, p) * km < STREET.approachM) {
        continue;
      }
      // 满足净空交角时不增加控制点，避免直线在多次插值中发生亚像素漂移。
      if (Math.abs(angle - dir) > STREET.epsilon) {
        row.points = [a!, ...arm(-1).reverse(), ...arm(1), b!];
      }
      row.bridge = true;
      row.major = true;
      last = s;
      previous = a!;
    }
  }
  // 通勤主街替代临近的同向集散街，不叠加一排并行四车道。
  const crossings = rows.filter((r) => r.bridge);
  for (const row of rows) {
    if (
      row.role === 'row' &&
      !row.bridge &&
      crossings.some((r) => distance(r.points[0]!, row.points[0]!) * km < STREET.accessM)
    ) {
      row.major = false;
    }
  }
}

/** 按统一步数采样三次曲线，两端控制柄沿宿主道路切向。
 * @throws 无。
 */
export function cubic(a: Point2D, b: Point2D, c: Point2D, d: Point2D): Line {
  return Array.from({ length: STREET.transitionSteps + 1 }, (_, i) => {
    const t = i / STREET.transitionSteps;
    return mix(mix(mix(a, b, t), mix(b, c, t), t), mix(mix(b, c, t), mix(c, d, t), t), t);
  });
}

/** 原始掩膜和高程是硬约束。不能靠抹平高程或截掉采样尾端通过纵坡检查。
 * @throws 无。
 */
export function clearPath(site: Site, path: Line, bridge = false): boolean {
  const step = Math.min(site.data.step / 2, STREET.sampleM / site.km);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!,
      b = path[i]!;
    for (const barrier of site.barriers.query(a, b)) {
      if ((!bridge || !barrier.rail) && intrudes(a, b, barrier)) {
        return false;
      }
    }
    const n = Math.max(1, Math.ceil(distance(a, b) / step));
    for (let j = 0; j <= n; j++) {
      if (!inside(site, mix(a, b, j / n))) {
        return false;
      }
    }
  }
  let limit: number = STREET.slopeLimit;
  if (site.style === 'organic') {
    limit = STREET.hillLimit;
  }
  return bridge || !site.data.height || streetGrade(path, site.km, site.data.height).max <= limit;
}

/** 预留既有路口。优先接通跨线主街，再按沿线距离筛选集散口。
 * @throws 无。
 */
export function accessNodes(
  site: Site,
  nodes: JunctionPoint[],
  routes: Candidate[],
  eligible: Set<Edge>,
  reserved: Map<string, Line>,
): Set<JunctionPoint> {
  const allowed = new Set<JunctionPoint>();
  for (const [index, host] of site.hosts.entries()) {
    const contacts = nodes.filter((n) => n.edges.some((e) => e.index === index));
    if (host.tier !== 'arterial') {
      for (const n of contacts) {
        if (!n.edges.some((e) => site.hosts[e.index]?.tier === 'arterial')) {
          allowed.add(n);
        }
      }
      continue;
    }
    const positions = reserved.get(host.id) ?? [];
    reserved.set(host.id, positions);
    const candidates = contacts.filter((n) => n.edges.some((e) => eligible.has(e)));
    const rank = (n: JunctionPoint): number => {
      const streets = n.edges.map((e) => routes[e.index - site.hosts.length]).filter(Boolean);
      if (streets.some((r) => r!.bridge || r!.role === 'coast')) {
        return 0;
      }
      if (site.style === 'organic') {
        const tangent = n.edges.find((e) => e.index === index)!;
        const arm = n.edges.find((e) => eligible.has(e))!;
        const a = tangent.from,
          b = tangent.to,
          c = arm.from,
          d = arm.to;
        const dot = Math.abs((a.x - b.x) * (c.x - d.x) + (a.y - b.y) * (c.y - d.y));
        return dot / (distance(a, b) * distance(c, d));
      }
      if (streets.some((r) => r!.major)) {
        return 1;
      }
      return 2;
    };
    candidates.sort((a, b) => rank(a) - rank(b) || b.edges.length - a.edges.length);
    for (const n of candidates) {
      if (
        positions.some(
          (p) => distance(p, n) * site.km < STREET.accessM && distance(p, n) > STREET.epsilon,
        )
      ) {
        continue;
      }
      const arms = n.edges.filter((e) => eligible.has(e));
      if (!arms.length) {
        continue;
      }
      allowed.add(n);
      positions.push(n);
      for (const arm of arms) {
        routes[arm.index - site.hosts.length]!.major = true;
      }
    }
  }
  return allowed;
}

/** 在筛选后的可建设街坊中找出围绕主轴的连片带，抵消相邻街坊共享的内边。
 * 外围闭合线承担集散交通，避免把全部等高线都升级成四车道。
 * @throws 无。
 */
export function hillLoop(
  edges: Edge[],
  source: (e: Edge) => Candidate | undefined,
  km: number,
): Set<Edge> {
  const rim = new Set<Edge>();
  const spine = edges
    .map(source)
    .filter((r): r is Candidate => !!r?.major)
    .sort((a, b) => b.points.length - a.points.length)[0];
  if (!spine) {
    return rim;
  }
  for (const face of streetFaces(edges)) {
    const m2 = face.area * km * km;
    if (
      m2 < STREET.minLoopAreaM2 ||
      m2 > STREET.maxLoopAreaM2 ||
      !face.indices.some((i) => source(edges[i]!) === spine)
    ) {
      continue;
    }
    for (const i of face.indices) {
      const edge = edges[i]!;
      if (!rim.delete(edge)) {
        rim.add(edge);
      }
    }
  }
  return rim;
}

/** 隔着高速的独立社区只在两端已有集散路口、能满足桥头高差且交角足够时跨越。
 * 只连接不同连通分量，不在已有互通旁添加额外平交。
 * @throws 高程采样失败时透传错误。
 */
export function highwayLinks(
  roads: RoadFeature[],
  km: number,
  data: Terrain,
): { from: number; to: number; points: Line }[] {
  const highways = roads.filter((r) => r.tier === 'highway' && (r.grade ?? 'ground') === 'ground');
  if (!highways.length || !data.height) {
    return [];
  }
  const { nodes } = streetGraph(roads);
  const component = new Map<JunctionPoint, number>();
  let group = 0;
  for (const n of nodes) {
    if (component.has(n)) {
      continue;
    }
    const queue = new Set([n]);
    for (const node of queue) {
      component.set(node, group);
      for (const edge of node.edges) {
        queue.add(edge.from).add(edge.to);
      }
    }
    group++;
  }
  if (group < 2) {
    return [];
  }
  const candidates: { node: JunctionPoint; index: number }[] = [];
  for (const node of nodes) {
    if (node.edges.length < 2 || node.edges.some((e) => roads[e.index]!.tier === 'arterial')) {
      continue;
    }
    const link = node.edges.find((e) => {
      const r = roads[e.index]!;
      return (
        r.id.startsWith('collector-auto-') &&
        !r.grade &&
        (distance(r.points[0]!, node) < STREET.epsilon ||
          distance(r.points.at(-1)!, node) < STREET.epsilon)
      );
    });
    if (link) {
      candidates.push({ node, index: link.index });
    }
  }
  const options = [];
  const bins = new SpatialIndex<(typeof candidates)[number]>();
  for (const a of candidates) {
    for (const b of bins.query(a.node, a.node, STREET.spanLimitM / km)) {
      const p = a.node,
        q = b.node;
      const length = distance(p, q) * km;
      if (
        component.get(p) === component.get(q) ||
        length > STREET.spanLimitM ||
        length < STREET.spanMinM ||
        Math.abs(data.height(p) - data.height(q)) > length * STREET.spanRamp
      ) {
        continue;
      }
      const crosses = highways.some((r) =>
        r.points.some((d, i) => {
          if (!i) {
            return false;
          }
          const c = r.points[i - 1]!;
          const t = intersection(p, q, c, d);
          return (
            t !== null &&
            Math.min(t, 1 - t) * length > STREET.highwayGapM &&
            Math.abs((p.x - q.x) * (c.x - d.x) + (p.y - q.y) * (c.y - d.y)) <=
              distance(p, q) * distance(c, d) * Math.cos(STREET.spanMinAngle)
          );
        }),
      );
      if (!crosses || streetGrade([p, q], km, data.height).max > STREET.slopeLimit) {
        continue;
      }
      options.push({ a, b, length });
    }
    bins.add(a.node, a.node, a);
  }
  const links = [];
  for (const { a, b } of options.sort((l, r) => l.length - r.length)) {
    const left = component.get(a.node)!,
      right = component.get(b.node)!;
    if (left === right) {
      continue;
    }
    for (const [node, id] of component) {
      if (id === right) {
        component.set(node, left);
      }
    }
    links.push({ from: a.index, to: b.index, points: [xy(a.node), xy(b.node)] });
  }
  return links;
}

/**
 * 仅剩单一主线出口时，沿同一山脚主干道搜索第二个缓坡接点。接到已连通的二度弯头，
 * 避免为接入口额外制造十字路口，也不向陡坡强行拉直。
 * @throws 高程或测绘采样失败时透传错误。
 */
export function hillAccess(
  site: Site,
  active: Set<Edge>,
  reserved: Map<string, Line>,
): Candidate | undefined {
  const { km } = site;
  const nodes = new Set([...active].flatMap((e) => [e.from, e.to]));
  const shoulders = [...nodes].filter((n) => n.edges.filter((e) => active.has(e)).length === 2);
  for (const [i, host] of site.hosts.entries()) {
    if (host.tier !== 'arterial') {
      continue;
    }
    const access = [...nodes].filter((n) => n.edges.some((e) => e.index === i));
    if (!access.length || access.length >= STREET.hillEntries) {
      continue;
    }
    const taken = reserved.get(host.id)!;
    const line = stationing(host.points);
    const options: { points: Line; length: number }[] = [];
    for (let s = STREET.gateStepM / km; s < line.length; s += STREET.gateStepM / km) {
      const start = line.at(s);
      if (!inside(site, start) || taken.some((n) => distance(n, start) * km < STREET.accessM)) {
        continue;
      }
      const a = line.at(s - STREET.gateStepM / km),
        b = line.at(s + STREET.gateStepM / km);
      const angle = Math.atan2(b.y - a.y, b.x - a.x) + STREET.quarter;
      for (const n of shoulders) {
        const end = xy(n);
        const length = distance(start, end);
        if (length * km > STREET.gateMaxM || length * km < STREET.frontageM) {
          continue;
        }
        const component = (end.x - start.x) * Math.cos(angle) + (end.y - start.y) * Math.sin(angle);
        if (Math.abs(component) < length * STREET.bridgeSine) {
          continue;
        }
        const reach = component * STREET.gateHandle;
        const points = cubic(start, move(start, angle, reach), move(end, angle, -reach), end);
        if (clearPath(site, points)) {
          options.push({ points, length });
        }
      }
    }
    for (const { points } of options.sort((a, b) => a.length - b.length)) {
      const graph = streetGraph([{ points }, ...active, ...site.hosts]);
      if (graph.edges.filter((e) => !e.index).length !== 1) {
        continue;
      }
      taken.push(points[0]!);
      return { points, major: true, role: 'hill', curve: 'spline' };
    }
  }
}

/**
 * 在新山脚入口内侧补齐平行内街。沿坡向改变曲柄长度，尽量在原路转弯处回接；
 * 必须与既有路只在两端相接，并且所有采样点都在可开发面内。
 * @throws 原始地形采样失败时透传错误。
 */
export function hillFrontage(
  site: Site,
  gate: Candidate,
  active: Set<Edge>,
): Candidate | undefined {
  const { km } = site;
  const [start] = gate.points;
  const finish = gate.points.at(-1)!;
  if (distance(start!, finish) * km < 2 * STREET.frontageM) {
    return;
  }
  const angle = Math.atan2(finish.y - start!.y, finish.x - start!.x);
  const root = gate.points.find((p) => distance(start!, p) * km >= STREET.frontageM)!;
  const bends = [...new Set([...active].flatMap((e) => [e.from, e.to]))].filter((n) => {
    const depth = ((n.x - start!.x) * Math.cos(angle) + (n.y - start!.y) * Math.sin(angle)) * km;
    return (
      depth >= STREET.frontageM &&
      depth <= STREET.frontageReachM &&
      distance(n, root) * km < STREET.accessM &&
      n.edges.filter((e) => active.has(e)).length === 2
    );
  });
  for (const n of bends.sort((a, b) => distance(a, root) - distance(b, root))) {
    const end = xy(n);
    const d = distance(root, end);
    if (d * km < STREET.frontageM) {
      continue;
    }
    const tangent =
      angle +
      Math.sign((end.y - root.y) * Math.cos(angle) - (end.x - root.x) * Math.sin(angle)) *
        STREET.quarter;
    const reach = d * STREET.gateHandle;
    for (const bend of STREET.frontageHandles) {
      const a = move(move(root, tangent, reach), angle, bend * d);
      const b = move(end, tangent, -reach);
      const points = cubic(root, a, b, end);
      if (!clearPath(site, points)) {
        continue;
      }
      const graph = streetGraph([{ points }, gate, ...active, ...site.hosts]);
      if (graph.edges.filter((e) => e.index === 0).length === 1) {
        return { points, role: 'hill', major: false, curve: 'spline' };
      }
    }
  }
}
