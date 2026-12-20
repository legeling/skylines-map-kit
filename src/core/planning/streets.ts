import { contours } from 'd3-contour';
import type { MapPlan, Point2D, RoadFeature, ZoneCategory, ZoneFeature } from '../../types/planner';
import { metresPerUnit } from '../scale';
import { simplifyRoad } from '../carto/vectors';
import { pointInPolygon, projectPoint } from '../geometry-edit';
import {
  derivePlanGeometry,
  deriveRoadPath,
  onZoneEdge,
  STANDARD_LANES,
  validPath,
} from '../plan-geometry';
import { sampleTerrainField } from '../sample-relief';
import type { Project } from '../schema';
import { isSample, type SampleKind } from '../surfaces';
import { decodeWaterMask } from '../survey';
import { atUV, clamp, toMetres } from '../terrain/grid';
import { buildRelief, cuts, units } from './analyze';
import { intersection, polygonInfo, spans } from './probe';

const GAME_STREETS = Object.freeze({
  cs2: Object.freeze({
    pitchM: Object.freeze<Partial<Record<ZoneCategory, readonly [number, number]>>>({
      residential_low: [128, 224],
      residential_medium: [120, 208],
      residential_high: [112, 192],
      commercial: [112, 192],
      mixed_use: [120, 208],
      office: [128, 224],
      industrial: [128, 240],
      university: [128, 224],
    }),
    parallelGapM: 44,
    minimumM: 64,
    gardenM: 112,
    crossM: 184,
    coastStartM: 72,
  }),
  cs1: Object.freeze({
    pitchM: Object.freeze<Partial<Record<ZoneCategory, readonly [number, number]>>>({
      residential_low: [96, 192],
      residential_medium: [88, 176],
      residential_high: [80, 160],
      commercial: [80, 160],
      mixed_use: [88, 176],
      office: [96, 192],
      industrial: [96, 208],
      university: [96, 192],
    }),
    parallelGapM: 36,
    minimumM: 48,
    gardenM: 80,
    crossM: 144,
    coastStartM: 56,
  }),
});
type StreetScale = (typeof GAME_STREETS)[MapPlan['gameVersion']];

const STREET = Object.freeze({
  highwayGapM: 32,
  rampGapM: 18,
  nodeGapM: 22,
  emptyNodeM: 28,
  edgeM: 18,
  sparseCount: 2,
  baseBands: 3,
  shoreGapM: 8,
  parallelCos: 0.94,
  sample: 2,
  axisSample: 10,
  midpoint: 0.5,
  alignment: Math.PI / 18,
  quarter: Math.PI / 2,
  precision: 10000,
  epsilon: 0.001,
  cellM: 16,
  maxSide: 1024,
  halo: 3,
  shorelineM: 115,
  promenadeSmoothM: 215,
  coastInsetRatio: 0.24,
  contourFraction: 0.55,
  gateSearchM: 285,
  junctionCos: Math.cos(Math.PI / 3),
  localCos: Math.cos((3 * Math.PI) / 8),
  frontageM: 165,
  terminalCos: 0.72,
  shoreReachM: 1050,
  tangentM: 138,
  coastLengthM: 380,
  arcControls: 3,
  skinnyM: 270,
  radialM: 220,
  radialReach: Math.SQRT2 * units.side,
  controlGapM: 12,
  smoothingM: 55,
  smoothToleranceM: 8,
  arcSampleM: 70,
  gardenRadiusM: 740,
  radiusRatio: 0.54,
  slopeRunM: 100,
  flatGrade: 0.0001,
  campusM: 100,
  coreScales: [0.9, 0.7, 0.5],
  coreWidth: 0.85,
  campusInset: 0.25,
  campusLoopM: 280,
  gateM: 20,
  approachM: 1700,
  accessNote: '由支路生成器补齐的园区对外接入，穿越相邻绿地，需复核生态影响。',
  approachSampleM: 55,
  approachTurn: 0.3,
  approachOffsetsM: [-140, 140],
  axisInset: 0.12,
  axisMinimumM: 130,
  axisStations: [0.5, 0.35, 0.65, 0.25, 0.75],
  axisSamples: 40,
  campusAxisM: 300,
  axisThreshold: 3,
  band: 32,
});

export interface StreetOptions {
  terrainKind?: SampleKind;
  /** 接点间的最短成街长度，单位为千分图幅。 */
  minimumLength?: number;
  /** 默认重建支路，关闭后保留既有支路及其接点。 */
  replaceExisting?: boolean;
}

type Style = NonNullable<ZoneFeature['style']>;
interface StreetStats {
  accessCollectors?: string[];
  generated: number;
  byStyle: Record<Style, number>;
  byZone: { id: string; name: string; style: Style; generated: number; partIds?: string[] }[];
}
interface Terrain {
  height?: (p: Point2D) => number;
  wet: (p: Point2D) => boolean;
  maskSide?: number;
  step: number;
}
interface Segment {
  a: Point2D;
  b: Point2D;
}
interface Host extends Segment {
  road: RoadFeature;
  index: number;
}
interface Route {
  points: Point2D[];
  curve: NonNullable<RoadFeature['curve']>;
}
interface Street extends Route {
  zone: ZoneFeature;
  links: Link[];
}
interface Link {
  point: Point2D;
  station: number;
  other: Host | Street;
}
type Frame = ReturnType<typeof frame>;

const distance = (a: Point2D, b: Point2D): number => Math.hypot(a.x - b.x, a.y - b.y);
const closed = (points: Point2D[]): boolean =>
  distance(points[0]!, points[points.length - 1]!) < STREET.epsilon;
const lengthOf = (points: Point2D[]): number =>
  points.reduce((sum, p, i) => sum + (i && distance(p, points[i - 1]!)), 0);
const round = (v: number): number => Math.round(v * STREET.precision) / STREET.precision;

/**
 * 将道路拆成有限线段，保留原始段号供双向写入接点。
 * @throws 无。
 */
function segments(road: RoadFeature): Host[] {
  return road.points.slice(1).map((b, index) => ({
    a: road.points[index]!,
    b,
    index,
    road,
  }));
}

/**
 * 对实际穿行或贴边的干道按片区内里程投票。正交方向归为同一组，避免远端斜路带偏整区。
 * @throws 无，片区无骨架时由后续连通检查排除。
 */
function frame(zone: ZoneFeature, hosts: Host[]): { origin: Point2D; angle: number } {
  const groups = new Map<
    number,
    { origin: Point2D; angle: number; span: number; total: number; balance: number }
  >();
  for (const { a, b, road } of hosts) {
    if (road.scenic || road.tier === 'local') {
      continue;
    }
    const steps = Math.ceil(distance(a, b) / STREET.axisSample);
    let span = 0;
    for (let i = 0; i < steps; i++) {
      const t = (i + STREET.midpoint) / steps;
      const p = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
      if (
        pointInPolygon(p, zone.polygon) ||
        zone.polygon.some((q, j) => onZoneEdge(p, q, zone.polygon[(j + 1) % zone.polygon.length]!))
      ) {
        span += distance(a, b) / steps;
      }
    }
    if (!span) {
      continue;
    }
    let angle = Math.atan2(b.y - a.y, b.x - a.x);
    const turns = Math.round(angle / STREET.quarter);
    angle -= turns * STREET.quarter;
    const key = Math.round(angle / STREET.alignment);
    const group = groups.get(key) ?? { origin: a, angle, span, total: 0, balance: 0 };
    group.total += span;
    // 两组正交街道共享相位，里程较长的方向对应短边间距。
    if (turns % 2 === 0) {
      group.balance += span;
    } else {
      group.balance -= span;
    }
    if (span > group.span) {
      group.span = span;
      group.origin = a;
      group.angle = angle;
    }
    groups.set(key, group);
  }
  const dominant = [...groups.values()].sort((a, b) => b.total - a.total)[0];
  if (dominant && dominant.balance < 0) {
    dominant.angle += STREET.quarter;
  }
  return dominant ?? { origin: zone.polygon[0]!, angle: 0 };
}

