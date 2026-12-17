import { shoreline } from '../terrain/shore';
import type { GeoJsonPolygon } from '../../types/planner';
import type { WaterSurface } from '../terrain/grid';

// One coarse tile covers 8×8 cells of Depth and the matching 16×16 cells
// of Elevation. Keeping this preview separate avoids changing the DEM, its
// scale or the route profiles when displaying a lake above the sea.
export function waterSurface(
  bed: ArrayLike<number>,
  depth: ArrayLike<number>,
  noData: number | null,
): WaterSurface {
  const n = Math.sqrt(depth.length);
  const step = 8;
  if (!Number.isInteger(n / step) || n < 2 * step || bed.length !== 4 * depth.length)
    throw new Error('水深与高程网格不匹配');
  const side = n / step;
  const levels: (number | null)[] = [];
  const values = new Float64Array(step * step);
  for (let y = 0; y < n; y += step)
    for (let x = 0; x < n; x += step) {
      let k = 0;
      for (let j = 0; j < step; j++)
        for (let i = 0; i < step; i++) {
          const d = depth[(y + j) * n + x + i]!;
          if (d === noData || d <= 0 || !Number.isFinite(d)) continue;
          const a = (y + j) * 4 * n + 2 * (x + i),
            b = a + 2 * n;
          values[k++] = d + (bed[a]! + bed[a + 1]! + bed[b]! + bed[b + 1]!) / 4;
        }
      if (!k) levels.push(null);
      else {
        // A median suppresses shore artefacts when a bank straddles two depth cells.
        values.subarray(0, k).sort();
        const mid = (values[(k - 1) >> 1]! + values[k >> 1]!) / 2;
        levels.push(Math.round(mid * 10) / 10);
      }
    }
  return { side, levels };
}

export function depthOverlay(
  bed: ArrayLike<number>,
  values: ArrayLike<number>,
  noData: number | null,
): { polygons: GeoJsonPolygon[]; surface?: WaterSurface } {
  const side = Math.sqrt(values.length);
  if (!Number.isInteger(side) || bed.length !== values.length * 4)
    throw new Error('水深与高程网格不匹配');
  const samples = Uint16Array.from(values, (v) =>
    v !== noData && Number.isFinite(v) && v > 0 ? 0 : 65535,
  );
  const polygons = shoreline({ side, samples, minM: 0, maxM: 1, waterM: 0.5 });
  return { polygons, surface: polygons.length ? waterSurface(bed, values, noData) : undefined };
}
