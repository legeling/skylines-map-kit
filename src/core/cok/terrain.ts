import { SPAN_M } from '../protocol/coordinates';
import { view } from './archive';
import { columns, columnsWithRemainder, type World } from './world';
import type { HeightGrid } from '../terrain/grid';
import type { Project } from '../schema';
import {
  bytesToBase64,
  describeWindDirection,
  encodeWaterMask,
  type ResourceSurvey,
  type WaterMaskSurvey,
  type WindSurvey,
} from '../survey';

const TERRAIN_CONSTANTS = Object.freeze({
  HEIGHT_SIDE: 4096,
  WATER_SIDE: 2048,
  OUTER_WATER_SIDE: 1024,
  BYTES_PER_HEIGHT_GRID: 4096 * 4096 * 2,
  WATER_HEADER_BYTES: 28,
  WATER_CELL_BYTES: 16,
  WATER_V16_EXTRA_BYTES: 18,
  MIN_WET_DEPTH_M: 0.08,
  MAX_VALID_DEPTH_M: 16384,
  MAX_HEIGHT_SCALE_M: 16384,
  MAX_HEIGHT_OFFSET_M: 8192,
  WIND_SIDE: 64,
  WIND_PRECISION: 1000,
  FLOAT_BYTES: 4,
  WIND_HEADER_BYTES: 12,
  WIND_CELL_BYTES: 8,
  RESOURCE_SIDE: 256,
  RESOURCE_BYTE_MAX: 255,
  RESOURCE_STRIDE: 4,
  RESOURCE_HEADER_BYTES: 12,
  RESOURCE_CELL_BYTES: 16,
  RESOURCE_DELTA_LANES: 12,
  RESOURCE_MAX_VALUE: 10000,
});

function unsupported(): never {
  throw new Error('地形尺寸或高程标尺不受支持。请选择标准 14.336 km 的 CS2 地图。');
}

function decodeHeightGrid(data: Uint8Array, at: number): HeightGrid {
  const side = TERRAIN_CONSTANTS.HEIGHT_SIDE;
  const buf = columns(data.subarray(at, at + TERRAIN_CONSTANTS.BYTES_PER_HEIGHT_GRID), 2);
  const v = view(buf);
  const samples = new Uint16Array(side * side);

  // 游戏数组沿 +Z 向北递增，规划画布行序向南递增，此处做一次南北翻转。
  for (let y = 0; y < side; y++) {
    const srcRow = (side - 1 - y) * side;
    for (let x = 0; x < side; x++) {
      samples[y * side + x] = v.getUint16(2 * (srcRow + x), true);
    }
  }

  return { side, samples };
}

export interface Topography {
  inner: HeightGrid;
  outer?: HeightGrid;
  elevation: NonNullable<Project['elevation']>;
}

/**
 * 解析 CS2 TerrainSystem 内的 4096² 可建区高程、可选外围高程及米制标尺。
 *
 * @throws 当 TerrainSystem 缺失或图幅标尺不符合标准 CS2 14.336 km 规格时抛出错误
 */
export function topography(world: World): Topography {
  const data = world.system('Game.Simulation.TerrainSystem');
  if (!data || data.length < TERRAIN_CONSTANTS.BYTES_PER_HEIGHT_GRID + 60) {
    return unsupported();
  }

  const v = view(data);
  if (v.getUint32(0, true) !== data.length - 4) {
    return unsupported();
  }

  const trailer = data.length - 48;
  const span = SPAN_M.cs2;
  const height = v.getFloat32(trailer, true);
  const minM = v.getFloat32(trailer + 4, true);

  if (
    !(height > 0 && height <= TERRAIN_CONSTANTS.MAX_HEIGHT_SCALE_M) ||
    !Number.isFinite(minM) ||
    Math.abs(minM) > TERRAIN_CONSTANTS.MAX_HEIGHT_OFFSET_M
  ) {
    return unsupported();
  }

  const checkFrame = (p: number, width: number): boolean =>
    [-width / 2, -width / 2, width, width].every((m, i) => v.getFloat32(p + 4 * i, true) === m);
  const checkDims = (at: number, n: number): boolean =>
    v.getUint32(at, true) === n && v.getUint32(at + 4, true) === n;

  const side = TERRAIN_CONSTANTS.HEIGHT_SIDE;
  if (
    !checkFrame(trailer + 8, span) ||
    !checkDims(trailer - TERRAIN_CONSTANTS.BYTES_PER_HEIGHT_GRID - 8, side)
  ) {
    return unsupported();
  }

  const start = trailer - TERRAIN_CONSTANTS.BYTES_PER_HEIGHT_GRID;
  const hasOuter = start > TERRAIN_CONSTANTS.BYTES_PER_HEIGHT_GRID;
  let outerBytes = 0;
  if (hasOuter) {
    outerBytes = TERRAIN_CONSTANTS.BYTES_PER_HEIGHT_GRID;
  }

  const prefix = start - 16 - outerBytes;
  let expectedOuterDim = 0;
  if (hasOuter) {
    expectedOuterDim = side;
  }

  if (
    (prefix !== 20 && prefix !== 4) ||
    !checkDims(prefix, expectedOuterDim) ||
    (hasOuter && !checkFrame(trailer + 24, span * 4))
  ) {
    return unsupported();
  }

  let outerGrid: HeightGrid | undefined;
  if (hasOuter) {
    outerGrid = decodeHeightGrid(data, prefix + 8);
  }

  return {
    inner: decodeHeightGrid(data, start),
    outer: outerGrid,
    elevation: { minM, maxM: minM + height },
  };
}

