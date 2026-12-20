import { base64ToBytes, type ResourceSurvey, type WindSurvey } from './survey';

export const resourceChannels = Object.freeze(['oil', 'ore', 'fertile', 'fish'] as const);
export type ResourceChannel = (typeof resourceChannels)[number];
const TINT = Object.freeze({
  oil: '#674435',
  ore: '#796493',
  fertile: '#a4bf32',
  fish: '#057996',
});
const STYLE = Object.freeze({
  units: 1000,
  threshold: 32,
  maximum: 255,
  opacity: 0.54,
  vectorSize: 2,
  spacing: 46,
  calm: 0.02,
  speedScale: 1.5,
  minLength: 0.28,
  maxLength: 0.8,
  minAlpha: 0.46,
  alphaGain: 0.5,
  head: 0.24,
  flare: 0.16,
  halo: '#f9fcff',
  ink: '#18536c',
  outline: 3.8,
  stroke: 1.65,
});

interface Viewport {
  left: number;
  top: number;
  width: number;
  height: number;
  region?: { minX: number; minY: number; maxX: number; maxY: number };
}

interface Grid {
  x: (i: number) => number;
  y: (i: number) => number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  pitch: number;
}

/**
 * 把全图格点投影到当前画框。局部复核只读可见格，箭头不随裁剪倍数膨胀。
 * @throws 画布不可用时透传异常。
 */
function grid(ctx: CanvasRenderingContext2D, side: number, view: Viewport): Grid {
  const { left, top, width, height, region } = view;
  const unit = side / STYLE.units;
  const x0 = (region?.minX ?? 0) * unit;
  const y0 = (region?.minY ?? 0) * unit;
  const x1 = (region?.maxX ?? STYLE.units) * unit;
  const y1 = (region?.maxY ?? STYLE.units) * unit;
  const dx = width / (x1 - x0);
  const dy = height / (y1 - y0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, width, height);
  ctx.clip();
  return {
    x: (i: number) => left + (i - x0) * dx,
    y: (i: number) => top + (i - y0) * dy,
    x0: Math.floor(x0),
    y0: Math.floor(y0),
    x1: Math.ceil(x1),
    y1: Math.ceil(y1),
    pitch: Math.min(dx, dy),
  };
}

/**
 * 仅绘制超过背景阈值的资源。组合图按强度分摊透明度，避免多层叠加遮住地形。
 * @throws 资源编码无效或画布不可用时抛出错误。
 */
export function drawResourceHeatmap(
  ctx: CanvasRenderingContext2D,
  resources: ResourceSurvey,
  channel: ResourceChannel | 'all',
  viewport: Viewport,
): void {
  const layers = resourceChannels
    .filter((c) => resources[c] && (channel === 'all' || c === channel))
    .map((c) => ({ color: TINT[c], data: base64ToBytes(resources[c]!) }));
  if (!layers.length) {
    return;
  }
  const g = grid(ctx, resources.side, viewport);
  const alpha = ctx.globalAlpha * STYLE.opacity;
  const weight = (v: number): number =>
    Math.max(0, v - STYLE.threshold) / (STYLE.maximum - STYLE.threshold);
  for (let row = g.y0; row < g.y1; row++) {
    const top = Math.round(g.y(row));
    const h = Math.round(g.y(row + 1)) - top;
    for (let col = g.x0; col < g.x1; col++) {
      const i = row * resources.side + col;
      const sum = layers.reduce((n, l) => n + weight(l.data[i]!), 0);
      if (!sum) {
        continue;
      }
      const left = Math.round(g.x(col));
      const width = Math.round(g.x(col + 1)) - left;
      for (const l of layers) {
        ctx.globalAlpha = (alpha * weight(l.data[i]!)) / Math.max(1, sum);
        ctx.fillStyle = l.color;
        ctx.fillRect(left, top, width, h);
      }
    }
  }
  ctx.restore();
}

/**
 * 风矢量指向下风处，游戏的正北 Z 在画布上为负 Y。以双描边保持深浅地形上的可读性。
 * @throws 画布绘制失败时透传异常。
 */
export function drawWindField(
  ctx: CanvasRenderingContext2D,
  wind: WindSurvey,
  viewport: Viewport,
): void {
  const g = grid(ctx, wind.side, viewport);
  const stride = Math.max(1, Math.ceil(STYLE.spacing / g.pitch));
  const span = Math.min(g.pitch * stride, STYLE.spacing);
  const alpha = ctx.globalAlpha;
  // 裁剪窗口可能只覆盖单个风格网的一小部分，箭头放在该格可见区域的中心。
  const center = (a: number, b: number, start: number, size: number): number =>
    (Math.max(a, start) + Math.min(b, start + size)) / 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (let row = g.y0; row < g.y1; row += stride) {
    for (let col = g.x0; col < g.x1; col += stride) {
      const i = (row * wind.side + col) * STYLE.vectorSize;
      const x = wind.samples[i]!;
      const y = -wind.samples[i + 1]!;
      const speed = Math.hypot(x, y);
      if (speed < STYLE.calm) {
        continue;
      }
      const t = speed / (speed + STYLE.speedScale);
      const length = span * (STYLE.minLength + t * (STYLE.maxLength - STYLE.minLength));
      const end = length / 2;
      const neck = end - length * STYLE.head;
      ctx.save();
      ctx.translate(
        center(g.x(col), g.x(col + 1), viewport.left, viewport.width),
        center(g.y(row), g.y(row + 1), viewport.top, viewport.height),
      );
      ctx.rotate(Math.atan2(y, x));
      ctx.globalAlpha = alpha * (STYLE.minAlpha + t * STYLE.alphaGain);
      ctx.beginPath();
      ctx.moveTo(-end, 0);
      ctx.lineTo(end, 0);
      ctx.moveTo(neck, -length * STYLE.flare);
      ctx.lineTo(end, 0);
      ctx.lineTo(neck, length * STYLE.flare);
      ctx.strokeStyle = STYLE.halo;
      ctx.lineWidth = STYLE.outline;
      ctx.stroke();
      ctx.strokeStyle = STYLE.ink;
      ctx.lineWidth = STYLE.stroke;
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();
}
