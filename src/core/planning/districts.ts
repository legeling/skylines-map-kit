import { z } from 'zod';
import type { MapPlan, Point2D, ZoneCategory, ZoneFeature } from '../../types/planner';
import { simplifyRoad } from '../carto/vectors';
import { derivePlanGeometry, validPath } from '../plan-geometry';
import { pointInPolygon, projectPoint } from '../geometry-edit';
import { streetGraph, streetFaces, pointKey, distance, mix } from './street-graph';
import {
  developmentAreasSchema,
  connectionSchema,
  planSchema,
  validatePlan,
  type Project,
} from '../schema';
import { isRoad, surveyData, units, type SurveyData } from './analyze';
import { intersection, polygonInfo, spans, type PolygonInfo } from './probe';
import {
  buildableMask,
  cellCenter,
  developmentMask,
  type DevelopmentMetrics,
  flood,
  isHot,
  isGreen,
  landMask,
  lattice,
  measureCoverage,
  neighbors,
  paintCells,
  resourceChannel,
  type CoverageGap,
} from './coverage';

const growth = Object.freeze({
  basic: 1,
  sideProbe: 1e-6,
  half: 0.5,
  woodlandSlope: 0.9,
  majorRoad: 72,
  arterial: 16,
  hot: 0.28,
  cold: 12,
  minCells: 4,
  majority: 3,
  smoothPasses: 2,
  neighborWeight: 0.25,
  shoreWeight: 0.375,
  curveTolerance: lattice.step * 0.06,
  vertexSide: lattice.side + 1,
  collinear: 1e-8,
  maxOffset: Math.SQRT2 * lattice.step,
  // 小于半格，简化线不会越过相邻像元中心或另一条非相邻栅格边。
  tolerance: lattice.step * 0.49,
  locked: new Set<ZoneCategory>([
    'airport',
    'port',
    'rail_hub',
    'university',
    'power',
    'water_supply',
    'sewage',
  ]),
});
const feature = planSchema.shape.zones.element.shape;
export const districtSeedSchema = z.strictObject({
  id: feature.id,
  name: feature.name,
  category: feature.category,
  phase: feature.phase,
  ...connectionSchema.shape.position.shape,
  weight: z.number().positive().optional(),
  maxRadius: z.number().positive().optional(),
  note: feature.note,
});
export const generateDistrictsSchema = z.strictObject({
  developmentAreas: developmentAreasSchema.optional(),
  seeds: z.array(districtSeedSchema).min(1),
  lockedIds: z.array(feature.id).optional(),
  preserveLocked: z.boolean().optional(),
  roadBarriers: z.boolean().optional(),
  minCells: z.number().int().positive().optional(),
});
export type DistrictSeed = z.infer<typeof districtSeedSchema>;
export type DistrictOptions = z.infer<typeof generateDistrictsSchema>;
export interface DistrictResult {
  zones: ZoneFeature[];
  stats: {
    developmentMetrics?: DevelopmentMetrics;
    generated: number;
    locked: number;
    buildableCoveragePct: number | null;
    uncovered: CoverageGap[];
  };
  updatedPlan: MapPlan;
}
type Entry = {
  cell: number;
  label: number;
  cost: number;
};
const { side, step, count } = lattice;

/**
 * 代价相同时优先较早的种子和较小行主序下标，保证同一输入结果可复现。
 * @throws 无。
 */
function earlier(a: Entry, b: Entry): boolean {
  return (a.cost - b.cost || a.label - b.label || a.cell - b.cell) < 0;
}

/**
 * 二叉最小堆维护区域生长前沿，陈旧堆项在出队后丢弃。
 * @throws 无，调用方只在非空时取出堆顶。
 */
class Frontier {
  private heap: Entry[] = [];

  /**
   * 将候选格沿父节点上浮至符合最小堆序的位置。
   * @throws 无。
   */
  push(value: Entry): void {
    let i = this.heap.length;
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      if (!earlier(value, this.heap[parent]!)) {
        break;
      }
      this.heap[i] = this.heap[parent]!;
      i = parent;
    }
    this.heap[i] = value;
  }

  /**
   * 取出代价最小的格子，用末项下沉恢复堆序。
   * @throws 无，空堆返回 undefined。
   */
  pop(): Entry | undefined {
    const root = this.heap[0];
    const tail = this.heap.pop();
    if (!tail || !this.heap.length) {
      return root;
    }
    let i = 0;
    while (2 * i + 1 < this.heap.length) {
      let next = 2 * i + 1;
      if (this.heap[next + 1] && earlier(this.heap[next + 1]!, this.heap[next]!)) {
        next++;
      }
      if (!earlier(this.heap[next]!, tail)) {
        break;
      }
      this.heap[i] = this.heap[next]!;
      i = next;
    }
    this.heap[i] = tail;
    return root;
  }
}

/**
 * 按所有横纵网格交点切分线段，逐段取内部点；贴网格线的边界不误占另一侧。
 * @throws 无。
 */
function trace(a: Point2D, b: Point2D, visit: (x: number, y: number) => void): void {
  const ts = [0, 1];
  for (const axis of ['x', 'y'] as const) {
    const min = Math.min(a[axis], b[axis]);
    const max = Math.max(a[axis], b[axis]);
    for (let k = Math.floor(min / step) + 1; k * step < max; k++) {
      ts.push((k * step - a[axis]) / (b[axis] - a[axis]));
    }
  }
  ts.sort((s, t) => s - t);
  for (let i = 1; i < ts.length; i++) {
    if (ts[i] === ts[i - 1]) {
      continue;
    }
    const t = (ts[i]! + ts[i - 1]!) / 2;
    visit((a.x + (b.x - a.x) * t) / step, (a.y + (b.y - a.y) * t) / step);
  }
}

