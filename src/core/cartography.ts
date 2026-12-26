import { transitStopMarkers, zoneFrame } from './plan-geometry';
import { roadOffsets, routeLabels } from './route-labels';
import type { MapPlan, RenderOptions, Point2D, ZoneCategory, ZoneFeature } from '../types/planner';

const ZONE_LABEL = Object.freeze({
  size: 17,
  alpha: 1.9,
  inset: 0.33,
  ink: '#ffffff',
});

/**
 * 在图幅坐标中避让路网和标记，专项设施优先将标签移出图标中心。
 * @throws 画布测量或绘制文字失败时透传异常。
 */
export function drawLabels(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  options: RenderOptions,
): void {
  const { layers, size, editor } = options;
  if (editor && !editor.labels) return;
  const light = editor?.daylight !== false && !options.transparentBackground;
  const labelRatio = editor ? Math.min(1.8, Math.max(0.65, 775 / editor.screenSize)) : 1;
  ctx.save();
  ctx.scale(size / 1000, size / 1000);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const routes = routeLabels(plan, options);
  const boxes: { x: number; y: number; w: number; h: number }[] = [];
  const reserve = (p: Point2D, r: number): void => {
    boxes.push({ ...p, w: r, h: r });
  };
  if (!options.transparentBackground && options.includeLegend) {
    boxes.push({ x: 245, y: 56, w: 232, h: 42 });
  }
  if (!options.transparentBackground && options.includeAuthorBadge) {
    boxes.push({ x: 830, y: 966, w: 170, h: 24 });
  }
  if (layers.highways.visible) plan.interchanges.forEach((n) => reserve(n.position, 14));
  if (layers.notes.visible) plan.notes.forEach((n) => reserve(n.position, 13));
  if (layers.transit.visible) {
    for (const line of plan.transit) {
      for (const p of transitStopMarkers(line, plan.landmarks)) {
        reserve(p, 8);
      }
    }
  }
  function place(
    anchor: Point2D,
    text: string,
    color: string,
    font: number,
    opacity: number,
    roadId?: string,
  ): void {
    font *= labelRatio;
    ctx.font = '600 ' + font + 'px "PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';
    const w = Math.min(ctx.measureText(text).width / 2, 135) + 8,
      h = font / 2 + 6;
    const segment = roadId ? routes.anchors.get(roadId) : undefined;
    for (const [dx, dy] of [
      ...(segment ? roadOffsets(segment, w, h) : []),
      [0, 0],
      [0, -32],
      [0, 32],
      [w + 17, 0],
      [-w - 17, 0],
      [0, 58],
      [0, -58],
    ] as const) {
      const x = anchor.x + dx,
        y = anchor.y + dy;
      if (
        x < w ||
        x > 1000 - w ||
        y < h ||
        y > 1000 - h ||
        routes.crosses(x, y, w, h) ||
        boxes.some((b) => Math.abs(x - b.x) < w + b.w + 4 && Math.abs(y - b.y) < h + b.h + 4)
      )
        continue;
      boxes.push({ x, y, w, h });
      ctx.globalAlpha = opacity;
      if (light) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.beginPath();
        ctx.roundRect(x - w, y - h, w * 2, h * 2, 8);
        ctx.fill();
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      } else {
        ctx.fillStyle = '#04131ef0';
        ctx.beginPath();
        ctx.roundRect(x - w, y - h, w * 2, h * 2, 6);
        ctx.fill();
      }
      ctx.fillStyle = light ? '#1e293b' : color;
      ctx.fillText(text, x, y, 270);
      return;
    }
  }
  if (layers.zones.visible) {
    const polygonArea = (polygon: Point2D[]): number => {
      let sum = 0;
      for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i]!;
        const b = polygon[(i + 1) % polygon.length]!;
        sum += a.x * b.y - b.x * a.y;
      }
      return Math.abs(sum) / 2;
    };
    const rankedZones = [...plan.zones].sort(
      (a, b) => polygonArea(b.polygon) - polygonArea(a.polygon),
    );
    const seenNames = new Set<string>();
    for (const zone of rankedZones) {
      if (editor && options.selectedItem?.kind === 'zone' && options.selectedItem.id === zone.id) {
        continue;
      }
      if (seenNames.has(zone.name)) {
        continue;
      }
      seenNames.add(zone.name);
      const p = zone.polygon;
      const center = p.reduce((a, v) => ({ x: a.x + v.x / p.length, y: a.y + v.y / p.length }), {
        x: 0,
        y: 0,
      });
      if (SYMBOLS[zone.category]) {
        const frame = zoneFrame(p);
        center.x = frame.x + Math.sin(frame.angle) * frame.depth * ZONE_LABEL.inset;
        center.y = frame.y - Math.cos(frame.angle) * frame.depth * ZONE_LABEL.inset;
      }
      place(
        center,
        zone.name,
        ZONE_LABEL.ink,
        ZONE_LABEL.size,
        Math.min(1, layers.zones.opacity * ZONE_LABEL.alpha),
      );
    }
  }
  if (layers.highways.visible && (!editor || editor.screenSize >= 600))
    for (const ic of plan.interchanges)
      place(ic.position, ic.name, '#ffe1b0', 13, layers.highways.opacity);
  if (!editor || editor.screenSize >= 925)
    for (const road of plan.roads) {
      if (road.tier === 'local') {
        continue;
      }
      const layer = road.tier === 'highway' ? layers.highways : layers.arterials;
      if (!layer.visible) continue;
      const anchor = routes.anchors.get(road.id);
      if (anchor)
        place(
          anchor,
          road.name,
          road.tier === 'highway' ? '#ffab61' : road.tier === 'arterial' ? '#ffe376' : '#74d8ff',
          13,
          layer.opacity,
          road.id,
        );
    }
  ctx.restore();
}

