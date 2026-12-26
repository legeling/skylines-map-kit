import {
  createCanvas,
  ImageData,
  loadImage,
  type SKRSContext2D,
  type Canvas,
} from '@napi-rs/canvas';
import { z } from 'zod';
import { fullMap, regionSchema, units, buildRelief, type Region } from '../core/planning';
import { createDefaultLayers } from '../core/presets';
import { layerSettings } from '../core/projects';
import { renderBlueprint } from '../core/renderer';
import { drawGeoJsonOverlay } from '../core/renderer-overlays';
import { colors, probeAt } from '../core/terrain/analysis';
import { atUV, type Relief } from '../core/terrain/grid';
import { shade } from '../core/terrain/shading';
import { phaseSchema, connectionSchema, type Project } from '../core/schema';
import { drawWindField, drawResourceHeatmap, resourceChannels } from '../core/survey-overlay';
import { describeWindDirection, type WindSurvey } from '../core/survey';
import type { MapPlan, Point2D } from '../types/planner';
import type { Files } from './files';

const layout = Object.freeze({
  base: 1024,
  high: 2048,
  map: 920,
  top: 40,
  gridCount: 10,
  digits: 4,
  tickOffset: 17,
  font: 'bold 14px "PingFang SC",sans-serif',
  background: '#f7f8f4',
  ink: '#173543',
  white: '#ffffff',
  red: '#ce223d',
  grid: 'rgba(15,46,66,0.44)',
  lineWidth: 1,
  outline: 3,
  heatAlpha: 0.58,
  coast: [20, 94, 145],
  channels: 4,
  rgb: 3,
  marker: 6,
  issue: 13,
  labelOffset: 11,
  maxLabel: 155,
  compassRadius: 32,
  compassInset: 56,
  arrowLength: 21,
  arrowHead: 7,
  legendY: 1002,
  legendStep: 151,
  swatch: 13,
  legendGap: 21,
  fullTurn: 2 * Math.PI,
});
export const reviewSchema = z
  .strictObject({
    file: z.string().min(1),
    out: z.string().min(1),
    resource: z.enum([...resourceChannels, 'all']).optional(),
    wind: z.boolean().optional(),
    maxPhase: phaseSchema.optional(),
    view: z.enum(['survey', 'plan', 'crop']).optional(),
    size: z.union([z.literal(layout.base), z.literal(layout.high)]).optional(),
    region: regionSchema.optional(),
    audit: z
      .object({
        findings: z.array(
          z.object({
            position: connectionSchema.shape.position.optional(),
          }),
        ),
      })
      .optional(),
  })
  .refine((o) => o.view !== 'crop' || !!o.region, '局部复核需要指定 region');
type Options = z.infer<typeof reviewSchema>;
interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
  region: Region;
  x: (value: number) => number;
  y: (value: number) => number;
}

/**
 * 从 Files 读取工程或原生地图。纯规划只有几何信息，不生成虚构地图标识或测量数据。
 * @throws 路径越界、文件不可读或工程校验失败时抛出错误。
 */
export async function planningProject(files: Files, file: string): Promise<Project> {
  const { project, plan } = await files.document(file);
  return (
    project ?? {
      projectVersion: 1,
      plan,
      terrainLabel: '无底图',
      terrain: null,
      geojson: null,
      layers: layerSettings(),
    }
  );
}

/**
 * 在固定画幅内等比居中，裁剪窗口保留原图坐标和方位。
 * @throws 无，区域已经校验。
 */
function frame(region: Region): Frame {
  const dx = region.maxX - region.minX;
  const dy = region.maxY - region.minY;
  const scale = layout.map / Math.max(dx, dy);
  const width = dx * scale;
  const height = dy * scale;
  const left = (layout.base - width) / 2;
  const top = layout.top + (layout.map - height) / 2;
  return {
    left,
    top,
    width,
    height,
    scale,
    region,
    x: (value) => left + (value - region.minX) * scale,
    y: (value) => top + (value - region.minY) * scale,
  };
}

/**
 * 从原始栅格直接取局部高程，坡度仍按原图实际水平距离计算，海岸由原始水陆分类描边。
 * @throws 画布内存不足时由 Skia 抛出错误。
 */