/**
 * 以两环顶点和相交处的纵坐标分带。带内边的左右次序不变，检查中线即可区分共边与重叠。
 * @throws 无。
 */
function conflicts(a: Point2D[], b: Point2D[]): boolean {
  const breaks = new Set([...a, ...b].map((p) => p.y));
  let from = a[a.length - 1]!;
  for (const to of a) {
    let prev = b[b.length - 1]!;
    for (const next of b) {
      const t = intersection(from, to, prev, next);
      if (t !== null) {
        breaks.add(from.y + t * (to.y - from.y));
      }
      prev = next;
    }
    from = to;
  }
  const ys = [...breaks].sort((s, t) => s - t);
  for (let k = 1; k < ys.length; k++) {
    const y = (ys[k]! + ys[k - 1]!) / 2;
    const ax = spans(a, y);
    const bx = spans(b, y);
    let i = 0;
    let j = 0;
    while (i < ax.length && j < bx.length) {
      const width = Math.min(ax[i + 1]!, bx[j + 1]!) - Math.max(ax[i]!, bx[j]!);
      if (width > growth.collinear) {
        return true;
      }
      if (ax[i + 1]! < bx[j + 1]!) {
        i += 2;
      } else {
        j += 2;
      }
    }
  }
  return false;
}

/**
 * 完整保留专项设施。除内部格外也保留斜边穿越的格子，避免切入手绘轮廓。
 * @throws 被锁定的多边形相互重叠、自交或退化时抛出错误。
 */
function reserve(available: Uint8Array, zones: ZoneFeature[]): Int32Array {
  const occupied = new Int32Array(count);
  for (const [index, zone] of zones.entries()) {
    if (!validPath(zone.polygon, true)) {
      throw new Error('锁定分区轮廓无效 ' + zone.id);
    }
    const contacts = new Set<number>();
    const occupy = (i: number): void => {
      if (occupied[i] && occupied[i] !== index + 1) {
        contacts.add(occupied[i]! - 1);
      }
      available[i] = 0;
      occupied[i] = index + 1;
    };
    paintCells(zone.polygon, occupy);
    let a = zone.polygon[zone.polygon.length - 1]!;
    for (const b of zone.polygon) {
      trace(a, b, (x, y) => {
        if (!Number.isInteger(x) && !Number.isInteger(y)) {
          occupy(Math.floor(y) * side + Math.floor(x));
        }
      });
      a = b;
    }
    for (const other of contacts) {
      if (conflicts(zone.polygon, zones[other]!.polygon)) {
        throw new Error(`锁定分区 ${zone.id} 与 ${zones[other]!.id} 重叠，无法同时保留`);
      }
    }
  }
  return occupied;
}

/**
 * 生成道路穿越代价栅格，叠加时取较强阻力，次干道和非交通线不设障碍。
 * @throws 无。
 */
function barriers(project: Project, enabled: boolean): Uint8Array {
  const costs = new Uint8Array(count);
  if (!enabled) {
    return costs;
  }
  const mark = (points: Point2D[], cost: number): void => {
    for (let i = 1; i < points.length; i++) {
      trace(points[i - 1]!, points[i]!, (x, y) => {
        const cell = Math.min(side - 1, Math.floor(y)) * side + Math.min(side - 1, Math.floor(x));
        costs[cell] = Math.max(costs[cell]!, cost);
      });
    }
  };
  // 只让贴地路幅影响生长。使用与施工图相同的采样曲线，避免在弯道粗弦上切开分区。
  for (const road of derivePlanGeometry(project.plan).roads) {
    if (road.grade && road.grade !== 'ground') {
      continue;
    }
    if (road.tier === 'highway') {
      mark(road.points, growth.majorRoad);
    } else if (road.tier === 'arterial') {
      mark(road.points, growth.arterial);
    }
  }
  for (const line of project.geojson?.lines ?? []) {
    if (!line.structure && (isRoad(line) || line.transport === 'rail')) {
      mark(line.points, growth.majorRoad);
    }
  }
  return costs;
}

/**
 * 依据当地原始资源强度计算进入代价。未测资源按普通用地处理，不推定资源为零。
 * @throws 无。
 */
function stepCost(data: SurveyData, seed: DistrictSeed, cell: number): number {
  const channel = resourceChannel(seed.category);
  if (!channel || !data.data[channel]) {
    return growth.basic;
  }
  const scale = data.resourceSide / units.side;
  const col = Math.floor(cellCenter(cell % side) * scale);
  const row = Math.floor(cellCenter(Math.floor(cell / side)) * scale);
  if (isHot(data.data[channel]![row * data.resourceSide + col]!)) {
    return growth.hot;
  }
  return growth.cold;
}

/**
 * 最大半径按规划坐标直线距离约束，不把加权距离误作实际半径。
 * @throws 无。
 */
function within(seed: DistrictSeed, i: number): boolean {
  if (seed.maxRadius === undefined) {
    return true;
  }
  const dx = cellCenter(i % side) - seed.x;
  const dy = cellCenter(Math.floor(i / side)) - seed.y;
  return dx * dx + dy * dy <= seed.maxRadius ** 2;
}

