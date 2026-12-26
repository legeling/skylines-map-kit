import { geometryAtPhase, visibleAtPhase } from './planning/phases';
import { completeLayers, FACILITY_KIND, MAJOR_HUBS, levelAlpha } from './preset-index';
import { JUNCTION, roadSections, type Junction, type Ramp } from './interchanges';
import {
  districtGroups,
  districtName,
  deriveTransitPath,
  transitStopMarkers,
  type PlanGeometry,
} from './plan-geometry';
import { roadWidth } from './route-labels';
import { drawLabels, drawBlocks } from './cartography';
import {
  drawControlHandles,
  drawGeoJsonOverlay,
  drawGrid,
  drawShowcaseOverlay,
} from './renderer-overlays';
import type {
  Grade,
  ViewLevel,
  LandmarkFeature,
  LandmarkKind,
  TransitMode,
  MapPlan,
  NotePin,
  Point2D,
  RenderOptions,
  RoadFeature,
  TransitFeature,
  ZoneCategory,
  ZoneFeature,
} from '../types/planner';

export const ZONE_STYLE = Object.freeze<
  Record<ZoneCategory, { fill: string; stroke: string; label: string }>
>({
  residential_low: {
    fill: '#78d957',
    stroke: '#358c28',
    label: '低密住宅',
  },
  residential_medium: {
    fill: '#49c254',
    stroke: '#1e782c',
    label: '中密住宅',
  },
  residential_high: {
    fill: '#2aa152',
    stroke: '#126330',
    label: '高密住宅',
  },
  mixed_use: {
    fill: '#26b8b0',
    stroke: '#0d7570',
    label: '混合商住',
  },
  commercial: {
    fill: '#388df5',
    stroke: '#1652b5',
    label: '商业中心',
  },
  office: {
    fill: '#9362eb',
    stroke: '#5830a8',
    label: '办公科教',
  },
  industrial: {
    fill: '#ebb334',
    stroke: '#9e6b0c',
    label: '普通工业',
  },
  agriculture: {
    fill: '#d4c948',
    stroke: '#877c14',
    label: '农业种植',
  },
  forestry: {
    fill: '#2e7d47',
    stroke: '#154c27',
    label: '林业采伐',
  },
  ore: {
    fill: '#c78548',
    stroke: '#7d491b',
    label: '矿石采掘',
  },
  oil: {
    fill: '#9e6a3a',
    stroke: '#5c3818',
    label: '石油工业',
  },
  airport: {
    fill: '#64748b',
    stroke: '#334155',
    label: '国际机场',
  },
  port: {
    fill: '#2c7da0',
    stroke: '#164e66',
    label: '深水港口',
  },
  rail_hub: {
    fill: '#586d94',
    stroke: '#2c3d5e',
    label: '铁路枢纽',
  },
  university: {
    fill: '#6c75e3',
    stroke: '#3840a6',
    label: '大学城',
  },
  power: {
    fill: '#f27d26',
    stroke: '#a84b08',
    label: '发电能源',
  },
  water_supply: {
    fill: '#22b8cf',
    stroke: '#0b7285',
    label: '供水设施',
  },
  sewage: {
    fill: '#528a82',
    stroke: '#27544e',
    label: '污水处理',
  },
  park: {
    fill: '#5ce3a8',
    stroke: '#1c7c54',
    label: '公园绿地',
  },
});

export const LANDMARK_COLORS = Object.freeze<Record<LandmarkKind, string>>({
  bus_station: '#0284c7',
  bus_stop: '#0ea5e9',
  taxi_stand: '#ca8a04',
  metro_station: '#0f766e',
  bike_hub: '#16a34a',
  cemetery: '#475569',
  post_telecom: '#4f46e5',
  civic: '#cf4852',
  hospital: '#e5394e',
  police: '#2062be',
  airport: '#233444',
  train_station: '#233445',
  freight_station: '#303b52',
  port: '#086f91',
  transit_hub: '#137eb7',
  park_ride: '#1868a3',
  power: '#df8d1c',
  water: '#0789ae',
  sewage: '#277e87',
  university: '#495db5',
  park_eco: '#198050',
  fire: '#ea580c',
  school: '#0d9488',
  culture: '#7c3aed',
  recycling: '#15803d',
});

const ROUTE_INK = Object.freeze({
  portalWidth: 1.9,
  portalMargin: 2.25,
  sleeve: 'rgba(42, 76, 99, 0.42)',
  sleeveExtra: 3,
  tunnelDash: [8, 5],
  roadOpacity: 0.72,
  shadow: 'rgba(4, 14, 32, 0.55)',
  shadowBlur: 2.3,
  concrete: 'rgba(236, 243, 251, 0.9)',
  deckEdge: 1.8,
  shadowOffset: 2.1,
  dark: '#102332',
  light: '#fffdf3',
  railTie: 0.53,
  railDash: [5, 4],
  freightDash: [7, 3],
  freightTie: '#ffd69c',
  bikeDash: [2, 3],
  cableDash: [1.2, 3.4],
  ferryDash: [3, 5],
  busDash: [7, 2.4],
  busAccent: '#ffaf54',
  monoGap: 0.36,
  casing: 1,
  selected: 6,
  width: 4.2,
  stop: 6.2,
  stopEdge: 2.6,
  stopNight: '#0f172a',
  selectedDay: '#1d4ed8',
  pedestrian: '#ffd5ad',
  busLane: '#149dff',
  bikeLane: '#30df89',
  laneOffset: 0.75,
  laneWidth: 1.2,
  arrowLength: 4,
  arrowHalf: 2.25,
  arrowPitch: 72,
  arrowStart: 18,
  rim: 1.4,
  turn: 2 * Math.PI,
  lower: -1,
});

/**
 * 未填写竖向时，地铁走地下，单轨与索道架空，其余制式贴地。显式设置优先。
 * @throws 无。
 */
