import type { GameVersion, InterchangeNode, Point2D, RoadFeature } from '../types/planner';
import type { DerivedRoad } from './plan-geometry';

/**
 * 与尺寸无关的立交常量：角度、比例、层号，以及三维白模展示用的竖向尺寸。
 * 一切有物理长度含义的平面参数都在 `JUNCTION_LAYOUT_M` / `JUNCTION_ROADWAY_M` 中以米给出。
 */
export const JUNCTION = Object.freeze({
  levelHeight: 14,
  maxDeckDepth: 3.4,
  minClearance: 9.5,
  tolerance: 0.5,
  epsilon: 1e-6,
  throughAngle: Math.PI / 2,
  minAngle: Math.PI / 7,
  maxAngle: (Math.PI * 6) / 7,
  rampInset: 0.48,
  minimumOffset: 0.18,
  roadReserve: 0.92,
  outerApproach: 0.38,
  diamondBend: 0.32,
  outerBend: 0.43,
  bendCosine: Math.cos(Math.PI / 6),
  leftBend: 0.36,
  leftHandle: 0.25,
  loopStep: Math.PI / 24,
  ringSteps: 96,
  entryRun: 1.67,
  slipRun: 3.55,
  entryAngle: Math.PI / 5,
  entrySector: 0.34,
  entryHandle: 0.4,
  ringHandle: 0.43,
  tangentLimit: 0.75,
  armLimit: 4,
  yArms: 3,
  turbineTwist: Math.PI / 10,
  turbineHandle: 0.32,
  turbineApproach: 0.42,
  turbineReserve: 0.18,
  yReserve: 0.32,
  yHandle: 0.36,
  oppositePeriod: 2,
  layerMain: 1,
  layerLow: 2,
  layerHigh: 3,
});

/**
 * 标准档立交的平面布局长度（米），随紧凑 / 标准 / 舒展档位同比伸缩。
 * 校准依据：二代菱形实测约 393×340 m，初代工坊喇叭 416×280 m、涡轮 688×688 m、
 * 紧凑四向 464×464 m。数值是起步设计目标，最终以曲率、坡度检查和实机描红为准。
 */
export const JUNCTION_LAYOUT_M = Object.freeze({
  maxSpan: 240,
  minRun: 80,
  mergeGap: 60,
  directRun: 200,
  outerRun: 260,
  outerClearance: 24,
  diamondRun: 150,
  diamondExit: 60,
  leftRun: 360,
  trumpetRun: 220,
  bendRun: 260,
  leftApex: 42,
  semiApex: 44,
  leafRadius: 55,
  trumpetRadius: 65,
  maxLoopReach: 190,
  roundRadius: 70,
  minRoundRadius: 32,
  turbineRadius: 56,
  yRadius: 104,
});

/**
 * 不随档位伸缩的路面尺寸（米）：单车道匝道 8 m、双车道环道 16 m，以及采样步长与安全下限。
 */
export const JUNCTION_ROADWAY_M = Object.freeze({
  rampWidth: 8,
  ringWidth: 16,
  islandMargin: 4,
  curveStep: 8,
  tangentStub: 2,
  minRadius: 30,
});

/** 紧凑 / 标准 / 舒展三档的平面伸缩系数。 */
export const JUNCTION_SIZE = Object.freeze({
  compact: 0.8,
  standard: 1,
  loose: 1.25,
});

/**
 * 施工复核阈值：普通匝道最大纵坡 8%，跨线层差二代按 10 m、初代按 12 m 起算，
 * 匝道中心线最小转弯半径低于 `JUNCTION_ROADWAY_M.minRadius` 时提示改型或放大。
 */
export const JUNCTION_CHECK = Object.freeze({
  maxGrade: 0.08,
  levelRiseM: Object.freeze<Record<GameVersion, number>>({
    cs2: 10,
    cs1: 12,
  }),
  radiusSampleM: 4,
});

/** 已换算成规划单位的立交尺寸。 */
export type JunctionSize = Record<
  keyof typeof JUNCTION_LAYOUT_M | keyof typeof JUNCTION_ROADWAY_M,
  number
>;

/** 生成立交需要的图幅比例与游戏代际。 */
export interface JunctionScale {
  metresPerUnit: number;
  game: GameVersion;
}

/**
 * 按档位与图幅比例把米制参数换算成规划单位。
 * @throws 无。未知档位按标准档处理由 schema 保证不会出现。
 */
export function junctionSize(
  node: Pick<InterchangeNode, 'size'>,
  metresPerUnit: number,
): JunctionSize {
  const factor = JUNCTION_SIZE[node.size ?? 'standard'];
  const size = {} as JunctionSize;
  for (const [key, metres] of Object.entries(JUNCTION_LAYOUT_M)) {
    size[key as keyof JunctionSize] = (metres * factor) / metresPerUnit;
  }
  for (const [key, metres] of Object.entries(JUNCTION_ROADWAY_M)) {
    size[key as keyof JunctionSize] = metres / metresPerUnit;
  }
  return size;
}

