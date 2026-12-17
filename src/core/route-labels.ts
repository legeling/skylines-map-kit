import type { MapPlan, Point2D, RenderOptions, RoadFeature } from '../types/planner';

// The stroke and label clearance use the same map units, regardless of PNG resolution.
export function roadWidth(road: RoadFeature): number {
  const standard = road.tier === 'highway' ? 6 : road.tier === 'arterial' ? 4 : 2;
  const width = standard === 6 ? 11 : standard === 4 ? 7.5 : 4.5;
  return width * Math.min(1.55, Math.max(0.72, Math.sqrt((road.lanes ?? standard) / standard)));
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

export function routeLabels(plan: MapPlan, options: RenderOptions): ReservedRoutes {
  const { layers, selectedItem } = options;
  const segments: Segment[] = [];
  const anchors = new Map<string, Segment>();
  function add(path: Point2D[], clearance: number, road?: string): void {
    let longest = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!,
        b = path[i]!;
      const dx = b.x - a.x,
        dy = b.y - a.y,
        length = Math.hypot(dx, dy);
      if (!length) continue;
      // Prefer the upper side of the road, or the right side of a north-south road.
      const sign = Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : Math.sign(dy);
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
  for (const road of plan.roads) {
    const layer = road.tier === 'highway' ? layers.highways : layers.arterials;
    if (layer.visible && layer.opacity > 0)
      add(road.points, roadWidth(road) / 2 + (road.id === selectedItem?.id ? 5 : 4), road.id);
  }
  if (layers.transit.visible && layers.transit.opacity > 0)
    for (const line of plan.transit) add(line.stops, 5);

  function crosses(x: number, y: number, w: number, h: number): boolean {
    // Separating axes for a line segment and a padded rectangle: X, Y and segment normal.
    for (const s of segments) {
      const dx = x - s.x,
        dy = y - s.y,
        rx = w + s.clearance,
        ry = h + s.clearance;
      if (Math.abs(dx) > rx + s.halfX || Math.abs(dy) > ry + s.halfY) continue;
      if (Math.abs(dx * s.nx + dy * s.ny) <= rx * Math.abs(s.nx) + ry * Math.abs(s.ny)) return true;
    }
    return false;
  }
  return { anchors, crosses };
}

export function roadOffsets(s: Segment, w: number, h: number): [number, number][] {
  // Project the whole text box onto the normal. A fixed vertical offset can cover a bend.
  const d = (w + s.clearance) * Math.abs(s.nx) + (h + s.clearance) * Math.abs(s.ny) + 1;
  const x = s.nx * d,
    y = s.ny * d;
  return [
    [x, y],
    [-x, -y],
    [x * 1.55, y * 1.55],
    [-x * 1.55, -y * 1.55],
  ];
}
