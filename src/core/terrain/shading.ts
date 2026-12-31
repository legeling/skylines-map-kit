import { encodeWaterMask, type WaterMaskSurvey } from '../survey';
import { atUV, clamp, extrema, isWet, toMetres, type HeightGrid, type Relief } from './grid';

type RGB = [number, number, number];
type Ramp = ReadonlyArray<[number, RGB]>;
const CARTO = Object.freeze({
  levels: 1024,
  channels: 4,
  opaque: 255,
  neutral: 218,
  shoreGlow: 45,
  landGrain: 8,
  waterGrain: 4,
  lakeIndex: 300,
  muted: 0.44,
  intervals: [
    [550, 50],
    [180, 25],
    [60, 10],
    [0, 5],
  ] as const,
});
const earth = Object.freeze<Ramp>([
  [0, [246, 238, 205]],
  [0.023, [226, 235, 206]],
  [0.075, [198, 223, 189]],
  [0.18, [157, 202, 164]],
  [0.32, [114, 179, 150]],
  [0.52, [84, 154, 137]],
  [0.71, [98, 149, 135]],
  [0.87, [165, 180, 152]],
  [1, [226, 215, 185]],
]);
const sea = Object.freeze<Ramp>([
  [0, [193, 235, 222]],
  [0.12, [142, 222, 216]],
  [0.33, [94, 206, 210]],
  [0.55, [73, 186, 205]],
  [0.82, [57, 165, 195]],
  [1, [49, 153, 192]],
]);

/**
 * 将色带控制点预插值为等距查找表。
 * @throws 无。
 */
function table(ramp: Ramp): RGB[] {
  return Array.from({ length: CARTO.levels + 1 }, (_, i) => {
    const p = i / CARTO.levels;
    let index = 1;
    while (index < ramp.length - 1 && p > ramp[index]![0]) {
      index++;
    }
    const [x, c] = ramp[index - 1]!,
      [y, d] = ramp[index]!;
    return c.map((v, k) => v + ((d[k]! - v) * (p - x)) / (y - x)) as RGB;
  });
}
const terrain = table(earth),
  lake = table(sea);
export interface ShadeOptions {
  side: number;
  spanM: number;
  palette?: 'carto' | 'satellite' | 'architectural';
  contours?: boolean;
  muted?: boolean;
  reliefMax?: number;
}
/**
 * 在独立显示缓冲绘制地形，不改变原始高程。未指定色带时保留原制图算法。
 * @throws 分辨率超出可用内存时抛出分配错误。
 */