const TIER = Object.freeze({
  highway: 3,
  arterial: 2,
  collector: 1,
  local: 0,
});

export interface Arm {
  road: DerivedRoad;
  roadId: string;
  tier: RoadFeature['tier'];
  width: number;
  dir: Point2D;
  angle: number;
  sign: number;
  availableLength: number;
  anchorDistance: number;
  layer: number;
  cut: number;
}

export interface Port extends Point2D {
  roadId?: string;
  anchorDistance?: number;
  station: number;
  side: number;
  dir: Point2D;
  layer: number;
}

export interface RampPoint extends Point2D {
  distance: number;
}

export interface Ramp {
  kind: 'diamond' | 'direct' | 'loop' | 'semi' | 'flyover' | 'entry';
  from: Port;
  to: Port;
  layer: number;
  width: number;
  points: RampPoint[];
}

export interface Ring {
  radius: number;
  width: number;
  islandRadius: number;
  points: RampPoint[];
}

export interface Junction {
  node: InterchangeNode;
  arms: Arm[];
  main: Arm[];
  branches: Arm[];
  ramps: Ramp[];
  ring?: Ring;
  diagnostics: string[];
  /** 施工复核提示：已成型但曲率或纵坡不达标，需要放大、改型或实机复核。 */
  checks: string[];
  /** 本立交换算到规划单位后的尺寸。 */
  size: JunctionSize;
  /** 平面外包框（米），只统计匝道与环道中心线。无匝道时为 0。 */
  footprintM: { width: number; height: number };
  /** 全部匝道中心线的最小转弯半径（米），无匝道时为 Infinity。 */
  minRadiusM: number;
}

export interface Section {
  start: number;
  end: number;
  layer: number;
  points: Point2D[];
}

const gap = (a: Point2D, b: Point2D): number => Math.hypot(b.x - a.x, b.y - a.y);
const dot = (a: Point2D, b: Point2D): number => a.x * b.x + a.y * b.y;
const cross = (a: Point2D, b: Point2D): number => a.x * b.y - a.y * b.x;
const normal = (v: Point2D): Point2D => ({ x: -v.y, y: v.x });
const scale = (v: Point2D, s: number): Point2D => ({ x: v.x * s, y: v.y * s });
const move = (a: Point2D, v: Point2D, d: number): Point2D => ({
  x: a.x + v.x * d,
  y: a.y + v.y * d,
});
const vector = (a: Point2D, b: Point2D): Point2D => ({ x: b.x - a.x, y: b.y - a.y });
const unit = (v: Point2D): Point2D =>
  scale(v, 1 / Math.max(JUNCTION.epsilon, Math.hypot(v.x, v.y)));
const polar = (angle: number): Point2D => ({ x: Math.cos(angle), y: Math.sin(angle) });
const lengthOf = (road: DerivedRoad): number => road.points[road.points.length - 1]?.distance ?? 0;

/**
 * 二分定位真实弦段。恰好命中硬角时，按行驶方向选择出发段，不能跨角取平均切线。
 * @throws 无。调用方只传入至少两点的非退化道路。
 */
function locate(
  road: DerivedRoad,
  station: number,
  sign: number,
): { point: Point2D; dir: Point2D } {
  const { points } = road;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const d = points[mid]!.distance;
    if (d < station || (sign > 0 && d === station)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const a = points[lo]!;
  const b = points[hi]!;
  const dir = unit(vector(a, b));
  return {
    point: move(a, dir, station - a.distance),
    dir: scale(dir, sign),
  };
}

/**
 * 每条道路仅取最近投影。中段拆成两臂，端点只向有路的一侧延伸，闭环接缝取首尾两臂。
 * @throws 无。投影超出容差或退化时返回空数组。
 */
function approaches(node: InterchangeNode, road: DerivedRoad): Arm[] {
  const { points } = road;
  const total = lengthOf(road);
  if (total <= JUNCTION.epsilon) {
    return [];
  }
  let closest = Infinity;
  let station = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const dir = unit(vector(a, b));
    const t = Math.max(0, Math.min(b.distance - a.distance, dot(vector(a, node.position), dir)));
    const d = gap(node.position, move(a, dir, t));
    if (d < closest) {
      closest = d;
      station = a.distance + t;
      if (t <= JUNCTION.epsilon) {
        station = a.distance;
      } else if (b.distance - station <= JUNCTION.epsilon) {
        station = b.distance;
      }
    }
  }
  if (closest > JUNCTION.tolerance) {
    return [];
  }
  const arms: Arm[] = [];
  const closed = gap(points[0]!, points[points.length - 1]!) < JUNCTION.epsilon;
  for (const sign of [-1, 1]) {
    let anchorDistance = station;
    if (closed && station === 0 && sign < 0) {
      anchorDistance = total;
    }
    if (closed && station === total && sign > 0) {
      anchorDistance = 0;
    }
    let availableLength = anchorDistance;
    if (sign > 0) {
      availableLength = total - anchorDistance;
    }
    if (closed) {
      availableLength = Math.min(availableLength, total / 2);
    }
    if (availableLength <= JUNCTION.epsilon) {
      continue;
    }
    const { dir } = locate(road, anchorDistance, sign);
    arms.push({
      road,
      roadId: road.id,
      tier: road.tier,
      width: road.physicalWidth,
      dir,
      angle: Math.atan2(dir.y, dir.x),
      sign,
      availableLength,
      anchorDistance,
      layer: 0,
      cut: 0,
    });
  }
  return arms;
}