function terrainImage(relief: Relief, spanM: number, viewport: Frame, side: number): Canvas {
  const { minX, minY } = viewport.region;
  const span = layout.map / viewport.scale / units.side;
  const u = (x: number): number => minX / units.side + ((x + 0.5) / side) * span;
  const v = (y: number): number => minY / units.side + ((y + 0.5) / side) * span;
  const samples = new Uint16Array(side * side);
  const wet = new Uint8Array(samples.length);
  const heat = new Uint8Array(samples.length * layout.rgb);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const index = y * side + x;
      const { kind } = probeAt(relief, spanM, u(x), v(y));
      samples[index] = Math.round(atUV(relief, u(x), v(y)));
      wet[index] = Number(kind === 'water');
      heat.set(colors[kind], index * layout.rgb);
    }
  }
  const pixels = shade(
    {
      side,
      samples,
      minM: relief.minM,
      maxM: relief.maxM,
      waterM: relief.waterM,
      waterMask: {
        cells: wet,
        side,
      },
    },
    {
      side,
      spanM: spanM * span,
    },
  );
  for (let i = 0; i < wet.length; i++) {
    const start = i * layout.channels;
    const coast =
      wet[i] &&
      ((i % side > 0 && !wet[i - 1]) ||
        (i % side < side - 1 && !wet[i + 1]) ||
        (i >= side && !wet[i - side]) ||
        (i + side < wet.length && !wet[i + side]));
    if (coast) {
      pixels.set(layout.coast, start);
      continue;
    }
    for (let c = 0; c < layout.rgb; c++) {
      pixels[start + c] =
        pixels[start + c]! * (1 - layout.heatAlpha) + heat[i * layout.rgb + c]! * layout.heatAlpha;
    }
  }
  const canvas = createCanvas(side, side);
  canvas.getContext('2d').putImageData(new ImageData(pixels, side, side), 0, 0);
  return canvas;
}

/**
 * 在独立透明画布调用完整规划渲染器，隔离其清屏操作。矢量按输出分辨率直接放大。
 * @throws 规划绘图失败时抛出画布错误。
 */
function planImage(
  project: Project,
  viewport: Frame,
  size: number,
  maxPhase?: Options['maxPhase'],
): Canvas {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const ratio = size / layout.base;
  ctx.scale(ratio, ratio);
  ctx.translate(viewport.left, viewport.top);
  // 只投影要素坐标，保持路幅、站点和文字在屏幕上的宽度，不把局部图放大成巨幅标注。
  const projectPoint = (p: Point2D): Point2D => ({
    x: ((p.x - viewport.region.minX) * viewport.scale * units.side) / layout.map,
    y: ((p.y - viewport.region.minY) * viewport.scale * units.side) / layout.map,
  });
  const source = project.plan;
  const plan: MapPlan = {
    ...source,
    roads: source.roads.map((r) => ({
      ...r,
      points: r.points.map(projectPoint),
    })),
    zones: source.zones.map((z) => ({
      ...z,
      polygon: z.polygon.map(projectPoint),
    })),
    interchanges: source.interchanges.map((i) => ({
      ...i,
      position: projectPoint(i.position),
    })),
    landmarks: source.landmarks?.map((m) => ({
      ...m,
      position: projectPoint(m.position),
    })),
    notes: source.notes.map((n) => ({
      ...n,
      position: projectPoint(n.position),
    })),
    transit: source.transit.map((t) => ({
      ...t,
      stops: t.stops.map(projectPoint),
    })),
  };
  renderBlueprint(ctx as unknown as CanvasRenderingContext2D, plan, {
    maxPhase,
    size: layout.map,
    layers: createDefaultLayers(),
    terrainImage: null,
    geojsonOverlay: null,
    transparentBackground: true,
    includeLegend: false,
    includeAuthorBadge: false,
    selectedItem: null,
    draftPoints: [],
    showControlHandles: false,
  });
  return canvas;
}

/**
 * 绘制双侧坐标刻度，局部图按长边分十格，短边保留真实边界数值。
 * @throws 无。
 */
