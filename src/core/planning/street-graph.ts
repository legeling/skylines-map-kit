import type { Point2D as P, RoadFeature } from '../../types/planner';
import { projectPoint } from '../geometry-edit';

const GRAPH = Object.freeze({
  tolerance: 1e-7,
  precision: 1e6,
  bucket: 12,
});

export type Line = P[];
export type Trace = Pick<RoadFeature, 'points' | 'grade'>;
export interface JunctionPoint extends P {
  edges: Edge[];
}
export interface Edge {
  index: number;
  from: JunctionPoint;
  to: JunctionPoint;
  points: Line;
  start: number;
  end: number;
}
interface Segment {
  a: P;
  b: P;
  start: number;
  index: number;
  length: number;
}
interface Cut {
  station: number;
  point: P;
}

/** 只保留协议要求的坐标，防止里程和邻接表写入工程。
 * @throws 无。
 */
export function xy(p: P): P {
  return { x: p.x, y: p.y };
}

/** 计算千分图幅中的弦长。
 * @throws 无。
 */
export function distance(a: P, b: P): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 在同一条原始弦上按参数插值。
 * @throws 无。
 */
export function mix(a: P, b: P, t: number): P {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** 生成空间散列使用的稳定坐标键。
 * @throws 无。
 */
export function pointKey(p: P): string {
  return Math.round(p.x * GRAPH.precision) + ',' + Math.round(p.y * GRAPH.precision);
}

/** 用覆盖包围盒的全部桶检索候选，长线段不会因端点离得远而漏检。
 * @throws 无。
 */
export class SpatialIndex<T> {
  private readonly cells = new Map<string, T[]>();
  constructor(private readonly size: number = GRAPH.bucket) {}
  private visit(a: P, b: P, pad: number, fn: (key: string) => void): void {
    for (
      let x = Math.floor((Math.min(a.x, b.x) - pad) / this.size);
      x <= Math.floor((Math.max(a.x, b.x) + pad) / this.size);
      x++
    ) {
      for (
        let y = Math.floor((Math.min(a.y, b.y) - pad) / this.size);
        y <= Math.floor((Math.max(a.y, b.y) + pad) / this.size);
        y++
      ) {
        fn(x + ',' + y);
      }
    }
  }
  /** 写入带净空的边界。
   * @throws 无。
   */
  add(a: P, b: P, item: T, pad = 0): void {
    this.visit(a, b, pad, (key) => {
      const cell = this.cells.get(key);
      if (cell) {
        cell.push(item);
      } else {
        this.cells.set(key, [item]);
      }
    });
  }
  /** 跨桶去重，精确判交留给调用者。
   * @throws 无。
   */
  query(a: P, b: P, pad = 0): Set<T> {
    const result = new Set<T>();
    this.visit(a, b, pad, (key) => {
      for (const item of this.cells.get(key) ?? []) {
        result.add(item);
      }
    });
    return result;
  }
}

/** 同层交点优先沿已有端点归一。跨层只允许两个道路端点换层。
 * @throws 无。
 */
function contacts(a: Segment, b: Segment, lines: Trace[], record: (p: P) => void): void {
  const left = lines[a.index]!,
    right = lines[b.index]!;
  const eps = GRAPH.tolerance;
  if ((left.grade ?? 'ground') !== (right.grade ?? 'ground')) {
    for (const p of [left.points[0]!, left.points.at(-1)!]) {
      if (
        (distance(p, right.points[0]!) < eps || distance(p, right.points.at(-1)!) < eps) &&
        distance(p, projectPoint(p, a.a, a.b)) < eps &&
        distance(p, projectPoint(p, b.a, b.b)) < eps
      ) {
        record(p);
      }
    }
    return;
  }
  const dx = a.b.x - a.a.x,
    dy = a.b.y - a.a.y,
    ex = b.b.x - b.a.x,
    ey = b.b.y - b.a.y;
  const det = dx * ey - dy * ex;
  const x = b.a.x - a.a.x,
    y = b.a.y - a.a.y;
  if (Math.abs(det) < eps * a.length * b.length) {
    for (const p of [a.a, a.b, b.a, b.b]) {
      if (
        distance(p, projectPoint(p, a.a, a.b)) < eps &&
        distance(p, projectPoint(p, b.a, b.b)) < eps
      ) {
        record(p);
      }
    }
    return;
  }
  const t = (x * ey - y * ex) / det,
    u = (x * dy - y * dx) / det;
  if (t >= -eps && t <= 1 + eps && u >= -eps && u <= 1 + eps) {
    const hit = mix(a.a, a.b, t);
    if (ex === 0) {
      hit.x = b.a.x;
    }
    if (ey === 0) {
      hit.y = b.a.y;
    }
    record([a.a, a.b, b.a, b.b].find((p) => distance(hit, p) < eps) ?? hit);
  }
}

/** 冻结所有输入折线，再按各自原始累计里程一次切边，避免后插路口漂移。
 * @throws 无。空折线和重复采样点不产生边。
 */
export function streetGraph(lines: Trace[]): { nodes: JunctionPoint[]; edges: Edge[] } {
  const bins = new SpatialIndex<Segment>();
  const vertices: Cut[][] = [];
  const cuts: Cut[][] = lines.map(() => []);
  for (const [index, line] of lines.entries()) {
    const raw: Cut[] = [];
    vertices.push(raw);
    let start = 0;
    for (const [i, b] of line.points.entries()) {
      if (i) {
        const a = line.points[i - 1]!,
          length = distance(a, b);
        if (length < GRAPH.tolerance) {
          continue;
        }
        const segment = { a, b, start, length, index };
        for (const other of bins.query(a, b)) {
          if (other.index === index) {
            continue;
          }
          contacts(segment, other, lines, (point) => {
            for (const s of [segment, other]) {
              cuts[s.index]!.push({ point, station: s.start + distance(s.a, point) });
            }
          });
        }
        bins.add(a, b, segment);
        start += length;
      }
      raw.push({ point: b, station: start });
    }
    if (raw.length > 1) {
      cuts[index]!.push(raw[0]!, raw.at(-1)!);
    }
  }
  const lookup = new Map<string, JunctionPoint>();
  const node = (p: P): JunctionPoint => {
    const key = pointKey(p);
    const existing = lookup.get(key);
    if (existing) {
      return existing;
    }
    const created = { ...xy(p), edges: [] };
    lookup.set(key, created);
    return created;
  };
  const edges: Edge[] = [];
  for (const [index, list] of cuts.entries()) {
    const raw = vertices[index]!;
    list.sort((a, b) => a.station - b.station);
    let cursor = 0;
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1]!,
        b = list[i]!;
      if (b.station - a.station < GRAPH.tolerance) {
        continue;
      }
      const from = node(a.point),
        to = node(b.point);
      const points = [xy(from)];
      while (cursor < raw.length && raw[cursor]!.station < b.station - GRAPH.tolerance) {
        const v = raw[cursor++]!;
        if (v.station > a.station + GRAPH.tolerance) {
          points.push(xy(v.point));
        }
      }
      points.push(xy(to));
      const e = { index, from, to, points, start: a.station, end: b.station };
      from.edges.push(e);
      to.edges.push(e);
      edges.push(e);
    }
  }
  return { nodes: [...lookup.values()], edges };
}

