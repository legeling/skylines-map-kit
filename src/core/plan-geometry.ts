import type {
  LandmarkFeature,
  LandmarkKind,
  MapPlan,
  Point2D,
  RoadFeature,
  TransitFeature,
  TransitMode,
  ZoneFeature,
} from '../types/planner';
import { resolveJunction, type Junction } from './interchanges';
import { metresPerUnit, physicalRoadWidth } from './scale';

const GEOMETRY = Object.freeze({
  duplicate: 1e-8,
  minEdge: 0.001,
  minAreaTwice: 1e-7,
  minTurn: 0.001,
  maxTurn: (Math.PI * 5) / 6,
  maxTrim: 0.45,
  chordError: 0.06,
  frame: 1000,
  cubicDegree: 3,
  tangentError: 0.001,
  maxSubdivision: 20,
  anchorTolerance: 0.5,
  shortBlock: 36,
  orthogonalTolerance: Math.PI / 18,
  minLaneScale: 0.72,
  maxLaneScale: 1.55,
  deckScale: 0.96,
  minZoneRadius: 1,
  zoneBand: 32,
  zoneShrink: 0.5,
});
const GEOMETRY_CACHE = Object.freeze({
  slots: 2,
});

/**
 * 蓝图与白模的展示路宽（规划单位）。为保证全图可读，在真实路幅基础上适度放大：
 * 二代高速约 66 m、主干道约 43 m、次干道约 32 m、支路约 22 m。
 * 真实施工尺寸以 `scale.ts` 的 `physicalRoadWidthM` 为准。
 */
const ROAD_WIDTH = Object.freeze({
  highway: 4.6,
  arterial: 3,
  collector: 2.2,
  local: 1.5,
});
export const STANDARD_LANES = Object.freeze({
  highway: 6,
  arterial: 4,
  collector: 2,
  local: 2,
});
const ROAD_RADIUS = Object.freeze({
  highway: 72,
  arterial: 34,
  collector: 15,
  local: 6,
});
const ZONE_RADIUS = Object.freeze({
  residential_low: 8,
  residential_medium: 9,
  residential_high: 10,
  mixed_use: 9,
  commercial: 10,
  office: 9,
  industrial: 7,
  agriculture: 5,
  forestry: 11,
  ore: 6,
  oil: 6,
  airport: 5,
  port: 5,
  rail_hub: 6,
  university: 11,
  power: 6,
  water_supply: 8,
  sewage: 8,
  park: 15,
});

export interface PathPoint extends Point2D {
  /** 从本条路径起点沿采样折线累计的图幅距离。 */
  distance: number;
  /** 从该点出发的弦段所属的原始控制段，末点沿用最后一段。 */
  segmentIndex: number;
}

export type DerivedRoad = Omit<RoadFeature, 'points'> & {
  points: PathPoint[];
  /** 白模与蓝图共用的展示路宽（规划单位）。 */
  width: number;
  /** 游戏里的真实路幅（规划单位），立交接口与施工描红以此为准。 */
  physicalWidth: number;
};

export type PlanGeometry = Omit<MapPlan, 'roads' | 'zones'> & {
  roads: DerivedRoad[];
  junctions: Junction[];
  zones: (Omit<ZoneFeature, 'polygon'> & { polygon: PathPoint[] })[];
};

interface GeometryCacheEntry {
  plan: MapPlan;
  signature: string;
  geometry: PlanGeometry;
}

const geometryCache: GeometryCacheEntry[] = [];

/**
 * 生成派生几何所依赖的轻量输入指纹，覆盖道路、立交和分区的原始控制数据。
 * @throws 无。输入由工程模型约束为可序列化的规划数据。
 */
function geometrySignature(plan: MapPlan): string {
  return JSON.stringify({
    gameVersion: plan.gameVersion,
    mapSizeKm: plan.mapSizeKm,
    roads: plan.roads,
    interchanges: plan.interchanges,
    zones: plan.zones,
    transit: plan.transit,
    landmarks: plan.landmarks,
    notes: plan.notes,
  });
}

interface Vertex extends Point2D {
  index: number;
}

/**
 * 在统一图幅单位下按道路等级和车道数计算蓝图基础路宽。
 * @throws 无。
 */
