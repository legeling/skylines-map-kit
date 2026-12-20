import { baseRoadWidth, derivePlanGeometry, type PlanGeometry } from './plan-geometry';
import { roadSections } from './interchanges';
import type { MapPlan, Point2D, RenderOptions, RoadFeature } from '../types/planner';

const LABELS = Object.freeze({
  roadGap: 4,
  selectedGap: 5,
  transitGap: 5,
  edgeGap: 1,
  outerOffset: 1.55,
});

/**
 * 保持蓝图笔画与路名避让采用相同的基础路宽。
 * @throws 无。
 */
export function roadWidth(road: RoadFeature): number {
  return baseRoadWidth(road);
}

interface Segment extends Point2D {
  halfX: number;
  halfY: number;
  nx: number;
  ny: number;
  clearance: number;
}

interface ReservedRoutes {
  anchors: ReadonlyMap<string, Segment>;
  crosses(x: number, y: number, w: number, h: number): boolean;
}

/**
 * 为路名选择最长直段，并在避让检测中保留每一段圆弧弦线。
 * @throws 无。
 */
export function routeLabels(plan: MapPlan, options: RenderOptions): ReservedRoutes {
  const { layers, selectedItem } = options;
  const segments: Segment[] = [];
  const anchors = new Map<string, Segment>();
  /**
   * 收集线段的包围盒与法向，用于文字矩形的分离轴检测。
   * @throws 无。
   */
  function add(path: Point2D[], clearance: number, road?: string): void {
    let longest = 0;
    const previous = road && anchors.get(road);
    if (previous) {
      longest = Math.hypot(previous.halfX, previous.halfY) * 2;
    }
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!,
        b = path[i]!;
      const dx = b.x - a.x,
        dy = b.y - a.y,
        length = Math.hypot(dx, dy);
      if (!length) {
        continue;
      }
      // Prefer the upper side of the road, or the right side of a north-south road.
      let sign = Math.sign(dx);
      if (Math.abs(dx) < Math.abs(dy)) {
        sign = Math.sign(dy);
      }
      const s = {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        halfX: Math.abs(dx) / 2,
        halfY: Math.abs(dy) / 2,
        nx: (sign * dy) / length,
        ny: (-sign * dx) / length,
        clearance,
      };
      segments.push(s);
      if (road && length > longest) {
        longest = length;
        anchors.set(road, s);
      }
    }
  }
  // 蓝图已传入派生数据，直接调用独立标注绘制时才需补算。
  let geometry: PlanGeometry;
  if ('junctions' in plan && Array.isArray(plan.junctions)) {
    geometry = plan as PlanGeometry;
  } else {
    geometry = derivePlanGeometry(plan);
  }
  if (layers.highways.visible && layers.highways.opacity > 0) {
    for (const junction of geometry.junctions) {
      for (const ramp of junction.ramps) {
        add(ramp.points, ramp.width / 2 + LABELS.roadGap);
      }
      if (junction.ring) {
        add(junction.ring.points, junction.ring.width / 2 + LABELS.roadGap);
      }
    }
  }
  for (const road of geometry.roads) {
    if (road.tier === 'local') {
      continue;
    }
    let layer = layers.arterials;
    if (road.tier === 'highway') {
      layer = layers.highways;
    }
    if (!layer.visible || layer.opacity <= 0) {
      continue;
    }
    let gap: number = LABELS.roadGap;
    if (road.id === selectedItem?.id) {
      gap = LABELS.selectedGap;
    }
    for (const section of roadSections(road, geometry.junctions)) {
      add(section.points, roadWidth(road) / 2 + gap, road.id);
    }
  }
  if (layers.transit.visible && layers.transit.opacity > 0) {
    for (const line of plan.transit) {
      add(line.stops, LABELS.transitGap);
    }
  }

  /**
   * 用矩形两轴和弦线法向排除不相交的路段。
   * @throws 无。
   */
  function crosses(x: number, y: number, w: number, h: number): boolean {
    for (const s of segments) {
      const dx = x - s.x,
        dy = y - s.y,
        rx = w + s.clearance,
        ry = h + s.clearance;
      if (Math.abs(dx) > rx + s.halfX || Math.abs(dy) > ry + s.halfY) {
        continue;
      }
      if (Math.abs(dx * s.nx + dy * s.ny) <= rx * Math.abs(s.nx) + ry * Math.abs(s.ny)) {
        return true;
      }
    }
    return false;
  }
  return { anchors, crosses };
}

/**
 * 沿线段法向给出文字框在道路两侧的候选偏移。
 * @throws 无。
 */
export function roadOffsets(s: Segment, w: number, h: number): [number, number][] {
  // Project the whole text box onto the normal. A fixed vertical offset can cover a bend.
  const d =
    (w + s.clearance) * Math.abs(s.nx) + (h + s.clearance) * Math.abs(s.ny) + LABELS.edgeGap;
  const x = s.nx * d,
    y = s.ny * d;
  return [
    [x, y],
    [-x, -y],
    [x * LABELS.outerOffset, y * LABELS.outerOffset],
    [-x * LABELS.outerOffset, -y * LABELS.outerOffset],
  ];
}