const mix = (a: Point2D, b: Point2D, t: number): Point2D => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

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
    step: STREET.sample,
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
      data.wet = (p) => field.shore(p.x, p.y) < STREET.shoreGapM / km;
    }
  }
  return data;
}

/**
 * 将主轴和分区轮廓转到同一局部坐标系，让平行街道共享干道相位。
 * @throws 无。
 */
function axes(
  zone: ZoneFeature,
  { origin, angle }: Frame,
): ReturnType<typeof polygonInfo> & { at: (x: number, y: number) => Point2D } {
  const u = Math.cos(angle);
  const v = Math.sin(angle);
  const polygon = zone.polygon.map((p) => ({
    x: (p.x - origin.x) * u + (p.y - origin.y) * v,
    y: (p.y - origin.y) * u - (p.x - origin.x) * v,
  }));
  const at = (x: number, y: number): Point2D => ({
    x: origin.x + u * x - v * y,
    y: origin.y + v * x + u * y,
  });
  return { ...polygonInfo(polygon), at };
}

/**
 * 主城按真实中心线间距排布两组正交街道。一个规划单位对应 mapSizeKm 米。
 * @throws 分区退化时由轮廓测量抛出错误。
 */
function grid(
  zone: ZoneFeature,
  axis: Frame,
  km: number,
  scale: StreetScale,
  centered = false,
): Route[] {
  const result: Route[] = [];
  for (const [i, meters] of scale.pitchM[zone.category]!.entries()) {
    let pitch = meters / km;
    const { minY, maxY, polygon, at } = axes(zone, {
      ...axis,
      angle: axis.angle + i * STREET.quarter,
    });
    const edge = STREET.edgeM / km;
    let offset = 0;
    if (centered) {
      // 窄地块在两侧退界后仅缩短最后一个街坊，不能挤出低于最短成街长度的碎段。
      pitch = Math.min(pitch, Math.max(scale.minimumM / km, maxY - minY - 2 * edge));
      offset = (minY + maxY + pitch) / 2;
    }
    const first = Math.ceil((minY + edge - offset - STREET.epsilon) / pitch);
    for (let row = first; row * pitch + offset <= maxY - edge + STREET.epsilon; row++) {
      const y = row * pitch + offset;
      const xs = spans(polygon, y);
      for (let j = 1; j < xs.length; j += 2) {
        result.push({ curve: 'fillet', points: [at(xs[j - 1]!, y), at(xs[j]!, y)] });
      }
    }
  }
  return result;
}

/**
 * 沿分区内的高度差估计主坡向，取垂线作为社区道路基准方向。
 * @throws 无，平地沿用干道方向。
 */
function slope(zone: ZoneFeature, axis: Frame, km: number, height: Terrain['height']): Frame {
  const { center } = polygonInfo(zone.polygon);
  let x = 0;
  let y = 0;
  if (height) {
    const run = STREET.slopeRunM / km;
    for (const p of zone.polygon) {
      const q = mix(p, center, STREET.midpoint);
      x += height({ x: q.x + run, y: q.y }) - height({ x: q.x - run, y: q.y });
      y += height({ x: q.x, y: q.y + run }) - height({ x: q.x, y: q.y - run });
    }
    const gradient = Math.hypot(x, y) / (2 * run * zone.polygon.length);
    if (gradient / km > STREET.flatGrade) {
      return { origin: center, angle: Math.atan2(-x, y) };
    }
  }
  return axis;
}

/**
 * 在主坡向上把弧心置于地块之外，以固定半径差生成同心新月街。
 * 每层按中线弧长换算角距，径向街错开半个街坊，构成近直角丁字口。
 * @throws 分区退化时由轮廓测量抛出错误。
 */
function garden(
  zone: ZoneFeature,
  axis: Frame,
  km: number,
  height: Terrain['height'],
  scale: StreetScale,
): Route[] {
  const frame = slope(zone, axis, km, height);
  const { at, minX, maxX, minY, maxY } = axes(zone, frame);
  const cx = (minX + maxX) / 2;
  const half = (maxX - minX) / 2;
  const inner = Math.max(STREET.gardenRadiusM / km, (maxX - minX) * STREET.radiusRatio);
  const cy = minY - inner;
  const outer = Math.hypot(half, maxY - cy);
  const pitch = scale.gardenM / km;
  const halfAngle = Math.atan2(half, inner);
  const point = (radius: number, angle: number): Point2D =>
    at(cx + radius * Math.sin(angle), cy + radius * Math.cos(angle));
  const result: Route[] = [];
  for (let row = 0; row * pitch < outer - inner; row++) {
    const r = inner + (row + STREET.midpoint) * pitch;
    const count = Math.ceil((2 * halfAngle * r * km) / STREET.arcSampleM);
    const points = Array.from({ length: count + 1 }, (_, i) =>
      point(r, halfAngle * ((2 * i) / count - 1)),
    );
    result.push({ curve: 'spline', points });

    const mid = r + pitch / 2;
    const step = scale.crossM / (km * mid);
    const offset = (row % 2) * STREET.midpoint;
    const first = Math.ceil(-halfAngle / step - offset);
    for (let i = first; (i + offset) * step < halfAngle; i++) {
      const angle = (i + offset) * step;
      // 略伸过两条圆弧的弦，最终统一裁到精确交点；保留中点方便编辑。
      result.push({
        curve: 'fillet',
        points: [
          point(r - STREET.controlGapM / km, angle),
          point(mid, angle),
          point(r + pitch + STREET.controlGapM / km, angle),
        ],
      });
    }
  }
  return result;
}

/**
 * 对陆地像元做正反向八邻域距离变换。滨水用真实水域作零线，园区用墙外作零线。
 * 外扩工作区可让跨区的岸线延续，避免在分区边界人为封口。
 * @throws 分区退化时由轮廓测量抛出错误。
 */
function offsets(
  zone: ZoneFeature,
  km: number,
  wet?: Terrain['wet'],
  box = polygonInfo(zone.polygon),
  smoothingM: number = STREET.smoothingM,
): {
  depth: (p: Point2D) => number;
  rings: (meters: number) => Point2D[][];
  depthM: number;
} {
  const cell = Math.max(STREET.cellM / km, units.side / STREET.maxSide);
  let pad = STREET.halo * cell;
  if (wet) {
    pad += smoothingM / km;
  }
  const x0 = box.minX - pad;
  const y0 = box.minY - pad;
  const width = Math.ceil((box.maxX + pad - x0) / cell);
  const height = Math.ceil((box.maxY + pad - y0) / cell);
  const values = new Array<number>(width * height);
  const at = (x: number, y: number): Point2D => ({ x: x0 + x * cell, y: y0 + y * cell });
  const edge = wet ?? ((p: Point2D) => !pointInPolygon(p, zone.polygon));
  const far = width + height;
  for (let i = 0; i < values.length; i++) {
    const p = at((i % width) + STREET.midpoint, Math.floor(i / width) + STREET.midpoint);
    values[i] = far;
    if (edge(p)) {
      values[i] = 0;
    }
  }
  for (const dir of [1, -1]) {
    let start = 0;
    if (dir < 0) {
      start = values.length - 1;
    }
    for (let i = start; i >= 0 && i < values.length; i += dir) {
      const col = i % width;
      const prev = i - dir * width;
      let d = Math.min(values[i]!, 1 + (values[prev] ?? far));
      if (col - dir >= 0 && col - dir < width) {
        d = Math.min(d, values[i - dir]! + 1, (values[prev - dir] ?? far) + Math.SQRT2);
      }
      if (col + dir >= 0 && col + dir < width) {
        d = Math.min(d, (values[prev + dir] ?? far) + Math.SQRT2);
      }
      values[i] = d;
    }
  }
  const depth = (p: Point2D): number => {
    const x = Math.floor((p.x - x0) / cell);
    const y = Math.floor((p.y - y0) / cell);
    return (values[y * width + x] ?? far) * cell;
  };
  const rings = (meters: number): Point2D[][] => {
    const shape = contours()
      .size([width, height])
      .contour(values, meters / (cell * km) + STREET.midpoint);
    const result: Point2D[][] = [];
    for (const ring of shape.coordinates.flat()) {
      const raw = ring.slice(0, -1).map(([x, y]) => at(x!, y!));
      const radius = Math.max(1, Math.round(smoothingM / km / cell));
      const smooth = raw.map((p, i) => {
        let x = p.x;
        let y = p.y;
        for (let j = 1; j <= radius; j++) {
          const a = raw[(i + j) % raw.length]!;
          const b = raw[(i + raw.length - (j % raw.length)) % raw.length]!;
          x += a.x + b.x;
          y += a.y + b.y;
        }
        return { x: x / (2 * radius + 1), y: y / (2 * radius + 1) };
      });
      smooth.push(smooth[0]!);
      const line = simplifyRoad(smooth, STREET.smoothToleranceM / km);
      if (line.length > 3) {
        result.push(line);
      }
    }
    return result;
  };
  // 仅按区内干地最远岸距确定层数，忽略外扩工作区的人造轮廓。
  let depthM = 0;
  for (let i = 0; i < values.length; i++) {
    const p = at((i % width) + STREET.midpoint, Math.floor(i / width) + STREET.midpoint);
    if (
      p.x >= box.minX &&
      p.x <= box.maxX &&
      p.y >= box.minY &&
      p.y <= box.maxY &&
      values[i]! < far
    ) {
      depthM = Math.max(depthM, values[i]! * cell * km);
    }
  }
  return { depth, rings, depthM };
}

