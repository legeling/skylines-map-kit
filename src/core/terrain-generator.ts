import { waterFor, type SampleKind } from './surfaces';
import type { Point2D } from '../types/planner';
/**
 * Procedurally renders a clean sample topographic canvas so users can explore the planner
 * immediately without needing a screenshot first.
 */
export function buildSampleTerrainCanvas(terrainKind: SampleKind, size = 1000): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法绘制地形');
  paintTerrain(ctx, terrainKind, size);
  return canvas;
}

export function paintTerrain(
  ctx: CanvasRenderingContext2D,
  terrainKind: SampleKind,
  size: number,
): void {
  const s = size / 1000;

  // The same elevation field drives relief shading and contour bands.
  const raster = ctx.createImageData(size, size);
  const heights = new Float32Array(size * size);
  function noise(x: number, y: number): number {
    const ix = Math.floor(x),
      iy = Math.floor(y);
    const fade = (v: number): number => v * v * (3 - 2 * v);
    const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
    const hash = (a: number, b: number): number => {
      const k = Math.imul(a, 1836311903) ^ Math.imul(b, 2971215073);
      const n = Math.imul(k ^ (k >>> 16), 0x45d9f3b);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };
    const t = fade(x - ix);
    return mix(
      mix(hash(ix, iy), hash(ix + 1, iy), t),
      mix(hash(ix, iy + 1), hash(ix + 1, iy + 1), t),
      fade(y - iy),
    );
  }
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = x / size,
        v = y / size;
      const ridge = Math.min(1, Math.pow(Math.hypot(u - 0.49, v - 0.53) * 1.9, 3) + 0.1);
      let h = 0;
      for (let f = 4; f <= 128; f *= 2) h += noise(u * f + 7, v * f + 4) * Math.pow(4 / f, 1.25);
      heights[y * size + x] = h * ridge;
    }
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i]!,
      before = heights[i - size - 1] ?? h;
    const contour = Math.floor(h * 24) !== Math.floor(before * 24);
    const light =
      Math.max(-11, Math.min(25, (h - before) * 1500 * s)) + h * 16 + (contour ? 19 : 0);
    raster.data.set([7 + light * 0.44, 29 + light * 1.25, 39 + light * 1.27, 255], 4 * i);
  }
  ctx.putImageData(raster, 0, 0);
  const water = waterFor(terrainKind);
  function trace(points: Point2D[]): void {
    ctx.beginPath();
    for (const [i, { x, y }] of points.entries()) {
      if (!i) ctx.moveTo(x * s, y * s);
      else ctx.lineTo(x * s, y * s);
    }
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const { points, width = 14 } of water.lines) {
    trace(points);
    for (const [w, color] of [
      [width + 10, '#58e5f533'],
      [width + 2, '#61dbeb'],
      [width, '#07587a'],
      [width - 9, '#067190'],
      [width - 12, '#03415e'],
    ] as const) {
      ctx.lineWidth = w * s;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
  }
  for (const { rings } of water.polygons) {
    trace(rings[0]!);
    ctx.closePath();
    ctx.fillStyle = '#07587a';
    ctx.fill();
    ctx.strokeStyle = '#38bdf88c';
    ctx.lineWidth = 3 * s;
    ctx.stroke();
  }
}