export function transitGrade(line: Pick<TransitFeature, 'mode' | 'grade'>): Grade {
  if (line.grade) {
    return line.grade;
  }
  if (line.mode === 'metro') {
    return 'tunnel';
  }
  if (line.mode === 'monorail' || line.mode === 'cable_car') {
    return 'elevated';
  }
  return 'ground';
}

/**
 * 隧道先压低到地表以下，显式高架至少在第一层，保留立交更高的原始层级。
 * @throws 无。
 */
export function roadLayer(grade: Grade | undefined, layer: number): number {
  if (grade === 'tunnel') {
    return ROUTE_INK.lower;
  }
  if (grade === 'elevated') {
    return Math.max(layer, JUNCTION.layerMain);
  }
  return layer;
}

/**
 * 在当前路径下方绘制偏移投影。阴影属性使用物理像素，线宽随图幅变换。
 * @throws 画布绘制失败时抛出错误。
 */
export function elevatedShadow(ctx: CanvasRenderingContext2D, width: number, scale: number): void {
  ctx.save();
  ctx.shadowColor = ROUTE_INK.shadow;
  ctx.shadowBlur = ROUTE_INK.shadowBlur * scale;
  ctx.shadowOffsetY = ROUTE_INK.shadowOffset * scale;
  ctx.lineWidth = width + ROUTE_INK.deckEdge;
  ctx.strokeStyle = ROUTE_INK.concrete;
  ctx.stroke();
  ctx.restore();
}

/**
 * 为蓝图、描红与海报的当前路径绘制同一制式的轨道、地下管套和枕木。
 * @throws 画布绘制失败时抛出错误。
 */
export function transitStroke(
  ctx: CanvasRenderingContext2D,
  mode: TransitMode,
  grade: Grade,
  color: string,
  width: number,
  scale: number,
): void {
  ctx.save();
  ctx.lineCap = 'butt';
  const paint = (ink: string, w: number, dash: number[] = []): void => {
    ctx.setLineDash(dash);
    ctx.lineWidth = w;
    ctx.strokeStyle = ink;
    ctx.stroke();
  };
  if (grade === 'tunnel') {
    paint(ROUTE_INK.sleeve, width + ROUTE_INK.sleeveExtra);
    paint(color, width, ROUTE_INK.tunnelDash);
    ctx.restore();
    return;
  }
  if (grade === 'elevated' && mode !== 'cable_car') {
    elevatedShadow(ctx, width + ROUTE_INK.casing, scale);
  }
  let dash: number[] = [];
  if (mode === 'bus') {
    paint(ROUTE_INK.busAccent, width);
    dash = ROUTE_INK.busDash;
  } else if (mode === 'ferry') {
    dash = ROUTE_INK.ferryDash;
  } else if (mode === 'bike_route') {
    dash = ROUTE_INK.bikeDash;
  } else if (mode === 'cable_car') {
    ctx.lineCap = 'round';
    paint(ROUTE_INK.dark, width * ROUTE_INK.monoGap);
    dash = ROUTE_INK.cableDash;
  }
  paint(ROUTE_INK.dark, width + ROUTE_INK.casing, dash);
  paint(color, width, dash);
  if (mode === 'train') {
    paint(ROUTE_INK.light, width * ROUTE_INK.railTie, ROUTE_INK.railDash);
  } else if (mode === 'freight_rail') {
    paint(ROUTE_INK.freightTie, width * ROUTE_INK.railTie, ROUTE_INK.freightDash);
  } else if (mode === 'monorail') {
    paint(ROUTE_INK.dark, width * ROUTE_INK.monoGap);
  }
  ctx.restore();
}

/**
 * 洞身使用低透明度管套和间断道路色带。洞门只画在整条道路的两端，避免立交分段产生假洞口。
 * @throws 画布绘制失败时抛出错误。
 */
export function tunnelStroke(ctx: CanvasRenderingContext2D, width: number, color: string): void {
  ctx.save();
  ctx.lineCap = 'butt';
  ctx.lineWidth = width + ROUTE_INK.sleeveExtra;
  ctx.strokeStyle = ROUTE_INK.sleeve;
  ctx.stroke();
  ctx.globalAlpha *= ROUTE_INK.roadOpacity;
  ctx.lineWidth = width;
  ctx.setLineDash(ROUTE_INK.tunnelDash);
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.restore();
}

/**
 * 按归一化路幅横向偏移专用道，沿控制点正向按里程布设单行箭头，隧道端部用法向短杠标识。
 * @throws 画布绘制失败时抛出错误。
 */
export function roadDetails(
  ctx: CanvasRenderingContext2D,
  road: RoadFeature,
  width: number,
  lanes: boolean,
): void {
  const points = road.points;
  const last = points.length - 1;
  if (last < 1) {
    return;
  }
  ctx.save();
  if (road.grade === 'tunnel') {
    for (const [index, adjacent] of [
      [0, 1],
      [last, last - 1],
    ] as const) {
      const p = points[index]!,
        q = points[adjacent]!;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.atan2(p.y - q.y, p.x - q.x));
      const span = width / 2 + ROUTE_INK.portalMargin;
      ctx.beginPath();
      ctx.moveTo(0, -span);
      ctx.lineTo(0, span);
      ctx.lineWidth = ROUTE_INK.portalWidth * 2;
      ctx.strokeStyle = ROUTE_INK.dark;
      ctx.stroke();
      ctx.lineWidth = ROUTE_INK.portalWidth;
      ctx.strokeStyle = ROUTE_INK.light;
      ctx.stroke();
      ctx.restore();
    }
  }
  const edge = (side: number, color: string): void => {
    ctx.beginPath();
    for (const [i, p] of points.entries()) {
      const a = points[i - 1] ?? p,
        b = points[i + 1] ?? p;
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const offset = side * (width / 2 + ROUTE_INK.laneOffset);
      ctx.lineTo(p.x - Math.sin(angle) * offset, p.y + Math.cos(angle) * offset);
    }
    ctx.lineWidth = ROUTE_INK.laneWidth;
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  if (lanes && road.grade !== 'tunnel') {
    if (road.bikeLane) {
      edge(-1, ROUTE_INK.bikeLane);
    }
    if (road.busLane) {
      edge(1, ROUTE_INK.busLane);
    }
  }
  if (road.oneway) {
    arrows(ctx, points);
  }
  ctx.restore();
}

