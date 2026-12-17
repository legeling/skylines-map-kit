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
  contours?: boolean;
  muted?: boolean;
  reliefMax?: number;
}
// North-up cartographic relief. Work on a display buffer only. The source Uint16Array is never
// transformed by the palette, simulated light, contours, shore highlights or paper texture.
export function shade(grid: Relief, opts: ShadeOptions): Uint8ClampedArray<ArrayBuffer> {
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