const PATTERN = Object.freeze({
  width: 100,
  depth: 60,
  margin: 0.88,
  stroke: 1.6,
  alpha: 0.92,
  light: '#ffffff',
  runway: 7,
  stripe: 0.9,
  dash: 4,
  minSize: 8,
  dot: 2.2,
  tree: 3,
  pitch: 16,
  industrialPitch: 30,
  blockPitch: 20,
  mediumPitch: 23,
  rowWidth: 0.8,
  rowDepth: 0.32,
  blockWidth: 0.4,
  blockDepth: 0.76,
  offset: 0.46,
  wing: 0.36,
  depthBase: 0.52,
  variation: 0.24,
  nightAlpha: 0.4,
  dayAlpha: 0.24,
  variance: 0.08,
  seedX: 127,
  seedY: 311,
  furrow: 8,
  hatch: 12,
  skew: Math.PI / 4,
  canopy: 0.36,
});

// 图案使用统一的局部坐标。每条折线独立起笔，避免泊位和股道之间出现连线。
const SYMBOLS = Object.freeze<Partial<Record<ZoneCategory, number[][]>>>({
  airport: [
    [-46, 13, -46, 0, -39, -2, 39, -2, 46, 0, 46, 13],
    [-22, 13, -22, -2],
    [22, 13, 22, -2],
    [-18, -2, -18, -9, -24, -9, -24, -21, 24, -21, 24, -9, 18, -9, 18, -2],
    [-14, -9, 14, -9],
  ],
  port: [
    [-46, -20, 46, -20, 46, 4, -46, 4, -46, -20],
    [-46, -8, 46, -8],
    ...[-36, -18, 0, 18, 36].map((x) => [x, -20, x, 22, x + 5, 22, x + 5, 4]),
  ],
  rail_hub: [
    ...[-18, -12, -6, 0, 6, 12, 18].map((y) => [-48, y / 3, -29, y, 29, y, 48, y / 3]),
    [-18, -24, 18, -24, 18, 24, -18, 24, -18, -24],
  ],
  university: [
    [-42, -21, 2, -21, 2, 21, -42, 21, -42, -21],
    [-34, -13, -6, -13, -6, 13, -34, 13, -34, -13],
    [2, 0, 16, 0],
  ],
  oil: [
    ...[-32, 0, 32].flatMap((x) => [
      [x - 10, 20, x, -20, x + 10, 20, x - 10, 20],
      [x - 7, 10, x + 4, -5, x - 4, -5, x + 7, 10, x - 7, 10],
      [x - 6, -16, x + 6, -16],
    ]),
  ],
  ore: [
    ...[1, 0.74, 0.48, 0.22].map((s) =>
      [-42, -6, -24, -24, 21, -22, 43, -5, 30, 19, -20, 24, -42, -6].map((v) => v * s),
    ),
  ],
  power: [[5, -26, -18, 4, -3, 4, -9, 26, 18, -6, 3, -6, 5, -26]],
  water_supply: [
    [0, -25, 14, -4, 16, 6, 12, 17, 0, 22, -12, 17, -16, 6, -14, -4, 0, -25],
    [-9, 5, -6, 11, 0, 14],
  ],
  sewage: [
    [-35, 0, 35, 0],
    [0, -17, 0, 17],
  ],
});
const AIR = Object.freeze({
  start: -48,
  end: 48,
  axis: 13,
});
const POOLS = Object.freeze({
  sewage: [-24, 0, 24],
  radius: 10,
  trackX: 29,
  trackWidth: 12,
  trackDepth: 22,
  inner: 0.74,
});

/**
 * 在已裁剪的分区内部绘制枢纽和市政设施。图案随地块方向旋转，细节保持矢量精度。
 * @throws 画布绘制失败时透传异常。
 */