/**
 * 将种子定位到生长格，图幅右、下边界归入最后一列、行。
 * @throws 无。
 */
function seedCell(seed: DistrictSeed): number {
  const axis = (value: number): number => Math.min(side - 1, Math.floor(value / step));
  return axis(seed.y) * side + axis(seed.x);
}

/**
 * 生长与两次后处理共享资格判定，不允许多数邻居把陡坡转成建设用地。
 * @throws 无。
 */
function eligible(seed: DistrictSeed, cell: number, buildable: Uint8Array): boolean {
  return (!!buildable[cell] || isGreen(seed.category)) && within(seed, cell);
}

/**
 * 多源加权 Dijkstra，已出队格只归属一个种子。种子不得跨越不可建区自动迁移。
 * @throws 种子落入水域、不合规陡坡、锁定区或同一规划格时指出冲突种子。
 */
function grow(
  seeds: DistrictSeed[],
  available: Uint8Array,
  buildable: Uint8Array,
  costs: Uint8Array,
  data: SurveyData,
): Int32Array {
  const labels = new Int32Array(count);
  const best = new Float64Array(count).fill(Infinity);
  const queue = new Frontier();
  for (const [index, seed] of seeds.entries()) {
    const cell = seedCell(seed);
    if (!available[cell] || !eligible(seed, cell, buildable) || best[cell] === 0) {
      throw new Error(`种子 ${seed.id} 所在格不可建、已占用或超出半径，请调整坐标`);
    }
    best[cell] = 0;
    queue.push({
      cell,
      label: index + 1,
      cost: 0,
    });
  }
  let entry: Entry | undefined;
  while ((entry = queue.pop())) {
    const { cell, label, cost } = entry;
    if (labels[cell] || cost > best[cell]!) {
      continue;
    }
    labels[cell] = label;
    const seed = seeds[label - 1]!;
    for (const next of neighbors(cell)) {
      if (!available[next] || labels[next] || !eligible(seed, next, buildable)) {
        continue;
      }
      let terrainCost = stepCost(data, seed, next);
      if (!buildable[next]) {
        terrainCost = growth.woodlandSlope;
      }
      const distance = cost + (terrainCost + costs[next]!) / (seed.weight ?? growth.basic);
      if (distance < best[next]!) {
        best[next] = distance;
        queue.push({
          cell: next,
          label,
          cost: distance,
        });
      }
    }
  }
  return labels;
}

/**
 * 按共有边长选择邻接标签，不跨空白或突破目标种子的半径上限。
 * @throws 无，无合适邻居时保留原标签。
 */
function mergeSmall(
  labels: Int32Array,
  seeds: DistrictSeed[],
  minimum: number,
  buildable: Uint8Array,
): void {
  const seen = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (!labels[i] || seen[i]) {
      continue;
    }
    const cells = flood(labels, i, seen);
    if (cells.length >= minimum) {
      continue;
    }
    const contacts = new Map<number, number>();
    for (const cell of cells) {
      for (const n of neighbors(cell)) {
        const other = labels[n]!;
        if (other && other !== labels[i]) {
          contacts.set(other, (contacts.get(other) ?? 0) + 1);
        }
      }
    }
    const ranked = [...contacts].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const match = ranked.find(([label]) =>
      cells.every((c) => eligible(seeds[label - 1]!, c, buildable)),
    );
    if (match) {
      for (const cell of cells) {
        labels[cell] = match[0];
      }
    }
  }
}

/**
 * 同步削去四邻中至少三格同属另一标签的尖端。只改已有用地，空白格永不扩成用地。
 * 原标签至多剩一个相邻格，移除尖端不会切断通道；种子及其直接邻格、设施边缘保持原状。
 * @throws 无。
 */
function trimSpurs(
  labels: Int32Array,
  seeds: DistrictSeed[],
  occupied: Int32Array,
  buildable: Uint8Array,
): void {
  const before = labels.slice();
  const roots = new Set(seeds.map(seedCell));
  for (let i = 0; i < count; i++) {
    if (!before[i] || roots.has(i)) {
      continue;
    }
    const adjacent = neighbors(i);
    if (adjacent.some((n) => occupied[n] || roots.has(n))) {
      continue;
    }
    const others = adjacent.filter((n) => before[n] !== before[i]);
    if (others.length < growth.majority) {
      continue;
    }
    const votes = others.map((n) => before[n]!);
    const winner = votes.find(
      (v) => votes.filter((label) => label === v).length >= growth.majority,
    );
    if (winner === undefined) {
      continue;
    }
    if (!winner || eligible(seeds[winner - 1]!, i, buildable)) {
      labels[i] = winner;
    }
  }
}

/**
 * 把水平连续段视为顶点，上下行相交段视为边。连通图有环即有孔，沿合流行切开；
 * 若同一片区仅在一角自接触，则直接在该顶点所在行切开。
 * @throws 无，无需切分时返回零。
 */
function bridgeRow(cells: number[], labels: Int32Array): number {
  const tag = labels[cells[0]!]!;
  let runs = 0;
  let joins = 0;
  let split = 0;
  for (const i of cells) {
    const x = i % side;
    const up = labels[i - side] === tag;
    const left = x > 0 && labels[i - 1] === tag;
    const right = x < side - 1 && labels[i + 1] === tag;
    if (!left) {
      runs++;
    }
    if (!up) {
      if (
        (!left && x > 0 && labels[i - side - 1] === tag) ||
        (!right && x < side - 1 && labels[i - side + 1] === tag)
      ) {
        return i - x;
      }
      continue;
    }
    if (!left || labels[i - side - 1] !== tag) {
      joins++;
      if (left) {
        split = i - x;
      }
    }
  }
  if (joins >= runs) {
    return split;
  }
  return 0;
}