function grid(ctx: SKRSContext2D, view: Frame): void {
  const { left, top, width, height, region } = view;
  const right = left + width;
  const bottom = top + height;
  ctx.strokeStyle = layout.grid;
  ctx.lineWidth = layout.lineWidth;
  ctx.fillStyle = layout.ink;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.strokeRect(left, top, width, height);
  const label = (v: number): string => String(Number(v.toFixed(layout.digits)));
  const ticks = (min: number, max: number, length: number): number[] => {
    const count = Math.max(1, Math.round((length / layout.map) * layout.gridCount));
    return Array.from({ length: count + 1 }, (_, i) => min + ((max - min) * i) / count);
  };
  ctx.beginPath();
  for (const x of ticks(region.minX, region.maxX, width)) {
    const pos = view.x(x);
    ctx.moveTo(pos, top);
    ctx.lineTo(pos, bottom);
    ctx.fillText(label(x), pos, top - layout.tickOffset);
    ctx.fillText(label(x), pos, bottom + layout.tickOffset);
  }
  for (const y of ticks(region.minY, region.maxY, height)) {
    const pos = view.y(y);
    ctx.moveTo(left, pos);
    ctx.lineTo(right, pos);
    ctx.textAlign = 'right';
    ctx.fillText(label(y), left - layout.marker, pos, left - layout.labelOffset);
    ctx.textAlign = 'left';
    ctx.fillText(label(y), right + layout.marker, pos, left - layout.labelOffset);
  }
  ctx.stroke();
}

/**
 * 画北向标和主导风去向箭头，微风时不绘制方向。
 * @throws 无。
 */
