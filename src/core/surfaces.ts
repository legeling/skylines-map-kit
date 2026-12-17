import type { GeoJsonOverlay, Point2D } from '../types/planner';
import { terrainKinds } from './schema';

export type SampleKind = (typeof terrainKinds)[number];
export type TerrainMode = SampleKind | 'diagram' | 'photo' | 'height';
export function isSample(kind: unknown): kind is SampleKind {
  return terrainKinds.some((item) => item === kind);
}

type Pair = [number, number];
function curve(start: Pair, ...arcs: [number, number, number, number][]): Point2D[] {
  let [x, y] = start;
  const path = [{ x, y }];
  for (const [cx, cy, ex, ey] of arcs) {
    for (let i = 1; i <= 16; i++) {
      const t = i / 16,
        s = 1 - t;
      path.push({
        x: x * s * s + 2 * cx * s * t + ex * t * t,
        y: y * s * s + 2 * cy * s * t + ey * t * t,
      });
    }
    x = ex;
    y = ey;
  }
  return path;
}

// The 2D sheet, 3D shoreline, interactive diagrams and exchange package share one shoreline.
export function waterFor(kind: SampleKind): Pick<GeoJsonOverlay, 'lines' | 'polygons'> {
  if (kind === 'twin_rivers')
    return {
      lines: [
        {
          kind: 'water',
          width: 54,
          points: curve(
            [1000, 388],
            [740, 445, 650, 515],
            [560, 585, 465, 600],
            [370, 615, 270, 630],
            [170, 645, 85, 692.5],
            [0, 740, 0, 740],
          ),
        },
        {
          kind: 'water',
          width: 35,
          points: curve(
            [350, 0],
            [365, 210, 360, 320],
            [355, 430, 362.5, 522.5],
            [370, 615, 370, 615],
          ),
        },
      ],
      polygons: [],
    };
  if (kind === 'harbor_peninsula')
    return {
      lines: [],
      polygons: [
        {
          kind: 'water',
          rings: [
            [
              ...curve(
                [0, 620],
                [160, 700, 320, 845],
                [590, 910, 685, 740],
                [735, 580, 650, 430],
                [596, 322, 663, 311],
                [732, 302, 739, 495],
                [747, 584, 801, 588],
                [962, 597, 1000, 574],
              ),
              { x: 1000, y: 1000 },
              { x: 0, y: 1000 },
            ],
          ],
        },
      ],
    };
  if (kind === 'freight_plain')
    return {
      polygons: [],
      lines: [
        {
          kind: 'water',
          width: 34,
          points: curve(
            [0, 710],
            [170, 560, 298, 606],
            [495, 665, 624, 627],
            [820, 555, 1000, 600],
          ),
        },
        {
          kind: 'water',
          width: 20,
          points: curve([0, 260], [94, 370, 60, 475], [38, 596, 99, 640]),
        },
      ],
    };
  return {
    lines: [
      { kind: 'water', width: 26, points: curve([0, 450], [155, 513, 303, 471]) },
      {
        kind: 'water',
        width: 23,
        points: curve([694, 420], [744, 389, 798, 437], [910, 537, 1000, 460]),
      },
    ],
    polygons: [
      {
        kind: 'water',
        rings: [
          curve(
            [300, 471],
            [345, 302, 449, 358],
            [545, 401, 628, 357],
            [760, 339, 663, 481],
            [580, 646, 440, 602],
            [304, 578, 300, 471],
          ).slice(0, -1),
        ],
      },
    ],
  };
}
