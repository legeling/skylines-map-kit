import { waterFor, type SampleKind } from './surfaces';
import { clamp } from './terrain/grid';
import type { Point2D } from '../types/planner';

// 仅使用图幅坐标和沙盘高度。水床最低点仍在沙盘底板之上，不能用作米制测绘。
const FIELD = Object.freeze({
  side: 1000,
  divisions: 250,
  water: 4,
  depth: 3.6,
  bedRun: 12,
  bankRun: 34,
  bankRise: 2.8,
  valleyRun: 120,
  riverWidth: 14,
  roughness: 0.32,
  frequencies: [4, 9, 19, 43],
  persistence: 0.48,
  hashX: 1836311903,
  hashY: 2971215073,
  hashMix: 0x45d9f3b,
  shift: 16,
  range: 4294967296,
});

const SHAPE = Object.freeze({
  plain: 4,
  tilt: 4,
  plainEdge: 0.34,
  lowHills: 17,
  northLimit: 0.52,
  foothills: 66,
  alluvium: 5,
  spineX: 0.29,
  spineDrift: 0.22,
  spineWidth: 0.27,
  spine: 45,
  inland: 24,
  basinStart: 0.22,
  basinEnd: 0.54,
  rim: 71,
  basin: 8,
  coast: 3,
  ripple: 2,
});

export interface SampleField {
  readonly side: number;
  readonly divisions: number;
  readonly waterLevel: number;
  readonly bed: (x: number, y: number) => number;
  readonly height: (x: number, y: number) => number;
  readonly shore: (x: number, y: number) => number;
}

const step = FIELD.side / FIELD.divisions;
const stride = FIELD.divisions + 1;
const fields = new Map<SampleKind, SampleField>();

/**
 * 两端斜率为零，河床和岸坡能平滑接续。
 * @throws 无。
 */
function smooth(t: number): number {
  const s = clamp(t);
  return s * s * (3 - 2 * s);
}

/**
 * 确定性的格点噪声，确保浏览器和离线绘制的山脊位置一致。
 * @throws 无。
 */
function hash(x: number, y: number): number {
  const k = Math.imul(x, FIELD.hashX) ^ Math.imul(y, FIELD.hashY);
  const n = Math.imul(k ^ (k >>> FIELD.shift), FIELD.hashMix);
  return ((n ^ (n >>> FIELD.shift)) >>> 0) / FIELD.range;
}

/**
 * 将不同尺度的起伏叠加在主地貌上，平原保留较低的微地形振幅。
 * @throws 无。
 */
function noise(u: number, v: number): number {
  let total = 0;
  let weight = 1;
  for (const f of FIELD.frequencies) {
    const x = Math.floor(u * f);
    const y = Math.floor(v * f);
    const t = smooth(u * f - x);
    const s = smooth(v * f - y);
    const row = (j: number): number => hash(x, j) * (1 - t) + hash(x + 1, j) * t;
    total += (row(y) * (1 - s) + row(y + 1) * s - 0.5) * weight;
    weight *= FIELD.persistence;
  }
  return total;
}

/**
 * 分别用平原外缘、北坡、半岛脊线和环形山地控制大尺度高差。
 * @throws 无。
 */
function upland(kind: SampleKind, u: number, v: number): number {
  const n = noise(u, v);
  const rough = 1 + n * FIELD.roughness;
  const edge = Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5));
  const radius = Math.hypot(u - 0.5, v - 0.5);
  const ripple = n * SHAPE.ripple;
  if (kind === 'freight_plain') {
    const hills = smooth((edge - SHAPE.plainEdge) / (0.5 - SHAPE.plainEdge));
    return SHAPE.plain + SHAPE.tilt * (1 - v) + hills * SHAPE.lowHills * rough + ripple;
  }
  if (kind === 'twin_rivers') {
    const north = smooth(1 - v / SHAPE.northLimit);
    return SHAPE.alluvium + north * SHAPE.foothills * rough + ripple;
  }
  if (kind === 'harbor_peninsula') {
    const axis = SHAPE.spineX + v * SHAPE.spineDrift;
    const ridge = smooth(1 - Math.abs(u - axis) / SHAPE.spineWidth);
    return (
      SHAPE.coast +
      (ridge * SHAPE.spine * (1 - v) + SHAPE.inland * (1 - u) * (1 - v)) * rough +
      ripple
    );
  }
  const ring = smooth((radius - SHAPE.basinStart) / (SHAPE.basinEnd - SHAPE.basinStart));
  return SHAPE.basin + SHAPE.rim * ring * rough + ripple;
}

/**
 * 只更新线段包围盒内的河谷带，远处高度已与岸线距离无关。
 * @throws 无。
 */