export function baseRoadWidth(road: RoadFeature): number {
  const standard = STANDARD_LANES[road.tier];
  const scale = Math.sqrt((road.lanes ?? standard) / standard);
  return (
    ROAD_WIDTH[road.tier] * Math.min(GEOMETRY.maxLaneScale, Math.max(GEOMETRY.minLaneScale, scale))
  );
}

/**
 * 白模按统一比例收窄路幅，圆弧内缘及地块净距必须使用同一实体宽度。
 * @throws 无。
 */
export function deckWidth(road: RoadFeature): number {
  return baseRoadWidth(road) * GEOMETRY.deckScale;
}

function length(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function cross(a: Point2D, b: Point2D, c: Point2D): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/**
 * 包围盒排除后判断闭线段相交，包含共线重叠和端点接触。
 * @throws 无。
 */
function intersects(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  if (
    Math.max(a.x, b.x) < Math.min(c.x, d.x) ||
    Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
    Math.max(a.y, b.y) < Math.min(c.y, d.y) ||
    Math.max(c.y, d.y) < Math.min(a.y, b.y)
  ) {
    return false;
  }
  return cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0;
}

/**
 * 符号用于区分凸角与凹角，不要求调用方按固定绕向提供控制点。
 * @throws 无。
 */
function signedAreaTwice(pts: Point2D[]): number {
  return pts.reduce((sum, a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    return sum + a.x * b.y - a.y * b.x;
  }, 0);
}

/**
 * 编辑和派生轮廓共用有效性检查。开放道路允许交叉，闭合面不允许自交或退化。
 * @throws 无。无效路径返回 false。
 */
export function validPath(pts: Point2D[], closed: boolean): boolean {
  const n = pts.length;
  if (n < 2 || (closed && n < 3)) {
    return false;
  }
  let count = n;
  if (!closed) {
    count--;
  }
  for (let i = 0; i < count; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    if (length(a, b) < GEOMETRY.minEdge) {
      return false;
    }
    if (!closed) {
      continue;
    }
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) {
        continue;
      }
      if (intersects(a, b, pts[j]!, pts[(j + 1) % n]!)) {
        return false;
      }
    }
  }
  return !closed || Math.abs(signedAreaTwice(pts)) > GEOMETRY.minAreaTwice;
}

/**
 * 合并连续重合点时保留最后一个下标，确保出发段仍指向原始数组的非零长度段。
 * @throws 无。
 */
function vertices(points: Point2D[]): Vertex[] {
  const result: Vertex[] = [];
  for (const [index, point] of points.entries()) {
    const last = result[result.length - 1];
    if (last && length(last, point) <= GEOMETRY.duplicate) {
      last.index = index;
      continue;
    }
    result.push({ x: point.x, y: point.y, index });
  }
  return result;
}

/**
 * 只统计不同道路之间的精确共点，同一路的闭环接缝不构成路口。
 * @throws 无。
 */
function junctions(plan: MapPlan): Set<string> {
  const owner = new Map<string, string>();
  const shared = new Set<string>();
  for (const road of plan.roads) {
    for (const p of road.points) {
      const key = p.x + ',' + p.y;
      if (owner.has(key) && owner.get(key) !== road.id) {
        shared.add(key);
      }
      owner.set(key, road.id);
    }
  }
  return shared;
}

interface Corner {
  entry: Point2D;
  exit: Point2D;
  center: Point2D;
  radius: number;
  turn: number;
}

/**
 * 用两条单位切线求圆心，给相邻两角各留不到半段的切距，防止短边被吃光。
 * @throws 无。直线、近折返、凹角及路幅容不下的转角均保留硬角。
 */
