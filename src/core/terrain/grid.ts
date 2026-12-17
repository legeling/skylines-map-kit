import type { GameVersion } from '../../types/planner';
export interface HeightGrid {
  side: number;
  samples: Uint16Array;
}
export interface WaterSurface {
  side: number;
  levels: (number | null)[];
}
export interface Relief extends HeightGrid {
  // Display elevations only. All measurements use the original sample values.
  waterSurface?: WaterSurface;
  minM: number;
  maxM: number;
  waterM?: number;
  // Approximate wetted area from a Carto Depth survey. The surface need not have one global altitude.
  waterMask?: { side: number; cells: Uint8Array };
}
export function isWet(grid: Relief, u: number, v: number, metres: number): boolean {
  if (grid.waterM !== undefined) return metres <= grid.waterM;
  const mask = grid.waterMask;
  if (!mask) return false;
  const coordinate = (value: number): number => Math.floor(clamp(value * mask.side, mask.side - 1));
  return mask.cells[coordinate(v) * mask.side + coordinate(u)] === 1;
}
export const heightSide: Readonly<Record<GameVersion, number>> = { cs1: 1081, cs2: 4096 };
// Only a preview scale for a raw heightmap that lacks metre calibration.
export function localRange(game: GameVersion): Pick<Relief, 'minM' | 'maxM'> {
  return { minM: 0, maxM: game === 'cs2' ? 4096 : 1024 };
}
export const clamp = (n: number, max = 1): number => Math.min(max, Math.max(0, n));
export const toMetres = (r: Relief, n: number): number => r.minM + (n * (r.maxM - r.minM)) / 65535;
export const fromMetres = (r: Relief, m: number): number =>
  Math.round(65535 * clamp((m - r.minM) / (r.maxM - r.minM)));
export function atUV({ side, samples }: HeightGrid, u: number, v: number): number {
  const x = clamp(u * side - 0.5, side - 1),
    y = clamp(v * side - 0.5, side - 1);
  const x0 = Math.floor(x),
    y0 = Math.floor(y),
    x1 = Math.min(x0 + 1, side - 1);
  const i = y0 * side,
    j = Math.min(y0 + 1, side - 1) * side,
    fx = x - x0,
    fy = y - y0;
  return (
    (samples[i + x0]! * (1 - fx) + samples[i + x1]! * fx) * (1 - fy) +
    (samples[j + x0]! * (1 - fx) + samples[j + x1]! * fx) * fy
  );
}
export function resizeGrid(grid: HeightGrid, side: number): HeightGrid {
  if (grid.side === side) return grid;
  if (!Number.isInteger(side) || side < 2 || side > 4096) throw new Error('高度图尺寸无效');
  const samples = new Uint16Array(side * side);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++)
      samples[y * side + x] = Math.round(atUV(grid, (x + 0.5) / side, (y + 0.5) / side));
  return { side, samples };
}
export function extrema(grid: HeightGrid): { min: number; max: number } {
  let min = 65535,
    max = 0;
  for (const h of grid.samples) {
    min = Math.min(h, min);
    max = Math.max(max, h);
  }
  return { min, max };
}

// CS2's playable area occupies exactly the central quarter of the extended map on each axis.
// Take a box average of every 4×4 playable pixels, including any local edits, without mirroring.
export function worldGrid(outer: HeightGrid, playable: HeightGrid): HeightGrid {
  const n = heightSide.cs2;
  if (playable.side !== n) throw new Error('外围图需要对应的 4096 可建区');
  const world =
    outer.side === n ? { side: n, samples: outer.samples.slice() } : resizeGrid(outer, n);
  const start = (n * 3) / 8;
  for (let y = 0; y < n / 4; y++)
    for (let x = 0; x < n / 4; x++) {
      let sum = 0;
      for (let j = 0; j < 4; j++) {
        const row = (4 * y + j) * n + x * 4;
        sum +=
          playable.samples[row]! +
          playable.samples[row + 1]! +
          playable.samples[row + 2]! +
          playable.samples[row + 3]!;
      }
      world.samples[(y + start) * n + x + start] = Math.round(sum / 16);
    }
  return world;
}

// Terrain and referenced bridge decks must use the same vertical scale.
export function sceneElevation(grid: Relief): (metres: number) => number {
  const { min, max } = extrema(grid),
    base = grid.waterM === undefined ? min : fromMetres(grid, grid.waterM);
  const range = Math.max(1, max - base);
  const peak = ((max - base) * (grid.maxM - grid.minM)) / 65535;
  const amplitude = Math.min(91, Math.max(15, peak * 0.16));
  const start = toMetres(grid, base);
  const metreRange = (range * (grid.maxM - grid.minM)) / 65535;
  return (metres) => 1 + clamp((metres - start) / Math.max(metreRange, 0.0001), 3) * amplitude;
}

function waterAt(surface: WaterSurface, u: number, v: number): number | undefined {
  const { side, levels } = surface;
  const x = clamp(u * side - 0.5, side - 1),
    y = clamp(v * side - 0.5, side - 1);
  const x0 = Math.floor(x),
    y0 = Math.floor(y);
  let weight = 0,
    total = 0;
  for (let j = y0; j <= Math.min(y0 + 1, side - 1); j++) {
    for (let i = x0; i <= Math.min(x0 + 1, side - 1); i++) {
      const level = levels[j * side + i];
      if (level == null) continue;
      const w = (1 - Math.abs(x - i)) * (1 - Math.abs(y - j));
      total += level * w;
      weight += w;
    }
  }
  return weight ? total / weight : undefined;
}

export function normalHeight(grid: Relief, showWater = true): (u: number, v: number) => number {
  const project = sceneElevation(grid);
  const sheet = showWater && grid.waterM === undefined ? grid.waterSurface : undefined;
  return (u, v) => {
    const bed = toMetres(grid, atUV(grid, u, v));
    if (!sheet || !isWet(grid, u, v, bed)) return project(bed);
    return project(Math.max(bed, waterAt(sheet, u, v) ?? bed));
  };
}