export interface GameWaterData {
  depth: Float32Array;
  waterMask: WaterMaskSurvey;
  seaLevelM?: number;
}

/**
 * 解析 CS2 WaterSystem 的 2048² 主水深网格、原始 1-bit 水域掩膜与可选海平面高度。
 * 同时兼容早期 64 MiB 布局与 v1.6.0f1 Bridges & Ports 80 MiB 布局（含 1024² 扩展水网）。
 *
 * @throws 当 WaterSystem 尺寸不兼容或水深数值无效时抛出错误
 */
export function gameDepth(world: World): GameWaterData | undefined {
  const data = world.system('Game.Simulation.WaterSystem');
  if (!data || data.length === 0) {
    return undefined;
  }

  const v = view(data);
  const n = TERRAIN_CONSTANTS.WATER_SIDE;
  const legacyLen =
    TERRAIN_CONSTANTS.WATER_HEADER_BYTES + n * n * TERRAIN_CONSTANTS.WATER_CELL_BYTES;
  const outerLen =
    TERRAIN_CONSTANTS.OUTER_WATER_SIDE *
    TERRAIN_CONSTANTS.OUTER_WATER_SIDE *
    TERRAIN_CONSTANTS.WATER_CELL_BYTES;
  const v16Len = legacyLen + TERRAIN_CONSTANTS.WATER_V16_EXTRA_BYTES + outerLen;

  const isLegacy = data.length === legacyLen;
  const isV16 = data.length === v16Len;
  if (
    (!isLegacy && !isV16) ||
    v.getUint32(0, true) !== data.length - 4 ||
    v.getUint32(20, true) !== n ||
    v.getUint32(24, true) !== n
  ) {
    throw new Error('当前游戏的水深格式不兼容，无法对齐岸线。可用同存档的 Carto 文件。');
  }

  let seaLevelM: number | undefined;
  if (isV16) {
    const outerDimX = v.getUint32(legacyLen + 9, true);
    const outerDimY = v.getUint32(legacyLen + 13, true);
    if (
      outerDimX !== TERRAIN_CONSTANTS.OUTER_WATER_SIDE ||
      outerDimY !== TERRAIN_CONSTANTS.OUTER_WATER_SIDE
    ) {
      throw new Error('当前游戏的外围水网尺寸不兼容，无法对齐岸线。');
    }
    const rawSeaLevel = v.getFloat32(legacyLen, true);
    if (
      Number.isFinite(rawSeaLevel) &&
      Math.abs(rawSeaLevel) <= TERRAIN_CONSTANTS.MAX_VALID_DEPTH_M
    ) {
      seaLevelM = Math.round(rawSeaLevel * 100) / 100;
    }
  }

  const depthStart = TERRAIN_CONSTANTS.WATER_HEADER_BYTES;
  const decoded = view(columns(data.subarray(depthStart, depthStart + 4 * n * n), 4));
  const depth = new Float32Array(n * n);
  const wetCells = new Uint8Array(n * n);

  for (let y = 0; y < n; y++) {
    const srcRow = (n - 1 - y) * n;
    for (let x = 0; x < n; x++) {
      const h = decoded.getFloat32(4 * (srcRow + x), true);
      if (!Number.isFinite(h) || h > TERRAIN_CONSTANTS.MAX_VALID_DEPTH_M) {
        throw new Error('游戏水深数值无效');
      }
      const idx = y * n + x;
      if (h > TERRAIN_CONSTANTS.MIN_WET_DEPTH_M) {
        depth[idx] = h;
        wetCells[idx] = 1;
      } else {
        depth[idx] = 0;
      }
    }
  }

  return {
    depth,
    waterMask: encodeWaterMask(n, wetCells),
    seaLevelM,
  };
}

/**
 * 解析 CS2 WindSystem 的 64² 风场，返回主导风向摘要与原始风矢量网格。
 * @throws 世界数据解压失败时透传错误。
 */