function fillet(
  a: Vertex,
  b: Vertex,
  c: Vertex,
  target: number,
  winding: number,
  road?: RoadFeature,
): Corner | undefined {
  const before = length(a, b);
  const after = length(b, c);
  const available = Math.min(before, after);
  const ux = (b.x - a.x) / before;
  const uy = (b.y - a.y) / before;
  const vx = (c.x - b.x) / after;
  const vy = (c.y - b.y) / after;
  const turn = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const angle = Math.abs(turn);
  if (angle < GEOMETRY.minTurn || angle >= GEOMETRY.maxTurn || winding * turn < 0) {
    return;
  }
  if (
    road?.tier === 'collector' &&
    available <= GEOMETRY.shortBlock &&
    Math.abs(angle - Math.PI / 2) <= GEOMETRY.orthogonalTolerance
  ) {
    return;
  }

  const tangent = Math.tan(angle / 2);
  const d = Math.min(target * tangent, available * GEOMETRY.maxTrim);
  const radius = d / tangent;
  // 内侧半径 R - W/2 也要大于 W/2，否则窄弯中的桥面和护栏会反折。
  if (d < GEOMETRY.minEdge || (road && radius <= deckWidth(road))) {
    return;
  }
  const entry = { x: b.x - ux * d, y: b.y - uy * d };
  const exit = { x: b.x + vx * d, y: b.y + vy * d };
  const offset = Math.sign(turn) * radius;
  const center = {
    x: entry.x - uy * offset,
    y: entry.y + ux * offset,
  };
  return { entry, exit, center, radius, turn };
}

/**
 * 圆弧完全位于两切点和顶点组成的三角形内。非邻边穿过底弦说明此处可能跨越狭长凹口。
 * @throws 无。
 */
function obstructed(points: Vertex[], b: Vertex, corner: Corner, closed: boolean): boolean {
  const { entry, exit } = corner;
  let count = points.length;
  if (!closed) {
    count--;
  }
  for (let i = 0; i < count; i++) {
    const from = points[i]!;
    const to = points[(i + 1) % points.length]!;
    if (from === b || to === b) {
      continue;
    }
    if (intersects(entry, exit, from, to)) {
      return true;
    }
  }
  return false;
}

/**
 * 按弦高上限确定偶数段，保证圆弧中点是明确的控制段分界，切点用解析坐标避免漂移。
 * @throws 无。
 */
function appendArc(
  corner: Corner,
  incoming: number,
  outgoing: number,
  add: (point: Point2D, segment: number) => void,
): void {
  const { center, entry, exit, radius, turn } = corner;
  const maxStep = 2 * Math.acos(1 - Math.min(1, GEOMETRY.chordError / radius));
  const half = Math.ceil(Math.abs(turn) / (2 * maxStep));
  const start = Math.atan2(entry.y - center.y, entry.x - center.x);
  add(entry, incoming);
  let segment = incoming;
  for (let i = 1; i < 2 * half; i++) {
    if (i === half) {
      segment = outgoing;
    }
    const angle = start + (turn * i) / (2 * half);
    add(
      {
        x: center.x + radius * Math.cos(angle),
        y: center.y + radius * Math.sin(angle),
      },
      segment,
    );
  }
  add(exit, outgoing);
}

/**
 * 按实际弦长累计里程，接缝处由出发段接管原始段号，供插点和匝道定位复用。
 * @throws 无。
 */
function appendTo(result: PathPoint[]): (point: Point2D, segmentIndex: number) => void {
  return (point, segmentIndex) => {
    const last = result[result.length - 1];
    let distance = 0;
    if (last) {
      const delta = length(last, point);
      if (delta <= GEOMETRY.duplicate) {
        last.segmentIndex = segmentIndex;
        return;
      }
      distance = last.distance + delta;
    }
    result.push({ x: point.x, y: point.y, distance, segmentIndex });
  };
}

/**
 * 直段仅保留端点，局部插入相切弧。闭合道路首角同样取前后邻点，分区沿用隐式闭合约定。
 * @throws 无。
 */
function rounded(
  points: Vertex[],
  closed: boolean,
  target: number,
  winding: number,
  road?: RoadFeature,
  anchored?: (point: Vertex) => boolean,
): PathPoint[] {
  const result: PathPoint[] = [];
  const n = points.length;
  const add = appendTo(result);

  for (const [i, b] of points.entries()) {
    const a = points[(i + n - 1) % n]!;
    const c = points[(i + 1) % n]!;
    if (!closed && i === n - 1) {
      add(b, a.index);
      continue;
    }
    if (!target || n < 3 || (!closed && i === 0) || anchored?.(b)) {
      add(b, b.index);
      continue;
    }
    const corner = fillet(a, b, c, target, winding, road);
    if (!corner || obstructed(points, b, corner, closed)) {
      add(b, b.index);
      continue;
    }
    appendArc(corner, a.index, b.index, add);
  }
  if (road && closed && result.length) {
    add(result[0]!, points[n - 1]!.index);
  }
  return result;
}