/**
 * 单行箭头按路径里程放置，不因弧线采样点密集而重叠。
 * @throws 画布绘制失败时抛出错误。
 */
function arrows(ctx: CanvasRenderingContext2D, points: Point2D[]): void {
  let next: number = ROUTE_INK.arrowStart;
  let distance = 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1]!,
      q = points[i]!;
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    while (length > 0 && next <= distance + length) {
      const t = (next - distance) / length;
      ctx.save();
      ctx.translate(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t);
      ctx.rotate(Math.atan2(q.y - p.y, q.x - p.x));
      ctx.beginPath();
      ctx.moveTo(-ROUTE_INK.arrowLength, -ROUTE_INK.arrowHalf);
      ctx.lineTo(ROUTE_INK.arrowLength, 0);
      ctx.lineTo(-ROUTE_INK.arrowLength, ROUTE_INK.arrowHalf);
      ctx.closePath();
      ctx.fillStyle = ROUTE_INK.dark;
      ctx.fill();
      ctx.strokeStyle = ROUTE_INK.light;
      ctx.lineWidth = ROUTE_INK.casing;
      ctx.stroke();
      ctx.restore();
      next += ROUTE_INK.arrowPitch;
    }
    distance += length;
  }
}

export const TRANSIT_COLOR = Object.freeze({
  night: Object.freeze({
    bus: '#fbbf24',
    freight_rail: '#fb923c',
    monorail: '#a78bfa',
    cable_car: '#e879f9',
    bike_route: '#4ade80',
    metro: '#ff81c2',
    train: '#f43f5e',
    tram: '#22d3ee',
    ferry: '#38bdf8',
  }),
  day: Object.freeze({
    bus: '#b45309',
    freight_rail: '#92400e',
    monorail: '#6d28d9',
    cable_car: '#a21caf',
    bike_route: '#15803d',
    metro: '#2563eb',
    train: '#d97706',
    tram: '#059669',
    ferry: '#0284c7',
  }),
});

const CANVAS_THEME = Object.freeze({
  dayBackground: '#f1f5f8',
  nightBackground: '#101d30',
  dayZoneFillScale: 0.44,
  dayZoneSelectedScale: 0.62,
  nightZoneFillScale: 0.68,
  nightZoneSelectedScale: 0.9,
  maxZoneFillAlpha: 0.82,
  zoneBorderWidth: 1.8,
  selectedZoneBorderWidth: 3.2,
  seamTolerance: 0.0001,
});

function px(val: number, scale: number): number {
  return val * scale;
}

type Border = { a: Point2D; b: Point2D };
type DistrictEdges = Map<ZoneFeature, Border[]>;

/**
 * 在边的局部米程轴上减去所有同组共线区间。T 接点、反向绕序与部分重叠共用同一规则。
 * @throws 无，零长边不参与投影。
 */
