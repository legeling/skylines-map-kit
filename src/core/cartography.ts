import { roadOffsets, routeLabels } from './route-labels';
import type { MapPlan, RenderOptions, Point2D, ZoneFeature } from '../types/planner';

// Locate labels in normalized map space, keeping point markers and text separate.
export function drawLabels(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  options: RenderOptions,
): void {
  const { layers, size, editor } = options;
  if (editor && !editor.labels) return;
  const light = editor?.daylight;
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
  if (layers.highways.visible) plan.interchanges.forEach((n) => reserve(n.position, 14));
  if (layers.notes.visible) plan.notes.forEach((n) => reserve(n.position, 13));
  if (layers.transit.visible)
    plan.transit.forEach((line) => line.stops.forEach((p) => reserve(p, 8)));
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
        ctx.fillStyle = '#fffffff0';
        ctx.beginPath();
        ctx.roundRect(x - w, y - h, w * 2, h * 2, 7);
        ctx.fill();
        ctx.strokeStyle = '#2a486a24';
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        ctx.fillStyle = '#04131ef0';
        ctx.fillRect(x - w, y - h, w * 2, h * 2);
      }
      ctx.fillStyle = light ? '#1d3547' : color;
      ctx.fillText(text, x, y, 270);
      return;
    }
  }
  if (layers.zones.visible)
    for (const zone of plan.zones) {
      if (editor && options.selectedItem?.kind === 'zone' && options.selectedItem.id === zone.id)
        continue;
      const p = zone.polygon;
      const center = p.reduce((a, v) => ({ x: a.x + v.x / p.length, y: a.y + v.y / p.length }), {
        x: 0,
        y: 0,
      });
      place(center, zone.name, '#ffffff', 17, Math.min(1, layers.zones.opacity * 1.9));
    }
  if (layers.highways.visible && (!editor || editor.screenSize >= 600))
    for (const ic of plan.interchanges)
      place(ic.position, ic.name, '#ffe1b0', 13, layers.highways.opacity);
  if (!editor || editor.screenSize >= 925)
    for (const road of plan.roads) {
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

// Building footprints on the orthographic blueprint.
export function drawBlocks(
  ctx: CanvasRenderingContext2D,
  zone: ZoneFeature,
  color: string,
  opacity: number,
): void {
  const step = zone.category === 'residential_low' ? 16 : zone.category === 'industrial' ? 30 : 20;
  let minX = 1000,
    minY = 1000,
    maxX = 0,
    maxY = 0;
  for (const { x, y } of zone.polygon) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  for (let y = minY; y <= maxY; y += step) {
    for (let x = maxX; x >= minX - step; x -= step) {
      const v = Math.sin(x * 127 + y * 311);
      ctx.fillStyle = color;
      ctx.globalAlpha = opacity * (0.4 + 0.2 * v);
      if (zone.category === 'park') {
        ctx.fillRect(x, y, 4, 4);
        continue;
      }

      ctx.fillRect(x, y, step * 0.4, step * 0.78);
      ctx.fillRect(x + step * 0.46, y, step * 0.36, step * (0.52 + v * 0.24));
    }
  }
}