/**
 * 长直段中途也可能放有立交。按投影顺序补入临时锚点，避免弯曲之后偏离原来的接入口。
 * @throws 无，重复锚点合并，派生点沿用所在控制段的下标。
 */
function withJunctions(points: Vertex[], plan: MapPlan): Vertex[] {
  if (!plan.interchanges.length) {
    return points;
  }
  const result: Vertex[] = [];
  for (const [i, a] of points.entries()) {
    result.push(a);
    const b = points[i + 1];
    if (!b) {
      break;
    }
    const span = length(a, b);
    const hits = plan.interchanges
      .map((node) => node.position)
      .filter(
        (p) =>
          length(a, p) > GEOMETRY.anchorTolerance &&
          length(b, p) > GEOMETRY.anchorTolerance &&
          Math.abs(cross(a, b, p)) <= GEOMETRY.anchorTolerance * span &&
          (p.x - a.x) * (p.x - b.x) + (p.y - a.y) * (p.y - b.y) < 0,
      );
    hits.sort((p, q) => length(a, p) - length(a, q));
    for (const p of hits) {
      if (length(result[result.length - 1]!, p) > GEOMETRY.duplicate) {
        result.push({
          ...p,
          index: a.index,
        });
      }
    }
  }
  return result;
}

/**
 * 向心参数的相邻时间间隔取弦长平方根。对两侧割线依时间加权，得到同一节点的公共导数。
 * 在图幅边缘同时约束进出手柄，避免单独裁剪采样点形成折角。开口端沿首末弦出入。
 * @throws 无，调用前已去掉相邻重合点。
 */
function tangent(a: Point2D | undefined, b: Point2D, c: Point2D | undefined): Point2D {
  const before = Math.sqrt(length(a ?? b, b));
  const after = Math.sqrt(length(b, c ?? b));
  const component = (key: keyof Point2D): number => {
    if (!a || !c) {
      return ((c ?? b)[key] - (a ?? b)[key]) / (before + after);
    }
    const incoming = (b[key] - a[key]) / before;
    const outgoing = (c[key] - b[key]) / after;
    const velocity = (incoming * after + outgoing * before) / (before + after);
    const low = b[key] * GEOMETRY.cubicDegree;
    const high = (GEOMETRY.frame - b[key]) * GEOMETRY.cubicDegree;
    return Math.max(-high / before, -low / after, Math.min(velocity, low / before, high / after));
  };
  return {
    x: component('x'),
    y: component('y'),
  };
}

const midpoint = (a: Point2D, b: Point2D): Point2D => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});

/**
 * 用两控制柄到有限弦段的距离约束整段凸包，避免只测中点时漏掉反向弯曲的 S 段。
 * 锚点与闭环接缝额外约束首尾弦的方向，使立交取到的离散切线也平顺。
 * @throws 无，退化手柄不要求方向。
 */
function fitsChord(a: Point2D, b: Point2D, handle: Point2D, strict: boolean): boolean {
  const span = length(a, b);
  const reach = length(a, handle);
  if (span <= GEOMETRY.duplicate || reach <= GEOMETRY.duplicate) {
    return reach <= GEOMETRY.chordError;
  }
  const projection = ((handle.x - a.x) * (b.x - a.x) + (handle.y - a.y) * (b.y - a.y)) / span;
  const height = Math.abs(cross(a, b, handle)) / span;
  if (strict && (projection < 0 || height > reach * GEOMETRY.tangentError)) {
    return false;
  }
  return Math.hypot(height, Math.max(0, -projection, projection - span)) <= GEOMETRY.chordError;
}

/**
 * 用德卡斯特里奥二分细化等价的三次贝塞尔段，直接保留结点坐标和原始段号。
 * @throws 无，极短段或近折返处以细分深度限制浮点误差累积。
 */
function sampleCubic(
  a: Point2D,
  u: Point2D,
  v: Point2D,
  b: Point2D,
  start: boolean,
  end: boolean,
  emit: (point: Point2D) => void,
  depth = 0,
): void {
  if (depth >= GEOMETRY.maxSubdivision || (fitsChord(a, b, u, start) && fitsChord(b, a, v, end))) {
    emit(b);
    return;
  }
  const left = midpoint(a, u);
  const middle = midpoint(u, v);
  const right = midpoint(v, b);
  const first = midpoint(left, middle);
  const last = midpoint(middle, right);
  const split = midpoint(first, last);
  sampleCubic(a, left, first, split, start, false, emit, depth + 1);
  sampleCubic(split, last, right, b, false, end, emit, depth + 1);
}

