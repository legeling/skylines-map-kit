import type { Point2D } from '../../types/planner';

export function at(x: number, y: number): Point2D {
  return { x, y };
}
export function path(...points: [number, number][]): Point2D[] {
  return points.map(([x, y]) => at(x, y));
}