/**
 * 优先保留同一条路线上的贯通关系，再比较等级和反向程度，避免把同侧支路拼成主线。
 * @throws 无。没有可辨认的贯通对时返回空数组。
 */
function mainPair(arms: Arm[]): Arm[] {
  let best: Arm[] = [];
  let sameRoad = false;
  let rank = -Infinity;
  for (const [i, a] of arms.entries()) {
    for (const b of arms.slice(i + 1)) {
      const cosine = dot(a.dir, b.dir);
      if (cosine > Math.cos(JUNCTION.throughAngle) + JUNCTION.epsilon) {
        continue;
      }
      const same = a.roadId === b.roadId;
      const score = TIER[a.tier] + TIER[b.tier] - cosine;
      if ((sameRoad && !same) || (same === sameRoad && score <= rank)) {
        continue;
      }
      sameRoad = same;
      rank = score;
      best = [a, b];
    }
  }
  return best;
}

/**
 * 沿真实中心线外移至分合流里程，向车道边缘偏移并保留一小段路幅重合。
 * side 按原道路里程增长方向记录，供护栏开口使用。
 * @throws 无。
 */
function port(arm: Arm, run: number, side: number, travel: number, s: JunctionSize): Port {
  const distance = Math.min(run, arm.availableLength * JUNCTION.roadReserve);
  const station = arm.anchorDistance + arm.sign * distance;
  const { point, dir } = locate(arm.road, station, arm.sign);
  const inset = offset(arm, s);
  return {
    ...move(point, normal(dir), side * inset),
    dir: scale(dir, travel),
    roadId: arm.roadId,
    anchorDistance: arm.anchorDistance,
    station,
    side: side * arm.sign,
    layer: arm.layer,
  };
}

/**
 * 窄集散道的边缘偏移仍须为正，否则环岛入口与出口会对调。
 * @throws 无。
 */
function offset(arm: Arm, s: JunctionSize): number {
  return Math.max(
    arm.width * JUNCTION.minimumOffset,
    arm.width / 2 - s.rampWidth * JUNCTION.rampInset,
  );
}

/**
 * 在两端保留真实切线上的短弦，使离散采样的首末切向也与合流方向严格一致。
 * @throws 无。
 */
function bezier(a: Port, b: Port, first: number, last: number, s: JunctionSize): Point2D[] {
  const stub = Math.min(s.tangentStub, first / 2, last / 2);
  const start = move(a, a.dir, stub);
  const end = move(b, b.dir, -stub);
  const u = move(a, a.dir, first);
  const v = move(b, b.dir, -last);
  const steps = Math.ceil((first + gap(u, v) + last) / s.curveStep);
  const points: Point2D[] = [a, start];
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const s = 1 - t;
    const coord = (key: 'x' | 'y'): number =>
      s ** 3 * start[key] + 3 * s * s * t * u[key] + 3 * s * t * t * v[key] + t ** 3 * end[key];
    points.push({ x: coord('x'), y: coord('y') });
  }
  points.push(end, b);
  return points;
}

/**
 * 重新累计匝道实际里程，去掉多段曲线的共用接缝。
 * @throws 无。
 */
function measure(points: Point2D[]): RampPoint[] {
  const path: RampPoint[] = [];
  for (const p of points) {
    const previous = path[path.length - 1];
    let distance = 0;
    if (previous) {
      const delta = gap(previous, p);
      if (delta < JUNCTION.epsilon) {
        continue;
      }
      distance = previous.distance + delta;
    }
    path.push({ x: p.x, y: p.y, distance });
  }
  return path;
}

/**
 * 汇总平面匝道。起终点层级单独保存，飞跃层只表示跨线区的目标层。
 * @throws 无。
 */
function ramp(
  kind: Ramp['kind'],
  from: Port,
  to: Port,
  points: Point2D[],
  layer: number,
  s: JunctionSize,
): Ramp {
  return {
    kind,
    from,
    to,
    points: measure(points),
    layer,
    width: s.rampWidth,
  };
}

