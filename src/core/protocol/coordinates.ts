import { z } from 'zod';
import type { GameVersion, Point2D } from '../../types/planner';

export const SPAN_M: Readonly<Record<GameVersion, number>> = { cs2: 14336, cs1: 17280 };
export const frameSchema = z
  .strictObject({
    game: z.enum(['cs2', 'cs1']),
    spanM: z.union([z.literal(14336), z.literal(17280)]),
    axis: z.literal('east-south'),
    origin: z.literal('north-west'),
    units: z.literal(1000),
  })
  .refine((f) => f.spanM === SPAN_M[f.game], '游戏版本与图幅不符');
export type Frame = z.output<typeof frameSchema>;
export type WorldPoint = { eastM: number; northM: number };

export function frame(game: GameVersion): Frame {
  return frameSchema.parse({
    game,
    spanM: SPAN_M[game],
    axis: 'east-south',
    origin: 'north-west',
    units: 1000,
  });
}

function within(value: number, min: number, max: number): number {
  if (!Number.isFinite(value) || value < min || value > max) throw new RangeError('坐标超出图幅');
  return value;
}

// These are exchange-local metres. Native adapters must supply their own north/axis transform.
export function toWorld(game: GameVersion, p: Point2D): WorldPoint {
  const span = SPAN_M[game];
  return {
    eastM: ((within(p.x, 0, 1000) - 500) * span) / 1000,
    northM: ((500 - within(p.y, 0, 1000)) * span) / 1000,
  };
}
export function toPlan(game: GameVersion, p: WorldPoint): Point2D {
  const span = SPAN_M[game],
    half = span / 2;
  return {
    x: 500 + (within(p.eastM, -half, half) * 1000) / span,
    y: 500 - (within(p.northM, -half, half) * 1000) / span,
  };
}
export function pixelCenter(game: GameVersion, col: number, row: number, size: number): WorldPoint {
  if (![col, row, size].every(Number.isSafeInteger) || size < 1)
    throw new RangeError('像素索引和尺寸必须是整数');
  return toWorld(game, {
    x: ((within(col, 0, size - 1) + 0.5) * 1000) / size,
    y: ((within(row, 0, size - 1) + 0.5) * 1000) / size,
  });
}