export function shade(grid: Relief, opts: ShadeOptions): Uint8ClampedArray<ArrayBuffer> {
  if (opts.palette === 'architectural') {
    return architectural(grid, opts);
  }
  if (opts.palette === 'satellite') {
    return satellite(grid, opts);
  }
  const n = opts.side;
  const rgba = new Uint8ClampedArray(n * n * CARTO.channels),
    samples = new Float32Array(n * n);
  const { min, max } = extrema(grid);
  const base = grid.waterM ?? toMetres(grid, min) - 0.1;
  const relief = Math.max(1, (opts.reliefMax ?? toMetres(grid, max)) - base);
  const depth = Math.max(1, base - toMetres(grid, min));
  const mpp = opts.spanM / n;
  const step = CARTO.intervals.find(([threshold]) => relief > threshold)![1];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      samples[y * n + x] = toMetres(grid, atUV(grid, (x + 0.5) / n, (y + 0.5) / n)) - base;
    }
  }
  const high = new Float32Array(n * 2 + 1);
  high.fill(-1e6);
  let seed = 149;
  let contrast = 1;
  if (opts.muted) {
    contrast = CARTO.muted;
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x,
        j = CARTO.channels * i,
        v = samples[i]!,
        water = v <= 0 || (!!grid.waterMask && isWet(grid, (x + 0.5) / n, (y + 0.5) / n, v + base));
      const left = samples[i - Math.min(1, x)]!,
        right = samples[i + Math.min(1, n - 1 - x)]!,
        up = samples[i - n] ?? v,
        down = samples[i + n] ?? v;
      const dx = (right - left) / (2 * mpp),
        dy = (down - up) / (2 * mpp);
      const gradient = Math.hypot(dx, dy);
      const slope = 1.6 / Math.max(1, relief / 440);
      const light =
        (0.63 + slope * (0.55 * dx + 0.55 * dy)) / Math.sqrt(1 + (gradient * slope) ** 2);
      const horizon = x - y + n;
      const h = Math.max(high[horizon]! - mpp * 0.51, v);
      high[horizon] = h;
      const ambient = clamp((h - v) / 55);
      let tone: RGB;
      let grain: number = CARTO.landGrain;
      let shade: number;
      if (water) {
        let index: number = CARTO.lakeIndex;
        if (grid.waterM !== undefined) {
          index = Math.round(CARTO.levels * clamp(-v / depth));
        }
        tone = lake[index]!;
        grain = CARTO.waterGrain;
        shade =
          Math.max(-9, Math.min(10, (light - 0.63) * 19)) + 0.9 * Math.sin(x * 0.43 + y * 0.19);
      } else {
        tone = terrain[Math.round(CARTO.levels * clamp(v / relief))]!;
        let iso = 0;
        if (opts.contours !== false && v > step * 0.5) {
          const dist = Math.abs(v - step * Math.round(v / step));
          iso = Math.max(0, 1 - dist / (0.1 + mpp * gradient * 0.78));
        }
        shade = (light - 0.63) * 93 - ambient * 29 - iso * 28;
      }
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const paper = ((seed >>> 24) / CARTO.opaque - 0.5) * grain;
      const shore = Math.min(left, right, up, down) <= 0 && Math.max(left, right, up, down) > 0;
      const glow = Number(shore) * CARTO.shoreGlow;
      for (let channel = 0; channel < tone.length; channel++) {
        const color = tone[channel]! + shade + glow + paper;
        rgba[j + channel] = CARTO.neutral + (color - CARTO.neutral) * contrast;
      }
      rgba[j + 3] = CARTO.opaque;
    }
  }
  return rgba;
}

const SAT = Object.freeze({
  land: table([
    [0, [158, 163, 91]],
    [0.07, [126, 146, 74]],
    [0.2, [83, 123, 61]],
    [0.38, [46, 98, 57]],
    [0.58, [29, 75, 50]],
    [0.72, [47, 79, 55]],
    [0.86, [116, 112, 88]],
    [1, [194, 181, 150]],
  ]),
  water: table([
    [0, [142, 225, 200]],
    [0.06, [68, 186, 167]],
    [0.17, [24, 137, 143]],
    [0.42, [9, 88, 111]],
    [0.7, [7, 59, 84]],
    [1, [6, 35, 59]],
  ]),
  shallows: 0.039,
  depthWeight: 0.34,
  coast: 0.0012,
  crest: 22,
  channels: 4,
  opaque: 255,
  exaggeration: 3.2,
  light: 0.68,
  diagonal: 0.52,
  contrast: 81,
  occlusion: 32,
  horizonFall: 0.45,
  shadowRange: 44,
  contourCount: 32,
  contourDark: 9,
  contourWidth: 0.35,
  rock: 0.46,
  rockLight: 25,
  vegetation: 26,
  ridgeContrast: 50,
  ridgeRun: 0.023,
  ridgeWidth: 0.007,
  crestStart: 0.35,
  fineTexture: 0.45,
  grain: 13,
  ripple: 3,
  canopyStep: 0.0024,
  canopyCell: 0.014,
  noiseX: 1836311903,
  noiseY: 2971215073,
  mix: 0x45d9f3b,
  shift: 16,
  divisor: 4294967296,
});

/**
 * 固定格点噪声只作用在颜色，提供林冠疏密和岩石颗粒，不移动岸线或等高线。
 * @throws 无。
 */
function grain(x: number, y: number): number {
  const n = Math.imul(x, SAT.noiseX) ^ Math.imul(y, SAT.noiseY);
  const h = Math.imul(n ^ (n >>> SAT.shift), SAT.mix);
  return ((h ^ (h >>> SAT.shift)) >>> 0) / SAT.divisor - 0.5;
}

