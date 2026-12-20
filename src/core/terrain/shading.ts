import { atUV, clamp, extrema, isWet, toMetres, type Relief } from './grid';

type RGB = [number, number, number];
type Ramp = Array<[number, RGB]>;
const earth: Ramp = [
  [0, [246, 238, 205]],
  [0.023, [226, 235, 206]],
  [0.075, [198, 223, 189]],
  [0.18, [157, 202, 164]],
  [0.32, [114, 179, 150]],
  [0.52, [84, 154, 137]],
  [0.71, [98, 149, 135]],
  [0.87, [165, 180, 152]],
  [1, [226, 215, 185]],
];
const sea: Ramp = [
  [0, [193, 235, 222]],
  [0.12, [142, 222, 216]],
  [0.33, [94, 206, 210]],
  [0.55, [73, 186, 205]],
  [0.82, [57, 165, 195]],
  [1, [49, 153, 192]],
];
function table(ramp: Ramp): RGB[] {
  return Array.from({ length: 1025 }, (_, i) => {
    const p = i / 1024;
    let index = 1;
    while (index < ramp.length - 1 && p > ramp[index]![0]) index++;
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
  palette?: 'carto' | 'satellite';
  contours?: boolean;
  muted?: boolean;
  reliefMax?: number;
}
/**
 * 在独立显示缓冲绘制地形，不改变原始高程。未指定色带时保留原制图算法。
 * @throws 分辨率超出可用内存时抛出分配错误。
 */
export function shade(grid: Relief, opts: ShadeOptions): Uint8ClampedArray<ArrayBuffer> {
  if (opts.palette === 'satellite') {
    return satellite(grid, opts);
  }
  const n = opts.side;
  const rgba = new Uint8ClampedArray(n * n * 4),
    samples = new Float32Array(n * n);
  const { min, max } = extrema(grid);
  const base = grid.waterM ?? toMetres(grid, min) - 0.1;
  const relief = Math.max(1, (opts.reliefMax ?? toMetres(grid, max)) - base);
  const depth = Math.max(1, base - toMetres(grid, min));
  const mpp = opts.spanM / n;
  const step = relief > 550 ? 50 : relief > 180 ? 25 : relief > 60 ? 10 : 5;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      samples[y * n + x] = toMetres(grid, atUV(grid, (x + 0.5) / n, (y + 0.5) / n)) - base;
    }
  const high = new Float32Array(n * 2 + 1);
  high.fill(-1e6);
  let seed = 149;
  const contrast = opts.muted ? 0.44 : 1;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x,
        j = 4 * i,
        v = samples[i]!,
        water = v <= 0 || (!!grid.waterMask && isWet(grid, (x + 0.5) / n, (y + 0.5) / n, v + base));
      const left = samples[i - (x > 0 ? 1 : 0)]!,
        right = samples[i + (x + 1 < n ? 1 : 0)]!,
        up = y ? samples[i - n]! : v,
        down = y + 1 < n ? samples[i + n]! : v;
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
      const tone = water
        ? lake[grid.waterM === undefined ? 300 : Math.round(1024 * clamp(-v / depth))]!
        : terrain[Math.round(1024 * clamp(v / relief))]!;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const paper = ((seed >>> 24) / 255 - 0.5) * (water ? 4 : 8);
      const shore = Math.min(left, right, up, down) <= 0 && Math.max(left, right, up, down) > 0;
      const dist = Math.abs(v - step * Math.round(v / step));
      const iso =
        opts.contours !== false && v > step * 0.5
          ? Math.max(0, 1 - dist / (0.1 + mpp * gradient * 0.78))
          : 0;
      const shade = water
        ? Math.max(-9, Math.min(10, (light - 0.63) * 19)) + 0.9 * Math.sin(x * 0.43 + y * 0.19)
        : (light - 0.63) * 93 - ambient * 29 - iso * 28;
      const glow = shore ? 45 : 0;
      for (let channel = 0; channel < 3; channel++) {
        const color = tone[channel]! + shade + glow + paper;
        rgba[j + channel] = 218 + (color - 218) * contrast;
      }
      rgba[j + 3] = 255;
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
 * 根据实际图幅和高差计算坡面法线、投影与水深。实测掩膜优先于单一水位，
 * 避免湖面与海面不等高时把洼地误涂为海水。
 * @throws 缓冲分配失败时抛出错误。
 */
function satellite(grid: Relief, opts: ShadeOptions): Uint8ClampedArray<ArrayBuffer> {
  const n = opts.side;
  const { min, max } = extrema(grid);
  const base = grid.waterM ?? toMetres(grid, min);
  const range = Math.max(1, (opts.reliefMax ?? toMetres(grid, max)) - base);
  const depth = Math.max(1, base - toMetres(grid, min));
  const step = range / SAT.contourCount;
  const mpp = opts.spanM / n;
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