/**
 * 菱形使用两处靠近中心的次路接入口，外侧直转则把分合流点推到回转环以外。
 * @throws 无。
 */
function direct(
  a: Arm,
  b: Arm,
  side: number,
  diamond: boolean,
  s: JunctionSize,
  loop?: Ramp,
): Ramp {
  // 短臂上若仅按端点裁剪，外侧右转和定向飞跃会占用同一个出入口。
  const beforeSplit = (arm: Arm, target: number): number =>
    Math.min(target, Math.max(s.minRun, arm.availableLength * JUNCTION.roadReserve - s.mergeGap));
  let run = beforeSplit(a, s.directRun);
  let exit = beforeSplit(b, s.directRun);
  let bend: number = JUNCTION.outerBend;
  let kind: Ramp['kind'] = 'direct';
  if (diamond) {
    run = s.diamondRun;
    exit = s.diamondExit;
    bend = JUNCTION.diamondBend;
    kind = 'diamond';
  }
  if (loop) {
    run = s.outerRun;
    exit = beforeSplit(b, s.outerRun);
  }
  const from = port(a, run, side, -1, s);
  const to = port(b, exit, -side, 1, s);
  if (loop) {
    // 外侧集散道必须包住回转环。直接连两个路缘会切穿叶片，尤其在钝角象限。
    const apex = loop.points[Math.floor(loop.points.length / 2)]!;
    const axis = unit(move(a.dir, b.dir, 1));
    const mid: Port = {
      ...move(apex, axis, s.outerClearance),
      dir: unit(vector(a.dir, b.dir)),
      station: 0,
      side: 0,
      layer: 0,
    };
    const first = gap(from, mid) * JUNCTION.outerApproach;
    const last = gap(mid, to) * JUNCTION.outerApproach;
    const points = bezier(from, mid, first, first, s);
    points.push(...bezier(mid, to, last, last, s));
    return ramp(kind, from, to, points, Math.max(a.layer, b.layer), s);
  }
  const d = gap(from, to) * bend;
  return ramp(kind, from, to, bezier(from, to, d, d, s), Math.max(a.layer, b.layer), s);
}

/**
 * 求两条路缘内移一个回转半径后的交点。斜交时切距随夹角变化，弯道再按实际
 * 分合流切线修正圆弧首尾，不能把整片叶子塞到一段三次曲线里。
 * @throws 无。象限空间不足时省略该回转环。
 */
function leaf(a: Arm, b: Arm, side: number, trumpet: boolean, s: JunctionSize): Ramp | undefined {
  let target: number = s.leafRadius;
  if (trumpet) {
    target = s.trumpetRadius;
  }
  const angle = Math.acos(Math.min(1, Math.max(-1, dot(a.dir, b.dir))));
  const wa = offset(a, s);
  const wb = offset(b, s);
  // 回转环沿每条臂最远伸至「切距 + 半径」。短臂须再让出外侧匝道的过渡空间，
  // 直接把切点裁到道路末端会使外侧匝道反向穿过叶片。
  const sin = Math.sin(angle);
  const cot = 1 / Math.tan(angle / 2);
  const reach =
    Math.min(a.availableLength, b.availableLength) * JUNCTION.roadReserve -
    s.mergeGap -
    s.outerClearance;
  const base = Math.max(wb + wa * Math.cos(angle), wa + wb * Math.cos(angle)) / sin;
  const radius = Math.min(target, (s.maxLoopReach - base) / cot, (reach - base) / (1 + cot));
  if (radius < s.minRadius) {
    return;
  }
  const runA = (wb + radius + (wa + radius) * Math.cos(angle)) / sin;
  const runB = (wa + radius + (wb + radius) * Math.cos(angle)) / sin;
  if (Math.min(runA, runB) <= s.tangentStub) {
    return;
  }
  const from = port(a, runA, side, 1, s);
  const to = port(b, runB, -side, -1, s);
  const center = move(from, normal(from.dir), side * radius);
  const start = Math.atan2(from.y - center.y, from.x - center.x);
  const sweep = side * (Math.PI + angle);
  const count = Math.ceil(Math.abs(sweep) / JUNCTION.loopStep);
  const delta = vector(move(center, polar(start + sweep), radius), to);
  const points: Point2D[] = [from, move(from, from.dir, s.tangentStub)];
  for (let i = 1; i < count; i++) {
    const t = i / count;
    const p = move(center, polar(start + sweep * t), radius);
    points.push(move(p, delta, t * t * (3 - 2 * t)));
  }
  points.push(move(to, to.dir, -s.tangentStub), to);
  return ramp('loop', from, to, points, Math.max(a.layer, b.layer), s);
}