/** 以每条半边右侧为街坊，按顶点切线极角选下一条边。外部面和退化面不分地。
 * @throws 无。
 */
export function streetFaces(lines: Trace[]): { polygon: Line; area: number; indices: number[] }[] {
  const { edges } = streetGraph(lines);
  const half = edges.flatMap((e) => [e.points, e.points.slice().reverse()]);
  const fans = new Map<string, number[]>();
  const angle = (i: number): number => {
    const [a, b] = half[i]!;
    return Math.atan2(b!.y - a!.y, b!.x - a!.x);
  };
  for (const [i, path] of half.entries()) {
    const key = pointKey(path[0]!);
    const fan = fans.get(key) ?? [];
    fan.push(i);
    fans.set(key, fan);
  }
  for (const fan of fans.values()) {
    fan.sort((a, b) => angle(a) - angle(b));
  }
  const seen = new Set<number>(),
    faces = [];
  for (const start of half.keys()) {
    if (seen.has(start)) {
      continue;
    }
    let index = start,
      twice = 0;
    const polygon: Line = [],
      indices: number[] = [];
    do {
      seen.add(index);
      const path = half[index]!;
      indices.push(edges[index >> 1]!.index);
      for (let j = 1; j < path.length; j++) {
        const a = path[j - 1]!,
          b = path[j]!;
        polygon.push(a);
        twice += a.x * b.y - b.x * a.y;
      }
      const fan = fans.get(pointKey(path.at(-1)!))!;
      index = fan[(fan.indexOf(index ^ 1) + fan.length - 1) % fan.length]!;
    } while (index !== start);
    if (twice > GRAPH.tolerance) {
      faces.push({ polygon, area: twice / 2, indices });
    }
  }
  return faces;
}