type Faces = {
  ids: Int32Array;
  owners: number[];
};

/**
 * 交换行列复用相同的孔洞判定。以切口实际穿过的共有边数衡量切缝长度。
 * @throws 无。
 */
function shortestCut(
  cells: number[],
  ids: Int32Array,
  transposed: Int32Array,
  row: number,
): (i: number) => boolean {
  const swap = (i: number): number => (i % side) * side + Math.floor(i / side);
  const columns = cells.map(swap);
  for (const i of columns) {
    transposed[i] = ids[swap(i)]!;
  }
  const column = bridgeRow(columns, transposed);
  const width = (indices: number[], grid: Int32Array, cut: number): number => {
    let total = 0;
    for (const i of indices) {
      if (i >= cut && i < cut + side && grid[i] === grid[i - side]) {
        total++;
      }
    }
    return total;
  };
  if (column && width(columns, transposed, column) < width(cells, ids, row)) {
    return (i) => swap(i) < column;
  }
  return (i) => i < row;
}

/**
 * 只试并原本共边的同源面。直接合并整数格后再验孔，锁定设施和水域一格也不会丢。
 * @throws 无。
 */
function rejoin(ids: Int32Array, owners: number[]): Faces {
  const parts = owners.map(() => [] as number[]);
  const adjacent = owners.map(() => new Set<number>());
  for (let i = 0; i < count; i++) {
    const id = ids[i]!;
    if (!id) {
      continue;
    }
    parts[id]!.push(i);
    for (const n of neighbors(i)) {
      const other = ids[n]!;
      if (other > id && owners[id] === owners[other]) {
        adjacent[id]!.add(other);
      }
    }
  }
  // 小碎面优先接回相邻大面；已合并的编号由原始格重新定位。
  const first = parts.map((cells) => cells[0]!);
  for (const [id, links] of adjacent.entries()) {
    for (const link of links) {
      let a = ids[first[id]!]!;
      let b = ids[first[link]!]!;
      if (a === b) {
        continue;
      }
      if (parts[a]!.length < parts[b]!.length) {
        [a, b] = [b, a];
      }
      const merged = parts[a]!.concat(parts[b]!);
      for (const cell of parts[b]!) {
        ids[cell] = a;
      }
      if (bridgeRow(merged, ids)) {
        for (const cell of parts[b]!) {
          ids[cell] = b;
        }
        continue;
      }
      parts[a] = merged;
      parts[b] = [];
    }
  }
  const compact = [0];
  for (const [id, cells] of parts.entries()) {
    if (!cells.length) {
      continue;
    }
    for (const cell of cells) {
      ids[cell] = compact.length;
    }
    compact.push(owners[id]!);
  }
  return { ids, owners: compact };
}

/**
 * 仅对有孔分量比较横纵切口，每次严格减少行数或列数。
 * @throws 无，新的面号只改变矢量分片，不改变原有格子的用地归属。
 */
function simpleFaces(labels: Int32Array): Faces {
  const seen = new Uint8Array(count);
  const ids = new Int32Array(count);
  const owners = [0];
  const transposed = new Int32Array(count);
  let cut = false;
  const pending: number[][] = [];
  for (let i = 0; i < count; i++) {
    if (labels[i] && !seen[i]) {
      pending.push(flood(labels, i, seen));
    }
  }
  // 同一标签可能有多个互不连通的分量，使用独立标记以免对角相邻被误认为自接触。
  let token = 0;
  while (pending.length) {
    const cells = pending.pop()!;
    token--;
    for (const i of cells) {
      ids[i] = token;
    }
    const split = bridgeRow(cells, ids);
    if (!split) {
      const id = owners.length;
      owners.push(labels[cells[0]!]!);
      for (const i of cells) {
        ids[i] = id;
      }
      continue;
    }
    cut = true;
    const before = shortestCut(cells, ids, transposed, split);
    token--;
    for (const i of cells) {
      seen[i] = 0;
      if (before(i)) {
        ids[i] = token;
      }
    }
    for (const i of cells) {
      if (!seen[i]) {
        pending.push(flood(ids, i, seen));
      }
    }
  }
  if (cut) {
    return rejoin(ids, owners);
  }
  return {
    ids,
    owners,
  };
}

type Edge = {
  a: number;
  b: number;
  right: number;
  left: number;
};

/**
 * 每条异色格边仅登记一次。水平边向东、纵边向南，画布纵轴向下，右侧面顺时针。
 * @throws 无。
 */
function boundaryGraph(ids: Int32Array): Map<number, Edge[]> {
  const graph = new Map<number, Edge[]>();
  const add = (a: number, b: number, right: number, left: number): void => {
    if (left === right) {
      return;
    }
    const edge = {
      a,
      b,
      right,
      left,
    };
    for (const v of [a, b]) {
      const list = graph.get(v) ?? [];
      list.push(edge);
      graph.set(v, list);
    }
  };
  const at = (x: number, y: number): number => {
    if (x < 0 || x >= side || y < 0 || y >= side) {
      return 0;
    }
    return ids[y * side + x]!;
  };
  for (let y = 0; y <= side; y++) {
    for (let x = 0; x <= side; x++) {
      const v = y * growth.vertexSide + x;
      add(v, v + 1, at(x, y), at(x, y - 1));
      add(v, v + growth.vertexSide, at(x - 1, y), at(x, y));
    }
  }
  return graph;
}