/**
 * 定向左转从相反一侧分流，经两臂的角平分线附近飞越中心，两段贝塞尔共享切线。
 * 对角匝道使用同一标高，相邻象限的交叉匝道错开一层。
 * @throws 无。
 */
function flyover(
  a: Arm,
  b: Arm,
  side: number,
  origin: Point2D,
  semi: boolean,
  s: JunctionSize,
): Ramp {
  // 喇叭的半定向匝道只服务一个象限，分合流点比四向叠层更靠近中心。
  let target = s.leftRun;
  if (semi) {
    target = s.trumpetRun;
  }

  // 若分合流点已经绕到下一个急弯之后，匝道会在爬升前切回本线。
  const run = (arm: Arm): number => {
    const reach = Math.min(target, arm.availableLength * JUNCTION.roadReserve);
    const { dir } = locate(arm.road, arm.anchorDistance + arm.sign * reach, arm.sign);
    if (dot(dir, arm.dir) < JUNCTION.bendCosine) {
      return Math.min(s.bendRun, target);
    }
    return target;
  };
  const approach = Math.min(run(a), run(b));
  const from = port(a, approach, -side, -1, s);
  const to = port(b, approach, side, 1, s);
  let layer: number = JUNCTION.layerLow;
  let apex: number = s.leftApex;
  let kind: Ramp['kind'] = 'flyover';
  if (semi) {
    apex = s.semiApex;
    kind = 'semi';
  } else if (side < 0) {
    layer = JUNCTION.layerHigh;
  }
  const axis = unit(move(a.dir, b.dir, 1));
  const mid: Port = {
    ...move(origin, axis, apex),
    dir: unit(vector(a.dir, b.dir)),
    side: 0,
    station: 0,
    layer,
  };
  const first = gap(from, mid);
  const last = gap(mid, to);
  const points = bezier(from, mid, first * JUNCTION.leftBend, first * JUNCTION.leftHandle, s);
  points.push(...bezier(mid, to, last * JUNCTION.leftHandle, last * JUNCTION.leftBend, s));
  return ramp(kind, from, to, points, layer, s);
}

/**
 * 连接有共同切向的两段大半径定向匝道。中点为局部极坐标上的切点，两端贴合实际路缘。
 * @throws 无，调用前已检查接入角和可用长度。
 */
function sweptRamp(
  a: Arm,
  b: Arm,
  origin: Point2D,
  layer: number,
  turbine: boolean,
  s: JunctionSize,
): Ramp {
  let side = 1;
  let radius = Math.min(
    s.yRadius,
    Math.min(a.availableLength, b.availableLength) * JUNCTION.yReserve,
  );
  let angle = (a.angle + b.angle) / 2;
  if (b.angle < a.angle) {
    angle += Math.PI;
  }
  let handle: number = JUNCTION.yHandle;
  let approach: number = JUNCTION.yHandle;
  if (turbine) {
    side = -1;
    const reach = Math.min(s.leftRun, a.availableLength, b.availableLength);
    radius = Math.min(s.turbineRadius, reach * JUNCTION.turbineReserve);
    // 四条左转在同一旋向偏离角平分线，分流侧舒展，合流侧沿中央圈切出。
    angle += JUNCTION.turbineTwist;
    handle = JUNCTION.turbineHandle;
    approach = JUNCTION.turbineApproach;
  }
  const from = port(a, s.leftRun, side, -1, s);
  const to = port(b, s.leftRun, -side, 1, s);
  const radial = polar(angle);
  const mid: Port = {
    ...move(origin, radial, radius),
    dir: normal(radial),
    side: 0,
    station: 0,
    layer,
  };
  const first = gap(from, mid);
  const last = gap(mid, to);
  const points = bezier(from, mid, first * approach, first * handle, s);
  points.push(...bezier(mid, to, last * handle, last * approach, s));
  return ramp('flyover', from, to, points, layer, s);
}

/**
 * 按极角环序连接相邻臂。涡轮的左转共用旋向，对角同层，右转在外侧单独分流。
 * 三向定向枢纽每对臂各占一层，含贯通直线的三岔也从空侧绕过中心。
 * @throws 无，接入臂数量或几何条件不符时只给出诊断。
 */
