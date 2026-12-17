import type { Point2D, SurveyPoint } from '../../types/planner';
const boundaries = [
  ['x', 0, 1],
  ['x', 1000, -1],
  ['y', 0, 1],
  ['y', 1000, -1],
] as const;
const inside = ({ x, y }: Point2D): boolean => x >= 0 && y >= 0 && x <= 1000 && y <= 1000;
const same = (a: Point2D, b: Point2D): boolean => a.x === b.x && a.y === b.y;
function cross(a: SurveyPoint, b: SurveyPoint, k: 'x' | 'y', edge: number): SurveyPoint {
  const t = (edge - a[k]) / (b[k] - a[k]);
  const point: SurveyPoint =
    k === 'x' ? { x: edge, y: a.y + t * (b.y - a.y) } : { x: a.x + t * (b.x - a.x), y: edge };
  if (a.deckM !== undefined && b.deckM !== undefined)
    point.deckM = a.deckM + (b.deckM - a.deckM) * t;
  return point;
}
// Keep separate runs when a road leaves the playable frame and re-enters. Clamping endpoints
// independently would invent a road along the border and displace off-map junctions.
export function clipLine(path: SurveyPoint[]): SurveyPoint[][] {
  if (path.every(inside)) return [path];
  const result: SurveyPoint[][] = [];
  let last: SurveyPoint[] | undefined;
  for (let i = 1; i < path.length; i++) {
    let a = path[i - 1]!,
      b = path[i]!,
      skip = false;
    for (const [k, edge, sign] of boundaries) {
      const left = (a[k] - edge) * sign < 0,
        right = (b[k] - edge) * sign < 0;
      if (left && right) {
        skip = true;
        break;
      }
      if (left) a = cross(a, b, k, edge);
      else if (right) b = cross(a, b, k, edge);
    }
    if (skip || same(a, b)) continue;
    if (last && same(last[last.length - 1]!, a)) last.push(b);
    else {
      last = [a, b];
      result.push(last);
    }
  }
  return result;
}
export function clipRing(ring: Point2D[]): Point2D[] {
  if (ring.every(inside)) return ring;
  for (const [k, edge, sign] of boundaries) {
    if (!ring.length) return [];
    let a = ring[ring.length - 1]!;
    const out: Point2D[] = [];
    for (const b of ring) {
      const left = (a[k] - edge) * sign < 0,
        right = (b[k] - edge) * sign < 0;
      if (left !== right) out.push(cross(a, b, k, edge));
      if (!right) out.push(b);
      a = b;
    }
    ring = out;
  }
  return ring.length >= 3 ? ring : [];
}