/**
 * 以连续插值取代硬方格，避免放大后林冠与山脊呈现棋盘纹理。
 * @throws 无。
 */
function texture(x: number, y: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = x - i,
    v = y - j;
  const a = grain(i, j),
    b = grain(i + 1, j);
  const c = grain(i, j + 1),
    d = grain(i + 1, j + 1);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

/**
 * 双向距离变换近似水域到岸线的距离。没有全局水位的水域掩膜也能显示浅滩，
 * 图幅外沿不视为陆地，以免远海边缘出现亮框。
 * @throws 无。
 */
function coastalDistance(d: Float32Array, n: number): void {
  for (const sign of [1, -1]) {
    let start = 0;
    if (sign < 0) {
      start = n - 1;
    }
    for (let y = start; y >= 0 && y < n; y += sign) {
      for (let x = start; x >= 0 && x < n; x += sign) {
        const i = y * n + x;
        if (!d[i]) {
          continue;
        }
        const j = i - sign * n;
        let best = d[i]!;
        if (x !== start) {
          best = Math.min(best, d[i - sign]! + 1);
        }
        if (y !== start) {
          const left = j - Math.min(1, x);
          const right = j + Math.min(1, n - 1 - x);
          best = Math.min(best, d[j]! + 1, Math.min(d[left]!, d[right]!) + Math.SQRT2);
        }
        d[i] = best;
      }
    }
  }
}

/**
 * 共用像素中心采样和岸距场。实测掩膜优先于单一水位，
 * 避免湖面与海面不等高时把洼地误涂为海水。
 * @throws 缓冲分配失败时抛出错误。
 */
function sampleRelief(
  grid: Relief,
  opts: ShadeOptions,
): {
  range: number;
  depth: number;
  heights: Float32Array;
  shore: Float32Array;
} {
  const n = opts.side;
  const { min, max } = extrema(grid);
  const base = grid.waterM ?? toMetres(grid, min);
  const range = Math.max(1, (opts.reliefMax ?? toMetres(grid, max)) - base);
  const depth = Math.max(1, base - toMetres(grid, min));
  const heights = new Float32Array(n * n);
  const shore = new Float32Array(n * n);
  const mask = grid.waterMask;
  for (let y = 0; y < n; y++) {
    const v = (y + 0.5) / n;
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n;
      const i = y * n + x;
      const h = toMetres(grid, atUV(grid, u, v));
      heights[i] = h - base;
      let wet = grid.waterM !== undefined && h <= base;
      if (mask) {
        wet = mask.cells[Math.floor(v * mask.side) * mask.side + Math.floor(u * mask.side)] === 1;
      }
      if (wet) {
        shore[i] = n;
      }
    }
  }
  coastalDistance(shore, n);
  return {
    range,
    depth,
    heights,
    shore,
  };
}

/**
 * 根据实际图幅和高差计算卫星色带的坡面法线、投影与水深。
 * @throws 缓冲分配失败时抛出错误。
 */
