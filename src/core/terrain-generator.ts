import { sampleTerrainField } from './sample-relief';
import { waterFor, type SampleKind } from './surfaces';
import type { Point2D } from '../types/planner';

const INK = Object.freeze({
  defaultSize: 1000,
  contourStep: 3,
  contourShade: -11,
  slopeScale: 24,
  low: -11,
  high: 9,
  elevationSpan: 95,
  lowRed: 213,
  lowGreen: 227,
  lowBlue: 216,
  highRed: 247,
  highGreen: 250,
  highBlue: 243,
  shadeBlueBias: 0.72,
  minChannel: 0,
  maxChannel: 255,
  alpha: 255,
  channels: 4,
  minimumWidth: 14,
  bank: 6,
  rim: 2,
  inset: 8,
  lakeRim: 2.2,
});

/**
 * 约束颜色通道落在有效字节范围内。
 * @throws 无。
 */
function byte(value: number): number {
  return Math.max(INK.minChannel, Math.min(INK.maxChannel, Math.round(value)));
}

/**
 * 为示例创建二维底图，不构造米制高度图或工程高程数据。
 * @throws 浏览器无法创建二维画布时抛出错误。
 */
export function buildSampleTerrainCanvas(
  terrainKind: SampleKind,
  size: number = INK.defaultSize,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法绘制地形');
  }
  paintTerrain(ctx, terrainKind, size);
  return canvas;
}

/**
 * 与白模共享地表采样，使用西北向高差绘制晕渲，按固定沙盘高差绘制等高线。
 * @throws 画布分配或写入失败时抛出错误。
 */
export function paintTerrain(
  ctx: CanvasRenderingContext2D,
  terrainKind: SampleKind,
  size: number,
): void {
  const field = sampleTerrainField(terrainKind);
  const s = size / field.side;
  const raster = ctx.createImageData(size, size);
  const previous = new Float32Array(size);
  for (let y = 0; y < size; y++) {
    let northwest = 0;
    for (let x = 0; x < size; x++) {
      const h = field.height((x + 0.5) / s, (y + 0.5) / s);
      let before = h;
      if (x && y) {
        before = northwest;
      }
      northwest = previous[x]!;
      previous[x] = h;
      const slope = (h - before) * INK.slopeScale * s;
      let shade = Math.max(INK.low, Math.min(INK.high, slope));
      if (Math.floor(h / INK.contourStep) !== Math.floor(before / INK.contourStep)) {
        shade += INK.contourShade;
      }
      // 明亮制图色带：河谷柔和浅青绿，向高地平滑过渡到暖白石色，与三维白模视觉统一。
      const ratio = Math.min(1, Math.max(0, h / INK.elevationSpan));
      const baseRed = INK.lowRed + (INK.highRed - INK.lowRed) * ratio;
      const baseGreen = INK.lowGreen + (INK.highGreen - INK.lowGreen) * ratio;
      const baseBlue = INK.lowBlue + (INK.highBlue - INK.lowBlue) * ratio;
      const i = INK.channels * (y * size + x);
      raster.data[i] = byte(baseRed + shade);
      raster.data[i + 1] = byte(baseGreen + shade);
      raster.data[i + 2] = byte(baseBlue + shade * INK.shadeBlueBias);
      raster.data[i + 3] = INK.alpha;
    }
  }
  ctx.putImageData(raster, 0, 0);

  /**
   * 描出与预览网格相同的原始水系边界。
   * @throws 画布绘制失败时抛出错误。
   */
  function trace(points: Point2D[]): void {
    ctx.beginPath();
    for (const [i, { x, y }] of points.entries()) {
      if (!i) {
        ctx.moveTo(x * s, y * s);
      } else {
        ctx.lineTo(x * s, y * s);
      }
    }
  }
  const water = waterFor(terrainKind);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // 先统一绘制全部河道的外岸与浅岸线，再统一叠加水面与深水主槽，确保河道汇合口自然融为一体。
  const riverPasses = [
    [INK.bank, '#d2e4e8'],
    [INK.rim, '#eef7fc'],
    [0, '#94cde9'],
    [-INK.inset, '#7cbde0'],
  ] as const;
  for (const [delta, color] of riverPasses) {
    ctx.strokeStyle = color;
    for (const { points, width = INK.minimumWidth } of water.lines) {
      trace(points);
      ctx.lineWidth = Math.max(2, width + delta) * s;
      ctx.stroke();
    }
  }
  for (const { rings } of water.polygons) {
    trace(rings[0]!);
    ctx.closePath();
    ctx.fillStyle = '#94cde9';
    ctx.fill();
    ctx.strokeStyle = '#e7f4fb';
    ctx.lineWidth = INK.lakeRim * s;
    ctx.stroke();
  }
}
