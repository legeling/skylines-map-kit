import type { Point2D, ZoneFeature } from '../../types/planner';
export type Height = (point: Point2D) => number;

export const HILL = Object.freeze({
  stepM: 8,
  terminalM: 260,
  minTailM: 72,
  capSteps: 12,
  terminalClearanceM: 18,
  flat: 0.03,
  preferred: 0.06,
  maximum: 0.08,
  steep: 0.15,
  depthM: 32,
  cellM: 24,
  radiusM: 64,
  minRadiusM: 40,
  half: 0.5,
  epsilon: 1e-8,
});

const gap = (a: Point2D, b: Point2D): number => Math.hypot(a.x - b.x, a.y - b.y);
const along = (a: Point2D, b: Point2D, t: number): Point2D => ({
  x: a.x + t * (b.x - a.x),
  y: a.y + t * (b.y - a.y),
});

/**
 * 以一条街坊的尺度计算坡面梯度，避免把单个像素的小凸起当成山脊。
 * @throws 高程读取失败时透传采样错误。
 */
export function slopeAt(p: Point2D, km: number, height: Height): number {
  const d = HILL.radiusM / km;
  const dx = height({ x: p.x + d, y: p.y }) - height({ x: p.x - d, y: p.y });
  const dy = height({ x: p.x, y: p.y + d }) - height({ x: p.x, y: p.y - d });
  return Math.hypot(dx, dy) / (2 * HILL.radiusM);
}

/**
 * 在最终折线上逐弦按至多一格的步长测原始纵坡，累计超限实际长度。
 * 横坡按路侧进深复核，至少一侧能利用，陡坡不靠平滑场放行。
 * @throws 高程读取失败时透传采样错误。
 */
export function streetGrade(
  points: Point2D[],
  km: number,
  height: Height,
  checkSides = false,
): {
  over6M: number;
  over8M: number;
  max: number;
  suitable: boolean;
} {
  let over6M = 0,
    over8M = 0,
    max = 0,
    suitable = true;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    const length = gap(a, b) * km;
    if (length <= HILL.epsilon) {
      continue;
    }
    const steps = Math.ceil(length / HILL.stepM);
    const step = length / steps;
    const dx = ((a.y - b.y) * HILL.depthM) / length,
      dy = ((b.x - a.x) * HILL.depthM) / length;
    let prev = height(a);
    for (let j = 1; j <= steps; j++) {
      const p = along(a, b, j / steps);
      const h = height(p);
      const grade = Math.abs(h - prev) / step;
      prev = h;
      max = Math.max(max, grade);
      if (grade > HILL.preferred + HILL.epsilon) {
        over6M += step;
      }
      if (grade > HILL.maximum + HILL.epsilon) {
        over8M += step;
      }
      if (!checkSides || !suitable) {
        continue;
      }
      const side = Math.min(
        Math.abs(h - height({ x: p.x + dx, y: p.y + dy })),
        Math.abs(h - height({ x: p.x - dx, y: p.y - dy })),
      );
      if (side > HILL.depthM * HILL.steep || slopeAt(p, km, height) > HILL.steep) {
        suitable = false;
      }
    }
  }
  return { over6M, over8M, max, suitable };
}

/**
 * 只把有正长度重合的边当成公共边。共线子段投影能覆盖长边对多条短边的丁字接缝。
 * @throws 无。
 */
export function sharedEdges(left: ZoneFeature, right: ZoneFeature): [Point2D, Point2D][] {
  const shared: [Point2D, Point2D][] = [];
  let a = left.polygon.at(-1)!;
  for (const b of left.polygon) {
    const length = gap(a, b);
    if (length <= HILL.epsilon) {
      a = b;
      continue;
    }
    const ux = (b.x - a.x) / length,
      uy = (b.y - a.y) / length;
    const offset = (p: Point2D): number => Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux);
    const station = (p: Point2D): number => (p.x - a.x) * ux + (p.y - a.y) * uy;
    for (const [i, c] of right.polygon.entries()) {
      const d = right.polygon.at(i - 1)!;
      if (offset(c) > HILL.epsilon || offset(d) > HILL.epsilon) {
        continue;
      }
      const start = Math.max(0, Math.min(station(c), station(d)));
      const end = Math.min(length, Math.max(station(c), station(d)));
      if (end - start > HILL.epsilon) {
        shared.push([along(a, b, start / length), along(a, b, end / length)]);
      }
    }
    a = b;
  }
  return shared;
}

/**
 * 由相邻三点的外接圆校验真实采样曲率。拒绝发卡和锐折。
 * @throws 无。
 */
export function gentle(points: Point2D[], km: number): boolean {
  for (let i = 2; i < points.length; i++) {
    const a = points[i - 2]!,
      b = points[i - 1]!,
      c = points[i]!;
    const cross = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    if (gap(a, b) * gap(b, c) * gap(a, c) * km < 2 * cross * HILL.minRadiusM) {
      return false;
    }
  }
  return true;
}
/**
 * 末端需为掉头预留一圈无水、无障碍的陆地。
 * @throws 地形读取失败时透传采样错误。
 */
export function turningSpace(point: Point2D, km: number, clear: (p: Point2D) => boolean): boolean {
  const radius = HILL.terminalClearanceM / km;
  for (let i = 0; i < HILL.capSteps; i++) {
    const angle = (2 * Math.PI * i) / HILL.capSteps;
    if (!clear({ x: point.x + Math.cos(angle) * radius, y: point.y + Math.sin(angle) * radius })) {
      return false;
    }
  }
  return true;
}