function directional(j: Junction): void {
  const s = j.size;
  const turbine = j.node.kind === 'turbine';
  const { arms } = j;
  let expected: number = JUNCTION.yArms;
  if (turbine) {
    expected = JUNCTION.armLimit;
  }
  if (arms.length !== expected) {
    j.diagnostics.push('接入臂数量与立交类型不匹配');
    return;
  }
  const pairs = arms.map((a, i) => {
    const b = arms[(i + 1) % arms.length]!;
    const angle = (b.angle - a.angle + 2 * Math.PI) % (2 * Math.PI);
    return {
      a,
      b,
      angle,
    };
  });
  if (
    pairs.some(
      ({ a, angle }) =>
        a.availableLength < s.minRun ||
        angle < JUNCTION.minAngle ||
        (turbine && angle > JUNCTION.maxAngle),
    )
  ) {
    j.diagnostics.push('接入夹角过小或可用长度不足');
    return;
  }
  let nextLayer: number = JUNCTION.layerLow;
  for (const [i, { a, b }] of pairs.entries()) {
    let layer: number = JUNCTION.layerMain;
    if (turbine) {
      j.ramps.push(direct(b, a, -1, false, s));
      layer = JUNCTION.layerLow;
      if (i % JUNCTION.oppositePeriod) {
        layer = JUNCTION.layerHigh;
      }
    } else if (!j.main.includes(a) || !j.main.includes(b)) {
      layer = nextLayer;
      nextLayer = JUNCTION.layerHigh;
    }
    j.ramps.push(sweptRamp(a, b, j.node.position, layer, turbine, s));
  }
}

/**
 * 由真实两臂组成一个象限。缺少支臂时不补画对称道路。
 * @throws 无。退化象限记录诊断供上层提示。
 */
function quadrant(j: Junction, a: Arm, b: Arm): void {
  const s = j.size;
  const side = Math.sign(cross(a.dir, b.dir));
  const angle = Math.acos(Math.min(1, Math.max(-1, dot(a.dir, b.dir))));
  if (
    angle < JUNCTION.minAngle ||
    angle > JUNCTION.maxAngle ||
    Math.min(a.availableLength, b.availableLength) < s.minRun
  ) {
    j.diagnostics.push('接入夹角过小或可用长度不足');
    return;
  }
  const { kind } = j.node;
  if (kind === 'parclo') {
    // 仅两个对角象限保留回转环，另两个象限直连，避免同一象限内连续分合流。
    if (side < 0) {
      j.ramps.push(direct(a, b, side, false, s));
      return;
    }
    const loop = leaf(a, b, side, false, s);
    if (loop) {
      j.ramps.push(loop);
    } else {
      j.diagnostics.push('路缘之间没有足够的回转空间');
    }
    return;
  }
  if (kind === 'diamond') {
    j.ramps.push(direct(a, b, side, true, s));
    return;
  }
  const trumpet = kind === 'trumpet' || (kind === 'cloverleaf' && j.branches.length === 1);
  if (kind === 'stack' || (trumpet && side < 0)) {
    j.ramps.push(direct(a, b, side, false, s), flyover(a, b, side, j.node.position, trumpet, s));
    return;
  }
  const loop = leaf(a, b, side, trumpet, s);
  j.ramps.push(direct(a, b, side, false, s, loop));
  if (loop) {
    j.ramps.push(loop);
  } else {
    j.diagnostics.push('路缘之间没有足够的回转空间');
  }
}

/**
 * 环岛按各臂实际切向分成入口和出口，端点顺接环道外缘。仅高速贯通对保持上跨。
 * @throws 无。小于最小安全半径时保留原道路并返回诊断。
 */
function roundabout(j: Junction): void {
  const s = j.size;
  const radius = Math.min(
    s.roundRadius,
    ...j.arms.map((a) => (a.availableLength * JUNCTION.roadReserve) / JUNCTION.entryRun),
  );
  if (radius < s.minRoundRadius) {
    j.diagnostics.push('接入臂过短，无法容纳环岛');
    return;
  }
  const center = j.node.position;
  const turns = new Map<number, Port>();
  for (const arm of j.arms) {
    const separation = Math.min(
      ...j.arms
        .filter((a) => a !== arm)
        .map((a) => Math.acos(Math.min(1, Math.max(-1, dot(a.dir, arm.dir))))),
    );
    const angle = Math.min(JUNCTION.entryAngle, separation * JUNCTION.entrySector);
    let run = radius * JUNCTION.entryRun;
    if (arm.layer) {
      run = radius * JUNCTION.slipRun;
    } else {
      arm.cut = run;
    }
    for (const side of [-1, 1]) {
      const from = port(arm, run, side, -1, s);
      const turn = (arm.angle + side * angle + 2 * Math.PI) % (2 * Math.PI);
      const dir = polar(turn);
      const to: Port = {
        ...move(center, dir, radius),
        dir: scale(normal(dir), side),
        side: -1,
        station: 0,
        layer: 0,
      };
      turns.set(turn, to);
      // 相邻入口越密，环道切线的控制柄越短，不能跨过本臂中心线。
      const handle =
        radius * Math.min(JUNCTION.ringHandle, Math.tan(angle) * JUNCTION.tangentLimit);
      const points = bezier(from, to, gap(from, to) * JUNCTION.entryHandle, handle, s);
      j.ramps.push(ramp('entry', from, to, points, arm.layer, s));
    }
  }
  // 把实际汇入口加入闭环采样，路面与护栏断口都能精确落到同一里程。
  const angles = new Set(turns.keys());
  for (let i = 0; i <= JUNCTION.ringSteps; i++) {
    angles.add((i * 2 * Math.PI) / JUNCTION.ringSteps);
  }
  const points: RampPoint[] = [];
  for (const angle of [...angles].sort((a, b) => a - b)) {
    const pt = move(center, polar(angle), radius);
    const last = points[points.length - 1];
    let distance = 0;
    if (last) {
      distance = last.distance + gap(last, pt);
    }
    const entry = turns.get(angle);
    if (entry) {
      entry.station = distance;
    }
    if (!last || distance - last.distance > JUNCTION.epsilon) {
      points.push({ ...pt, distance });
    }
  }
  points[points.length - 1] = { ...points[0]!, distance: points[points.length - 1]!.distance };
  j.ring = {
    radius,
    width: s.ringWidth,
    islandRadius: radius - s.ringWidth / 2 - s.islandMargin,
    points,
  };
}