function compass(ctx: SKRSContext2D, wind: WindSurvey): void {
  ctx.save();
  ctx.translate(
    (layout.base + layout.map) / 2 - layout.compassInset,
    layout.top + layout.compassInset,
  );
  ctx.fillStyle = layout.white;
  ctx.strokeStyle = layout.ink;
  ctx.beginPath();
  ctx.arc(0, 0, layout.compassRadius, 0, layout.fullTurn);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = layout.ink;
  ctx.textAlign = 'center';
  ctx.strokeStyle = layout.white;
  ctx.lineWidth = layout.outline;
  ctx.strokeText('N', 0, -layout.compassRadius - layout.marker);
  ctx.fillText('N', 0, -layout.compassRadius - layout.marker);
  ctx.strokeStyle = layout.ink;
  const { meanX, meanZ } = wind;
  if (
    describeWindDirection(meanX, meanZ).prevailingTo !== describeWindDirection(0, 0).prevailingTo
  ) {
    ctx.rotate(Math.atan2(-meanZ, meanX));
    ctx.lineWidth = layout.outline;
    ctx.beginPath();
    ctx.moveTo(-layout.arrowLength, 0);
    ctx.lineTo(layout.arrowLength, 0);
    ctx.lineTo(layout.arrowLength - layout.arrowHead, -layout.arrowHead);
    ctx.moveTo(layout.arrowLength, 0);
    ctx.lineTo(layout.arrowLength - layout.arrowHead, layout.arrowHead);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * 标注外接 ID 与体检位置，保持屏幕字号不随局部放大变化。
 * @throws 无。
 */
function markers(ctx: SKRSContext2D, project: Project, view: Frame, options: Options): void {
  const visible = (p: Point2D): boolean =>
    p.x >= view.region.minX &&
    p.x <= view.region.maxX &&
    p.y >= view.region.minY &&
    p.y <= view.region.maxY;
  ctx.lineWidth = layout.outline;
  ctx.strokeStyle = layout.red;
  for (const { position } of options.audit?.findings ?? []) {
    if (position && visible(position)) {
      ctx.beginPath();
      ctx.arc(view.x(position.x), view.y(position.y), layout.issue, 0, layout.fullTurn);
      ctx.stroke();
    }
  }
  ctx.strokeStyle = layout.white;
  ctx.fillStyle = layout.red;
  for (const { position, id } of project.geojson?.connections ?? []) {
    if (!visible(position)) {
      continue;
    }
    const x = view.x(position.x);
    const y = view.y(position.y);
    ctx.beginPath();
    ctx.arc(x, y, layout.marker, 0, layout.fullTurn);
    ctx.fill();
    ctx.stroke();
    let offset: number = layout.labelOffset;
    ctx.textAlign = 'left';
    if (x > layout.base / 2) {
      offset = -offset;
      ctx.textAlign = 'right';
    }
    ctx.strokeText(id, x + offset, y, layout.maxLabel);
    ctx.fillText(id, x + offset, y, layout.maxLabel);
  }
}

/**
 * 图例按实际图层显示，不给未校准图片添加坡度含义。
 * @throws 无。
 */
function legend(ctx: SKRSContext2D, relief: Relief | null, audit: Options['audit']): void {
  const items = new Map<string, string>();
  if (relief) {
    items.set('Flat <10%', `rgb(${colors.flat})`);
    items.set('Slope 10–20%', `rgb(${colors.incline})`);
    items.set('Steep ≥20%', `rgb(${colors.steep})`);
  }
  items.set('Water', `rgb(${colors.water})`);
  items.set('Network', layout.ink);
  items.set('Exit ID', layout.red);
  ctx.textAlign = 'left';
  let x = (layout.base - items.size * layout.legendStep) / 2;
  for (const [label, color] of items) {
    ctx.fillStyle = color;
    ctx.fillRect(x, layout.legendY - layout.swatch / 2, layout.swatch, layout.swatch);
    ctx.fillStyle = layout.ink;
    ctx.fillText(label, x + layout.legendGap, layout.legendY);
    x += layout.legendStep;
  }
  if (audit) {
    ctx.fillStyle = layout.red;
    ctx.fillText('○ Audit', x - layout.legendGap, layout.legendY);
  }
}

/**
 * 生成勘测图、规划叠图或原坐标局部复核图，返回与落盘完全一致的 PNG 字节。
 * @throws 输入非法、图片损坏、路径越界或目标文件已存在时抛出错误。
 */
export async function renderReview(
  files: Files,
  options: Options,
): Promise<{
  path: string;
  size: number;
  bytes: number;
  png: Buffer;
}> {
  const parsed = reviewSchema.parse(options);
  const { file, out, view = 'survey', size = layout.base, region = fullMap } = parsed;
  const project = await planningProject(files, file);
  const viewport = frame(region);
  const relief = buildRelief(project);
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.scale(size / layout.base, size / layout.base);
  ctx.fillStyle = layout.background;
  ctx.fillRect(0, 0, layout.base, layout.base);
  ctx.save();
  ctx.beginPath();
  ctx.rect(viewport.left, viewport.top, viewport.width, viewport.height);
  ctx.clip();
  const span = units.side * viewport.scale;
  if (relief) {
    const nativeWaterSide = Math.ceil(((relief.waterMask?.side ?? 0) * layout.map) / span);
    const image = terrainImage(
      relief,
      project.plan.mapSizeKm * units.metresPerKm,
      viewport,
      Math.max(size, nativeWaterSide),
    );
    ctx.drawImage(image, viewport.left, viewport.top, layout.map, layout.map);
  } else if (project.terrain) {
    const image = await loadImage(Buffer.from(project.terrain.split(',')[1]!, 'base64'));
    ctx.drawImage(image, viewport.x(0), viewport.y(0), span, span);
  }
  if (project.geojson) {
    ctx.save();
    ctx.translate(viewport.x(0), viewport.y(0));
    const overlay = {
      ...project.geojson,
      connections: [],
    };
    if (relief?.waterMask || relief?.waterM !== undefined) {
      overlay.polygons = overlay.polygons.filter((p) => p.kind !== 'water');
    }
    drawGeoJsonOverlay(
      ctx as unknown as CanvasRenderingContext2D,
      overlay,
      viewport.scale,
      1,
      true,
    );
    ctx.restore();
  }
  const survey = project.landscape?.survey;
  const context = ctx as unknown as CanvasRenderingContext2D;
  if (parsed.resource && survey?.resources) {
    drawResourceHeatmap(context, survey.resources, parsed.resource, viewport);
  }
  if (parsed.wind && survey?.wind) {
    drawWindField(context, survey.wind, viewport);
  }
  if (view !== 'survey') {
    ctx.drawImage(
      planImage(project, viewport, size, parsed.maxPhase),
      0,
      0,
      layout.base,
      layout.base,
    );
  }
  ctx.restore();
  ctx.font = layout.font;
  grid(ctx, viewport);
  markers(ctx, project, viewport, parsed);
  legend(ctx, relief, parsed.audit);
  const wind = project.landscape?.survey?.wind;
  if (wind) {
    compass(ctx, wind);
  }
  const png = await canvas.encode('png');
  return {
    path: await files.save(out, png),
    size,
    bytes: png.length,
    png,
  };
}