/**
 * 向心 Catmull-Rom 插值。闭环按周期取邻点，首尾共用同一导数，所有控制点均精确落在曲线上。
 * @throws 无，少于两个不同点时仅输出原点或空路径。
 */
function spline(points: Vertex[], anchored?: (p: Point2D) => boolean): PathPoint[] {
  const result: PathPoint[] = [];
  const add = appendTo(result);
  if (points.length < 2) {
    if (points[0]) {
      add(points[0], points[0].index);
    }
    return result;
  }
  const last = points.length - 1;
  const closed = length(points[0]!, points[last]!) <= GEOMETRY.duplicate;
  const derivatives = points.map((p, i) => {
    let a = points[i - 1];
    let c = points[i + 1];
    if (closed) {
      a ??= points[last - 1];
      c ??= points[1];
    }
    return tangent(a, p, c);
  });
  const fixed = points.map((p, i) => i === 0 || i === last || !!anchored?.(p));
  for (let i = 0; i < last; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const scale = Math.sqrt(length(a, b)) / GEOMETRY.cubicDegree;
    const from = derivatives[i]!;
    const to = derivatives[i + 1]!;
    add(a, a.index);
    sampleCubic(
      a,
      {
        x: a.x + scale * from.x,
        y: a.y + scale * from.y,
      },
      {
        x: b.x - scale * to.x,
        y: b.y - scale * to.y,
      },
      b,
      fixed[i]!,
      fixed[i + 1]!,
      (p) => add(p, a.index),
    );
  }
  return result;
}

/**
 * 为公共交通和慢行线路派生连续中心线。保留站点原坐标，采样点不写回站点清单。
 * @throws 无，连续重合站点只采样一次。
 */
export function deriveTransitPath(stops: Point2D[]): PathPoint[] {
  return spline(vertices(stops));
}

/**
 * 从道路原始控制点构造带里程及原始段号的中心线，保留共点路口和立交锚点。
 * @throws 无。退化输入仅去重，不补造道路。
 */
export function deriveRoadPath(
  road: RoadFeature,
  plan: MapPlan,
  shared = junctions(plan),
): PathPoint[] {
  const points = vertices(road.points);
  const anchored = (p: Point2D): boolean =>
    shared.has(p.x + ',' + p.y) ||
    plan.interchanges.some((node) => length(p, node.position) <= GEOMETRY.anchorTolerance);
  if (road.curve === 'spline' || (road.scenic && road.curve !== 'fillet')) {
    return spline(withJunctions(points, plan), anchored);
  }
  const closed =
    points.length > 2 && length(points[0]!, points[points.length - 1]!) <= GEOMETRY.duplicate;
  if (closed) {
    points.pop();
  }
  return rounded(points, closed, ROAD_RADIUS[road.tier], 0, road, anchored);
}

/**
 * 共享顶点和落在相邻长边上的丁字接点均不可内收。按行分带排除远处的边，
 * 不在持久化多边形中补写临时顶点。
 * @throws 无。
 */
export function sharedZoneVertices(zones: ZoneFeature[]): Set<Point2D> {
  const fixed = new Set<Point2D>();
  const band = (y: number): number => Math.floor(y / GEOMETRY.zoneBand);
  const bands = new Map<number, { zone: ZoneFeature; a: Point2D; b: Point2D }[]>();
  for (const zone of zones) {
    for (const [i, a] of zone.polygon.entries()) {
      const b = zone.polygon[(i + 1) % zone.polygon.length]!;
      const edge = { zone, a, b };
      const end = band(Math.max(a.y, b.y));
      for (let row = band(Math.min(a.y, b.y)); row <= end; row++) {
        const list = bands.get(row) ?? [];
        list.push(edge);
        bands.set(row, list);
      }
    }
  }
  for (const zone of zones) {
    for (const p of zone.polygon) {
      for (const { zone: other, a, b } of bands.get(band(p.y)) ?? []) {
        if (other === zone || !onZoneEdge(p, a, b)) {
          continue;
        }
        fixed.add(p);
        // 短共边可能在长边端部的倒角范围内结束。端部须保留到接点，不能削掉这一段。
        const reach = Math.min(
          length(a, b) * GEOMETRY.maxTrim,
          ZONE_RADIUS[other.category] * Math.tan(GEOMETRY.maxTurn / 2),
        );
        if (length(p, a) <= reach) {
          fixed.add(a);
        }
        if (length(p, b) <= reach) {
          fixed.add(b);
        }
      }
    }
  }
  return fixed;
}