function exterior(edge: Border, others: Border[], output: Border[]): void {
  const { a, b } = edge;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const span = Math.hypot(dx, dy);
  const tolerance = CANVAS_THEME.seamTolerance;
  if (span <= tolerance) {
    return;
  }
  const along = (p: Point2D): number => ((p.x - a.x) * dx + (p.y - a.y) * dy) / span;
  const across = (p: Point2D): number => Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx);
  const at = (s: number): Point2D => ({ x: a.x + (dx * s) / span, y: a.y + (dy * s) / span });
  const cuts: { start: number; end: number }[] = [];
  for (const other of others) {
    if (across(other.a) > tolerance * span || across(other.b) > tolerance * span) {
      continue;
    }
    const u = along(other.a);
    const v = along(other.b);
    const start = Math.max(0, Math.min(u, v));
    const end = Math.min(span, Math.max(u, v));
    if (end - start > tolerance) {
      cuts.push({ start, end });
    }
  }
  let cursor = 0;
  for (const cut of cuts.sort((u, v) => u.start - v.start)) {
    if (cut.start > cursor + tolerance) {
      output.push({ a: at(cursor), b: at(cut.start) });
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (span > cursor + tolerance) {
    output.push({ a: at(cursor), b });
  }
}

/**
 * 导出跨画布共用的外边线段；单面直接复用边，不为无关分区做两两求交。
 * @throws 无。
 */
export function buildSameDistrictEdgeSet(zones: ZoneFeature[]): DistrictEdges {
  const result: DistrictEdges = new Map();
  for (const group of districtGroups(zones)) {
    const polygons = group.map(({ polygon }) =>
      polygon.map((a, i) => ({
        a,
        b: polygon[(i + 1) % polygon.length]!,
      })),
    );
    for (const [i, zone] of group.entries()) {
      const edges = polygons[i]!;
      if (group.length === 1) {
        result.set(zone, edges);
        continue;
      }
      const others = polygons.filter((_, j) => j !== i).flat();
      const outline: Border[] = [];
      for (const edge of edges) {
        exterior(edge, others, outline);
      }
      result.set(zone, outline);
    }
  }
  return result;
}

/**
 * 在一次填色里提交所有子面，避免半透明面分别抗锯齿时在 T 接点留下一像素亮缝。
 * @throws 画布路径构造失败时透传异常。
 */
export function traceDistrict(
  ctx: CanvasRenderingContext2D,
  parts: ZoneFeature[],
  scale: number,
): void {
  ctx.beginPath();
  for (const { polygon } of parts) {
    for (const [i, p] of polygon.entries()) {
      if (!i) {
        ctx.moveTo(px(p.x, scale), px(p.y, scale));
      } else {
        ctx.lineTo(px(p.x, scale), px(p.y, scale));
      }
    }
    ctx.closePath();
  }
}

/**
 * 选中态只改变描边颜色，不能把切面重新画回片区内部。
 * @throws 画布绘制失败时透传异常。
 */
export function strokeZoneBoundary(
  ctx: CanvasRenderingContext2D,
  zone: ZoneFeature,
  scale: number,
  shared: DistrictEdges,
): void {
  ctx.beginPath();
  for (const { a, b } of shared.get(zone) ?? []) {
    ctx.moveTo(px(a.x, scale), px(a.y, scale));
    ctx.lineTo(px(b.x, scale), px(b.y, scale));
  }
  ctx.stroke();
}

function drawZones(
  ctx: CanvasRenderingContext2D,
  zones: ZoneFeature[],
  scale: number,
  opacity: number,
  selectedId: string | null,
  detail: boolean,
  daylight: boolean,
): void {
  ctx.save();
  const sharedInternalEdges = buildSameDistrictEdgeSet(zones);

  for (const parts of districtGroups(zones)) {
    const zone = parts[0]!;
    const style = ZONE_STYLE[zone.category];
    const isSelected = parts.some((part) => selectedId === part.id);
    traceDistrict(ctx, parts, scale);

    let fillScale: number = CANVAS_THEME.nightZoneFillScale;
    if (daylight) {
      fillScale = CANVAS_THEME.dayZoneFillScale;
    }
    if (isSelected) {
      if (daylight) {
        fillScale = CANVAS_THEME.dayZoneSelectedScale;
      } else {
        fillScale = CANVAS_THEME.nightZoneSelectedScale;
      }
    }
    ctx.globalAlpha = Math.min(CANVAS_THEME.maxZoneFillAlpha, opacity * fillScale);
    ctx.fillStyle = style.fill;
    ctx.fill();

    for (const part of parts) {
      ctx.save();
      if (parts.length > 1) {
        traceDistrict(ctx, [part], scale);
      }
      ctx.clip();
      ctx.scale(scale, scale);
      drawBlocks(ctx, part, style.stroke, opacity, daylight, detail);
      ctx.restore();
    }

    let strokeWidth: number = CANVAS_THEME.zoneBorderWidth;
    let strokeStyle = style.stroke;
    if (isSelected) {
      strokeWidth = CANVAS_THEME.selectedZoneBorderWidth;
      if (daylight) {
        strokeStyle = '#1d4ed8';
      } else {
        strokeStyle = '#ffffff';
      }
    }
    ctx.globalAlpha = Math.min(1, opacity * 1.15);
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = strokeWidth * scale;
    if (!daylight) {
      ctx.setLineDash([8 * scale, 5 * scale]);
    }
    for (const part of parts) {
      strokeZoneBoundary(ctx, part, scale, sharedInternalEdges);
    }
    ctx.setLineDash([]);
  }
  ctx.restore();
}

const ROAD_INK = Object.freeze({
  edge: 1.6,
  localCasing: 0.32,
  localOverview: 0.48,
  localDetailScale: 3,
  localOpacity: 0.78,
  selectedEdge: 3,
  glow: 6,
  marking: 0.7,
  dash: 5,
  night: Object.freeze({
    highway: '#ff913c',
    arterial: '#facc15',
    collector: '#38bdf8',
    local: '#9ebed1',
  }),
  day: Object.freeze({
    highway: '#f08c42',
    arterial: '#fffef8',
    collector: '#ffffff',
    local: '#edf2f6',
  }),
  dayBorder: Object.freeze({
    highway: '#8a5836b5',
    arterial: '#64748bb8',
    collector: '#94a3b8b0',
    local: '#94a3b879',
  }),
});

/**
 * 分层重画时仅让路面覆盖相邻段接缝，压边齐切，避免上跨段两端出现横向黑边。
 * @throws 画布绘制失败时抛出错误。
 */
function drawRoadGroup(
  ctx: CanvasRenderingContext2D,
  roads: RoadFeature[],
  scale: number,
  opacity: number,
  selectedId: string | null,
  detail: boolean,
  daylight = false,
  xray = false,
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = opacity;

  for (const road of roads) {
    if (road.points.length < 2) {
      continue;
    }
    let baseWidth = roadWidth(road);
    let strokeColor: string = ROAD_INK.night[road.tier];
    let border = 'rgba(15, 23, 42, 0.9)';
    let edge: number = ROAD_INK.edge;
    if (daylight) {
      strokeColor = ROAD_INK.day[road.tier];
      border = ROAD_INK.dayBorder[road.tier];
    }
    if (road.tier === 'local' && selectedId !== road.id) {
      const detailScale = Math.min(1, scale / ROAD_INK.localDetailScale);
      edge = ROAD_INK.localCasing;
      baseWidth *= ROAD_INK.localOverview + (1 - ROAD_INK.localOverview) * detailScale;
    }
    if (selectedId === road.id) {
      edge = ROAD_INK.selectedEdge;
      border = '#ffffff';
      if (daylight) {
        border = '#1878e7';
      }
    }

    if (road.pedestrian) {
      strokeColor = ROUTE_INK.pedestrian;
    } else if (road.scenic) {
      strokeColor = ROUTE_INK.bikeLane;
    }
    ctx.save();
    if (road.tier === 'local' && selectedId !== road.id) {
      ctx.globalAlpha *= ROAD_INK.localOpacity;
    }
    ctx.scale(scale, scale);
    ctx.beginPath();
    for (const [idx, pt] of road.points.entries()) {
      if (!idx) {
        ctx.moveTo(pt.x, pt.y);
      } else {
        ctx.lineTo(pt.x, pt.y);
      }
    }
    if (road.grade === 'tunnel') {
      if (xray) {
        ctx.strokeStyle = FOCUS.tunnel;
        ctx.shadowColor = FOCUS.tunnel;
        ctx.shadowBlur = FOCUS.glow * scale;
        ctx.lineWidth = baseWidth;
        ctx.stroke();
      } else {
        tunnelStroke(ctx, baseWidth, strokeColor);
      }
      roadDetails(ctx, road, baseWidth, true);
      ctx.restore();
      continue;
    }
    if (road.grade === 'elevated') {
      elevatedShadow(ctx, baseWidth + edge, scale);
    }
    ctx.lineCap = 'butt';
    ctx.strokeStyle = border;
    ctx.lineWidth = baseWidth + edge;
    ctx.stroke();
    ctx.lineCap = 'round';

    if (detail && !daylight && road.tier !== 'local') {
      ctx.shadowColor = strokeColor;
      ctx.shadowBlur = ROAD_INK.glow * scale;
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = baseWidth;
    ctx.stroke();

    ctx.shadowBlur = 0;
    if (
      !road.pedestrian &&
      road.tier !== 'collector' &&
      road.tier !== 'local' &&
      (!daylight || road.tier === 'highway')
    ) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.lineWidth = ROAD_INK.marking;
      ctx.setLineDash([ROAD_INK.dash, ROAD_INK.dash]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    roadDetails(ctx, road, baseWidth, true);
    ctx.restore();
  }
  ctx.restore();
}

/**
 * 匝道与环道的蓝图笔宽（规划单位）。匝道几何已是真实米制，单车道 8 m 在全图上不足一像素，
 * 因此蓝图按固定展示宽度绘制；真实路幅只在施工描红中使用。
 */
const LINK_INK = Object.freeze({
  ramp: 1.5,
  ring: 1.9,
  edge: 1,
  shadow: 1.8,
  dash: 2.5,
  marking: 0.4,
  diagnosticSize: 6,
  outline: 2,
});

/**
 * 按实体路幅缩放匝道的压边和分道线，透明导出的像素位置与普通蓝图完全一致。
 * @throws 画布绘制失败时抛出错误。
 */
function drawLink(
  ctx: CanvasRenderingContext2D,
  points: Point2D[],
  width: number,
  color: string,
  scale: number,
  selected: boolean,
  daylight: boolean,
): void {
  ctx.beginPath();
  for (const [i, p] of points.entries()) {
    if (!i) {
      ctx.moveTo(p.x * scale, p.y * scale);
    } else {
      ctx.lineTo(p.x * scale, p.y * scale);
    }
  }
  const size = width;
  let shadowColor = '#101f33b8';
  let borderColor = '#18293b';
  let dashColor = '#fff9da';
  if (daylight) {
    shadowColor = 'rgba(30, 41, 59, 0.16)';
    borderColor = '#7e5539b8';
    dashColor = 'rgba(255, 255, 255, 0.86)';
  }
  if (selected) {
    if (daylight) {
      borderColor = '#1878e7';
    } else {
      borderColor = '#ffffff';
    }
  }
  ctx.lineCap = 'butt';
  ctx.strokeStyle = shadowColor;
  ctx.lineWidth = (size + LINK_INK.shadow) * scale;
  ctx.stroke();
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = (size + LINK_INK.edge) * scale;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = size * scale;
  ctx.stroke();
  ctx.setLineDash([LINK_INK.dash * scale, LINK_INK.dash * scale]);
  ctx.strokeStyle = dashColor;
  ctx.lineWidth = LINK_INK.marking * scale;
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * 中央岛先于上跨道路绘制，孤立节点用十字标出，避免误读为真实环岛。
 * @throws 画布绘制失败时抛出错误。
 */
function drawNode(
  ctx: CanvasRenderingContext2D,
  j: Junction,
  scale: number,
  selected: boolean,
  daylight: boolean,
): void {
  const x = j.node.position.x * scale;
  const y = j.node.position.y * scale;
  if (j.ring) {
    ctx.beginPath();
    ctx.arc(x, y, j.ring.islandRadius * scale, 0, Math.PI * 2);
    let islandColor = '#66ac83';
    let ringColor = '#f2b35d';
    if (daylight) {
      islandColor = '#8fd19a';
      ringColor = '#f5ab5f';
    }
    ctx.fillStyle = islandColor;
    ctx.fill();
    drawLink(ctx, j.ring.points, LINK_INK.ring, ringColor, scale, selected, daylight);
  }
  if (j.diagnostics.length && !j.ramps.length) {
    const r = LINK_INK.diagnosticSize * scale;
    ctx.beginPath();
    ctx.moveTo(x - r, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.moveTo(x + r, y - r);
    ctx.lineTo(x - r, y + r);
    ctx.lineWidth = LINK_INK.outline * scale;
    ctx.strokeStyle = '#eb7b38';
    ctx.stroke();
  }
}

/**
 * 为飞跃层留出明度差，在交叉位置由高层描边遮住低层路面。
 * @throws 无。
 */
function rampColor(ramp: Ramp, daylight: boolean): string {
  if (ramp.kind === 'flyover' || ramp.kind === 'semi') {
    if (daylight) {
      return '#eb7b38';
    }
    return '#ffd078';
  }
  if (daylight) {
    return '#f4a357';
  }
  return '#f79a45';
}

/**
 * 先依据全图的真实接入关系裁剪道路，再按可见图层从下到上绘制，不从单层重算拓扑。
 * @throws 画布绘制失败时抛出错误。
 */
function drawNetwork(
  ctx: CanvasRenderingContext2D,
  geometry: PlanGeometry,
  options: RenderOptions,
  scale: number,
): void {
  const { layers, selectedItem } = options;
  let roadId: string | null = null;
  let nodeId: string | null = null;
  if (selectedItem?.kind === 'road') {
    roadId = selectedItem.id;
  }
  if (selectedItem?.kind === 'interchange') {
    nodeId = selectedItem.id;
  }
  const sections = geometry.roads.flatMap<{ road: RoadFeature; layer: number }>((road) => {
    if (road.grade === 'tunnel') {
      // 洞门必须取未分段的真实端点，由地下图层统一绘制。
      return [];
    }
    return roadSections(road, geometry.junctions).map((part) => ({
      road: { ...road, points: part.points },
      layer: roadLayer(road.grade, part.layer),
    }));
  });
  const daylight = options.editor?.daylight !== false && !options.transparentBackground;
  const levels = new Set([0, JUNCTION.layerMain]);
  const raised = levelAlpha(options.viewLevel, 'elevated');
  for (const j of geometry.junctions) {
    for (const ramp of j.ramps) {
      levels.add(ramp.layer);
    }
  }
  for (const level of [...levels].sort((a, b) => a - b)) {
    const roads = sections.filter((s) => s.layer === level).map((s) => s.road);
    if (layers.arterials.visible) {
      drawRoadGroup(
        ctx,
        roads
          .filter((r) => r.tier !== 'highway')
          .sort((a, b) => Number(b.tier === 'local') - Number(a.tier === 'local')),
        scale,
        layers.arterials.opacity * roadAlpha(options.viewLevel, level),
        roadId,
        !options.transparentBackground,
        daylight,
      );
    }
    if (!layers.highways.visible) {
      continue;
    }
    drawRoadGroup(
      ctx,
      roads.filter((r) => r.tier === 'highway'),
      scale,
      layers.highways.opacity * raised,
      roadId,
      !options.transparentBackground,
      daylight,
    );
    ctx.save();
    ctx.globalAlpha = layers.highways.opacity * raised;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const j of geometry.junctions) {
      const selected = j.node.id === nodeId;
      if (!level) {
        drawNode(ctx, j, scale, selected, daylight);
      }
      for (const r of j.ramps.filter((r) => r.layer === level)) {
        drawLink(ctx, r.points, LINK_INK.ramp, rampColor(r, daylight), scale, selected, daylight);
      }
    }
    ctx.restore();
  }
}

/**
 * 仅对站间中心线插值，站点保留原始坐标。透明描红与编辑器共用这条绘制路径。
 * @throws 画布绘制失败时抛出错误。
 */
function drawTransit(
  ctx: CanvasRenderingContext2D,
  lines: TransitFeature[],
  scale: number,
  opacity: number,
  selectedId: string | null,
  daylight: boolean,
  xray = false,
  landmarks?: readonly LandmarkFeature[],
): void {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.globalAlpha = opacity;
  ctx.lineJoin = 'round';
  let colors: Record<TransitMode, string> = TRANSIT_COLOR.night;
  let fill: string = ROUTE_INK.stopNight;
  let selected: string = ROUTE_INK.light;
  if (daylight) {
    colors = TRANSIT_COLOR.day;
    fill = ROUTE_INK.light;
    selected = ROUTE_INK.selectedDay;
  }
  for (const line of lines) {
    let color = colors[line.mode];
    if (xray) {
      color = FOCUS.metro;
      ctx.shadowColor = color;
      ctx.shadowBlur = FOCUS.glow * scale;
    }
    let width: number = ROUTE_INK.width;
    if (line.id === selectedId) {
      color = selected;
      width = ROUTE_INK.selected;
    }
    ctx.beginPath();
    for (const p of deriveTransitPath(line.stops)) {
      ctx.lineTo(p.x, p.y);
    }
    if (xray) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    } else {
      transitStroke(ctx, line.mode, transitGrade(line), color, width, scale);
    }
  }
  for (const line of lines) {
    for (const stop of transitStopMarkers(line, landmarks)) {
      ctx.beginPath();
      ctx.arc(stop.x, stop.y, ROUTE_INK.stop, 0, ROUTE_INK.turn);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = colors[line.mode];
      if (xray) {
        ctx.strokeStyle = FOCUS.metro;
      }
      ctx.lineWidth = ROUTE_INK.stopEdge;
      ctx.stroke();
    }
  }
  ctx.restore();
}

const FOCUS = Object.freeze({
  size: 1000,
  glow: 9,
  tunnel: '#22e8ff',
  metro: '#ff5ecb',
  background: '#102135',
  radius: 8,
  pinCore: 3,
  text: 10,
  label: 12,
  line: 18,
  gap: 4,
  maxLabel: 140,
  zoom: 1100,
  minScale: 0.46,
  maxScale: 1.55,
  card: 'rgba(9, 28, 48, 0.88)',
});
const MARK = Object.freeze<Record<LandmarkKind, string>>({
  bus_station: 'B',
  bus_stop: 'b',
  taxi_stand: 'T',
  metro_station: 'M',
  bike_hub: 'V',
  cemetery: '†',
  post_telecom: '@',
  civic: '★',
  hospital: '+',
  police: 'P',
  airport: '✈︎',
  train_station: 'R',
  freight_station: 'F',
  port: 'PT',
  transit_hub: 'H',
  park_ride: 'P+',
  power: 'ϟ',
  water: 'W',
  sewage: 'S',
  university: 'U',
  park_eco: '♧',
  fire: 'F',
  school: 'E',
  culture: 'C',
  recycling: 'RC',
});

/**
 * 跨线桥段采用高架权重，主线地面的接入段按普通地面道路处理。
 * @throws 无。
 */
function roadAlpha(level: ViewLevel | undefined, layer: number): number {
  if (layer > 0) {
    return levelAlpha(level, 'elevated');
  }
  return levelAlpha(level, 'ground');
}

/**
 * 逐层绘制轨道和地下道路。地下线路独立于原来的路级与交通开关，透视时最后绘制。
 * @throws 画布绘制失败时透传异常。
 */
function drawServices(
  ctx: CanvasRenderingContext2D,
  geometry: PlanGeometry,
  options: RenderOptions,
  scale: number,
): void {
  const { layers, selectedItem, viewLevel } = options;
  const xray = viewLevel === 'underground';
  const daylight = options.editor?.daylight !== false && !options.transparentBackground;
  let track: string | null = null;
  let road: string | null = null;
  if (selectedItem?.kind === 'transit') {
    track = selectedItem.id;
  } else if (selectedItem?.kind === 'road') {
    road = selectedItem.id;
  }
  if (layers.transit.visible) {
    for (const grade of ['ground', 'elevated'] as const) {
      drawTransit(
        ctx,
        geometry.transit.filter((line) => transitGrade(line) === grade),
        scale,
        layers.transit.opacity * levelAlpha(viewLevel, grade),
        track,
        daylight,
        false,
        geometry.landmarks,
      );
    }
  }

  if (!layers.underground.visible) {
    return;
  }
  const alpha = layers.underground.opacity * levelAlpha(viewLevel, 'underground');
  drawRoadGroup(
    ctx,
    geometry.roads.filter((r) => r.grade === 'tunnel'),
    scale,
    alpha,
    road,
    !options.transparentBackground,
    daylight,
    xray,
  );
  drawTransit(
    ctx,
    geometry.transit.filter((line) => transitGrade(line) === 'tunnel'),
    scale,
    alpha,
    track,
    daylight,
    xray,
    geometry.landmarks,
  );
}

interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 尝试徽标四周的空位，空间不足只省略文字。预先保留所有图标的位置。
 * @throws 画布文字测量或绘制失败时透传异常。
 */
function facilityName(
  ctx: CanvasRenderingContext2D,
  p: Point2D,
  name: string,
  unit: number,
  boxes: LabelBox[],
): void {
  ctx.font = '600 ' + FOCUS.label * unit + 'px sans-serif';
  const pad = FOCUS.gap * unit;
  const gap = FOCUS.radius * unit + pad;
  const w = Math.min(ctx.measureText(name).width, FOCUS.maxLabel * unit) + 2 * pad;
  const h = FOCUS.line * unit;
  const { x, y } = p;
  for (const [left, top] of [
    [x + gap, y - h / 2],
    [x - w - gap, y - h / 2],
    [x - w / 2, y - h - gap],
    [x - w / 2, y + gap],
  ] as const) {
    if (left < 0 || top < 0 || left + w > FOCUS.size || top + h > FOCUS.size) {
      continue;
    }
    if (boxes.some((b) => left < b.x + b.w && left + w > b.x && top < b.y + b.h && top + h > b.y)) {
      continue;
    }
    boxes.push({ x: left, y: top, w, h });
    ctx.beginPath();
    ctx.roundRect(left, top, w, h, pad);
    ctx.fillStyle = FOCUS.card;
    ctx.fill();
    ctx.fillStyle = ROUTE_INK.light;
    ctx.fillText(name, left + w / 2, top + h / 2, w - 2 * pad);
    return;
  }
}

/**
 * 设施按专业分类独立显隐。缩放时保持符号可读，优先给枢纽分配铭牌。
 * @throws 画布绘制失败时透传异常。
 */
function drawLandmarks(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  options: RenderOptions,
  scale: number,
): void {
  const { layers, editor, viewLevel, facilityGroups } = options;
  if (!layers.facilities.visible || !layers.facilities.opacity || !plan.landmarks?.length) {
    return;
  }
  const points = plan.landmarks
    .filter((m) => facilityGroups?.[FACILITY_KIND[m.kind]] !== false)
    .sort((a, b) => Number(MAJOR_HUBS.has(b.kind)) - Number(MAJOR_HUBS.has(a.kind)));
  const screen = editor?.screenSize ?? FOCUS.size;
  const unit = Math.min(FOCUS.maxScale, Math.max(FOCUS.minScale, FOCUS.size / screen));
  const radius = FOCUS.radius * unit;
  const boxes = points.map(({ position: p }) => ({
    x: p.x - radius,
    y: p.y - radius,
    w: radius * 2,
    h: radius * 2,
  }));
  const focused = !layers.zones.visible && !layers.notes.visible;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = ROUTE_INK.rim * unit;
  ctx.strokeStyle = ROUTE_INK.light;
  for (const { kind, name, position: p } of points) {
    const metro = kind === 'metro_station';
    let alpha = levelAlpha(viewLevel, 'ground');
    if (metro && viewLevel === 'underground' && layers.underground.visible) {
      alpha = layers.underground.opacity;
      ctx.shadowColor = FOCUS.metro;
      ctx.shadowBlur = FOCUS.glow * scale;
    }
    ctx.globalAlpha = alpha * layers.facilities.opacity;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, ROUTE_INK.turn);
    ctx.fillStyle = LANDMARK_COLORS[kind];
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    // 旧版静态缩略图保持纯色定位点。独立设施图与交互蓝图提供简标。
    if (editor || viewLevel || facilityGroups || options.transparentBackground) {
      ctx.fillStyle = ROUTE_INK.light;
      ctx.font = 'bold ' + FOCUS.text * unit + 'px sans-serif';
      ctx.fillText(MARK[kind], p.x, p.y, radius * 2);
    } else if (focused) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, FOCUS.pinCore * unit, 0, ROUTE_INK.turn);
      ctx.fillStyle = ROUTE_INK.light;
      ctx.fill();
    }
    if (
      editor?.labels &&
      alpha === 1 &&
      (screen >= FOCUS.zoom || focused || (metro && viewLevel === 'underground'))
    ) {
      facilityName(ctx, p, name, unit, boxes);
    }
  }
  ctx.restore();
}