type Arc = {
  end: number;
  reverse: boolean;
  curve: {
    points: Point2D[];
    conservative: Point2D[];
  };
};

const vertex = (v: number): Point2D => ({
  x: (v % growth.vertexSide) * step,
  y: Math.floor(v / growth.vertexSide) * step,
});

/**
 * 在设施占位环上定位原始拐角，拐角之间的网格点按路径进度落回精确线段。
 * 锁定面不改点；共边和三岔点统一查表。窄到在同一格丢失多个拐角时保留保守占位。
 * @throws 无，无法一一匹配的轮廓不移动。
 */
function fitOutline(
  outline: Map<number, number>,
  polygon: Point2D[],
  fitted: Map<number, Point2D>,
): void {
  const anchors = new Map<number, Point2D>();
  const corners: number[] = [];
  for (const [v, next] of outline) {
    if (outline.get(next)! - next !== next - v) {
      corners.push(next);
    }
  }
  for (const p of polygon) {
    let best = Infinity;
    let index = -1;
    for (const v of corners) {
      const q = vertex(v);
      const d = (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
      if (d < best) {
        best = d;
        index = v;
      }
    }
    if (anchors.has(index) || best > growth.maxOffset ** 2) {
      return;
    }
    anchors.set(index, p);
  }
  const start = anchors.keys().next().value!;
  const loop: number[] = [];
  let v = start;
  while (loop.length < outline.size) {
    loop.push(v);
    v = outline.get(v)!;
    if (v === start) {
      break;
    }
  }
  if (v !== start || loop.length !== outline.size) {
    return;
  }
  const keys = loop.filter((id) => anchors.has(id));
  const forward = keys.every((id, i) => anchors.get(id) === polygon[i]);
  const backward = keys.every(
    (id, i) => anchors.get(id) === polygon[(polygon.length - i) % polygon.length],
  );
  if (!forward && !backward) {
    return;
  }
  loop.push(start);
  const points = new Map<number, Point2D>();
  let first = 0;
  for (let end = 1; end < loop.length; end++) {
    const b = anchors.get(loop[end]!);
    if (!b) {
      continue;
    }
    const a = anchors.get(loop[first]!)!;
    for (let i = first; i < end; i++) {
      const t = (i - first) / (end - first);
      const p = {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      };
      const original = vertex(loop[i]!);
      if (
        Math.abs(p.x - original.x) > growth.maxOffset ||
        Math.abs(p.y - original.y) > growth.maxOffset
      ) {
        return;
      }
      points.set(loop[i]!, p);
    }
    first = end;
  }
  points.forEach((p, id) => fitted.set(id, p));
}

/**
 * 仅对独立的设施占位环回贴精确边界。两个设施共用格点时保持原来的安全间隔。
 * @throws 无。
 */
function lockVertices(occupied: Int32Array, locked: ZoneFeature[]): Map<number, Point2D> {
  const fitted = new Map<number, Point2D>();
  if (!locked.length) {
    return fitted;
  }
  const outlines = locked.map(() => new Map<number, number>());
  const blocked = new Set<number>();
  for (const [v, edges] of boundaryGraph(occupied)) {
    // 无法精确回贴的占位环也要保护，避免把保守留白当作自然岸线。
    fitted.set(v, vertex(v));
    const labels = new Set(edges.flatMap((edge) => [edge.left, edge.right]));
    labels.delete(0);
    if (labels.size !== 1 || edges.length !== 2) {
      labels.forEach((label) => blocked.add(label));
      continue;
    }
    for (const { a, b, right, left } of edges) {
      if (right && a === v) {
        outlines[right - 1]!.set(a, b);
      } else if (left && b === v) {
        outlines[left - 1]!.set(b, a);
      }
    }
  }
  for (const [i, zone] of locked.entries()) {
    if (!blocked.has(i + 1)) {
      fitOutline(outlines[i]!, zone.polygon, fitted);
    }
  }
  return fitted;
}

/**
 * 逐格检查曲线穿过的内部，贴格线的线段不占用任一侧。禁止切入水、陡坡和设施占位。
 * @throws 无。
 */
function staysOnLand(points: Point2D[], ids: Int32Array): boolean {
  for (let i = 1; i < points.length; i++) {
    let safe = true;
    trace(points[i - 1]!, points[i]!, (x, y) => {
      if (
        !Number.isInteger(x) &&
        !Number.isInteger(y) &&
        !ids[Math.floor(y) * side + Math.floor(x)]
      ) {
        safe = false;
      }
    });
    if (!safe) {
      return false;
    }
  }
  return true;
}

/**
 * 在等距格点上同步加权两轮，固定弧端。公共边双向平滑，外缘只允许向有地的一侧削角。
 * 每轴相对原点的偏移小于半格；凸组合不会超出图幅。简化若抄近路入水则只删共线点。
 * @throws 无，无法安全削角时沿用原弧。
 */
function smoothArc(raw: Point2D[], right: number, left: number, ids: Int32Array): Point2D[] {
  const outside = !right || !left;
  let points = raw;
  for (let pass = 0; pass < growth.smoothPasses; pass++) {
    points = points.map((p, i) => {
      const a = points[i - 1];
      const b = points[i + 1];
      if (!a || !b) {
        return p;
      }
      let weight: number = growth.neighborWeight;
      if (outside) {
        const turn = (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x);
        if ((right && turn <= 0) || (left && turn >= 0)) {
          return p;
        }
        weight = growth.shoreWeight;
      }
      const move = (axis: keyof Point2D): number => {
        const delta = (a[axis] + b[axis] - 2 * p[axis]) * weight;
        const origin = raw[i]![axis];
        return Math.max(
          origin - growth.tolerance,
          Math.min(origin + growth.tolerance, p[axis] + delta),
        );
      };
      return {
        x: move('x'),
        y: move('y'),
      };
    });
  }
  const path = simplifyRoad(points, growth.curveTolerance);
  if (staysOnLand(path, ids)) {
    return path;
  }
  if (staysOnLand(points, ids)) {
    return simplifyRoad(points, growth.collinear);
  }
  return simplifyRoad(raw, growth.collinear);
}

/**
 * 从三岔点到下一岔点提取公共弧，无岔闭环从任一顶点出发。
 * 图框与锁定边的进出口也作为弧端。左右两面反向引用同一条曲线和回退路径。
 * @throws 无，输入为已切除孔洞的平面网格。
 */
function arcs(faces: Faces, fitted: Map<number, Point2D>): Map<number, Arc>[] {
  const graph = boundaryGraph(faces.ids);
  const result = faces.owners.map(() => new Map<number, Arc>());
  const used = new Set<Edge>();
  const position = (v: number): Point2D => fitted.get(v) ?? vertex(v);
  const fixed = new Set<Edge>();
  for (const [v, edges] of graph) {
    const { x, y } = vertex(v);
    for (const edge of edges) {
      const horizontal = edge.b === edge.a + 1;
      const frame =
        (horizontal && (y === 0 || y === units.side)) ||
        (!horizontal && (x === 0 || x === units.side));
      if (frame || fitted.has(v)) {
        fixed.add(edge);
      }
    }
  }
  const junction = (edges: Edge[]): boolean =>
    edges.length !== 2 || fixed.has(edges[0]!) !== fixed.has(edges[1]!);
  const follow = (start: number, first: Edge): void => {
    if (used.has(first)) {
      return;
    }
    const points = [position(start)];
    let edge: Edge | undefined = first;
    let v = start;
    while (edge) {
      used.add(edge);
      if (edge.a === v) {
        v = edge.b;
      } else {
        v = edge.a;
      }
      points.push(position(v));
      const outgoing = graph.get(v)!;
      if (junction(outgoing) || v === start) {
        break;
      }
      edge = outgoing.find((candidate) => !used.has(candidate));
    }
    let { right, left } = first;
    if (first.b === start) {
      [right, left] = [left, right];
    }
    let tolerance: number = growth.collinear;
    if (right && left && !fixed.has(first)) {
      tolerance = growth.tolerance;
    }
    const conservative = simplifyRoad(points, tolerance);
    const curve = {
      points: conservative,
      conservative,
    };
    if (!fixed.has(first)) {
      curve.points = smoothArc(points, right, left, faces.ids);
    }
    if (right) {
      result[right]!.set(start, {
        end: v,
        reverse: false,
        curve,
      });
    }
    if (left) {
      result[left]!.set(v, {
        end: start,
        reverse: true,
        curve,
      });
    }
  };
  for (const [v, edges] of graph) {
    if (junction(edges)) {
      for (const edge of edges) {
        follow(v, edge);
      }
    }
  }
  for (const [v, edges] of graph) {
    for (const edge of edges) {
      follow(v, edge);
    }
  }
  return result;
}

/**
 * 按方向读取公共弧，省略每段末点。保留拓扑索引，便于局部回退后重新组环。
 * @throws 面的网格边断裂或包含多个环时抛出错误。
 */
function ring(edges: Map<number, Arc>): Point2D[] {
  const start = edges.keys().next().value!;
  const polygon: Point2D[] = [];
  let v = start;
  let remaining = edges.size;
  do {
    const arc = edges.get(v);
    if (!arc || !remaining) {
      throw new Error('分区弧段不闭合');
    }
    remaining--;
    const points = arc.curve.points;
    if (arc.reverse) {
      for (let i = points.length - 1; i > 0; i--) {
        polygon.push(points[i]!);
      }
    } else {
      for (let i = 0; i < points.length - 1; i++) {
        polygon.push(points[i]!);
      }
    }
    v = arc.end;
  } while (v !== start);
  if (remaining) {
    throw new Error('分区弧段包含多个环');
  }
  return polygon;
}

/**
 * 先按外包框排除不相交面，再对候选对检查正面积重叠，允许共边与共点。
 * @throws 无。
 */
function overlaps(a: PolygonInfo, b: PolygonInfo): boolean {
  return (
    a.maxX > b.minX &&
    b.maxX > a.minX &&
    a.maxY > b.minY &&
    b.maxY > a.minY &&
    conflicts(a.polygon, b.polygon)
  );
}

/**
 * 按纵坐标扫描有效外环，只比较纵向范围有交集的面，避免切桥后大量分片两两全查。
 * @throws 无，退化环先标记为待回退，不参与面积计算。
 */
function invalidFaces(polygons: Point2D[][], locked: PolygonInfo[]): Set<number> {
  const invalid = new Set<number>();
  const faces = [];
  for (const [id, polygon] of polygons.entries()) {
    if (!validPath(polygon, true)) {
      invalid.add(id);
      continue;
    }
    const info = polygonInfo(polygon);
    if (locked.some((zone) => overlaps(info, zone))) {
      invalid.add(id);
    }
    faces.push({
      id,
      info,
    });
  }

  faces.sort((a, b) => a.info.minY - b.info.minY);
  for (const [i, face] of faces.entries()) {
    for (let j = i + 1; j < faces.length; j++) {
      const other = faces[j]!;
      if (other.info.minY >= face.info.maxY) {
        break;
      }
      if (overlaps(face.info, other.info)) {
        invalid.add(face.id);
        invalid.add(other.id);
      }
    }
  }
  return invalid;
}

/**
 * 检查所有环及相邻面，回退问题面涉及的公共弧，两侧自动同步。每轮至少撤销一条平滑弧。
 * @throws 网格面的弧段断裂时抛出错误，保守轮廓仍冲突时返回空值。
 */
function checkedRings(paths: Map<number, Arc>[], locked: PolygonInfo[]): Point2D[][] | null {
  while (true) {
    const polygons = paths.map(ring);
    const invalid = invalidFaces(polygons, locked);
    if (!invalid.size) {
      return polygons;
    }

    const rollback = new Set<Arc['curve']>();
    for (const i of invalid) {
      for (const { curve } of paths[i]!.values()) {
        if (curve.points !== curve.conservative) {
          rollback.add(curve);
        }
      }
    }
    if (!rollback.size) {
      return null;
    }
    for (const curve of rollback) {
      curve.points = curve.conservative;
    }
  }
}

type Areas = NonNullable<Project['developmentAreas']>;

/**
 * 允许落在组团边线上的种子，先查原坐标，再检查生长格。
 * @throws 无。
 */
function containsSeed(areas: Areas, seed: DistrictSeed): boolean {
  return areas.some(
    ({ polygon }) =>
      pointInPolygon(seed, polygon) ||
      polygon.some((a, i) => {
        const b = polygon[(i + 1) % polygon.length]!;
        return distance(seed, projectPoint(seed, a, b)) <= growth.collinear;
      }),
  );
}

/**
 * 对生长环和开发组团的所有交点切边，仅保留交集内外分界。
 * 共线段去重后沿半边走面，避免斜边、凹口和重叠组团产生越界或重复分配。
 * @throws 非法输入导致无法求面时透传几何错误。
 */
function clipDevelopment(polygon: Point2D[], areas: Areas): Point2D[][] {
  const box = polygonInfo(polygon);
  const nearby = areas.filter((area) => {
    const b = polygonInfo(area.polygon);
    return b.minX < box.maxX && b.maxX > box.minX && b.minY < box.maxY && b.maxY > box.minY;
  });
  const inside = (p: Point2D): boolean =>
    pointInPolygon(p, polygon) && nearby.some((area) => pointInPolygon(p, area.polygon));
  const rings = [polygon, ...nearby.map((area) => area.polygon)];
  const lines = rings.map((ring) => ({ points: ring.concat(ring[0]!) }));
  const onSide = (a: Point2D, b: Point2D, sign: number): boolean => {
    const mid = mix(a, b, growth.half);
    const scale = (sign * growth.sideProbe) / distance(a, b);
    return inside({
      x: mid.x + (a.y - b.y) * scale,
      y: mid.y + (b.x - a.x) * scale,
    });
  };
  const boundary = new Map<string, { points: Point2D[] }>();
  for (const { points } of streetGraph(lines).edges) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      if (onSide(a, b, 1) === onSide(a, b, -1)) {
        continue;
      }
      boundary.set([pointKey(a), pointKey(b)].sort().join('/'), { points: [a, b] });
    }
  }
  const edges = [...boundary.values()];
  let faces = streetFaces(edges);
  const enclosed = (face: { polygon: Point2D[] }): boolean =>
    onSide(face.polygon[0]!, face.polygon[1]!, 1);
  // 多组团围出的孔洞可能小于一个规划格。穿孔切开，使无内环的分区协议也能保留空地。
  const holes = faces.filter((face) => !enclosed(face));
  if (holes.length) {
    for (const hole of holes) {
      const { minY, maxY } = polygonInfo(hole.polygon);
      const y = (minY + maxY) * growth.half;
      edges.push({
        points: [
          { x: box.minX, y },
          { x: box.maxX, y },
        ],
      });
    }
    faces = streetFaces(edges).filter(enclosed);
  }
  return faces.map((face) => face.polygon).filter((ring) => validPath(ring, true));
}