/**
 * 只接受在线段范围内的共线点，避免联动延长线上无关的分区。
 * @throws 无。
 */
export function onZoneEdge(p: Point2D, a: Point2D, b: Point2D): boolean {
  return (
    Math.abs(cross(a, b, p)) <= GEOMETRY.duplicate &&
    p.x >= Math.min(a.x, b.x) &&
    p.x <= Math.max(a.x, b.x) &&
    p.y >= Math.min(a.y, b.y) &&
    p.y <= Math.max(a.y, b.y)
  );
}

/**
 * 对简单多边形的凸角内收，保持绕向、凹角及窄通道。采样轮廓自交时缩小半径，最终退回原角。
 * @throws 无。无法修复的原始无效面保留原轮廓，供上层校验。
 */
export function deriveZonePolygon(zone: ZoneFeature, fixed?: ReadonlySet<Point2D>): PathPoint[] {
  const points = vertices(zone.polygon);
  if (points.length > 1 && length(points[0]!, points[points.length - 1]!) <= GEOMETRY.duplicate) {
    points.pop();
  }
  const winding = Math.sign(signedAreaTwice(points));
  if (validPath(points, true)) {
    let radius: number = ZONE_RADIUS[zone.category];
    while (radius >= GEOMETRY.minZoneRadius) {
      const polygon = rounded(
        points,
        true,
        radius,
        winding,
        undefined,
        (p) => fixed?.has(zone.polygon[p.index]!) ?? false,
      );
      if (validPath(polygon, true)) {
        return polygon;
      }
      radius *= GEOMETRY.zoneShrink;
    }
  }
  return rounded(points, true, 0, winding);
}

/**
 * 一次索引全图共享锚点，生成供显示、拾取和测绘使用的临时几何，不写入工程控制点。
 * @throws 无。
 */
export function derivePlanGeometry(plan: MapPlan): PlanGeometry {
  const signature = geometrySignature(plan);
  const cached = geometryCache.find(
    (entry) => entry.plan === plan && entry.signature === signature,
  );
  if (cached) {
    const index = geometryCache.indexOf(cached);
    if (index > 0) {
      geometryCache.splice(index, 1);
      geometryCache.unshift(cached);
    }
    return cached.geometry;
  }

  const shared = junctions(plan);
  const fixed = sharedZoneVertices(plan.zones);
  const roads = plan.roads.map((road) => ({
    ...road,
    width: deckWidth(road),
    physicalWidth: physicalRoadWidth(road, plan),
    points: deriveRoadPath(road, plan, shared),
  }));
  const scale = { metresPerUnit: metresPerUnit(plan), game: plan.gameVersion };
  const geometry = {
    ...plan,
    roads,
    junctions: plan.interchanges.map((node) => resolveJunction(node, roads, scale)),
    zones: plan.zones.map((zone) => ({
      ...zone,
      polygon: deriveZonePolygon(zone, fixed),
    })),
  };
  geometryCache.unshift({ plan, signature, geometry });
  if (geometryCache.length > GEOMETRY_CACHE.slots) {
    geometryCache.pop();
  }
  return geometry;
}

export interface ZoneFrame extends Point2D {
  angle: number;
  width: number;
  depth: number;
}

/**
 * 以最长边为局部横轴，将投影包围框的中心还原到地图坐标，供蓝图图案和白模共用。
 * @throws 无。退化分区返回零尺寸。
 */