function drawNotes(
  ctx: CanvasRenderingContext2D,
  notes: NotePin[],
  scale: number,
  opacity: number,
  selectedId: string | null,
): void {
  ctx.save();
  ctx.globalAlpha = opacity;
  notes.forEach((note, idx) => {
    const x = px(note.position.x, scale);
    const y = px(note.position.y, scale);
    const isSelected = selectedId === note.id;
    const bg =
      note.severity === 'warning' ? '#f43f5e' : note.severity === 'tip' ? '#10b981' : '#38bdf8';

    ctx.beginPath();
    ctx.arc(x, y, (isSelected ? 14 : 11) * scale, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = (isSelected ? 3 : 2) * scale;
    ctx.stroke();

    ctx.font = `700 ${Math.max(10, Math.round(12 * scale))}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(idx + 1), x, y + 0.5 * scale);
  });
  ctx.restore();
}

/**
 * 蓝图和透明 PNG 共用派生道路及分区，编辑手柄只读取工程控制点。
 * @throws 画布绘制失败时抛出错误。
 */
export function renderBlueprint(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  options: RenderOptions,
): void {
  const layers = completeLayers(options.layers);
  options = { ...options, layers };
  const { size, terrainImage, geojsonOverlay, transparentBackground, viewLevel } = options;
  const context = levelAlpha(viewLevel, 'ground');
  const xray = viewLevel === 'underground';
  if (transparentBackground) {
    options = { ...options, selectedItem: null };
  }
  const geometry = geometryAtPhase(plan, options.maxPhase);
  const daylight = options.editor?.daylight !== false && !transparentBackground;
  const scale = size / FOCUS.size;

  ctx.clearRect(0, 0, size, size);

  if (!transparentBackground) {
    let background: string = CANVAS_THEME.nightBackground;
    if (daylight) {
      background = CANVAS_THEME.dayBackground;
    }
    if (xray) {
      background = FOCUS.background;
    }
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, size, size);

    if (layers.terrain.visible && terrainImage) {
      ctx.save();
      ctx.globalAlpha = layers.terrain.opacity * context;
      ctx.drawImage(terrainImage, 0, 0, size, size);
      ctx.restore();
    }
  }

  if (!transparentBackground && layers.geojson.visible && geojsonOverlay) {
    if (options.surveyImage) {
      ctx.save();
      ctx.globalAlpha = context;
      ctx.drawImage(options.surveyImage, 0, 0, size, size);
      ctx.restore();
    } else {
      drawGeoJsonOverlay(
        ctx,
        geojsonOverlay,
        scale,
        layers.geojson.opacity * context,
        daylight || !!(terrainImage && layers.terrain.visible),
      );
    }
  }

  if (!transparentBackground && options.surveyOverlayImage) {
    ctx.save();
    ctx.globalAlpha = context;
    ctx.drawImage(options.surveyOverlayImage, 0, 0, size, size);
    ctx.restore();
  }

  if (layers.grid.visible && !transparentBackground) {
    drawGrid(ctx, size, plan.gameVersion, layers.grid.opacity * context, daylight);
  }

  if (layers.zones.visible) {
    let selId: string | null = null;
    if (options.selectedItem?.kind === 'zone') {
      selId = options.selectedItem.id;
    }
    drawZones(
      ctx,
      geometry.zones,
      scale,
      layers.zones.opacity * context,
      selId,
      !transparentBackground,
      daylight,
    );
  }

  drawNetwork(ctx, geometry, options, scale);
  if (!xray) {
    drawServices(ctx, geometry, options, scale);
  }

  if (layers.notes.visible) {
    let selId: string | null = null;
    if (options.selectedItem?.kind === 'note') {
      selId = options.selectedItem.id;
    }
    drawNotes(ctx, geometry.notes, scale, layers.notes.opacity * context, selId);
  }

  // 避免不可见隧道残留路名，透视时把标注空间留给站井。
  if (!xray) {
    const visible = {
      ...geometry,
      zones: districtGroups(geometry.zones).map(([largest]) => ({
        ...largest!,
        name: districtName(largest!),
      })),
      roads: geometry.roads.filter(
        (r) =>
          r.grade !== 'tunnel' &&
          (viewLevel !== 'elevated' || r.tier === 'highway' || r.grade === 'elevated'),
      ),
      transit: geometry.transit.filter((t) => transitGrade(t) !== 'tunnel'),
    };
    drawLabels(ctx, visible, {
      ...options,
      layers: {
        ...layers,
        zones: { ...layers.zones, opacity: layers.zones.opacity * context },
        highways: {
          ...layers.highways,
          opacity: layers.highways.opacity * levelAlpha(viewLevel, 'elevated'),
        },
      },
    });
  } else {
    drawServices(ctx, geometry, options, scale);
  }
  drawLandmarks(ctx, geometry, options, scale);
  if (!transparentBackground && options.showControlHandles) {
    const show = (item: { phase?: RenderOptions['maxPhase'] }): boolean =>
      visibleAtPhase(item.phase, options.maxPhase);
    drawControlHandles(
      ctx,
      {
        ...plan,
        roads: plan.roads.filter(show),
        zones: plan.zones.filter(show),
        notes: geometry.notes,
        interchanges: geometry.interchanges,
        transit: geometry.transit,
      },
      options.selectedItem,
      options.draftPoints,
      scale,
    );
  }

  if (!transparentBackground && (options.includeLegend || options.includeAuthorBadge)) {
    drawShowcaseOverlay(
      ctx,
      plan,
      size,
      options.includeLegend,
      options.includeAuthorBadge,
      daylight,
    );
  }
}

/**
 * 展示图启用全部图层，保留工程各层透明度。
 * @throws 无。
 */
export function fullLayers(layers: RenderOptions['layers']): RenderOptions['layers'] {
  const copy = { ...completeLayers(layers) };
  for (const layer of Object.values(copy)) {
    copy[layer.id] = { ...layer, visible: true };
  }
  return copy;
}

/**
 * 与蓝图使用相同的地下分层规则，防止单导地下或设施时被误判为空图。
 * @throws 没有可见要素时抛出错误。
 */
export function requireInk(plan: MapPlan, source: RenderOptions['layers']): void {
  const layers = completeLayers(source);
  const enabled = (id: keyof typeof layers): boolean =>
    layers[id].visible && layers[id].opacity > 0;
  const roads = plan.roads.some((r) => {
    if (r.grade === 'tunnel') {
      return enabled('underground');
    }
    if (r.tier === 'highway') {
      return enabled('highways');
    }
    return enabled('arterials');
  });
  const transit = plan.transit.some((t) => {
    if (transitGrade(t) === 'tunnel') {
      return enabled('underground');
    }
    return enabled('transit');
  });
  if (!(
    roads ||
    transit ||
    (enabled('facilities') && plan.landmarks?.length) ||
    (enabled('highways') && plan.interchanges.length) ||
    (enabled('zones') && plan.zones.length) ||
    (enabled('notes') && plan.notes.length)
  )) {
    throw new Error('没有可见的蓝图要素，请勾选至少一个有内容的图层');
  }
}
