import { SPAN_M } from '../protocol/coordinates';
import { view } from './archive';
import { columns, type World } from './world';
import type { HeightGrid } from '../terrain/grid';
import type { Project } from '../schema';

const side = 4096,
  sideWater = 2048;
const bytesPerGrid = side * side * 2;
const unsupported = (): never => {
  throw new Error('地形尺寸或高程标尺不受支持。请选择标准 14.336 km 的 CS2 地图。');
};

function grid(data: Uint8Array, at: number): HeightGrid {
  const buf = columns(data.subarray(at, at + bytesPerGrid), 2);
  const v = view(buf);
  const samples = new Uint16Array(side * side);
  // Game arrays increase along +Z. Rows on the plan run south.
  for (let y = 0; y < side; y++) {
    const p = (side - 1 - y) * side;
    for (let x = 0; x < side; x++) samples[y * side + x] = v.getUint16(2 * (p + x), true);
  }
  return { side, samples };
}

interface Topography {
  inner: HeightGrid;
  outer?: HeightGrid;
  elevation: NonNullable<Project['elevation']>;
}
export function topography(world: World): Topography {
  const data = world.system('Game.Simulation.TerrainSystem');
  if (!data || data.length < bytesPerGrid + 60) return unsupported();
  const v = view(data);
  if (v.getUint32(0, true) !== data.length - 4) return unsupported();
  const trailer = data.length - 48,
    span = SPAN_M.cs2;
  const height = v.getFloat32(trailer, true),
    minM = v.getFloat32(trailer + 4, true);
  if (!(height > 0 && height <= 16384) || !Number.isFinite(minM) || Math.abs(minM) > 8192)
    return unsupported();
  const frame = (p: number, width: number): boolean =>
    [-width / 2, -width / 2, width, width].every((m, i) => v.getFloat32(p + 4 * i, true) === m);
  const dimensions = (at: number, n: number): boolean =>
    v.getUint32(at, true) === n && v.getUint32(at + 4, true) === n;
  if (!frame(trailer + 8, span) || !dimensions(trailer - bytesPerGrid - 8, side))
    return unsupported();
  const start = trailer - bytesPerGrid;
  const hasOuter = start > bytesPerGrid;
  const prefix = start - 16 - (hasOuter ? bytesPerGrid : 0);
  if (
    (prefix !== 20 && prefix !== 4) ||
    !dimensions(prefix, hasOuter ? side : 0) ||
    (hasOuter && !frame(trailer + 24, span * 4))
  )
    return unsupported();
  return {
    inner: grid(data, start),
    outer: hasOuter ? grid(data, prefix + 8) : undefined,
    elevation: { minM, maxM: minM + height },
  };
}

export function gameDepth(world: World): Float32Array | undefined {
  const data = world.system('Game.Simulation.WaterSystem');
  if (!data?.length) return;
  const v = view(data),
    n = sideWater;
  if (
    data.length !== 28 + n * n * 16 ||
    v.getUint32(0, true) !== data.length - 4 ||
    v.getUint32(20, true) !== n ||
    v.getUint32(24, true) !== n
  )
    throw new Error('当前游戏的水深格式不兼容，无法对齐岸线。可用同存档的 Carto 文件。');
  const d = view(columns(data.subarray(28, 28 + 4 * n * n), 4));
  const depth = new Float32Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const h = d.getFloat32(4 * ((n - 1 - y) * n + x), true);
      if (!Number.isFinite(h) || h > 16384) throw new Error('游戏水深数值无效');
      depth[y * n + x] = h > 0.08 ? h : 0;
    }
  return depth;
}