/**
 * 在闭合轮廓上按累计弧长插值；首尾两侧的切线取样跨过接缝。
 * @throws 无。
 */
function stationing(points: Point2D[]): { length: number; at: (t: number) => Point2D } {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1]! + distance(points[i - 1]!, points[i]!));
  }
  const length = lengths[lengths.length - 1]!;
  const at = (t: number): Point2D => {
    const s = ((t % length) + length) % length;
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

/**
 * 用方向余弦同时约束锐角和补角，方向相反的道路采用相同标准。
 * @throws 无。
 */
function transverse(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D,
  limit: number = STREET.junctionCos,
): boolean {
  const dot = (b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y);
  return Math.abs(dot) <= limit * distance(a, b) * distance(c, d);
}

/**
 * 沿首道滨水长街按里程布置法向联络线，朝远离水岸的一侧连接骨架。
 * @throws 无。
 */
function radialStreets(
  site: Site,
  km: number,
  points: Point2D[],
  depth: (p: Point2D) => number,
  meters: number,
): Route[] {
  const { hosts } = site;
  const pitch = STREET.radialM / km;
  const result: Route[] = [];
  const walk = stationing(points);
  // 深滨水每三排重新估计岸线法向，避免一条长射线斜切另一侧海岸。
  const run = (site.scale.gardenM * STREET.baseBands + STREET.controlGapM) / km;
  const probe = Math.min(meters, site.scale.gardenM) / km;
  const tangent = STREET.tangentM / km;
  // 在弧长两侧取等距点估计切线，避免一格海岸噪声把观景街转向。
  for (let t = pitch / 2; t < walk.length; t += pitch) {
    const p = walk.at(t);
    if (!inside(site, p)) {
      continue;
    }
    const a = walk.at(t - tangent);
    const b = walk.at(t + tangent);
    const span = distance(a, b);
    if (span < STREET.epsilon) {
      continue;
    }
    const normal = (d: number): Point2D => ({
      x: p.x + ((a.y - b.y) * d) / span,
      y: p.y + ((b.x - a.x) * d) / span,
    });
    let sign = 1;
    if (depth(normal(probe)) < depth(normal(-probe))) {
      sign = -1;
    }
    const tip = normal(sign * STREET.radialReach);
    let reach = Infinity;
    for (const host of hosts) {
      const hit = intersection(p, tip, host.a, host.b);
      if (hit !== null && transverse(p, tip, host.a, host.b)) {
        reach = Math.min(reach, hit * STREET.radialReach + STREET.sample);
      }
    }
    let length = run;
    if (reach * km <= STREET.shoreReachM && meters === site.scale.coastStartM) {
      length = Math.max(run, reach);
    }
    result.push({
      curve: 'fillet',
      points: [normal((-sign * STREET.controlGapM) / km), normal(sign * length)],
    });
  }
  return result;
}

/**
 * 按连续滨水地块的总面积估算实际纵深。退距足够的多面海岸预留一排岸边
 * 公共空间，按一个街坊平滑小湾口，避免每个水平切片各自形成短横街。
 * @throws 退化多边形由轮廓测量报告。
 */
function waterfront(site: Site, km: number, wet?: Terrain['wet']): Route[] {
  const { bounds, parts, scale } = site;
  let smoothing: number = STREET.smoothingM;
  if (parts.length > 1) {
    smoothing = STREET.promenadeSmoothM;
  }
  const edge = wet ?? ((p: Point2D) => !inside(site, p));
  const { depth, rings, depthM } = offsets(site.zone, km, edge, bounds, smoothing);
  const result: Route[] = [];
  for (let meters = scale.coastStartM; meters <= depthM; meters += scale.gardenM) {
    for (const points of rings(meters)) {
      if (
        !points.some((p) => inside(site, p)) &&
        !points.some((p, i) => i && inside(site, mix(p, points[i - 1]!, STREET.midpoint)))
      ) {
        continue;
      }
      result.push({ curve: 'spline', points });
      if ((meters - scale.coastStartM) % (STREET.baseBands * scale.gardenM) === 0) {
        result.push(...radialStreets(site, km, points, depth, meters));
      }
    }
  }
  return result;
}

/**
 * 狭长片区的长轴作为扫描方向。保留海岸和地形主导的偏转，避免把横向短边误判成长街。
 * @throws 无。
 */
function longAxis(zone: ZoneFeature): Frame {
  const { minX, minY, maxX, maxY, center } = polygonInfo(zone.polygon);
  let angle = 0;
  if (maxX - minX < maxY - minY) {
    angle = STREET.quarter;
  }
  return { origin: center, angle };
}

/**
 * 按可用横断面拟合滨水带。首道等距线落在高速净空区或岸线被分区切开时，
 * 从面向水岸的可用边缘内退，按固定里程插入横向通廊，仍由真实边界裁剪。
 * @throws 无效分区由轮廓测量抛出错误。
 */
function coastalStrip(site: Site, km: number): Route[] {
  const { zone, data, obstacles } = site;
  const { minX, maxX, minY, maxY, at } = axes(zone, longAxis(zone));
  const pitch = STREET.radialM / km;
  const step = pitch / 2;
  const span = maxX - minX;
  const { scale } = site;
  const count = Math.max(STREET.baseBands, Math.ceil(((maxY - minY) * km) / scale.gardenM));
  const paths: Point2D[][] = Array.from({ length: count }, () => []);
  const result: Route[] = [];
  const clear = (p: Point2D): boolean => !data.wet(p) && !obstacles.some((s) => intrudes(p, p, s));
  const samples = Math.ceil(span / step);
  const widths: { lo: number; hi: number; x: number }[] = [];
  let toward = 0;
  for (let i = 0; i <= samples; i++) {
    const x = minX + ((span - STREET.epsilon) * i) / samples;
    let lo = minY;
    let hi = minY;
    let start = minY;
    for (let y = minY; y <= maxY; y += STREET.sample / 2) {
      const p = at(x, y);
      if (!pointInPolygon(p, zone.polygon) || !clear(p)) {
        start = y + STREET.sample / 2;
        continue;
      }
      if (y - start > hi - lo) {
        lo = start;
        hi = y;
      }
    }
    const reach = (scale.coastStartM + scale.gardenM * (STREET.baseBands - 1)) / km;
    if (data.wet(at(x, hi + reach))) {
      toward++;
    }
    if (data.wet(at(x, lo - reach))) {
      toward--;
    }
    widths.push({ lo, hi, x });
  }
  for (const [i, { x }] of widths.entries()) {
    const window = widths.slice(Math.max(0, i - 1), i + 2);
    const lo = window.reduce((sum, a) => sum + a.lo, 0) / window.length;
    const hi = window.reduce((sum, a) => sum + a.hi, 0) / window.length;
    const width = hi - lo;
    const inset = Math.min(scale.coastStartM / km, width * STREET.coastInsetRatio);
    const gap = scale.gardenM / km;
    for (const [row, path] of paths.entries()) {
      let y = lo + inset + row * gap;
      if (toward >= 0) {
        y = hi - inset - row * gap;
      }
      path.push(at(x, y));
    }
    if (i % 2 === 1) {
      const prev = widths[i - 1]!;
      const next = widths[i + 1] ?? widths[i]!;
      const slope = (next.hi + next.lo - prev.hi - prev.lo) / (2 * (next.x - prev.x));
      const mid = (lo + hi) / 2;
      result.push({
        curve: 'fillet',
        points: [at(x + (mid - minY) * slope, minY), at(x + (mid - maxY) * slope, maxY)],
      });
    }
  }
  for (const points of paths) {
    if (points.every((p) => p.x === points[0]!.x && p.y === points[0]!.y)) {
      continue;
    }
    result.push({ curve: 'spline', points });
  }
  return result;
}

/**
 * 滨水长街若以斜角逼近干道，改沿干道法线从最近的可用控制点收口。
 * 仅允许向前延伸，避免折返；拼接后仍须通过样条及水陆校验。
 * @throws 无。
 */
function landings(site: Site, street: Street, km: number): void {
  if (
    street.curve !== 'spline' ||
    closed(street.points) ||
    lengthOf(street.points) * km < STREET.coastLengthM
  ) {
    return;
  }
  for (const points of [street.points, street.points.slice().reverse()]) {
    const a = points[0]!;
    const prev = points[1]!;
    let best = STREET.radialM / km;
    let hit: Point2D | undefined;
    for (const host of site.hosts) {
      const b = projectPoint(a, host.a, host.b);
      const span = distance(a, b);
      const dot = (a.x - prev.x) * (b.x - a.x) + (a.y - prev.y) * (b.y - a.y);
      if (
        span < STREET.epsilon ||
        span > best ||
        dot < STREET.terminalCos * span * distance(prev, a)
      ) {
        continue;
      }
      if (
        !transverse(a, b, host.a, host.b) ||
        !clip({ curve: 'fillet', points: [a, b] }, site, true).length
      ) {
        continue;
      }
      best = span;
      hit = mix(b, a, -STREET.axisInset);
    }
    if (!hit) {
      continue;
    }
    if (points === street.points) {
      street.points.unshift(hit);
    } else {
      street.points.push(hit);
    }
  }
}

/**
 * 将内环或滨水弧最近的可达入口接到穿越或贴边的干道上。双端各延伸少许，
 * 使相交计算不依赖浮点端点恰好相等。连线不得跨越地块缺口、水域或立交。
 * @throws 无。
 */
function gate(site: Site, ring: Point2D[], km: number): Route | undefined {
  let best = Infinity;
  let result: Route | undefined;
  const entries = ring.slice(1).flatMap((p, i) => {
    const q = ring[i]!;
    return STREET.axisStations.map((t) => ({ a: mix(p, q, t), p, q }));
  });
  if (ring.length === 1) {
    entries.push({ a: ring[0]!, p: ring[0]!, q: ring[0]! });
  }
  for (const { a, p, q } of entries) {
    for (const host of site.hosts) {
      let b = projectPoint(a, host.a, host.b);
      if (ring.length > 1) {
        // 园墙与主路不平行时折中两侧法向，使入口两侧都能沿街布置建筑。
        const v = projectPoint(b, p, q);
        const tip = { x: 2 * b.x - a.x - (v.x - a.x), y: 2 * b.y - a.y - (v.y - a.y) };
        const t = intersection(a, tip, host.a, host.b);
        if (t !== null) {
          b = mix(a, tip, t);
        }
      }
      const span = distance(a, b);
      if (
        span < STREET.gateM / km ||
        span >= best ||
        !transverse(a, b, p, q) ||
        !transverse(a, b, host.a, host.b)
      ) {
        continue;
      }
      const route: Route = { curve: 'fillet', points: [a, b] };
      if (
        ring.slice(1).some((v, i) => {
          const hit = intersection(a, b, ring[i]!, v);
          return hit !== null && hit > STREET.epsilon;
        }) ||
        !clip(route, site, true).length
      ) {
        continue;
      }
      best = span;
      result = {
        curve: 'fillet',
        points: [mix(a, b, -STREET.epsilon), mix(b, a, -STREET.axisInset)],
      };
    }
  }
  return result;
}

/**
 * 仅为有实测地形、明示为园区且没有区内主次干道的孤立园区寻找进园集散道。
 * 允许走相邻公园与林带，禁止跨越其他功能地块、未规划空地、匝道和水格。
 * @throws 无。
 */
function approach(
  plan: MapPlan,
  site: Site,
  routes: Route[],
  hosts: Host[],
  obstacles: Barrier[],
): { road: RoadFeature; host: Host } | undefined {
  const { zone, data } = site;
  const km = metresPerUnit(plan);
  const id = 'access-' + zone.id;
  if (zone.style !== 'campus' || !data.maskSide || plan.roads.some((r) => r.id === id)) {
    return;
  }
  const rings = routes.filter((r) => closed(r.points));
  const greens = plan.zones.filter((z) => z.category === 'park' || z.category === 'forestry');
  if (!greens.length || !rings.length) {
    return;
  }
  const boundary = rings.flatMap((r) => r.points);
  const clear = (a: Point2D, b: Point2D): boolean => {
    if (obstacles.some((s) => intrudes(a, b, s))) {
      return false;
    }
    // 不能只采样水格中心，绿地间的狭缝甚至可能比单个像元还窄。
    const ts = divisions(a, b, zone, data);
    for (const green of greens) {
      boundaryCuts(a, b, green, ts);
    }
    ts.sort((u, v) => u - v);
    return ts.slice(1).every((t, i) => {
      if (t === ts[i]) {
        return true;
      }
      const p = mix(a, b, (t + ts[i]!) / 2);
      return (
        !data.wet(p) &&
        (pointInPolygon(p, zone.polygon) || greens.some((z) => pointInPolygon(p, z.polygon)))
      );
    });
  };
  let best = STREET.approachM / km;
  let result: { road: RoadFeature; host: Host } | undefined;
  const tryEntry = (host: Host, start: Point2D, end: Point2D, bend?: Point2D): void => {
    const from = bend ?? start;
    const prefix = distance(start, from);
    if (prefix + distance(from, end) >= best) {
      return;
    }
    // 一旦遇到内环即收口，不把外来集散道延伸到内环的另一侧。
    let first = 1;
    for (const { points } of rings) {
      for (let j = 1; j < points.length; j++) {
        const t = intersection(from, end, points[j - 1]!, points[j]!);
        if (t !== null) {
          first = Math.min(first, t);
        }
      }
    }
    const entry = mix(from, end, first);
    if (!clear(from, entry) || (bend && !clear(start, bend))) {
      return;
    }
    const road: RoadFeature = {
      id,
      name: zone.name + '进园集散道',
      tier: 'collector',
      lanes: STANDARD_LANES.collector,
      curve: 'fillet',
      points: [start, entry],
      note: STREET.accessNote,
    };
    if (bend) {
      road.points.splice(1, 0, bend);
      const line = deriveRoadPath(road, plan, new Set());
      if (line.slice(1).some((p, i) => !clear(line[i]!, p))) {
        return;
      }
    }
    best = lengthOf(road.points);
    result = { road, host };
  };
  for (const host of hosts) {
    if (host.road.tier === 'local' || host.road.scenic) {
      continue;
    }
    const steps = Math.ceil((distance(host.a, host.b) * km) / STREET.approachSampleM);
    for (let i = 0; i <= steps; i++) {
      const a = mix(host.a, host.b, i / steps);
      if (!greens.some((z) => pointInPolygon(a, z.polygon))) {
        continue;
      }
      for (const b of boundary) {
        const span = distance(a, b);
        if (span >= best) {
          continue;
        }
        tryEntry(host, a, b);
        const mid = mix(a, b, STREET.approachTurn);
        for (const offset of STREET.approachOffsetsM) {
          const scale = offset / km / span;
          tryEntry(host, a, b, {
            x: mid.x - (b.y - a.y) * scale,
            y: mid.y + (b.x - a.x) * scale,
          });
        }
      }
    }
  }
  return result;
}

/**
 * 仅在内环无横穿轴线时，穿过环内最大可用街块作横向联络。
 * @throws 无。
 */
function campusAxis(ring: Point2D[], routes: Route[], km: number): Route | undefined {
  const links = routes.filter((r) => !closed(r.points) && r.points.length === 2);
  if (
    links.some(
      (r) =>
        ring
          .slice(1)
          .filter((b, i) => intersection(ring[i]!, b, r.points[0]!, r.points[1]!) !== null)
          .length >= 2,
    )
  ) {
    return;
  }
  const { minX, minY, maxX, maxY } = polygonInfo(ring);
  const vertical = maxY - minY > maxX - minX;
  let best = 0;
  let axis: Route | undefined;
  for (let i = 1; i < STREET.axisSamples; i++) {
    const ratio = i / STREET.axisSamples;
    const y = minY + (maxY - minY) * ratio;
    const x = minX + (maxX - minX) * ratio;
    let a = { x, y: minY - STREET.edgeM / km };
    let b = { x, y: maxY + STREET.edgeM / km };
    if (vertical) {
      a = { x: minX - STREET.edgeM / km, y };
      b = { x: maxX + STREET.edgeM / km, y };
    }
    const hits: number[] = [];
    let deviation = 0;
    for (const [i, p] of ring.slice(1).entries()) {
      const q = ring[i]!;
      const t = intersection(a, b, p, q);
      if (t === null) {
        continue;
      }
      const hit = mix(a, b, t);
      if (Math.min(distance(hit, p), distance(hit, q)) * km < STREET.controlGapM) {
        deviation = 1;
        break;
      }
      hits.push(t);
      const dot = (b.x - a.x) * (p.x - q.x) + (b.y - a.y) * (p.y - q.y);
      deviation = Math.max(deviation, Math.abs(dot) / (distance(a, b) * distance(p, q)));
    }
    if (hits.length !== 2 || deviation > STREET.junctionCos) {
      continue;
    }
    const span = Math.abs(hits[1]! - hits[0]!) * distance(a, b);
    if (span * km < STREET.axisMinimumM) {
      continue;
    }
    const width = span * (1 - deviation) * (1 - Math.abs(STREET.midpoint - ratio));
    if (width > best) {
      best = width;
      axis = { curve: 'fillet', points: [a, b] };
    }
  }
  return axis;
}

/**
 * 狭长园区中，等距线可能反复斜切已有干道。把内环收进沿主路定向的
 * 矩形核心，四边均须留在地块中且与经过的干道正交接入。
 * @throws 内环退化时由多边形测量报告。
 */
function campusCore(site: Site, ring: Point2D[], axis: Frame, km: number): Point2D[] {
  const crosses = (points: Point2D[]): boolean =>
    points
      .slice(1)
      .some((p, i) =>
        site.hosts.some(
          ({ a, b }) =>
            intersection(a, b, p, points[i]!) !== null && !transverse(a, b, p, points[i]!),
        ),
      );
  if (!crosses(ring)) {
    return ring;
  }
  const { center } = polygonInfo(ring);
  let angle = axis.angle;
  const cardinal = Math.round(angle / STREET.quarter) * STREET.quarter;
  if (Math.abs(cardinal - angle) < STREET.alignment) {
    angle = cardinal;
  }
  const { at, minX, maxX, minY, maxY } = axes(
    { ...site.zone, polygon: ring },
    { origin: center, angle },
  );
  for (const scale of STREET.coreScales) {
    const x = Math.min(-minX, maxX) * scale;
    const y = Math.min(-minY, maxY) * STREET.coreWidth;
    if (Math.min(x, y) * km * 2 < STREET.axisMinimumM) {
      break;
    }
    const points = [at(-x, -y), at(x, -y), at(x, y), at(-x, y), at(-x, -y)];
    const near = points.some((p) =>
      site.hosts.some(({ a, b }) => distance(p, projectPoint(p, a, b)) < STREET.gateM / km),
    );
    if (!near && !crosses(points) && clip({ points, curve: 'fillet' }, site, true).length) {
      return points;
    }
  }
  return ring;
}

/**
 * 园区用等距内环串联出入口，宽地块才布置双轴，保留开阔的核心场地。
 * @throws 分区退化时由轮廓测量抛出错误。
 */
function campus(site: Site, axis: Frame, km: number): Route[] {
  const { zone, data, obstacles } = site;
  const { at, minX, maxX, minY, maxY } = axes(zone, axis);
  const edge = (p: Point2D): boolean =>
    !pointInPolygon(p, zone.polygon) || data.wet(p) || obstacles.some((s) => intrudes(p, p, s));
  const inset = Math.min(
    STREET.campusM,
    km * Math.min(maxX - minX, maxY - minY) * STREET.campusInset,
  );
  const result: Route[] = offsets(zone, km, edge)
    .rings(inset)
    .filter((q) => lengthOf(q) * km > STREET.campusLoopM)
    .map((points) => ({ curve: 'fillet', points: campusCore(site, points, axis, km) }));
  for (const ring of result.slice()) {
    const crosses = site.hosts.some((h) =>
      ring.points.slice(1).some((p, i) => intersection(ring.points[i]!, p, h.a, h.b) !== null),
    );
    if (!crosses) {
      const link = gate(site, ring.points, km);
      if (link) {
        result.push(link);
      }
    }
  }
  const pitch = STREET.campusAxisM / km;
  const mid = (minY + maxY) / 2;
  let rows = [mid];
  if (maxY - minY > pitch * STREET.axisThreshold) {
    rows = [mid - pitch / 2, mid + pitch / 2];
  }
  // 当干道只贴着围墙时改用横向入园轴，不能留下孤立的内环。
  const setback = inset / km;
  if (minY >= -setback || maxY <= setback) {
    const x = (minX + maxX) / 2;
    result.push({ curve: 'fillet', points: [at(x, minY), at(x, maxY)] });
  } else {
    for (const y of rows) {
      result.push({ curve: 'fillet', points: [at(minX, y), at(maxX, y)] });
    }
  }
  // 原定轴线若斜切环内街块，则重新找近正交的横断面，避免留下细长楔形地。
  const rings = result.filter((r) => closed(r.points));
  const filtered = result.filter((r) => {
    if (closed(r.points)) {
      return true;
    }
    const [a, b] = r.points;
    return rings.every(({ points }) =>
      points
        .slice(1)
        .every(
          (p, i) =>
            intersection(a!, b!, p, points[i]!) === null || transverse(a!, b!, p, points[i]!),
        ),
    );
  });
  const links = filtered.filter((r) => !closed(r.points)).flatMap((r) => clip(r, site));
  for (const ring of rings) {
    const line = campusAxis(ring.points, links, km);
    if (line) {
      filtered.push(line);
    }
  }
  return filtered;
}

/**
 * 沿边界采样探测近岸关系，不以质心距离误判纵深较大的滨海区。
 * @throws 无。
 */
function nearWater(zone: ZoneFeature, km: number, wet: Terrain['wet']): boolean {
  const run = STREET.shorelineM / km;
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
function styleFor(zone: ZoneFeature, coast: boolean): Style {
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
    case 'residential_low':
      return 'organic';
    default:
      if (coast) {
        return 'waterfront';
      }
      return 'grid';
  }
}

interface Barrier extends Segment {
  gap: number;
}

/**
 * 高速、匝道、环岛及立交中心均按实际派生路径留出净空。
 * @throws 无。
 */
function barriers(plan: MapPlan): Barrier[] {
  const geometry = derivePlanGeometry(plan);
  const km = metresPerUnit(plan);
  const result: Barrier[] = [];
  const add = (points: Point2D[], gap: number): void => {
    for (let i = 1; i < points.length; i++) {
      result.push({ a: points[i - 1]!, b: points[i]!, gap });
    }
  };
  for (const road of geometry.roads) {
    if (road.tier === 'highway') {
      add(road.points, STREET.highwayGapM / km);
    }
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
function overlaps(a: Point2D, b: Point2D, c: Point2D, d: Point2D, gap = 0): boolean {
  return (
    Math.max(a.x, b.x) + gap >= Math.min(c.x, d.x) &&
    Math.min(a.x, b.x) - gap <= Math.max(c.x, d.x) &&
    Math.max(a.y, b.y) + gap >= Math.min(c.y, d.y) &&
    Math.min(a.y, b.y) - gap <= Math.max(c.y, d.y)
  );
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
 * 收集凹多边形边界和原始水掩膜的精确穿越参数，避免跨过单格河道。
 * @throws 无。
 */
function divisions(
  a: Point2D,
  b: Point2D,
  zone: ZoneFeature,
  data: Terrain,
  parts: ZoneFeature[] = [zone],
): number[] {
  const values = [0, 1];
  for (const part of parts) {
    boundaryCuts(a, b, part, values);
  }
  if (data.maskSide) {
    for (const key of ['x', 'y'] as const) {
      const left = Math.min(a[key], b[key]);
      const right = Math.max(a[key], b[key]);
      for (const edge of cuts(left, right, data.maskSide).slice(1, -1)) {
        values.push((edge - a[key]) / (b[key] - a[key]));
      }
    }
  }
  if (!data.maskSide || units.side / data.maskSide > STREET.sample) {
    const steps = Math.ceil(distance(a, b) / data.step);
    for (let i = 1; i < steps; i++) {
      values.push(i / steps);
    }
  }
  return values.sort((x, y) => x - y).filter((t, i, list) => i === 0 || t !== list[i - 1]);
}

/**
 * 对线段和净空带求精确最短距离，包含短臂端点和相切情形。
 * @throws 无。
 */
function intrudes(a: Point2D, b: Point2D, { a: c, b: d, gap }: Barrier): boolean {
  return (
    overlaps(a, b, c, d, gap) &&
    (intersection(a, b, c, d) !== null ||
      distance(a, projectPoint(a, c, d)) < gap ||
      distance(b, projectPoint(b, c, d)) < gap ||
      distance(c, projectPoint(c, a, b)) < gap ||
      distance(d, projectPoint(d, a, b)) < gap)
  );
}

interface Site {
  scale: StreetScale;
  style: Style;
  parts: ZoneFeature[];
  bounds: ReturnType<typeof polygonInfo>;
  gap: number;
  zone: ZoneFeature;
  data: Terrain;
  hosts: Host[];
  obstacles: Barrier[];
}

/**
 * 仅连接同一滨水种子拆出的共边面。水平切桥用于表达内孔，不应变成街道终点。
 * @throws 无。
 */
function coastParts(zones: ZoneFeature[]): Map<ZoneFeature, ZoneFeature[]> {
  const byId = new Map(zones.map((z) => [z.id, z]));
  const grouped = new Map<ZoneFeature, ZoneFeature[]>();
  for (const z of zones) {
    let owner = z;
    if (z.style === 'waterfront') {
      const parent = byId.get(z.id.replace(/-\d+$/, ''));
      if (parent?.style === z.style && parent.category === z.category && parent.name === z.name) {
        owner = parent;
      }
    }
    const parts = grouped.get(owner) ?? [];
    parts.push(z);
    grouped.set(owner, parts);
  }
  return grouped;
}

/**
 * 对各面分别判内，保留未规划缺口和真实水域，绝不使用外包矩形代替实际面域。
 * @throws 无。
 */
function inside(site: Site, point: Point2D): boolean {
  return site.parts.some((part) => pointInPolygon(point, part.polygon));
}

/**
 * 裁剪每条折线，保留原始弯道控制点和断开处。末次校验直接复用相同的几何门禁。
 * @throws 无。
 */
function clip(route: Route, site: Site, verify = false): Street[] {
  const { zone, data, hosts, obstacles } = site;
  const result: Street[] = [];
  let points: Point2D[] = [];
  const finish = (): void => {
    if (points.length > 1) {
      result.push({ points, curve: route.curve, zone, links: [] });
    }
    points = [];
  };
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1]!;
    const b = route.points[i]!;
    if (verify && (data.wet(a) || data.wet(b))) {
      return [];
    }
    const span = distance(a, b);
    const limits = obstacles.filter((s) => overlaps(a, b, s.a, s.b, s.gap));
    if (!verify) {
      for (const { a: c, b: d, road } of hosts) {
        // 环路可以沿既有干道绕行，但保留旧支路时不能在其上重复铺路。
        if (route.curve === 'fillet' && closed(route.points) && road.tier !== 'local') {
          continue;
        }
        if (
          (site.style === 'organic' || site.style === 'waterfront') &&
          !transverse(a, b, c, d) &&
          intersection(a, b, c, d) !== null
        ) {
          limits.push({ a: c, b: d, gap: site.gap });
          continue;
        }
        const dot = (b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y);
        if (
          overlaps(a, b, c, d, site.gap) &&
          Math.abs(dot) > STREET.parallelCos * span * distance(c, d)
        ) {
          limits.push({ a: c, b: d, gap: site.gap });
        }
      }
    }
    const ts = divisions(a, b, zone, data, site.parts);
    let start: Point2D | undefined;
    let p = a;
    for (const t of ts.slice(1)) {
      const q = mix(a, b, t);
      const mid = mix(p, q, STREET.midpoint);
      const clear = inside(site, mid) && !data.wet(mid) && !limits.some((s) => intrudes(p, q, s));
      if (clear) {
        start ??= p;
      } else {
        if (verify) {
          return [];
        }
        if (start) {
          if (!points.length) {
            points.push(start);
          }
          points.push(p);
        }
        finish();
        start = undefined;
      }
      p = q;
    }
    if (start) {
      if (!points.length) {
        points.push(start);
      }
      points.push(b);
    }
  }
  finish();
  // 闭环穿过障碍时，首尾两段仍是一条连续街道。
  const first = result[0];
  const last = result[result.length - 1];
  if (
    first &&
    last &&
    first !== last &&
    distance(first.points[0]!, last.points[last.points.length - 1]!) < STREET.epsilon
  ) {
    first.points = [...last.points.slice(0, -1), ...first.points];
    result.pop();
  }
  return result;
}

interface Leg extends Segment {
  index: number;
  owner: Street | Host;
}

/**
 * 分带查找交点，以原始段号和段内比例排序，曲线回折时也能保持沿程次序。
 * @throws 无。
 */
function linkStreets(streets: Street[], hosts: Host[]): void {
  const bands = new Map<number, Leg[]>();
  const band = (y: number): number => Math.floor(y / STREET.band);
  const add = (leg: Leg): void => {
    const { a, b, owner, index } = leg;
    const first = band(Math.min(a.y, b.y));
    const end = band(Math.max(a.y, b.y));
    for (let row = first; row <= end; row++) {
      const list = bands.get(row) ?? [];
      if ('links' in owner) {
        for (const other of list) {
          if (
            other.owner !== owner &&
            Math.max(first, band(Math.min(other.a.y, other.b.y))) === row
          ) {
            connect(owner, index, a, b, other);
          }
        }
      }
      list.push(leg);
      bands.set(row, list);
    }
  };
  for (const host of hosts) {
    add({ ...host, owner: host });
  }
  for (const owner of streets) {
    for (let i = 1; i < owner.points.length; i++) {
      add({ a: owner.points[i - 1]!, b: owner.points[i]!, index: i - 1, owner });
    }
  }
}

/**
 * 同一交点在两条路上复用精确坐标，优先保留已有控制点。
 * @throws 无。
 */
function connect(street: Street, index: number, a: Point2D, b: Point2D, other: Leg): void {
  if (!overlaps(a, b, other.a, other.b)) {
    return;
  }
  const t = intersection(a, b, other.a, other.b);
  if (t === null) {
    return;
  }
  const hit = mix(a, b, t);
  const point = [other.a, other.b, a, b].find((p) => distance(p, hit) < STREET.epsilon) ?? {
    x: round(hit.x),
    y: round(hit.y),
  };
  street.links.push({ point, station: index + t, other: other.owner });
  if ('links' in other.owner) {
    const u = distance(other.a, hit) / distance(other.a, other.b);
    other.owner.links.push({ point, station: other.index + u, other: street });
  }
}

/**
 * 开放街道只保留首末有效交点之间的控制点。闭环从真实路口开闭，使接缝也可编辑。
 * @throws 无。
 */
function trimmed(s: Street, km: number): Point2D[] {
  const { points, links } = s;
  if (!links.length) {
    return [];
  }
  const closed = distance(points[0]!, points[points.length - 1]!) < STREET.epsilon;
  const nodes = points
    .map((point, station) => ({ point, station }))
    .filter(
      (n) =>
        !links.some(
          (l) =>
            Math.abs(n.station - l.station) <= 1 &&
            distance(l.point, n.point) < STREET.controlGapM / km,
        ),
    );
  nodes.push(...links);
  nodes.sort((a, b) => a.station - b.station);
  const start = nodes.indexOf(links[0]!);
  let row = nodes.slice(start, nodes.indexOf(links[links.length - 1]!) + 1);
  if (closed) {
    row = nodes.slice(start).concat(nodes.slice(0, start), links[0]!);
  }
  const path: Point2D[] = [];
  for (const { point } of row) {
    if (!path.length || distance(point, path[path.length - 1]!) >= STREET.epsilon) {
      path.push(point);
    }
  }
  return path;
}

/**
 * 比较最终样条路口两侧的切向。海湾内侧法线会汇聚，优先保留连续弧线，
 * 其余冲突保留较长者；剔除后重新裁到仍有效的首末接点。
 * @throws 无。
 */
function pruneCorners(active: Set<Street>, sampled: Map<Street, Point2D[]>): boolean {
  const arms = new Map<string, { street: Street; end: Point2D }[]>();
  const lengths = new Map([...active].map((s) => [s, lengthOf(sampled.get(s)!)]));
  const rejected = new Set<Street>();
  const add = (street: Street, p: Point2D, end: Point2D): void => {
    const key = p.x + ',' + p.y;
    const list = arms.get(key) ?? [];
    for (const arm of list) {
      const other = arm.street;
      if (
        other === street ||
        rejected.has(other) ||
        transverse(p, end, p, arm.end, STREET.localCos)
      ) {
        continue;
      }
      const longer = street.curve === other.curve && lengths.get(street)! > lengths.get(other)!;
      if (longer || (street.curve === 'spline' && other.curve !== 'spline')) {
        rejected.add(other);
      } else {
        rejected.add(street);
        return;
      }
    }
    list.push({ street, end });
    arms.set(key, list);
  };
  for (const street of active) {
    const line = sampled.get(street)!;
    for (let i = 1; i < line.length && !rejected.has(street); i++) {
      add(street, line[i - 1]!, line[i]!);
      add(street, line[i]!, line[i - 1]!);
    }
  }
  for (const street of rejected) {
    active.delete(street);
  }
  return rejected.size > 0;
}

/**
 * 反复剔除断头、过短和插值后越界的街道，再从既有道路遍历，排除整组孤立环路。
 * @throws 无。
 */
function connected(
  plan: MapPlan,
  site: Site,
  streets: Street[],
  minimum: number,
): Map<Street, Point2D[]> {
  linkStreets(streets, site.hosts);
  const active = new Set(streets);
  const paths = new Map<Street, Point2D[]>();
  const lines = new Map<Street, Point2D[]>();
  for (const s of streets) {
    s.links.sort((a, b) => a.station - b.station);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of active) {
      const links = s.links.filter((l) => 'road' in l.other || active.has(l.other));
      if (paths.has(s) && links.length === s.links.length) {
        continue;
      }
      s.links = links;
      const path = trimmed(s, plan.mapSizeKm);
      const length = lengthOf(path);
      const shared = new Set(links.map((l) => l.point.x + ',' + l.point.y));
      const road = localStreet('', '', path);
      road.curve = s.curve;
      // 两个路口之间若连一个弯道控制点都没剩下，就不能构成沿岸弧线。
      const hasArc =
        s.curve !== 'spline' ||
        (path.length >= STREET.arcControls &&
          (site.style !== 'waterfront' || length * plan.mapSizeKm >= STREET.frontageM));
      const sampled = deriveRoadPath(road, plan, shared);
      if (
        hasArc &&
        length >= minimum &&
        validPath(path, false) &&
        validPath(sampled, false) &&
        clip({ curve: s.curve, points: sampled }, site, true).length
      ) {
        paths.set(s, path);
        lines.set(s, sampled);
      } else {
        active.delete(s);
        changed = true;
      }
    }
    if (!changed && (site.style === 'waterfront' || site.style === 'organic')) {
      changed = pruneCorners(active, lines);
    }
  }
  const reached = new Set([...active].filter((s) => s.links.some((l) => 'road' in l.other)));
  for (const s of reached) {
    for (const { other } of s.links) {
      if ('links' in other && active.has(other)) {
        reached.add(other);
      }
    }
  }
  return new Map(streets.filter((s) => reached.has(s)).map((s) => [s, paths.get(s)!]));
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

/**
 * 在局部骨架上选择风貌并生成候选街道，所有形态共享同一套净空与拓扑检查。
 * @throws 分区无有效面积时抛出错误。
 */
function layout(site: Site, style: Style, coast: boolean, km: number): Route[] {
  const { zone, data, hosts } = site;
  // 重跑时旧接点已把干道切成多段，只在主轴投票时合并共线段，不改动用户的控制点。
  const skeleton = [...new Set(hosts.map((h) => h.road))].filter((r) => r.tier !== 'local');
  const axis = frame(
    zone,
    skeleton.flatMap((road) =>
      segments({ ...road, points: simplifyRoad(road.points, STREET.epsilon) }),
    ),
  );
  switch (style) {
    case 'grid':
      return grid(zone, axis, km, site.scale);
    case 'organic':
      return garden(zone, axis, km, data.height, site.scale);
    case 'campus':
      return campus(site, axis, km);
    case 'waterfront':
      if (coast) {
        return waterfront(site, km, data.wet);
      }
      return waterfront(site, km);
  }
}

/**
 * 重建前撤下上轮生成的支路及其写回干道的共线插点。保留弯点和其他骨架路口，
 * 否则同一条干道被切成不同长度后，近距筛选会在第二轮改变结果。
 * @throws 无。
 */
function skeletonRoads(plan: MapPlan): RoadFeature[] {
  const inserted = new Set<string>();
  const key = (p: Point2D): string => p.x + ',' + p.y;
  const skeleton = plan.roads.filter((road) => {
    if (
      road.tier === 'collector' &&
      road.id.startsWith('access-') &&
      road.note === STREET.accessNote
    ) {
      inserted.add(key(road.points[0]!));
      return false;
    }
    if (road.tier !== 'local') {
      return true;
    }
    if (road.id.startsWith('local-')) {
      for (const p of road.points) {
        inserted.add(key(p));
      }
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
    const points = road.points.filter((p, i, line) => {
      if (!i || i === line.length - 1 || !inserted.has(key(p))) {
        return true;
      }
      return distance(p, projectPoint(p, line[i - 1]!, line[i + 1]!)) > STREET.epsilon;
    });
    return { ...road, points };
  });
}

/**
 * 按真实米制间距为工程或单独方案生路，不改输入。roads 仅含新增街道，
 * updatedPlan 同时包含骨架上双向写回的接点，stats 只统计通过门禁的街道。
 * @throws 原始测绘数据损坏、分区退化或最小长度无效时抛出错误。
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
  const plan = { ...source };
  if (options.replaceExisting !== false) {
    plan.roads = skeletonRoads(source);
  }
  const km = metresPerUnit(plan);
  const scale = GAME_STREETS[plan.gameVersion];
  const gap = scale.parallelGapM / km;
  const data = terrain(project, km, options.terrainKind);
  const hosts = plan.roads
    .filter((r) => r.tier !== 'highway' && (!r.grade || r.grade === 'ground'))
    .flatMap(segments);
  const obstacles = barriers(plan);
  const added = new Map<RoadFeature, Map<number, Point2D[]>>();
  const ids = new Set(
    [
      ...plan.roads,
      ...plan.zones,
      ...plan.interchanges,
      ...plan.transit,
      ...plan.notes,
      ...(plan.landmarks ?? []),
    ].map((r) => r.id),
  );
  const roads: RoadFeature[] = [];
  const collectors: RoadFeature[] = [];
  // 保留模式下已生成的整组街道不再二次布设，手绘支路仍可作为接入骨架。
  const retained = new Set(
    plan.roads.filter((r) => r.tier === 'local').map((r) => r.id.replace(/-\d+$/, '')),
  );
  const stats: StreetStats = {
    generated: 0,
    byStyle: {
      grid: 0,
      waterfront: 0,
      organic: 0,
      campus: 0,
    },
    byZone: [],
  };
  for (const [zone, parts] of coastParts(plan.zones)) {
    if (!scale.pitchM[zone.category]) {
      continue;
    }
    const bounds = polygonInfo(zone.polygon);
    for (const part of parts) {
      if (part === zone) {
        continue;
      }
      const box = polygonInfo(part.polygon);
      bounds.area += box.area;
      bounds.minX = Math.min(bounds.minX, box.minX);
      bounds.maxX = Math.max(bounds.maxX, box.maxX);
      bounds.minY = Math.min(bounds.minY, box.minY);
      bounds.maxY = Math.max(bounds.maxY, box.maxY);
    }
    const { minX, minY, maxX, maxY } = bounds;
    const lo = { x: minX, y: minY };
    const hi = { x: maxX, y: maxY };
    const coast = parts.some((part) => nearWater(part, km, data.wet));
    const style = styleFor(zone, coast);
    const site: Site = {
      style,
      parts,
      bounds,
      gap,
      scale,
      zone,
      data,
      hosts: hosts.filter((s) => overlaps(lo, hi, s.a, s.b, gap)),
      obstacles: obstacles.filter((s) => overlaps(lo, hi, s.a, s.b, s.gap)),
    };
    const count: StreetStats['byZone'][number] = {
      id: zone.id,
      name: zone.name,
      style,
      generated: 0,
    };
    if (parts.length > 1) {
      count.partIds = parts.map((part) => part.id);
    }
    stats.byZone.push(count);
    if (
      parts.some((part) => retained.has('local-' + part.id)) ||
      (!site.hosts.length && style !== 'campus')
    ) {
      continue;
    }
    const routes = layout(site, style, coast, km);
    const candidates = routes.flatMap((route) => clip(route, site));
    const threshold = options.minimumLength ?? scale.minimumM / km;
    let paths = connected(plan, site, candidates, threshold);
    if (!paths.size && style === 'campus') {
      const access = approach(plan, site, routes, hosts, obstacles);
      if (access) {
        const { host, road } = access;
        site.hosts.push(...segments(road));
        paths = connected(
          plan,
          site,
          routes.flatMap((r) => clip(r, site)),
          threshold,
        );
        if (paths.size) {
          collectors.push(road);
          const entries = added.get(host.road) ?? new Map<number, Point2D[]>();
          const point = road.points[0]!;
          if (
            distance(point, host.a) > STREET.epsilon &&
            distance(point, host.b) > STREET.epsilon
          ) {
            entries.set(host.index, [...(entries.get(host.index) ?? []), point]);
            added.set(host.road, entries);
          }
        }
      }
    }
    const skinny = !coast && Math.min(maxX - minX, maxY - minY) * km < STREET.skinnyM;
    if (
      style === 'waterfront' &&
      (skinny ||
        ![...paths].some(
          ([s, q]) => s.curve === 'spline' && lengthOf(q) * km >= STREET.coastLengthM,
        ))
    ) {
      // 自然岸线上的首末观景路可能刚好遇到缺口，改从弧上可达的最近节点回接。
      if (coast) {
        const links: Street[] = [];
        for (const s of candidates) {
          s.links = [];
          if (s.curve !== 'spline' || lengthOf(s.points) * km < STREET.coastLengthM) {
            continue;
          }
          for (const row of [s.points, s.points.slice().reverse()]) {
            // 从岸线裁剪端沿弧内退，避免在相邻片区的共边上留下半个路口。
            const span = distance(row[0]!, row[1]!);
            const end = mix(
              row[0]!,
              row[1]!,
              Math.min(STREET.midpoint, STREET.controlGapM / km / span),
            );
            const access = gate(site, [end], km);
            if (access && lengthOf(access.points) * km < STREET.gateSearchM) {
              links.push(...clip(access, site));
            }
          }
        }
        paths = connected(plan, site, [...candidates, ...links], threshold);
      }
      const strip = coastalStrip(site, km).flatMap((r) => clip(r, site));
      for (const street of strip) {
        landings(site, street, km);
      }
      const inland = connected(plan, site, strip, threshold);
      const span = Math.max(maxX - minX, maxY - minY);
      const follows = [...paths].some(
        ([s, q]) => s.curve === 'spline' && lengthOf(q) >= span * STREET.contourFraction,
      );
      if ((skinny && inland.size) || (!follows && inland.size > paths.size)) {
        paths = inland;
      }
    }
    const businessPark =
      style === 'campus' && (zone.category === 'industrial' || zone.category === 'office');
    if (
      (paths.size <= STREET.sparseCount || businessPark) &&
      zone.category !== 'university' &&
      site.hosts.length
    ) {
      // 园区保留出入口与内环，在环内按实际用途加密。其余稀疏片区试排居中的正交街坊。
      const alternate = { ...site, style: 'grid' as const };
      const axis = longAxis(zone);
      let rows: Route[] = [];
      if (businessPark && paths.size) {
        for (const [street, line] of paths) {
          if (closed(line)) {
            rows.push(...grid({ ...zone, polygon: line }, axis, km, scale, true));
          }
          if (closed(line) || street.links.some((link) => 'road' in link.other)) {
            rows.push(street);
          }
        }
      } else {
        rows = grid(zone, axis, km, scale, true);
      }
      const extra = connected(
        plan,
        alternate,
        rows.flatMap((r) => clip(r, alternate)),
        threshold,
      );
      if (extra.size > paths.size) {
        paths = extra;
      }
    }
    let index = 0;
    for (const [street, points] of paths) {
      let id: string;
      do {
        id = 'local-' + zone.id + '-' + ++index;
      } while (ids.has(id));
      ids.add(id);
      const road = localStreet(id, zone.name + '支路' + index, points);
      road.curve = street.curve;
      roads.push(road);
      for (const { point, other } of street.links) {
        if ('road' in other && point !== other.a && point !== other.b) {
          const entries = added.get(other.road) ?? new Map<number, Point2D[]>();
          const list = entries.get(other.index) ?? [];
          list.push(point);
          entries.set(other.index, list);
          added.set(other.road, entries);
        }
      }
    }
    count.generated = paths.size;
    stats.byStyle[style] += paths.size;
  }
  stats.generated = roads.length;
  if (collectors.length) {
    stats.accessCollectors = collectors.map((r) => r.id);
  }
  const updatedPlan = {
    ...plan,
    roads: [...plan.roads.concat(collectors).map((r) => splitRoad(r, added.get(r))), ...roads],
  };
  return { roads, updatedPlan, stats };
}