function segment(grid: Float32Array, a: Point2D, b: Point2D, radius: number): void {
  const margin = FIELD.valleyRun + radius;
  const low = (v: number): number => Math.max(0, Math.floor((v - margin) / step));
  const high = (v: number): number => Math.min(FIELD.divisions, Math.ceil((v + margin) / step));
  const left = low(Math.min(a.x, b.x));
  const right = high(Math.max(a.x, b.x));
  const bottom = high(Math.max(a.y, b.y));
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const norm = dx * dx + dy * dy;
  if (!norm) {
    return;
  }
  for (let j = low(Math.min(a.y, b.y)); j <= bottom; j++) {
    const y = j * step - a.y;
    for (let i = left; i <= right; i++) {
      const x = i * step - a.x;
      const t = clamp((x * dx + y * dy) / norm);
      const d = Math.sqrt((x - t * dx) ** 2 + (y - t * dy) ** 2) - radius;
      const at = j * stride + i;
      grid[at] = Math.min(grid[at]!, d);
    }
  }
}

/**
 * 扫描线成对填充湖湾内部，负距离表示水下。河流最后合并以免湖口出现陆地裂缝。
 * @throws 无。
 */
function shoreGrid(kind: SampleKind): Float32Array {
  const grid = new Float32Array(stride * stride).fill(FIELD.valleyRun);
  const water = waterFor(kind);
  for (const { rings } of water.polygons) {
    const crossings = Array.from({ length: stride }, (): number[] => []);
    for (const ring of rings) {
      for (const [i, a] of ring.entries()) {
        const b = ring[(i + 1) % ring.length]!;
        segment(grid, a, b, 0);
        scanEdge(crossings, a, b);
      }
    }
    for (const [j, row] of crossings.entries()) {
      row.sort((a, b) => a - b);
      for (let i = 1; i < row.length; i += 2) {
        const start = j * stride + Math.ceil(row[i - 1]! / step);
        const end = j * stride + Math.ceil(row[i]! / step);
        negate(grid, start, end);
      }
    }
  }
  for (const { points, width = FIELD.riverWidth } of water.lines) {
    for (let i = 1; i < points.length; i++) {
      segment(grid, points[i - 1]!, points[i]!, width / 2);
    }
  }
  return grid;
}

/**
 * 边的纵向范围取半开区间，共用顶点只计一次。
 * @throws 无。
 */
function scanEdge(rows: number[][], a: Point2D, b: Point2D): void {
  const start = Math.ceil(Math.min(a.y, b.y) / step);
  const end = Math.ceil(Math.max(a.y, b.y) / step);
  for (let j = start; j < end; j++) {
    rows[j]!.push(a.x + ((j * step - a.y) * (b.x - a.x)) / (b.y - a.y));
  }
}

function negate(grid: Float32Array, start: number, end: number): void {
  for (let i = start; i < end; i++) {
    grid[i] = -Math.abs(grid[i]!);
  }
}

/**
 * 按三维平面网格的对角线进行三角形插值，格点之间的路基也与网格表面一致。
 * @throws 无。
 */
function interpolate(values: Float32Array, x: number, y: number): number {
  const u = clamp(x / step, FIELD.divisions);
  const v = clamp(y / step, FIELD.divisions);
  const i = Math.min(FIELD.divisions - 1, Math.floor(u));
  const j = Math.min(FIELD.divisions - 1, Math.floor(v));
  const k = j * stride + i;
  const a = u - i;
  const b = v - j;
  const east = values[k + 1]!;
  const south = values[k + stride]!;
  if (a + b <= 1) {
    return values[k]! * (1 - a - b) + east * a + south * b;
  }
  return values[k + stride + 1]! * (a + b - 1) + east * (1 - b) + south * (1 - a);
}

/**
 * 构建只读示例预览。四种固定地貌各缓存一次，外部无法写入内部数组。
 * 河床在水下下切，近岸先缓升，再接入远处山地，避免高地直接在水边形成陡壁。
 * @throws 无。输入为内置示例种类。
 */
export function sampleTerrainField(kind: SampleKind): SampleField {
  const cached = fields.get(kind);
  if (cached) {
    return cached;
  }
  const distances = shoreGrid(kind);
  const heights = new Float32Array(distances.length);
  for (let i = 0; i < heights.length; i++) {
    const d = distances[i]!;
    if (d <= 0) {
      heights[i] = FIELD.water - FIELD.depth * smooth(-d / FIELD.bedRun);
      continue;
    }
    const u = (i % stride) / FIELD.divisions;
    const v = Math.floor(i / stride) / FIELD.divisions;
    heights[i] =
      FIELD.water +
      FIELD.bankRise * smooth(d / FIELD.bankRun) +
      upland(kind, u, v) * smooth(d / FIELD.valleyRun);
  }
  const bed = (x: number, y: number): number => interpolate(heights, x, y);
  const field: SampleField = Object.freeze({
    side: FIELD.side,
    divisions: FIELD.divisions,
    waterLevel: FIELD.water,
    bed,
    height: (x: number, y: number) => Math.max(FIELD.water, bed(x, y)),
    shore: (x: number, y: number) => interpolate(distances, x, y),
  });
  fields.set(kind, field);
  return field;
}

/**
 * 返回图幅坐标下可见的沙盘表面高度，水下部分取水平水面。
 * @throws 无。
 */
export function sampleTerrainHeight(kind: SampleKind, x: number, y: number): number {
  return sampleTerrainField(kind).height(x, y);
}