function satellite(grid: Relief, opts: ShadeOptions): Uint8ClampedArray<ArrayBuffer> {
  const n = opts.side;
  const { range, depth, heights, shore } = sampleRelief(grid, opts);
  const step = range / SAT.contourCount;
  const mpp = opts.spanM / n;
  const high = new Float32Array(n * 2);
  high.fill(-Infinity);
  const rgba = new Uint8ClampedArray(n * n * SAT.channels);
  const canopy = Math.max(1, n * SAT.canopyStep);
  const grove = Math.max(1, n * SAT.canopyCell);
  const ridge = n * SAT.ridgeWidth;
  const run = n * SAT.ridgeRun;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const h = heights[i]!;
      const horizon = x - y + n;
      const peak = Math.max(h, high[horizon]! - mpp * SAT.horizonFall);
      high[horizon] = peak;
      const speck = grain(x, y);
      let color: RGB;
      let value: number;
      if (shore[i]) {
        const distance = shore[i]! / (SAT.shallows * n);
        let t = distance;
        if (grid.waterM !== undefined) {
          t =
            distance * (1 - SAT.depthWeight) +
            SAT.depthWeight * clamp(-h / depth) * clamp(distance);
        }
        color = SAT.water[Math.round(clamp(t) * (SAT.water.length - 1))]!;
        value = speck * SAT.ripple + SAT.crest * clamp(1 - (shore[i]! - 1) / (n * SAT.coast));
      } else {
        const dx = heights[i + Math.min(1, n - 1 - x)]! - heights[i - Math.min(x, 1)]!;
        const dy = heights[i + Math.min(1, n - 1 - y) * n]! - heights[i - Math.min(1, y) * n]!;
        const factor = SAT.exaggeration / (2 * mpp);
        const slope = Math.sqrt(dx * dx + dy * dy) * factor;
        const light =
          (SAT.light + SAT.diagonal * (dx + dy) * factor) / Math.sqrt(1 + slope * slope);
        const stand = texture(x / grove, y / grove);
        const trees = texture(x / canopy + stand, y / canopy + stand) + stand;
        const rock = clamp(slope - SAT.rock);
        // 高地沿斜向纹理增加岩脊明暗，保留真实高程法线和水陆边界。
        const highland = clamp((h / range - SAT.crestStart) / (1 - SAT.crestStart));
        let crag = 0;
        if (highland > 0) {
          const u = (x + y) / ridge + stand;
          const v = (y - x) / run;
          crag = highland * (texture(u, v) + SAT.fineTexture * texture(u * 2, v * 2));
        }
        color = SAT.land[Math.round(clamp(h / range) * (SAT.land.length - 1))]!;
        value =
          (light - SAT.light) * SAT.contrast -
          clamp((peak - h) / SAT.shadowRange) * SAT.occlusion +
          rock * SAT.rockLight +
          trees * SAT.vegetation +
          crag * SAT.ridgeContrast +
          speck * SAT.grain;
        if (opts.contours !== false && h > step / 2) {
          const delta = Math.abs(h - step * Math.round(h / step));
          value -=
            SAT.contourDark * clamp(1 - delta / (SAT.contourWidth + Math.abs(dx) + Math.abs(dy)));
        }
      }
      const j = i * SAT.channels;
      rgba[j] = color[0] + value;
      rgba[j + 1] = color[1] + value;
      rgba[j + 2] = color[2] + value;
      rgba[j + 3] = SAT.opaque;
    }
  }
  return rgba;
}

const ARCH = Object.freeze({
  land: table([
    [0, [250, 251, 253]],
    [0.45, [238, 242, 247]],
    [1, [227, 233, 241]],
  ]),
  water: table([
    [0, [223, 237, 250]],
    [1, [169, 201, 233]],
  ]),
  shore: [120, 157, 196] as RGB,
  shadow: [212, 223, 236] as RGB,
  ink: [184, 199, 217] as RGB,
  shorePixels: 1,
  shallows: 0.045,
  depthWeight: 0.35,
  horizonFall: 0.42,
  occlusionM: 48,
  ambientWeight: 0.55,
  exaggeration: 2.8,
  slopeWeight: 0.32,
  diagonal: 0.5,
  light: Math.SQRT1_2,
  contourCount: 40,
  minimumIntervalM: 5,
  majorEvery: 5,
  majorOpacity: 0.83,
  minorOpacity: 0.42,
  majorRadius: 1.15,
  minorRadius: 0.9,
  minimumSpacing: 2,
  fadeSpacing: 2,
  minimumRiseM: 0.08,
  channels: 4,
  opaque: 255,
});

/**
 * 将高差换算为屏幕像素距离。坡陡时先淡出次线，主线仍按自己的间距抗锯齿。
 * @throws 无。
 */
function contourInk(height: number, rise: number, step: number, major: boolean): number {
  if (rise <= 0) {
    return 0;
  }
  let radius: number = ARCH.minorRadius;
  let opacity: number = ARCH.minorOpacity;
  if (major) {
    step *= ARCH.majorEvery;
    radius = ARCH.majorRadius;
    opacity = ARCH.majorOpacity;
  }
  const spacing = clamp((step / rise - ARCH.minimumSpacing) / ARCH.fadeSpacing);
  const distance = Math.abs(height - Math.round(height / step) * step) / rise;
  const coverage = clamp(1 - distance / radius);
  const smooth = coverage * coverage * (3 - 2 * coverage);
  return opacity * spacing * smooth * clamp(rise / ARCH.minimumRiseM);
}