/**
 * 按固定弧长重采样后用三点外接圆求最小转弯半径（规划单位）。不均匀的原始采样会把
 * 切线短弦误判成急弯，因此先等距插值。
 * @throws 无。少于三个重采样点时返回 Infinity。
 */
function tightestRadius(points: RampPoint[], step: number): number {
  const total = points[points.length - 1]?.distance ?? 0;
  if (total < step * 2) {
    return Infinity;
  }
  const samples: Point2D[] = [];
  let index = 1;
  for (let d = 0; d <= total; d += step) {
    while (index < points.length - 1 && points[index]!.distance < d) {
      index++;
    }
    const a = points[index - 1]!;
    const b = points[index]!;
    const span = b.distance - a.distance;
    let t = 0;
    if (span > JUNCTION.epsilon) {
      t = (d - a.distance) / span;
    }
    samples.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  let tightest = Infinity;
  for (let i = 2; i < samples.length; i++) {
    const a = samples[i - 2]!;
    const b = samples[i - 1]!;
    const c = samples[i]!;
    const twiceArea = Math.abs(cross(vector(a, b), vector(a, c)));
    if (twiceArea < JUNCTION.epsilon) {
      continue;
    }
    tightest = Math.min(tightest, (gap(a, b) * gap(b, c) * gap(a, c)) / (2 * twiceArea));
  }
  return tightest;
}

/** 坡度换算成百分数。 */
const PERCENT = 100;

/** 平交收尾的匝道类型，不参与自由流最小半径检查。 */
const AT_GRADE: ReadonlySet<Ramp['kind']> = new Set<Ramp['kind']>(['diamond', 'entry']);

/**
 * 施工复核：统计米制外包框与最小转弯半径，并把曲率和纵坡不足写入诊断。
 * 只报告问题，不自动放大或压缩立交，是否改型由规划者决定。
 * @throws 无。
 */
function inspect(j: Junction, scale: JunctionScale): void {
  const metres = scale.metresPerUnit;
  const paths = j.ramps.map((r) => r.points);
  if (j.ring) {
    paths.push(j.ring.points);
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    for (const p of path) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  }
  if (paths.length) {
    j.footprintM = { width: (maxX - minX) * metres, height: (maxY - minY) * metres };
  }

  const step = JUNCTION_CHECK.radiusSampleM / metres;
  const rise = JUNCTION_CHECK.levelRiseM[scale.game];
  let tightRamps = 0;
  let steepRamps = 0;
  let worstGrade = 0;
  for (const r of j.ramps) {
    const radiusM = tightestRadius(r.points, step) * metres;
    j.minRadiusM = Math.min(j.minRadiusM, radiusM);
    // 菱形匝道和环岛入口以平交路口收尾，末端转向是路口转弯而非自由流弯道。
    if (radiusM < JUNCTION_ROADWAY_M.minRadius && !AT_GRADE.has(r.kind)) {
      tightRamps++;
    }

    // 飞跃匝道先爬到自身层再落到另一端，所需引坡按两段层差之和计算。
    const apex = Math.max(r.layer, r.from.layer, r.to.layer);
    const climb = apex - r.from.layer + (apex - r.to.layer);
    const lengthM = (r.points[r.points.length - 1]?.distance ?? 0) * metres;
    if (!climb || lengthM <= 0) {
      continue;
    }
    const grade = (climb * rise) / lengthM;
    worstGrade = Math.max(worstGrade, grade);
    if (grade > JUNCTION_CHECK.maxGrade) {
      steepRamps++;
    }
  }
  if (tightRamps) {
    j.checks.push(
      `${tightRamps} 条匝道转弯半径低于 ${JUNCTION_ROADWAY_M.minRadius} m（最小 ${Math.round(j.minRadiusM)} m），建议改用舒展档或更换立交类型`,
    );
  }
  if (steepRamps) {
    const percent = (worstGrade * PERCENT).toFixed(1);
    const limit = Math.round(JUNCTION_CHECK.maxGrade * PERCENT);
    j.checks.push(`${steepRamps} 条匝道平均纵坡约 ${percent}%，超过 ${limit}%，需要更长的引坡`);
  }
}

/**
 * 从完整派生中心线识别接入臂并生成立交。只读规划，不依据图层可见性推断拓扑。
 * 平面尺寸按米制参数和本图幅比例换算，两代地图上同一立交的物理尺寸一致。
 * @throws 无。孤立点、断头路、不匹配的类型及施工复核问题均以 diagnostics 返回。
 */
export function resolveJunction(
  node: InterchangeNode,
  derivedRoads: DerivedRoad[],
  scale: JunctionScale,
): Junction {
  const j = build(node, derivedRoads, junctionSize(node, scale.metresPerUnit));
  inspect(j, scale);
  return j;
}

/**
 * 按类型分派各类立交构造。
 * @throws 无。
 */
function build(node: InterchangeNode, derivedRoads: DerivedRoad[], size: JunctionSize): Junction {
  const arms = derivedRoads
    .flatMap((road) => approaches(node, road))
    .sort((a, b) => a.angle - b.angle);
  const main = mainPair(arms);
  const branches = arms.filter((a) => !main.includes(a));
  const j: Junction = {
    node,
    arms,
    main,
    branches,
    ramps: [],
    diagnostics: [],
    checks: [],
    size,
    footprintM: { width: 0, height: 0 },
    minRadiusM: Infinity,
  };
  if (arms.length < 2) {
    j.diagnostics.push('立交缺少可连接的道路分支');
    return j;
  }
  const isRound = node.kind === 'roundabout';
  if (main.length && (!isRound || main.every((a) => a.tier === 'highway'))) {
    for (const a of main) {
      a.layer = JUNCTION.layerMain;
    }
  }
  if (isRound) {
    roundabout(j);
    return j;
  }
  if (node.kind === 'turbine' || node.kind === 'y_stack') {
    directional(j);
    return j;
  }
  if (node.kind === 'parclo' && arms.length !== JUNCTION.armLimit) {
    j.diagnostics.push('接入臂数量与立交类型不匹配');
    return j;
  }
  if (!main.length || !branches.length) {
    j.diagnostics.push('仅保留现有通道，缺少贯通对或支线');
    return j;
  }
  if (arms.length > JUNCTION.armLimit || (node.kind === 'trumpet' && branches.length !== 1)) {
    j.diagnostics.push('接入臂数量与立交类型不匹配');
    return j;
  }
  if (node.kind === 'cloverleaf' && branches.length === 1) {
    j.diagnostics.push('三臂按喇叭形连接');
  }
  for (const a of main) {
    for (const b of branches) {
      quadrant(j, a, b);
    }
  }
  return j;
}

/**
 * 以实际里程裁掉环岛穿心段，并标记需要在下层道路之后重绘的高架主线。
 * @throws 无。相邻裁剪区间重叠时只返回仍可见的区段。
 */
export function roadSections(road: DerivedRoad, junctions: Junction[]): Section[] {
  const end = lengthOf(road);
  if (!end) {
    return [];
  }
  const cuts: { start: number; end: number; layer: number }[] = [];
  const stops = new Set([0, end]);
  for (const j of junctions) {
    for (const a of j.arms) {
      if (a.roadId !== road.id || (!a.cut && !a.layer)) {
        continue;
      }
      const anchor = a.anchorDistance;
      let length = a.cut;
      if (a.layer) {
        length = Math.min(a.availableLength, j.size.maxSpan);
      }
      const tip = anchor + a.sign * length;
      const start = Math.max(0, Math.min(tip, anchor));
      const finish = Math.min(end, Math.max(tip, anchor));
      cuts.push({ start, end: finish, layer: a.layer });
      stops.add(start);
      stops.add(finish);
    }
  }
  const sorted = [...stops].sort((a, b) => a - b);
  const sections: Section[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const start = sorted[i - 1]!;
    const finish = sorted[i]!;
    const mid = (start + finish) / 2;
    const cut = cuts.find((c) => c.start <= mid && mid <= c.end);
    if ((cut && !cut.layer) || finish - start < JUNCTION.epsilon) {
      continue;
    }
    const points = [locate(road, start, 1).point];
    points.push(...road.points.filter((p) => p.distance > start && p.distance < finish));
    points.push(locate(road, finish, -1).point);
    const previous = sections[sections.length - 1];
    const layer = cut?.layer ?? 0;
    if (previous && previous.end === start && previous.layer === layer) {
      previous.end = finish;
      previous.points.push(...points.slice(1));
    } else {
      sections.push({ start, end: finish, layer, points });
    }
  }
  return sections;
}