function symbol(ctx: CanvasRenderingContext2D, zone: ZoneFeature, paths: number[][]): void {
  const f = zoneFrame(zone.polygon);
  if (Math.min(f.width, f.depth) < PATTERN.minSize) {
    return;
  }
  ctx.translate(f.x, f.y);
  ctx.rotate(f.angle);
  const sx = f.width / PATTERN.width;
  const sy = f.depth / PATTERN.depth;
  let horizontal = sx;
  let vertical = sy;
  if (['power', 'sewage', 'water_supply', 'university', 'oil'].includes(zone.category)) {
    horizontal = vertical = Math.min(sx, sy);
  }
  ctx.scale(horizontal * PATTERN.margin, vertical * PATTERN.margin);
  ctx.lineWidth = PATTERN.stroke;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const path of paths) {
    ctx.moveTo(path[0]!, path[1]!);
    for (let i = 2; i < path.length; i += 2) {
      ctx.lineTo(path[i]!, path[i + 1]!);
    }
  }
  ctx.stroke();
  if (zone.category === 'airport') {
    ctx.beginPath();
    ctx.moveTo(AIR.start, AIR.axis);
    ctx.lineTo(AIR.end, AIR.axis);
    ctx.lineWidth = PATTERN.runway;
    ctx.stroke();
    ctx.strokeStyle = PATTERN.light;
    ctx.lineWidth = PATTERN.stripe;
    ctx.setLineDash([PATTERN.dash, PATTERN.dash]);
    ctx.stroke();
  }
  if (zone.category === 'sewage') {
    for (const x of POOLS.sewage) {
      ctx.beginPath();
      ctx.arc(x, 0, POOLS.radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  if (zone.category === 'university') {
    for (const s of [1, POOLS.inner]) {
      ctx.beginPath();
      ctx.ellipse(POOLS.trackX, 0, s * POOLS.trackWidth, s * POOLS.trackDepth, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

/**
 * 平行田垄跟随地块主轴，商住斜纹叠在街廓上，放大时仍由画布重建。
 * @throws 画布绘制失败时透传异常。
 */
function stripes(ctx: CanvasRenderingContext2D, zone: ZoneFeature): void {
  const f = zoneFrame(zone.polygon);
  const span = Math.hypot(f.width, f.depth) / 2;
  let step: number = PATTERN.furrow;
  ctx.translate(f.x, f.y);
  ctx.rotate(f.angle);
  if (zone.category === 'mixed_use') {
    step = PATTERN.hatch;
    ctx.rotate(PATTERN.skew);
  }
  ctx.lineWidth = PATTERN.stroke;
  ctx.beginPath();
  for (let i = -span; i < span; i += step) {
    ctx.moveTo(-span, i);
    ctx.lineTo(span, i);
  }
  ctx.stroke();
}

/**
 * 远景按固定图幅控制纹理密度，专项设施每个地块只画一个主符号。
 * @throws 画布绘制失败时透传异常。
 */
export function drawBlocks(
  ctx: CanvasRenderingContext2D,
  zone: ZoneFeature,
  color: string,
  opacity: number,
  daylight = true,
  detail = true,
): void {
  const category = zone.category;
  const paths = SYMBOLS[category];
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.globalAlpha = opacity * PATTERN.alpha;
  if (paths) {
    symbol(ctx, zone, paths);
    return;
  }
  if (category === 'agriculture' || category === 'mixed_use') {
    ctx.save();
    stripes(ctx, zone);
    ctx.restore();
    if (category === 'agriculture') {
      return;
    }
  }
  if (!detail && category !== 'forestry') {
    return;
  }

  let step: number = PATTERN.blockPitch;
  if (category === 'residential_low' || category === 'forestry') {
    step = PATTERN.pitch;
  } else if (category === 'industrial') {
    step = PATTERN.industrialPitch;
  } else if (category === 'residential_medium') {
    step = PATTERN.mediumPitch;
  }
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const { x, y } of zone.polygon) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  let alpha: number = PATTERN.nightAlpha;
  if (daylight) {
    alpha = PATTERN.dayAlpha;
  }
  for (let y = minY; y <= maxY; y += step) {
    for (let x = minX; x <= maxX; x += step) {
      const v = Math.sin(x * PATTERN.seedX + y * PATTERN.seedY);
      ctx.globalAlpha = opacity * (alpha + PATTERN.variance * v);
      if (category === 'park' || category === 'forestry') {
        let r: number = PATTERN.dot;
        if (category === 'forestry') {
          r = PATTERN.tree * (1 + PATTERN.canopy * v);
          ctx.globalAlpha = opacity;
        }
        ctx.beginPath();
        ctx.arc(x + r, y + r, r, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      if (category === 'residential_medium') {
        ctx.fillRect(x, y, step * PATTERN.rowWidth, step * PATTERN.rowDepth);
        ctx.fillRect(x, y + step / 2, step * PATTERN.rowWidth, step * PATTERN.rowDepth);
        continue;
      }
      ctx.fillRect(x, y, step * PATTERN.blockWidth, step * PATTERN.blockDepth);
      ctx.fillRect(
        x + step * PATTERN.offset,
        y,
        step * PATTERN.wing,
        step * (PATTERN.depthBase + v * PATTERN.variation),
      );
    }
  }
}