/**
 * 建筑制图底图只混合白色与灰蓝色，按西北方向扫描地平线，平地不添加任何纹理。
 * @throws 显示缓冲分配失败时抛出错误。
 */
function architectural(grid: Relief, opts: ShadeOptions): Uint8ClampedArray<ArrayBuffer> {
  const n = opts.side;
  const { range, depth, heights, shore } = sampleRelief(grid, opts);
  const rgba = new Uint8ClampedArray(n * n * ARCH.channels);
  const high = new Float32Array(n * 2).fill(-Infinity);
  const mpp = opts.spanM / n;
  const step = ARCH.minimumIntervalM * Math.ceil(range / ARCH.contourCount / ARCH.minimumIntervalM);

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const j = i * ARCH.channels;
      const h = heights[i]!;
      const horizon = x - y + n;
      const peak = Math.max(h, high[horizon]! - mpp * ARCH.horizonFall);
      high[horizon] = peak;
      rgba[j + 3] = ARCH.opaque;

      if (shore[i]) {
        const edge = shore[i]! - ARCH.shorePixels;
        if (edge <= 0) {
          rgba.set(ARCH.shore, j);
          continue;
        }
        let t = clamp(edge / (n * ARCH.shallows));
        if (grid.waterM !== undefined) {
          t *= 1 - ARCH.depthWeight * (1 - clamp(-h / depth));
        }
        rgba.set(ARCH.water[Math.round(t * (ARCH.water.length - 1))]!, j);
        continue;
      }

      const dx = (heights[i + Math.min(1, n - 1 - x)]! - heights[i - Math.min(1, x)]!) / 2;
      const dy = (heights[i + Math.min(1, n - 1 - y) * n]! - heights[i - Math.min(1, y) * n]!) / 2;
      const rise = Math.sqrt(dx * dx + dy * dy);
      const slope = (rise * ARCH.exaggeration) / mpp;
      const light =
        (ARCH.light + (ARCH.diagonal * (dx + dy) * ARCH.exaggeration) / mpp) /
        Math.sqrt(1 + slope * slope);
      const ambient = clamp((peak - h) / ARCH.occlusionM);
      const shadow = clamp(ARCH.light - light + ambient * ARCH.ambientWeight);
      const tone = clamp(h / range + clamp(slope) * ARCH.slopeWeight);
      const color = ARCH.land[Math.round(tone * (ARCH.land.length - 1))]!;
      let ink = 0;
      if (opts.contours !== false) {
        ink = Math.max(contourInk(h, rise, step, true), contourInk(h, rise, step, false));
      }
      for (let k = 0; k < color.length; k++) {
        const shaded = color[k]! + (ARCH.shadow[k]! - color[k]!) * shadow;
        rgba[j + k] = shaded + (ARCH.ink[k]! - shaded) * ink;
      }
    }
  }
  return rgba;
}

const WATER_RECOVERY = Object.freeze({
  channels: 4,
  defaultSide: 1024,
  shoreMaxRed: 185,
  shoreMinBlueRed: 38,
  shoreMinBlueGreen: 16,
  waterMinBlueRed: 24,
  waterMinBlueGreen: 11,
  waterMinDeltaBlueRed: 9,
  deepMinBlueRed: 30,
  deepMinBlueGreen: 14,
  deepMinDeltaBlueRed: 4,
  growMinBlueRed: 20,
  growMinBlueGreen: 9,
  growMinGreenRed: 8,
  growMaxRed: 232,
  growMinBlue: 224,
  growMinDeltaBlueRed: 2,
  closePasses: 2,
  closeNeighborMin: 6,
  minComponentCells: 40,
});

export interface ReliefWaterInput {
  readonly reliefRgba: Uint8ClampedArray;
  readonly side: number;
  readonly heightGrid: HeightGrid;
  readonly minM: number;
  readonly maxM: number;
  readonly spanM: number;
  readonly seaLevelM?: number;
}