/**
 * 将每个种子的最大分片赋予原 ID，其余分片稳定编号并避让工程内已使用的 ID。
 * 水平切桥在陡山边界产生的极小碎片（面积小于 minCells 格）不再输出，保留各区主轮廓。
 * @throws 生成的环退化或不闭合时抛出错误。
 */
function vectorize(
  labels: Int32Array,
  seeds: DistrictSeed[],
  reserved: Set<string>,
  fitted: Map<number, Point2D>,
  locked: ZoneFeature[],
  minCells: number,
  areas?: Areas,
): ZoneFeature[] {
  const faces = simpleFaces(labels);
  const facilities = locked.map((zone) => polygonInfo(zone.polygon));
  let rings = checkedRings(arcs(faces, fitted).slice(1), facilities);
  if (!rings && fitted.size) {
    // 精确回贴本身挤压了通道时，恢复预留格轮廓，手绘设施仍使用原始多边形。
    for (const id of fitted.keys()) {
      fitted.set(id, vertex(id));
    }
    rings = checkedRings(arcs(faces, fitted).slice(1), facilities);
  }
  if (!rings) {
    throw new Error('分区矢量化产生无效轮廓');
  }
  const bySeed = seeds.map(() => [] as Point2D[][]);
  for (const [i, polygon] of rings.entries()) {
    const parts = bySeed[faces.owners[i + 1]! - 1]!;
    if (areas) {
      parts.push(...clipDevelopment(polygon, areas));
    } else {
      parts.push(polygon);
    }
  }
  const minFragmentArea = minCells * step * step;
  const zones: ZoneFeature[] = [];
  for (const [i, seed] of seeds.entries()) {
    const polygons = bySeed[i]!;
    if (areas && !polygons.length) {
      throw new Error(`种子 ${seed.id} (${seed.x}, ${seed.y}) 在开发边界内没有有效分区`);
    }
    const ordered = polygons
      .map((polygon) => ({
        polygon,
        area: polygonInfo(polygon).area,
      }))
      .sort((a, b) => b.area - a.area);
    let suffix = 1;
    for (const [part, { polygon, area }] of ordered.entries()) {
      if (part > 0 && area < minFragmentArea) {
        continue;
      }
      let id = seed.id;
      if (part) {
        do {
          suffix++;
          const tail = '-' + suffix;
          id = seed.id.slice(0, feature.id.maxLength! - tail.length) + tail;
        } while (reserved.has(id));
        reserved.add(id);
      }
      zones.push({
        id,
        districtId: seed.id,
        phase: seed.phase,
        category: seed.category,
        name: seed.name,
        note: seed.note,
        polygon,
      });
    }
  }
  return zones;
}