export function gameWind(world: World): WindSurvey | undefined {
  const data = world.system('Game.Simulation.WindSystem');
  const srcSide = TERRAIN_CONSTANTS.WIND_SIDE;
  const expectedLen =
    TERRAIN_CONSTANTS.WIND_HEADER_BYTES + srcSide * srcSide * TERRAIN_CONSTANTS.WIND_CELL_BYTES;
  if (!data || data.length !== expectedLen) {
    return undefined;
  }

  const v = view(data);
  if (v.getUint32(0, true) !== data.length - 4) {
    return undefined;
  }

  const payload = data.subarray(TERRAIN_CONSTANTS.WIND_HEADER_BYTES);
  const isDeltaEncoded = v.getInt32(4, true) < 0;
  let rawBytes: Uint8Array;
  if (isDeltaEncoded) {
    rawBytes = columns(payload, TERRAIN_CONSTANTS.WIND_CELL_BYTES);
  } else {
    rawBytes = payload;
  }

  const rv = view(rawBytes);
  const samples: number[] = [];
  let sumX = 0;
  let sumZ = 0;
  // 只反转行序，保留游戏的正北 Z 分量，屏幕方向由绘制层处理。
  for (let row = srcSide - 1; row >= 0; row--) {
    for (let col = 0; col < srcSide; col++) {
      const off = (row * srcSide + col) * TERRAIN_CONSTANTS.WIND_CELL_BYTES;
      const vx = rv.getFloat32(off, true);
      const vz = rv.getFloat32(off + TERRAIN_CONSTANTS.FLOAT_BYTES, true);
      if (!Number.isFinite(vx) || !Number.isFinite(vz)) {
        return undefined;
      }
      samples.push(vx, vz);
      sumX += vx;
      sumZ += vz;
    }
  }
  const precision = TERRAIN_CONSTANTS.WIND_PRECISION;
  const mean = (sum: number): number =>
    Math.round((sum / (srcSide * srcSide)) * precision) / precision;
  const meanX = mean(sumX);
  const meanZ = mean(sumZ);
  const direction = describeWindDirection(meanX, meanZ);

  return {
    side: srcSide,
    meanX,
    meanZ,
    prevailingFrom: direction.prevailingFrom,
    prevailingTo: direction.prevailingTo,
    samples,
  };
}

/**
 * 解析 CS2 NaturalResourceSystem（256²×16B，12-lane 差分编码），按原格网量化四通道资源图。
 * @throws 世界数据解压或编码失败时透传错误。
 */
export function gameResources(
  world: World,
  totals?: ResourceSurvey['totals'],
): ResourceSurvey | undefined {
  const data = world.system('Game.Simulation.NaturalResourceSystem');
  const srcSide = TERRAIN_CONSTANTS.RESOURCE_SIDE;
  const expectedLen =
    TERRAIN_CONSTANTS.RESOURCE_HEADER_BYTES +
    srcSide * srcSide * TERRAIN_CONSTANTS.RESOURCE_CELL_BYTES;
  if (!data || data.length !== expectedLen) {
    return undefined;
  }

  const v = view(data);
  if (v.getUint32(0, true) !== data.length - 4) {
    return undefined;
  }

  const payload = data.subarray(TERRAIN_CONSTANTS.RESOURCE_HEADER_BYTES);
  const isDeltaEncoded = v.getInt32(4, true) < 0;
  let rawBytes: Uint8Array;
  if (isDeltaEncoded) {
    // CS2 引擎序列化 NaturalResourceCell(16B) 时沿用 12 字节步长做差分，尾部 4 字节保持原值。
    rawBytes = columnsWithRemainder(payload, TERRAIN_CONSTANTS.RESOURCE_DELTA_LANES);
  } else {
    rawBytes = payload;
  }

  const rv = view(rawBytes);
  const totalCells = srcSide * srcSide;
  const fertile = new Uint8Array(totalCells);
  const ore = new Uint8Array(totalCells);
  const oil = new Uint8Array(totalCells);
  const fish = new Uint8Array(totalCells);
  const channels = [fertile, ore, oil, fish];
  const max = TERRAIN_CONSTANTS.RESOURCE_BYTE_MAX;
  for (let row = 0; row < srcSide; row++) {
    for (let col = 0; col < srcSide; col++) {
      const off = ((srcSide - row - 1) * srcSide + col) * TERRAIN_CONSTANTS.RESOURCE_CELL_BYTES;
      for (const [i, values] of channels.entries()) {
        const value = rv.getUint16(off + i * TERRAIN_CONSTANTS.RESOURCE_STRIDE, true);
        values[row * srcSide + col] = Math.min(
          max,
          Math.round((value * max) / TERRAIN_CONSTANTS.RESOURCE_MAX_VALUE),
        );
      }
    }
  }
  return {
    side: srcSide,
    fertile: bytesToBase64(fertile),
    ore: bytesToBase64(ore),
    oil: bytesToBase64(oil),
    fish: bytesToBase64(fish),
    totals,
  };
}