/**
 * 判断像素是否命中建筑地形底图的水岸线或水体色带。
 * 通过与无水高程底图差分，区分真实河流湖泊与陡坡冷灰阴影。
 * @throws 无。
 */
function isStrongWaterPixel(r: number, g: number, b: number, dr: number, db: number): boolean {
  const blueRed = b - r;
  const blueGreen = b - g;
  const deltaBlueRed = blueRed - (db - dr);

  if (
    r < WATER_RECOVERY.shoreMaxRed &&
    blueRed >= WATER_RECOVERY.shoreMinBlueRed &&
    blueGreen >= WATER_RECOVERY.shoreMinBlueGreen
  ) {
    return true;
  }

  if (
    blueRed >= WATER_RECOVERY.waterMinBlueRed &&
    blueGreen >= WATER_RECOVERY.waterMinBlueGreen &&
    deltaBlueRed >= WATER_RECOVERY.waterMinDeltaBlueRed
  ) {
    return true;
  }

  if (
    blueRed >= WATER_RECOVERY.deepMinBlueRed &&
    blueGreen >= WATER_RECOVERY.deepMinBlueGreen &&
    deltaBlueRed >= WATER_RECOVERY.deepMinDeltaBlueRed
  ) {
    return true;
  }

  return false;
}

/**
 * 判断与已确认水域相邻的像素是否属于近岸浅水过渡带，用于消除 WebP 压缩造成的 1 像素河岸缝隙。
 * @throws 无。
 */
function isShallowWaterNeighbor(r: number, g: number, b: number, dr: number, db: number): boolean {
  const blueRed = b - r;
  const blueGreen = b - g;
  const greenRed = g - r;
  const deltaBlueRed = blueRed - (db - dr);

  return (
    blueRed >= WATER_RECOVERY.growMinBlueRed &&
    blueGreen >= WATER_RECOVERY.growMinBlueGreen &&
    greenRed >= WATER_RECOVERY.growMinGreenRed &&
    r <= WATER_RECOVERY.growMaxRed &&
    b >= WATER_RECOVERY.growMinBlue &&
    deltaBlueRed >= WATER_RECOVERY.growMinDeltaBlueRed
  );
}

/**
 * 填补河道内部因有损压缩残留的 1–2 像素针孔，保持水体连续。
 * @throws 无。
 */
function fillInteriorPinholes(cells: Uint8Array, side: number): void {
  const scratch = new Uint8Array(cells.length);
  for (let pass = 0; pass < WATER_RECOVERY.closePasses; pass++) {
    scratch.set(cells);
    for (let y = 1; y < side - 1; y++) {
      for (let x = 1; x < side - 1; x++) {
        const idx = y * side + x;
        if (cells[idx] === 1) {
          continue;
        }
        let wetNeighbors = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) {
              continue;
            }
            if (cells[(y + dy) * side + (x + dx)] === 1) {
              wetNeighbors++;
            }
          }
        }
        if (wetNeighbors >= WATER_RECOVERY.closeNeighborMin) {
          scratch[idx] = 1;
        }
      }
    }
    cells.set(scratch);
  }
}

/**
 * 清除孤立极小噪点，避免个别陡坡等高线像素被误标为积水。
 * @throws 无。
 */
function removeTinySpeckles(cells: Uint8Array, side: number): void {
  const visited = new Uint8Array(cells.length);
  const queue = new Int32Array(cells.length);
  const component = new Int32Array(cells.length);

  for (let start = 0; start < cells.length; start++) {
    if (cells[start] !== 1 || visited[start] === 1) {
      continue;
    }
    let head = 0;
    let tail = 0;
    let count = 0;
    visited[start] = 1;
    queue[tail] = start;
    tail++;

    while (head < tail) {
      const idx = queue[head]!;
      head++;
      component[count] = idx;
      count++;
      const x = idx % side;
      const y = (idx - x) / side;
      if (x > 0) {
        const left = idx - 1;
        if (cells[left] === 1 && visited[left] === 0) {
          visited[left] = 1;
          queue[tail] = left;
          tail++;
        }
      }
      if (x + 1 < side) {
        const right = idx + 1;
        if (cells[right] === 1 && visited[right] === 0) {
          visited[right] = 1;
          queue[tail] = right;
          tail++;
        }
      }
      if (y > 0) {
        const up = idx - side;
        if (cells[up] === 1 && visited[up] === 0) {
          visited[up] = 1;
          queue[tail] = up;
          tail++;
        }
      }
      if (y + 1 < side) {
        const down = idx + side;
        if (cells[down] === 1 && visited[down] === 0) {
          visited[down] = 1;
          queue[tail] = down;
          tail++;
        }
      }
    }

    if (count < WATER_RECOVERY.minComponentCells) {
      for (let i = 0; i < count; i++) {
        cells[component[i]!] = 0;
      }
    }
  }
}