/**
 * 按生态与建设用地资格生成无缝共边用地。仅替换未锁定分区，覆盖率按最终矢量重新计算。
 * @throws 缺少可建依据、种子无效、锁定 ID 不存在、要素 ID 冲突或结果未通过校验时抛出错误。
 */
export function generateDistricts(project: Project, options: DistrictOptions): DistrictResult {
  const parsed = generateDistrictsSchema.parse(options);
  const { seeds, preserveLocked = true, roadBarriers = true, minCells = growth.minCells } = parsed;
  const { plan } = project;
  const areas = parsed.developmentAreas ?? project.developmentAreas;
  const explicit = new Set(parsed.lockedIds);
  const locked = plan.zones.filter(
    (zone) =>
      explicit.has(zone.id) ||
      (preserveLocked &&
        (growth.locked.has(zone.category) ||
          (areas && isGreen(zone.category) && !zone.districtId))),
  );
  const reserved = new Set(
    [...locked, ...plan.roads, ...plan.transit, ...plan.notes, ...plan.interchanges].map(
      (f) => f.id,
    ),
  );
  const lockedIds = new Set(locked.map((z) => z.id));
  for (const id of explicit) {
    if (!lockedIds.has(id)) {
      throw new Error('找不到锁定分区 ' + id);
    }
  }
  for (const seed of seeds) {
    if (areas && !containsSeed(areas, seed)) {
      throw new Error(`种子 ${seed.id} (${seed.x}, ${seed.y}) 位于开发边界外`);
    }
    if (reserved.has(seed.id)) {
      throw new Error('种子 ID 重复或与保留要素冲突 ' + seed.id);
    }
    reserved.add(seed.id);
  }

  const data = surveyData(project);
  const mask = buildableMask(data);
  if (!mask) {
    throw new Error('需要实测高程与水域掩膜或统一水位才能生成用地');
  }
  const available = landMask(data)!;
  const scope = developmentMask(areas);
  if (scope) {
    for (const seed of seeds) {
      scope[seedCell(seed)] = 1;
    }
    for (let i = 0; i < count; i++) {
      available[i] = available[i]! & scope[i]!;
    }
  }
  const occupied = reserve(available, locked);
  const labels = grow(seeds, available, mask, barriers(project, roadBarriers), data);
  mergeSmall(labels, seeds, minCells, mask);
  trimSpurs(labels, seeds, occupied, mask);
  const fitted = lockVertices(occupied, locked);
  if (areas) {
    // 生态种子可上坡，但建设与坡地共边必须固定，防止平滑把建筑推上陡坡。
    for (let i = 0; i < count; i++) {
      if (mask[i] || !labels[i] || !neighbors(i).some((n) => mask[n] && labels[n])) {
        continue;
      }
      const corner = Math.floor(i / side) * growth.vertexSide + (i % side);
      for (const v of [
        corner,
        corner + 1,
        corner + growth.vertexSide,
        corner + growth.vertexSide + 1,
      ]) {
        fitted.set(v, vertex(v));
      }
    }
  }
  const generated = vectorize(
    labels,
    seeds,
    reserved,
    fitted,
    locked,
    minCells,
    areas,
  );
  const updatedPlan = validatePlan({
    ...plan,
    zones: [...locked, ...generated],
  });
  const coverage = measureCoverage(mask, updatedPlan.zones, data.spanM, areas);
  return {
    zones: updatedPlan.zones,
    stats: {
      ...(coverage.developmentMetrics && { developmentMetrics: coverage.developmentMetrics }),
      generated: generated.length,
      locked: locked.length,
      buildableCoveragePct: coverage.buildableCoveragePct,
      uncovered: coverage.uncoveredBuildable,
    },
    updatedPlan,
  };
}