export function zoneFrame(points: Point2D[]): ZoneFrame {
  let angle = 0;
  let longest = 0;
  for (const [i, p] of points.entries()) {
    const q = points[(i + 1) % points.length]!;
    const span = length(p, q);
    if (span > longest) {
      longest = span;
      angle = Math.atan2(q.y - p.y, q.x - p.x);
    }
  }
  if (!longest) {
    return { x: 0, y: 0, angle, width: 0, depth: 0 };
  }
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const p of points) {
    const u = p.x * cos + p.y * sin;
    const v = p.y * cos - p.x * sin;
    left = Math.min(left, u);
    right = Math.max(right, u);
    top = Math.min(top, v);
    bottom = Math.max(bottom, v);
  }
  const u = (left + right) / 2;
  const v = (top + bottom) / 2;
  return {
    x: u * cos - v * sin,
    y: u * sin + v * cos,
    angle,
    width: right - left,
    depth: bottom - top,
  };
}

/**
 * 兼容旧版分片的中英文括号序号，保留名称中有语义的空格。
 * @throws 无。
 */
export function districtName(zone: ZoneFeature): string {
  return zone.name
    .replace(/\s*[（(]\s*\d+\s*[）)]\s*$/u, '')
    .trim()
    .replace(/\s+/gu, ' ');
}

/**
 * 显式标识优先。旧图按类别和规范名归组，避免同名异类地块误消边。
 * @throws 无。
 */
export function districtKey(zone: ZoneFeature): string {
  if (zone.districtId) {
    return 'id:' + zone.districtId;
  }
  return zone.category + ':' + districtName(zone);
}

/**
 * 按面积降序排列同一片区的面，便于景观选址及单标签排版。
 * @throws 无。
 */
export function districtGroups<T extends ZoneFeature>(zones: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const zone of zones) {
    const key = districtKey(zone);
    const group = groups.get(key) ?? [];
    group.push(zone);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.sort(
      (a, b) => Math.abs(signedAreaTwice(b.polygon)) - Math.abs(signedAreaTwice(a.polygon)),
    );
  }
  return [...groups.values()];
}

const TRANSIT_STOP_RULE = Object.freeze({
  railModes: new Set<TransitMode>(['train', 'freight_rail']),
  railLandmarks: new Set<LandmarkKind>([
    'train_station',
    'freight_station',
    'transit_hub',
    'port',
    'airport',
  ]),
  railLandmarkRadius: 24,
  minUrbanStopSpacing: 14,
});

/**
 * 从交通线轨迹折点中筛选真正需要绘制站点圆点或站台的停靠点，避免把原版弯曲铁轨或道路折线的加密曲线点误画成一串密集站点。
 * - 铁路（`train` / `freight_rail`）：当规划已标出火车站、货运站、枢纽、港口或机场地标时，仅在各铁路地标
 *   最近的一个轨道折点保留站点标记；未标铁路地标的示例图退回按最小站距过滤。
 * - 城市公交/轨交及其他线路：保留起点与间距不小于最小站距（14 规划单位，约 200–240 m）的停靠点，自动滤除弯道加密折点。
 * @throws 无。
 */
export function transitStopMarkers(
  line: Pick<TransitFeature, 'mode' | 'stops'>,
  landmarks?: readonly LandmarkFeature[],
): Point2D[] {
  const stops = line.stops;
  if (stops.length === 0) {
    return [];
  }

  if (TRANSIT_STOP_RULE.railModes.has(line.mode) && landmarks && landmarks.length > 0) {
    const railHubs = landmarks.filter((mark) => TRANSIT_STOP_RULE.railLandmarks.has(mark.kind));
    if (railHubs.length > 0) {
      const pickedIndices = new Set<number>();
      for (const hub of railHubs) {
        let bestIndex = -1;
        let bestDistance: number = TRANSIT_STOP_RULE.railLandmarkRadius;
        for (let index = 0; index < stops.length; index += 1) {
          const point = stops[index]!;
          const dist = Math.hypot(point.x - hub.position.x, point.y - hub.position.y);
          if (dist <= bestDistance) {
            bestDistance = dist;
            bestIndex = index;
          }
        }
        if (bestIndex >= 0) {
          pickedIndices.add(bestIndex);
        }
      }
      return stops.filter((_, index) => pickedIndices.has(index));
    }
  }

  const kept: Point2D[] = [stops[0]!];
  for (let index = 1; index < stops.length; index += 1) {
    const point = stops[index]!;
    const prev = kept[kept.length - 1]!;
    const dist = Math.hypot(point.x - prev.x, point.y - prev.y);
    if (dist >= TRANSIT_STOP_RULE.minUrbanStopSpacing) {
      kept.push(point);
    }
  }
  return kept;
}