/**
 * 从官方地图包的建筑底图（relief.webp）与无水高程底图差分还原精确水域掩膜，
 * 补齐 CS2 官方地图包未单独封装内陆高海拔河湖掩膜的数据缺口。
 * @throws 当像素缓冲长度与边长不匹配时抛出错误。
 */
export function recoverWaterMaskFromRelief(input: ReliefWaterInput): {
  side: number;
  cells: Uint8Array;
  encoded: WaterMaskSurvey;
} {
  const { reliefRgba, side, heightGrid, minM, maxM, spanM, seaLevelM } = input;
  const total = side * side;
  if (side <= 0 || reliefRgba.length !== total * WATER_RECOVERY.channels) {
    throw new Error('地形底图像素尺寸与目标网格不匹配');
  }

  const dryGrid: Relief = {
    side: heightGrid.side,
    samples: heightGrid.samples,
    minM,
    maxM,
  };
  const dryRgba = shade(dryGrid, {
    spanM,
    side,
    palette: 'architectural',
    contours: true,
  });

  const cells = new Uint8Array(total);
  const queue = new Int32Array(total);
  let tail = 0;
  const useSeaLevel = seaLevelM !== undefined && seaLevelM > minM;

  for (let y = 0; y < side; y++) {
    const v = (y + 0.5) / side;
    for (let x = 0; x < side; x++) {
      const idx = y * side + x;
      const offset = idx * WATER_RECOVERY.channels;
      const r = reliefRgba[offset]!;
      const g = reliefRgba[offset + 1]!;
      const b = reliefRgba[offset + 2]!;
      const dr = dryRgba[offset]!;
      const db = dryRgba[offset + 2]!;

      let wet = isStrongWaterPixel(r, g, b, dr, db);
      if (!wet && useSeaLevel) {
        const u = (x + 0.5) / side;
        const heightM = toMetres(dryGrid, atUV(dryGrid, u, v));
        if (heightM <= seaLevelM) {
          wet = true;
        }
      }
      if (wet) {
        cells[idx] = 1;
        queue[tail] = idx;
        tail++;
      }
    }
  }

  let head = 0;
  while (head < tail) {
    const idx = queue[head]!;
    head++;
    const x = idx % side;
    const y = (idx - x) / side;
    const neighbors: number[] = [];
    if (x > 0) {
      neighbors.push(idx - 1);
    }
    if (x + 1 < side) {
      neighbors.push(idx + 1);
    }
    if (y > 0) {
      neighbors.push(idx - side);
    }
    if (y + 1 < side) {
      neighbors.push(idx + side);
    }
    for (const next of neighbors) {
      if (cells[next] === 1) {
        continue;
      }
      const offset = next * WATER_RECOVERY.channels;
      if (
        isShallowWaterNeighbor(
          reliefRgba[offset]!,
          reliefRgba[offset + 1]!,
          reliefRgba[offset + 2]!,
          dryRgba[offset]!,
          dryRgba[offset + 2]!,
        )
      ) {
        cells[next] = 1;
        queue[tail] = next;
        tail++;
      }
    }
  }

  fillInteriorPinholes(cells, side);
  removeTinySpeckles(cells, side);

  return {
    side,
    cells,
    encoded: encodeWaterMask(side, cells),
  };
}

export const RELIEF_WATER_SIDE = WATER_RECOVERY.defaultSide;
