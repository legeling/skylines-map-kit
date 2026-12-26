import { renderArchitecturalPlan } from './architectural-plan';
import type { Project } from './schema';
import type { Relief } from './terrain/grid';
import type { Region } from './planning/analyze';
import { geometryAtPhase } from './planning/phases';
import { intersection } from './planning/probe';
import { z } from 'zod';
import type {
  GeoJsonOverlay,
  LandmarkKind,
  MapPlan,
  Phase,
  Point2D,
  RoadTier,
  RoadFeature,
  TransitMode,
  ZoneCategory,
  ZoneFeature,
} from '../types/planner';
import {
  districtGroups,
  districtKey,
  districtName,
  deriveTransitPath,
  transitStopMarkers,
  zoneFrame,
  type PlanGeometry,
} from './plan-geometry';
import { roadSections, type Port, type Ramp, type Junction } from './interchanges';
import {
  LANDMARK_COLORS as ICON_COLORS,
  roadLayer,
  roadDetails,
  transitGrade,
  transitStroke,
  tunnelStroke,
  elevatedShadow,
  buildSameDistrictEdgeSet,
  strokeZoneBoundary,
  traceDistrict,
  ZONE_STYLE,
} from './renderer';
import { drawGeoJsonOverlay } from './renderer-overlays';
import { pointInPolygon, projectPoint } from './geometry-edit';
import { paintTerrain } from './terrain-generator';
import { sampleTerrainField } from './sample-relief';
import { shade } from './terrain/shading';
import { SAMPLE_PRESET_META } from './preset-index';
import type { SampleKind } from './surfaces';

export const posterSheetSchema = z.enum(['masterplan', 'traffic', 'industry', 'civic', 'plan']);
export type PosterSheet = z.infer<typeof posterSheetSchema>;
type Sheet = Exclude<PosterSheet, 'plan'>;
type Context = CanvasRenderingContext2D;
type Icon = LandmarkKind;
interface Options {
  maxPhase?: Phase;
  size: number;
  sheet?: PosterSheet;
  roadsOnly?: boolean;
  project?: Project;
  relief?: Relief | null;
  region?: Region;
  terrainImage?: CanvasImageSource | null;
  terrainKind?: SampleKind;
  photo?: boolean;
  geojsonOverlay?: GeoJsonOverlay | null;
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Poi {
  kind: Icon;
  position: Point2D;
  name: string;
}
const PAGE = Object.freeze({
  side: 1000,
  ratio: 1.18,
  turn: 2 * Math.PI,
  type: '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif',
  regular: 500,
  bold: 700,
  white: '#ffffff',
  ice: '#d0e7e9',
  aqua: '#78d9cc',
  gold: '#ffcf70',
  navy: '#0d1724',
  water: '#146581',
  line: '#34515e',
  card: 'rgba(7,24,35,0.82)',
  rim: 'rgba(221,247,255,0.36)',
  thin: 0.65,
  round: 4,
  geoAlpha: 0.42,
  photoTint: 'rgba(4,25,34,0.26)',
  sampleRange: 100,
  heightMax: 65535,
  reliefSpan: 1050,
  waterChroma: 42,
  frameBand: 0.003,
  channelDepth: 0.45,
  channels: 4,
  topFade: 165,
  bottomFade: 68,
  fadeStart: '#05111eea',
  fadeEnd: '#061a2700',
  fadeBottom: '#081722bd',
});
const SHEETS = Object.freeze({
  masterplan: '总体规划图',
  traffic: '交通路网专项图',
  industry: '产业布局专项图',
  civic: '公共服务专项图',
});
const FOCUS = Object.freeze({
  industry: new Set<ZoneCategory>([
    'industrial',
    'oil',
    'ore',
    'agriculture',
    'forestry',
    'port',
    'power',
    'water_supply',
    'sewage',
    'rail_hub',
  ]),
  civic: new Set<ZoneCategory>([
    'residential_low',
    'residential_medium',
    'residential_high',
    'mixed_use',
    'commercial',
    'office',
    'park',
    'university',
  ]),
  traffic: new Set<ZoneCategory>(['airport', 'rail_hub', 'port']),
  transportIcons: new Set<Icon>([
    'bus_station',
    'bus_stop',
    'taxi_stand',
    'metro_station',
    'bike_hub',
    'train_station',
    'freight_station',
    'airport',
    'port',
    'transit_hub',
    'park_ride',
  ]),
  industryIcons: new Set<Icon>([
    'recycling',
    'freight_station',
    'power',
    'water',
    'sewage',
    'port',
    'train_station',
  ]),
  civicIcons: new Set<Icon>([
    'cemetery',
    'post_telecom',
    'metro_station',
    'bus_station',
    'bike_hub',
    'fire',
    'school',
    'culture',
    'civic',
    'hospital',
    'police',
    'university',
    'park_eco',
    'transit_hub',
    'park_ride',
  ]),
});
const LAND = Object.freeze({
  fill: 0.46,
  focus: 0.72,
  context: 0.2,
  transport: 0.22,
  foliage: 0.32,
  thematicFoliage: 0.48,
  green: '#d0ffe8',
  forestDash: [5, 3],
  edge: 0.65,
  ecoEdge: 1.5,
  boundaryOpacity: 0.48,
  ecoBoundaryOpacity: 0.92,
  edgeOpacity: 0.85,
  grid: '#f5fff2',
  fine: 0.57,
  wide: 1.18,
  avenue: 4,
  roof: '#f4fbf2',
  campusRoof: '#eee6ff',
  marketRoof: '#d6ecff',
  marketStreet: '#eef7ff',
  marketBoost: 1.26,
  crossWing: 0.58,
  mirrorCycle: 2,
  towerCap: 0.64,
  podium: 0.35,
  shadowStrength: 0.64,
  towerPitch: 3,
  innerLane: 0.66,
  campusWing: 0.135,
  floorGap: 0.1,
  waterfrontSpacing: 1.27,
  organicSpacing: 1.19,
  quietLine: 0.68,
  organicWarp: 0.12,
  gridLine: 1.15,
  runway: '#27384a',
  apron: '#b2c4ca',
  airportWidth: 100,
  airportHeight: 60,
  runwayBody: [-45, 6, 90, 9],
  taxi: [-41, -4, 82, 3],
  terminal: [-19, -21, 38, 10],
  connectors: [-41, -21, 18, 38],
  taxiWidth: 3,
  stripeWidth: 1,
  stripeDash: [4, 2],
  runwayStart: -43,
  runwayEnd: 43,
  runwayAxis: 10.5,
});

/**
 * 地图占满上方正方形，图例单独向下扩展。总高度只取整一次。
 * @throws 无。调用方传入合法的输出宽度。
 */
export function posterDimensions(
  size: number,
  sheet?: PosterSheet,
): { width: number; height: number } {
  if (sheet === 'plan') {
    return { width: size, height: size };
  }
  return { width: size, height: Math.round(size * PAGE.ratio) };
}

/**
 * 沿用示例原始岸线和高度场，绘制缓冲只用于调色，不向工程回写测绘高程。
 * @throws 画布读写或地形缓冲分配失败时抛出错误。
 */
function sampleBackground(ctx: Context, plan: MapPlan, options: Options): void {
  const kind =
    options.terrainKind ??
    SAMPLE_PRESET_META.find((p) => p.title === plan.title)?.terrainKind ??
    'harbor_peninsula';
  const n = options.size;
  paintTerrain(ctx, kind, n);
  const image = ctx.getImageData(0, 0, n, n);
  const field = sampleTerrainField(kind);
  const samples = new Uint16Array(n * n);
  const cells = new Uint8Array(samples.length);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const j = i * PAGE.channels;

      const bed = field.bed(((x + 0.5) * field.side) / n, ((y + 0.5) * field.side) / n);
      // 示例湖岸白描边在图幅边界也会出现，须结合河床判断，避免远海边缘发光。
      const frame = Math.min(x, y, n - 1 - x, n - 1 - y) < n * PAGE.frameBand;
      const submerged = field.waterLevel - bed;
      cells[i] = Number(
        (frame && submerged > 0) ||
          submerged > PAGE.channelDepth ||
          image.data[j + 2]! - image.data[j]! > PAGE.waterChroma,
      );
      samples[i] = Math.round((Math.max(0, bed) * PAGE.heightMax) / PAGE.sampleRange);
    }
  }
  image.data.set(
    shade(
      {
        side: n,
        samples,
        minM: 0,
        maxM: PAGE.sampleRange,
        waterM: field.waterLevel,
        waterMask: { side: n, cells },
      },
      {
        side: n,
        spanM: PAGE.reliefSpan,
        palette: 'satellite',
      },
    ),
  );
  ctx.putImageData(image, 0, 0);
}

/**
 * 将共享几何转成当前路径，复用同一条路径分次绘制路缘和中心线。
 * @throws 画布路径构造失败时抛出错误。
 */
function trace(ctx: Context, points: Point2D[]): void {
  ctx.beginPath();
  for (const [i, p] of points.entries()) {
    if (i === 0) {
      ctx.moveTo(p.x, p.y);
    } else {
      ctx.lineTo(p.x, p.y);
    }
  }
}

function stroke(ctx: Context, color: string, width: number, dash: number[] = []): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.stroke();
  ctx.setLineDash([]);
}

function line(ctx: Context, x: number, y: number, endX: number, endY: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(endX, endY);
}

function circle(ctx: Context, x: number, y: number, r: number, fill: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, PAGE.turn);
  ctx.fillStyle = fill;
  ctx.fill();
}

function card(ctx: Context, b: Box, fill: string = PAGE.card): void {
  ctx.beginPath();
  ctx.roundRect(b.x, b.y, b.w, b.h, PAGE.round);
  ctx.fillStyle = fill;
  ctx.fill();
  stroke(ctx, PAGE.rim, PAGE.thin);
}

function font(ctx: Context, size: number, weight: number = PAGE.regular): void {
  ctx.font = weight + ' ' + size + 'px ' + PAGE.type;
}

/**
 * 按实际字体宽度省略长文本，避免挤压字形或溢出卡片。
 * @throws 画布测量失败时抛出错误。
 */
function fit(ctx: Context, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) {
    return text;
  }
  let result = '';
  for (const c of text) {
    if (ctx.measureText(result + c + '…').width > width) {
      break;
    }
    result += c;
  }
  return result + '…';
}

/**
 * 机场按地块主轴对齐。跑道压在滑行道上层，保留白色间断中心线。
 * @throws 画布绘制失败时抛出错误。
 */
function airport(ctx: Context, zone: ZoneFeature): void {
  const f = zoneFrame(zone.polygon);
  ctx.translate(f.x, f.y);
  ctx.rotate(f.angle);
  ctx.scale(f.width / LAND.airportWidth, f.depth / LAND.airportHeight);
  const rect = (box: number[]): void => ctx.fillRect(box[0]!, box[1]!, box[2]!, box[3]!);
  ctx.fillStyle = LAND.apron;
  rect(LAND.taxi);
  for (const x of LAND.connectors) {
    ctx.fillRect(x, LAND.taxi[1]!, LAND.taxiWidth, LAND.runwayAxis);
  }
  ctx.fillStyle = PAGE.white;
  rect(LAND.terminal);
  ctx.fillRect(
    LAND.terminal[0]!,
    LAND.terminal[1]!,
    LAND.taxiWidth,
    LAND.taxi[1]! - LAND.terminal[1]!,
  );
  ctx.fillStyle = LAND.runway;
  rect(LAND.runwayBody);
  line(ctx, LAND.runwayStart, LAND.runwayAxis, LAND.runwayEnd, LAND.runwayAxis);
  stroke(ctx, PAGE.white, LAND.stripeWidth, LAND.stripeDash);
}

// 街坊长宽使用千分图幅单位，覆盖率决定各街坊两侧建筑退距。
const BLOCK = Object.freeze({
  commercial: {
    width: 12,
    depth: 9,
    coverage: 0.74,
    street: 0.94,
    roof: 0.37,
  },
  mixed_use: {
    width: 14,
    depth: 10,
    coverage: 0.69,
    street: 0.85,
    roof: 0.39,
  },
  residential_high: {
    width: 15,
    depth: 11,
    coverage: 0.66,
    street: 0.74,
    roof: 0.36,
  },
  residential_medium: {
    width: 19,
    depth: 14,
    coverage: 0.58,
    street: 0.65,
    roof: 0.3,
  },
  residential_low: {
    width: 24,
    depth: 17,
    coverage: 0.46,
    street: 0.53,
    roof: 0.25,
  },
  campus: {
    width: 24,
    depth: 19,
    coverage: 0.74,
    street: 0.74,
    roof: 0.36,
  },
  factory: {
    width: 23,
    depth: 15,
    coverage: 0.7,
    street: 0.57,
    roof: 0.24,
  },
});
const BLOCKS = Object.freeze<Partial<Record<ZoneCategory, (typeof BLOCK)[keyof typeof BLOCK]>>>({
  commercial: BLOCK.commercial,
  mixed_use: BLOCK.mixed_use,
  residential_high: BLOCK.residential_high,
  residential_medium: BLOCK.residential_medium,
  residential_low: BLOCK.residential_low,
  office: BLOCK.campus,
  university: BLOCK.campus,
  industrial: BLOCK.factory,
  oil: BLOCK.factory,
  ore: BLOCK.factory,
});

const LOT = Object.freeze({
  band: 12,
  front: 0.16,
  span: 0.235,
  minWidth: 2.7,
  maxWidth: 4.3,
  maxDepth: 3.45,
  referenceKm: 14.336,
  widthRatio: 0.76,
  depthRatio: 0.27,
  half: 0.5,
  rowSeparation: 0.82,
  margin: 34,
  shade: '#19394e',
  shadow: 0.52,
  tint: 1.65,
  curb: 0.24,
});

interface Frontage {
  a: Point2D;
  b: Point2D;
  radius: number;
}

/**
 * 建筑退线包含路缘。高架和隧道沿相同投影留出走廊。
 * @throws 无。
 */
function roadBorder(road: RoadFeature): number {
  if (road.tier === 'highway') {
    return ROAD.border;
  }
  if (road.tier === 'arterial') {
    return ROAD.arterialBorder;
  }
  if (road.tier === 'collector') {
    return ROAD.collectorBorder;
  }
  return ROAD.localBorder;
}

/**
 * 将实际路幅及匝道按行分带。楼基用外接圆检查净距，转角处也不越过道路边缘。
 * @throws 无。
 */
function streetFronts(g: PlanGeometry): Fronts {
  const bands = new Map<number, Frontage[]>();
  const fronts: Fronts['fronts'] = [];
  const band = (y: number): number => Math.floor(y / LOT.band);
  const add = (points: Point2D[], width: number, build: boolean): void => {
    const radius = width / 2 + LOT.curb;
    let start = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const edge = { a, b, radius };
      if (build) {
        const span = Math.hypot(b.x - a.x, b.y - a.y);
        fronts.push({ ...edge, start, span });
        start += span;
      }
      const end = band(Math.max(a.y, b.y) + radius);
      for (let row = band(Math.min(a.y, b.y) - radius); row <= end; row++) {
        const list = bands.get(row) ?? [];
        list.push(edge);
        bands.set(row, list);
      }
    }
  };
  for (const road of g.roads) {
    add(
      road.points,
      ROAD_WIDTH[road.tier] + roadBorder(road),
      road.tier !== 'highway' &&
        !road.scenic &&
        road.grade !== 'tunnel' &&
        road.grade !== 'elevated',
    );
  }
  for (const j of g.junctions) {
    for (const ramp of j.ramps) {
      add(ramp.points, ROAD.rampWidth, false);
    }
    if (j.ring) {
      add(j.ring.points, ROAD.rampWidth, false);
    }
  }
  const blocked = (p: Point2D, r: number): boolean => {
    for (let row = band(p.y - r); row <= band(p.y + r); row++) {
      for (const { a, b, radius } of bands.get(row) ?? []) {
        const gap = r + radius;
        if (p.x + gap < Math.min(a.x, b.x) || p.x - gap > Math.max(a.x, b.x)) {
          continue;
        }
        const q = projectPoint(p, a, b);
        if ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 < gap * gap) {
          return true;
        }
      }
    }
    return false;
  };
  return { fronts, blocked, scale: LOT.referenceKm / g.mapSizeKm };
}

interface Fronts {
  scale: number;
  fronts: (Frontage & { start: number; span: number })[];
  blocked: (p: Point2D, r: number) => boolean;
}

/**
 * 沿整条临街道路累计弧长等距排布两侧楼基，先做路幅与相邻建筑避让，再在分区裁剪内合批填色。
 * @throws 画布绘制失败时抛出错误。
 */
function frontageBlocks(ctx: Context, zone: ZoneFeature, alpha: number, streets: Fronts): void {
  const style = BLOCKS[zone.category] ?? BLOCK.residential_low;
  const pitch =
    streets.scale * Math.max(LOT.minWidth, Math.min(LOT.maxWidth, style.width * LOT.span));
  const depth = streets.scale * Math.min(LOT.maxDepth, style.depth * LOT.depthRatio);
  const occupied = new Map<number, Point2D[]>();
  const band = (y: number): number => Math.floor(y / LOT.band);
  const f = zoneFrame(zone.polygon);
  const reach = Math.hypot(f.width, f.depth) / 2 + LOT.margin;
  const space = (p: Point2D, r: number): boolean => {
    if (!pointInPolygon(p, zone.polygon) || streets.blocked(p, r)) {
      return false;
    }
    for (let row = band(p.y - depth); row <= band(p.y + depth); row++) {
      if (
        occupied
          .get(row)
          ?.some(
            (q) =>
              (q.x - p.x) ** 2 + (q.y - p.y) ** 2 <
              (Math.max(pitch, depth) * LOT.rowSeparation) ** 2,
          )
      ) {
        return false;
      }
    }
    const row = band(p.y);
    const list = occupied.get(row) ?? [];
    list.push(p);
    occupied.set(row, list);
    return true;
  };
  ctx.beginPath();
  for (const { a, b, radius, start, span } of streets.fronts) {
    // 整路以半个楼宽起排。各弦只处理 [起点, 终点) 内的里程，短弦相位不重置。
    const first = Math.ceil(start / pitch - LOT.half);
    const end = Math.ceil((start + span) / pitch - LOT.half);
    if (first >= end || Math.hypot(a.x - f.x, a.y - f.y) > reach + span) {
      continue;
    }
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const width = pitch * LOT.widthRatio;
    const r = Math.hypot(width, depth) / 2;
    const setback = radius + r + LOT.front;
    for (const side of [-1, 1]) {
      for (let i = first; i < end; i++) {
        const d = (i + LOT.half) * pitch - start;
        const p = { x: a.x + d * ux - side * setback * uy, y: a.y + d * uy + side * setback * ux };
        if (!space(p, r)) {
          continue;
        }
        // 使用同一个投影坐标系批量提交屋顶，避免不断切换画布变换。
        const x = p.x - (ux * width) / 2 + (uy * depth) / 2;
        const y = p.y - (uy * width) / 2 - (ux * depth) / 2;
        ctx.moveTo(x, y);
        ctx.lineTo(x + ux * width, y + uy * width);
        ctx.lineTo(x + ux * width - uy * depth, y + uy * width + ux * depth);
        ctx.lineTo(x - uy * depth, y + ux * depth);
        ctx.closePath();
      }
    }
  }
  ctx.globalAlpha = alpha * LOT.shadow;
  ctx.fillStyle = LOT.shade;
  ctx.fill();
  ctx.globalAlpha = alpha * style.roof * LOT.tint;
  ctx.fillStyle = LAND.roof;
  if (style === BLOCK.campus) {
    ctx.fillStyle = LAND.campusRoof;
  } else if (style === BLOCK.commercial || style === BLOCK.mixed_use) {
    ctx.fillStyle = LAND.marketRoof;
  }
  ctx.fill();
}

const FIELD = Object.freeze({
  track: [-40, -20, 59, 40, 20] as const,
  lanes: [2, 4],
  laneWidth: 0.45,
  outline: 0.7,
  pitch: [-31, -12, 41, 24] as const,
  penalty: [
    [-31, -6, 6, 12],
    [4, -6, 6, 12],
  ] as const,
  middle: -10.5,
  half: 12,
  circle: 4,
  courts: [-16, 2],
  courtX: 21,
  width: 21,
  height: 14,
  inset: 1,
});
const WETLAND = Object.freeze({
  start: [-37, 1] as const,
  shore: [
    [-30, -26, -17, -10, 5, -18],
    [28, -29, 43, -6, 32, 8],
    [16, 28, 8, 7, -9, 15],
    [-25, 24, -43, 18, -37, 1],
  ] as const,
  bank: 4,
  bridge: [-14, -20, 10, 20] as const,
  width: 3.5,
  plank: 2,
  joints: [1.4, 0.5],
});
const PARK = Object.freeze({
  seed: 2166136261,
  prime: 16777619,
  multiplier: 1664525,
  increment: 1013904223,
  range: 2 ** 32,
  density: 760,
  forestDensity: 360,
  trees: 7,
  spread: 12,
  crown: 2.1,
  variance: 2.6,
  shift: 1.1,
  glint: 0.64,
  greens: ['#17674f', '#338753', '#5caa64'],
  shadow: '#10382b66',
  light: '#d2ed8775',
  meadow: 0.28,
  path: '#f7e5bbcc',
  trail: 1.25,
  square: 4.8,
  bend: 0.26,
  sampling: 10,
  site: 44,
  labelGap: 28,
  offset: 0.58,
  track: '#c7664a',
  turf: '#4eae66',
  court: '#649da7',
  chalk: '#fff6dc',
  pond: '#51b8ba',
  shallows: '#a2d5b9',
  bridge: '#97633e',
  plank: '#ffe6ae',
  ink: 0.92,
});

/**
 * 每个片区独立推进随机序列，图层顺序和输出尺寸不影响树冠位置。
 * @throws 无。
 */
function parkRandom(id: string) {
  let seed: number = PARK.seed;
  for (const ch of id) {
    seed = Math.imul(seed ^ ch.charCodeAt(0), PARK.prime);
  }
  return () => {
    seed = (Math.imul(seed, PARK.multiplier) + PARK.increment) >>> 0;
    return seed / PARK.range;
  };
}

/**
 * 在已归一化的运动场坐标中绘制环形跑道、足球场及两片硬地球场。
 * @throws 画布绘制失败时抛出错误。
 */
function sportsGround(ctx: Context): void {
  ctx.beginPath();
  ctx.roundRect(...FIELD.track);
  ctx.fillStyle = PARK.track;
  ctx.fill();
  const [x, y, w, h, r] = FIELD.track;
  for (const pad of FIELD.lanes) {
    ctx.beginPath();
    ctx.roundRect(x + pad, y + pad, w - pad * 2, h - pad * 2, r - pad);
    stroke(ctx, PARK.chalk, FIELD.laneWidth);
  }
  ctx.fillStyle = PARK.turf;
  ctx.fillRect(...FIELD.pitch);
  ctx.beginPath();
  ctx.rect(...FIELD.pitch);
  for (const [left, top, width, height] of FIELD.penalty) {
    ctx.rect(left, top, width, height);
  }
  ctx.moveTo(FIELD.middle, -FIELD.half);
  ctx.lineTo(FIELD.middle, FIELD.half);
  ctx.moveTo(FIELD.middle + FIELD.circle, 0);
  ctx.arc(FIELD.middle, 0, FIELD.circle, 0, PAGE.turn);
  stroke(ctx, PARK.chalk, FIELD.outline);
  for (const top of FIELD.courts) {
    const { courtX, width, height, inset } = FIELD;
    ctx.fillStyle = PARK.court;
    ctx.fillRect(courtX, top, width, height);
    ctx.beginPath();
    ctx.rect(courtX + inset, top + inset, width - inset * 2, height - inset * 2);
    ctx.moveTo(courtX + width / 2, top + inset);
    ctx.lineTo(courtX + width / 2, top + height - inset);
    stroke(ctx, PARK.chalk, FIELD.outline);
  }
}

/**
 * 用两道贝塞尔岸线表示浅滩和深水，木桥贯通两岸。
 * @throws 画布绘制失败时抛出错误。
 */
function marsh(ctx: Context): void {
  ctx.beginPath();
  ctx.moveTo(...WETLAND.start);
  for (const [a, b, c, d, x, y] of WETLAND.shore) {
    ctx.bezierCurveTo(a, b, c, d, x, y);
  }
  ctx.fillStyle = PARK.pond;
  ctx.fill();
  stroke(ctx, PARK.shallows, WETLAND.bank);
  line(ctx, ...WETLAND.bridge);
  stroke(ctx, PARK.bridge, WETLAND.width);
  stroke(ctx, PARK.plank, WETLAND.plank, WETLAND.joints);
}

/**
 * 在避开道路、区名和边缘的最大空地安放球场或湿地，窄片区按净空等比缩放。
 * @throws 无。
 */
function parkSite(zone: ZoneFeature, streets: Fronts): { site: Point2D; radius: number } {
  const { point } = center(zone);
  const poly = zone.polygon;
  const xs = poly.map((p) => p.x);
  const ys = poly.map((p) => p.y);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  let site = point;
  let radius = 0;
  for (let y = Math.min(...ys); y < bottom; y += PARK.sampling) {
    for (let x = Math.min(...xs); x < right; x += PARK.sampling) {
      const p = { x, y };
      if (!pointInPolygon(p, poly)) {
        continue;
      }
      let clear = Math.min(PARK.site, Math.hypot(x - point.x, y - point.y) - PARK.labelGap);
      for (const [i, a] of poly.entries()) {
        const q = projectPoint(p, a, poly[(i + poly.length - 1) % poly.length]!);
        clear = Math.min(clear, Math.hypot(q.x - x, q.y - y));
      }
      while (clear > radius && streets.blocked(p, clear)) {
        clear -= PARK.sampling / 2;
      }
      if (clear > radius) {
        site = p;
        radius = clear;
      }
    }
  }
  return { site, radius };
}

/**
 * 在分区裁剪内绘制树群、开敞草坪、步道和主题场地。所有元素使用地图坐标。
 * @throws 画布绘制失败时抛出错误。
 */
function drawParkLandscape(
  ctx: Context,
  zone: ZoneFeature,
  streets: Fronts,
  reserved: Box[],
  landscape: Point2D[],
): void {
  const rand = parkRandom(districtKey(zone));
  const f = zoneFrame(landscape);
  const forest = zone.category === 'forestry' || /山林|森林|防护林/.test(zone.name);
  const sports = zone.name.includes('运动');
  const water = /湿地|滨江|海滨|芦苇/.test(zone.name);
  let density: number = PARK.density;
  if (forest) {
    density = PARK.forestDensity;
  }
  ctx.globalAlpha = PARK.ink;
  ctx.save();
  ctx.translate(f.x, f.y);
  ctx.rotate(f.angle);
  const w = f.width / 2;
  const h = f.depth / 2;
  for (let i = 0; i < (f.width * f.depth) / density; i++) {
    const x = (rand() * 2 - 1) * w;
    const y = (rand() * 2 - 1) * h;
    if (!forest && Math.hypot(x / w, y / h) < PARK.offset && rand() > PARK.meadow) {
      continue;
    }
    for (let j = 0; j < PARK.trees; j++) {
      const a = x + (rand() * 2 - 1) * PARK.spread;
      const b = y + (rand() * 2 - 1) * PARK.spread;
      const r = PARK.crown + rand() * PARK.variance;
      circle(ctx, a + PARK.shift, b + PARK.shift, r, PARK.shadow);
      circle(ctx, a, b, r, PARK.greens[Math.floor(rand() * PARK.greens.length)]!);
      circle(ctx, a - r * PARK.bend, b - r * PARK.bend, r * PARK.glint, PARK.light);
    }
  }
  ctx.restore();
  // 林地只留自然林冠；普通公园把唯一的广场落在最大连续面内。
  if (forest) {
    return;
  }
  const { site, radius } = parkSite(zone, streets);
  ctx.translate(site.x, site.y);
  ctx.rotate(f.angle);
  const reach = Math.hypot(f.width, f.depth);
  for (const direction of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(
      direction * w * PARK.offset,
      h * PARK.bend,
      direction * w,
      -h * PARK.offset,
      direction * reach,
      0,
    );
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(
      -w * PARK.bend,
      direction * h * PARK.offset,
      w * PARK.bend,
      direction * h,
      0,
      direction * reach,
    );
    stroke(ctx, PARK.path, PARK.trail);
  }
  circle(ctx, 0, 0, PARK.square, PARK.chalk);
  if (radius > 0 && (sports || water)) {
    reserved.push({ x: site.x - radius, y: site.y - radius, w: radius * 2, h: radius * 2 });
    ctx.scale(radius / PARK.site, radius / PARK.site);
    if (sports) {
      sportsGround(ctx);
    } else {
      marsh(ctx);
    }
  }
}

/**
 * 沿地块主轴组织街廓。商业街以高低错落的塔楼和裙房强化中心，
 * 校园围绕庭院排布，住宅随密度收窄街距、增加建筑覆盖率。
 * @throws 画布绘制失败时抛出错误。
 */
function blocks(ctx: Context, zone: ZoneFeature, alpha: number): void {
  const f = zoneFrame(zone.polygon);
  ctx.translate(f.x, f.y);
  ctx.rotate(f.angle);
  let style = BLOCKS[zone.category] ?? BLOCK.residential_low;
  let spacing = 1;
  let lineWeight = 1;
  if (zone.style === 'campus') {
    style = BLOCK.campus;
  } else if (zone.style === 'waterfront') {
    spacing = LAND.waterfrontSpacing;
    lineWeight = LAND.quietLine;
  } else if (zone.style === 'organic') {
    spacing = LAND.organicSpacing;
    lineWeight = LAND.quietLine;
  } else if (zone.style === 'grid') {
    lineWeight = LAND.gridLine;
  }
  const dx = style.width * spacing;
  const dy = style.depth * spacing;
  const coverage = style.coverage / spacing;
  const market = style === BLOCK.commercial || style === BLOCK.mixed_use;
  let street: string = LAND.grid;
  let roof: string = LAND.roof;
  if (market) {
    street = LAND.marketStreet;
    roof = LAND.marketRoof;
  } else if (style === BLOCK.campus) {
    roof = LAND.campusRoof;
  }
  const w = dx * coverage;
  const h = dy * coverage;
  const wing = dx * LAND.campusWing;
  const half = (w - LAND.innerLane) / 2;
  // 同色屋顶合批填充，避免大面积连续商业片区逐栋切换画笔。
  ctx.beginPath();
  for (let i = 0; i * dx < f.width; i++) {
    const x = i * dx - f.width / 2 + (dx - w) / 2;
    for (let j = 0; j * dy < f.depth; j++) {
      const y = j * dy - f.depth / 2 + (dy - h) / 2;
      const phase = (i + j) % LAND.towerPitch;
      const inset = phase * h * LAND.floorGap;
      if (style === BLOCK.campus) {
        const wingY = y + (j % LAND.mirrorCycle) * (h - wing);
        ctx.rect(x, wingY, w, wing);
        ctx.rect(x, y, wing, h);
        ctx.rect(x + w - wing, y + inset, wing, h * LAND.crossWing);
      } else if (market) {
        const towerX = x + ((i + j) % LAND.mirrorCycle) * (half + LAND.innerLane);
        ctx.rect(x, y + h * (1 - LAND.podium), w, h * LAND.podium);
        ctx.rect(towerX, y, half, h * LAND.towerCap - inset);
        ctx.rect(x + w - (towerX - x) - half, y + inset, half, h * LAND.podium);
      } else {
        ctx.rect(x, y, half, h - inset);
        ctx.rect(x + half + LAND.innerLane, y + inset, half, h - inset);
      }
    }
  }
  ctx.globalAlpha = alpha * style.roof * LAND.shadowStrength;
  ctx.fillStyle = ZONE_STYLE[zone.category].stroke;
  ctx.fill();
  ctx.globalAlpha = alpha * style.roof;
  ctx.fillStyle = roof;
  ctx.fill();
  ctx.globalAlpha = alpha * style.street * lineWeight;
  for (const vertical of [true, false]) {
    let w = f.width;
    let h = f.depth;
    let pitch: number = dx;
    if (!vertical) {
      ctx.rotate(Math.PI / 2);
      w = f.depth;
      h = f.width;
      pitch = dy;
    }
    for (let i = 1; i * pitch < w; i++) {
      const x = -w / 2 + i * pitch;
      if (zone.style === 'organic') {
        const warp = pitch * LAND.organicWarp;
        ctx.beginPath();
        ctx.moveTo(x, -h / 2);
        ctx.bezierCurveTo(x + warp, -h / 4, x - warp, h / 4, x, h / 2);
      } else {
        line(ctx, x, -h / 2, x, h / 2);
      }
      let width: number = LAND.fine;
      if (i % LAND.avenue === 0) {
        width = LAND.wide;
      }
      stroke(ctx, street, width);
    }
  }
}

/**
 * 区分专项主角和背景用地，山林生态始终透出山体纹理。
 * @throws 无。
 */
function zoneAlpha(category: ZoneCategory, sheet: Sheet): number {
  if (sheet !== 'masterplan' && !FOCUS[sheet].has(category)) {
    if (sheet === 'traffic') {
      return LAND.transport;
    }
    return LAND.context;
  }
  if (category === 'park' || category === 'forestry') {
    if (sheet !== 'masterplan') {
      return LAND.thematicFoliage;
    }
    return LAND.foliage;
  }
  if (sheet === 'masterplan') {
    if (category === 'commercial' || category === 'mixed_use') {
      return LAND.fill * LAND.marketBoost;
    }
    return LAND.fill;
  }
  return LAND.focus;
}

/**
 * 分区先铺色、再裁剪绘制肌理，最后仅勾勒非共享的边，生态用地保留山脊明暗。
 * @throws 画布绘制失败时抛出错误。
 */
function districts(ctx: Context, geometry: PlanGeometry, sheet: Sheet): Box[] {
  const reserved: Box[] = [];
  const zones = geometry.zones;
  const streets = streetFronts(geometry);
  const real = geometry.roads.some((r) => r.tier === 'local');
  const shared = buildSameDistrictEdgeSet(zones);
  const batches = districtGroups(zones).flatMap((parts) => {
    const category = parts[0]!.category;
    if (category === 'park' || category === 'forestry') {
      return [parts];
    }
    return parts.map((part) => [part]);
  });
  for (const parts of batches) {
    const zone = parts[0]!;
    const { category } = zone;
    const alpha = zoneAlpha(category, sheet);
    const eco = category === 'park' || category === 'forestry';
    ctx.save();
    traceDistrict(ctx, parts, 1);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = ZONE_STYLE[category].fill;
    ctx.fill();
    ctx.save();
    ctx.clip();
    if (category === 'airport') {
      ctx.globalAlpha = LAND.edgeOpacity;
      airport(ctx, zone);
    } else if (eco) {
      drawParkLandscape(
        ctx,
        zone,
        streets,
        reserved,
        parts.flatMap((part) => part.polygon),
      );
    } else if (BLOCKS[category] || zone.style) {
      if (real) {
        frontageBlocks(ctx, zone, alpha, streets);
      } else {
        blocks(ctx, zone, alpha);
      }
    }
    ctx.restore();
    ctx.globalAlpha = Math.min(LAND.boundaryOpacity, alpha / LAND.fill);
    ctx.lineWidth = LAND.edge;
    ctx.strokeStyle = PAGE.white;
    if (eco) {
      ctx.globalAlpha = LAND.ecoBoundaryOpacity;
      ctx.lineWidth = LAND.ecoEdge;
      ctx.setLineDash(LAND.forestDash);
      ctx.strokeStyle = LAND.green;
    }
    for (const part of parts) {
      strokeZoneBoundary(ctx, part, 1, shared);
    }
    ctx.restore();
  }
  return reserved;
}

type RoadMark = RoadTier | 'scenic' | 'ramp' | 'pedestrian';
type Route = RoadMark | TransitMode;
const SHEET_LINES = Object.freeze({
  masterplan: new Set<TransitMode>(['metro', 'tram', 'train', 'freight_rail', 'ferry']),
  industry: new Set<TransitMode>(['train', 'freight_rail']),
  civic: new Set<TransitMode>(['metro', 'tram', 'bus']),
});

const LINE = Object.freeze<Record<TransitMode, { color: string; width: number }>>({
  bus: { color: '#24c5ff', width: 2.5 },
  train: { color: '#162633', width: 3.3 },
  freight_rail: { color: '#752548', width: 4.1 },
  metro: { color: '#48ddff', width: 2.4 },
  tram: { color: '#55dfa9', width: 1.9 },
  ferry: { color: '#90d4ff', width: 1.9 },
  monorail: { color: '#c59aff', width: 3.9 },
  cable_car: { color: '#ff987c', width: 2.15 },
  bike_route: { color: '#47f28f', width: 1.65 },
});
const ROAD = Object.freeze({
  casing: '#1a2433',
  highway: '#f5b038',
  asphalt: '#101b29',
  glow: 'rgba(245, 176, 56, 0.28)',
  glowOuter: 'rgba(245, 176, 56, 0.10)',
  bloom: 2.6,
  fringe: 5.2,
  median: '#fff4ba',
  highwayWidth: 5.4,
  arterial: '#f45b69',
  arterialWidth: 3,
  arterialBorder: 0.75,
  silver: '#f1f5f9',
  localWidth: 0.7,
  localBorder: 0.26,
  localCasing: '#20364450',
  localSurface: '#e8eff3d6',
  collectorWidth: 1.85,
  collectorBorder: 0.7,
  rampWidth: 1.6,
  rampBorder: 0.9,
  rampCore: '#ffe6a6',
  mergeLength: 12,
  mergeInset: 0.82,
  border: 1.4,
  fineBorder: 1.15,
  medianWidth: 1,
  arterialCore: 0.8,
  scenic: '#4ade80',
  scenicDash: [5, 3],
  scenicWidth: 2.6,
  pedestrian: '#ffd0a3',
  paving: '#fff1d9',
  walkWidth: 3.1,
  pavingDash: [1, 3],
  freightBoost: 1.18,
  station: 3.25,
  stationOpacity: 1,
  core: 1.85,
  subdued: 0.42,
  civicHighway: 0.56,
  base: 0.92,
  island: '#5b9559',
});

/**
 * 图例和地图共用同一套路缘、中心线和虚线节奏，路宽以千分图幅为单位。
 * @throws 画布绘制失败时抛出错误。
 */
function route(ctx: Context, kind: RoadMark): void {
  if (kind === 'highway' || kind === 'ramp') {
    let width: number = ROAD.highwayWidth;
    if (kind === 'ramp') {
      width = ROAD.rampWidth;
    }
    ctx.lineCap = 'butt';
    // 光晕与路幅同比缩放，匝道密集处仍能看清每条道路的沥青边缘。
    const ratio = width / ROAD.highwayWidth;
    let casing = width + ROAD.border * ratio;
    let core: string = ROAD.highway;
    if (kind === 'ramp') {
      // 真实尺度下匝道紧贴主线，用更亮的路面和固定宽度的深色压边把立交轮廓从主线里分出来。
      casing = width + ROAD.rampBorder;
      core = ROAD.rampCore;
    }
    stroke(ctx, ROAD.glowOuter, casing + ROAD.fringe * ratio);
    stroke(ctx, ROAD.glow, casing + ROAD.bloom * ratio);
    stroke(ctx, ROAD.asphalt, casing);
    ctx.lineCap = 'round';
    stroke(ctx, core, width);
    stroke(ctx, ROAD.median, ratio * ROAD.medianWidth);
    return;
  }
  if (kind === 'arterial') {
    stroke(ctx, ROAD.casing, ROAD.arterialWidth + ROAD.arterialBorder);
    stroke(ctx, ROAD.arterial, ROAD.arterialWidth);
    stroke(ctx, PAGE.white, ROAD.arterialCore);
    return;
  }
  if (kind === 'local') {
    stroke(ctx, ROAD.localCasing, ROAD.localWidth + ROAD.localBorder);
    stroke(ctx, ROAD.localSurface, ROAD.localWidth);
    return;
  }
  if (kind === 'collector') {
    stroke(ctx, ROAD.casing, ROAD.collectorWidth + ROAD.collectorBorder);
    stroke(ctx, ROAD.silver, ROAD.collectorWidth);
    return;
  }
  ctx.lineCap = 'butt';
  if (kind === 'scenic') {
    stroke(ctx, ROAD.casing, ROAD.scenicWidth + ROAD.fineBorder, ROAD.scenicDash);
    stroke(ctx, ROAD.scenic, ROAD.scenicWidth, ROAD.scenicDash);
  } else {
    stroke(ctx, ROAD.casing, ROAD.walkWidth + ROAD.fineBorder);
    stroke(ctx, ROAD.pedestrian, ROAD.walkWidth);
    stroke(ctx, ROAD.paving, ROAD.medianWidth, ROAD.pavingDash);
  }
  ctx.lineCap = 'round';
}

/**
 * 交通图突出全路网，产业图保留货运线，公共服务图弱化过境高速。
 * @throws 无。
 */
function routeOpacity(kind: Route, sheet: Sheet): number {
  const through = kind === 'highway' || kind === 'ramp';
  if (sheet === 'industry' && (kind === 'train' || kind === 'freight_rail')) {
    return 1;
  }
  if (sheet === 'industry' && !through) {
    return ROAD.subdued;
  }
  if (sheet === 'civic' && through) {
    return ROAD.civicHighway;
  }
  if (sheet === 'traffic' || through || kind === 'scenic') {
    return 1;
  }
  return ROAD.base;
}

/**
 * 分合流点沿原路里程回投到图上细路幅。端部平滑内收，保留匝道中段的真实曲线。
 * @throws 无。环道端口没有道路编号，保持原坐标。
 */
function rampPath(j: Junction, ramp: Ramp): Point2D[] {
  const correction = (port: Port): Point2D => {
    const arm = j.arms.find((a) => a.roadId === port.roadId);
    if (!arm) {
      return { x: 0, y: 0 };
    }
    const points = arm.road.points;
    const index = points.findIndex((p, i) => i > 0 && p.distance >= port.station);
    if (index < 1) {
      return { x: 0, y: 0 };
    }
    const a = points[index - 1]!,
      b = points[index]!;
    const t = (port.station - a.distance) / (b.distance - a.distance);
    return {
      x: (a.x + (b.x - a.x) * t - port.x) * ROAD.mergeInset,
      y: (a.y + (b.y - a.y) * t - port.y) * ROAD.mergeInset,
    };
  };
  const start = correction(ramp.from),
    end = correction(ramp.to);
  const length = ramp.points[ramp.points.length - 1]!.distance;
  const weight = (d: number): number => {
    const t = Math.max(0, 1 - d / Math.min(length / 2, ROAD.mergeLength));
    return t * t * (3 - 2 * t);
  };
  return ramp.points.map(({ x, y, distance }) => ({
    x: x + start.x * weight(distance) + end.x * weight(length - distance),
    y: y + start.y * weight(distance) + end.y * weight(length - distance),
  }));
}

const ROAD_WIDTH = Object.freeze<Record<RoadMark, number>>({
  highway: ROAD.highwayWidth,
  arterial: ROAD.arterialWidth,
  collector: ROAD.collectorWidth,
  local: ROAD.localWidth,
  ramp: ROAD.rampWidth,
  pedestrian: ROAD.walkWidth,
  scenic: ROAD.scenicWidth,
});

/**
 * 共享道路中心线与分层结果，仅按展板比例调整笔宽。隧道不重复绘制高架或实体路面。
 * @throws 画布绘制失败时抛出错误。
 */
function roadPath(
  ctx: Context,
  road: RoadFeature | undefined,
  kind: RoadMark,
  sheet: Sheet,
  scale: number,
): void {
  const w = ROAD_WIDTH[kind];
  if (road?.grade === 'tunnel') {
    let color: string = ROAD.silver;
    if (road.tier === 'highway') {
      color = ROAD.highway;
    } else if (road.tier === 'arterial') {
      color = ROAD.arterial;
    }
    tunnelStroke(ctx, w, color);
  } else {
    if (road?.grade === 'elevated') {
      elevatedShadow(ctx, w + ROAD.border, scale);
    }
    route(ctx, kind);
  }
  if (road) {
    roadDetails(ctx, road, w, sheet === 'traffic');
  }
}

/**
 * 复用全图派生里程和穿岛裁剪结果。地面、主跨、定向飞跃按实际层号依次压边。
 * @throws 画布绘制失败时抛出错误。
 */
function network(ctx: Context, g: PlanGeometry, sheet: Sheet, scale: number): void {
  const paths: { points: Point2D[]; layer: number; kind: RoadMark; road?: RoadFeature }[] = [];
  for (const road of g.roads) {
    let kind: RoadMark = road.tier;
    if (road.pedestrian && sheet === 'traffic') {
      kind = 'pedestrian';
    } else if (road.scenic) {
      kind = 'scenic';
    }
    if (road.grade === 'tunnel') {
      paths.push({ points: road.points, kind, road, layer: roadLayer(road.grade, 0) });
      continue;
    }
    for (const part of roadSections(road, g.junctions)) {
      paths.push({
        points: part.points,
        kind,
        layer: roadLayer(road.grade, part.layer),
        road: { ...road, points: part.points },
      });
    }
  }
  for (const j of g.junctions) {
    if (j.ring) {
      circle(ctx, j.node.position.x, j.node.position.y, j.ring.islandRadius, ROAD.island);
      paths.push({ points: j.ring.points, layer: 0, kind: 'ramp' });
    }
    for (const ramp of j.ramps) {
      paths.push({ points: rampPath(j, ramp), layer: ramp.layer, kind: 'ramp' });
    }
  }
  const order: Route[] = [
    'local',
    'collector',
    'pedestrian',
    'arterial',
    'highway',
    'ramp',
    'scenic',
  ];
  paths.sort((a, b) => a.layer - b.layer || order.indexOf(a.kind) - order.indexOf(b.kind));
  ctx.save();
  for (const path of paths) {
    ctx.globalAlpha = routeOpacity(path.kind, sheet);
    trace(ctx, path.points);
    roadPath(ctx, path.road, path.kind, sheet, scale);
  }
  // 同一份筛选结果控制线路和站点，避免隐藏的公交线留下散点。
  const lines = g.transit.filter(({ mode }) => sheet === 'traffic' || SHEET_LINES[sheet].has(mode));
  for (const line of lines) {
    const { mode, stops } = line;
    const style = LINE[mode];
    let width = style.width;
    if (mode === 'freight_rail' && (sheet === 'industry' || sheet === 'traffic')) {
      width *= ROAD.freightBoost;
    }
    // 公服图只用线路和站点提示可达性，避免遮住学校、医院等设施。
    if (sheet === 'civic') {
      ctx.globalAlpha = ROAD.subdued;
    } else {
      ctx.globalAlpha = routeOpacity(mode, sheet);
    }
    trace(ctx, deriveTransitPath(stops));
    transitStroke(ctx, mode, transitGrade(line), style.color, width, scale);
  }
  // 站点统一压在线网之上，避免换乘站被后绘线路切开。
  ctx.globalAlpha = ROAD.stationOpacity;
  if (sheet === 'civic') {
    ctx.globalAlpha = ROAD.subdued;
  }
  for (const line of lines) {
    for (const p of transitStopMarkers(line, g.landmarks)) {
      circle(ctx, p.x, p.y, ROAD.station, ROAD.casing);
      circle(ctx, p.x, p.y, ROAD.core, PAGE.white);
    }
  }
  ctx.restore();
}

const ICON = Object.freeze({
  radius: 10.4,
  trafficStopRadius: 12,
  plazaRadius: 21,
  plazaRing: 16.8,
  plazaGlow: 'rgba(255, 246, 200, 0.38)',
  plazaEdge: 'rgba(255, 246, 200, 0)',
  plazaStroke: 'rgba(255, 253, 232, 0.46)',
  hubs: new Set<Icon>([
    'metro_station',
    'bus_station',
    'civic',
    'hospital',
    'university',
    'culture',
    'train_station',
    'transit_hub',
    'airport',
    'port',
  ]),
  ring: 1.3,
  glyphWidth: 1.45,
  window: 1.1,
  windowInset: 3.3,
  wheels: 3.3,
  railFoot: 5,
  axle: 5,
  frame: [-5, -6, 10, 10],
  windshield: [-3.5, -4.5, 7, 4],
  rounding: 1.5,
  letter: 7.3,
  roadSign: [-13, -8, 26, 16],
  starPoints: 10,
  inner: 3.5,
  outer: 7.5,
  anchorEye: 1.8,
  waveRows: [-4, 0, 4],
  waveWidth: 6,
  waveHeight: 2.6,
  dedup: 24,
});

const SHAPES = Object.freeze<Partial<Record<Icon, number[][]>>>({
  bus_station: [
    [-8, -4, -5, -7, 5, -7, 8, -4],
    [-6, -3, -4, -3, -4, 6, -6, 6],
    [4, -3, 6, -3, 6, 6, 4, 6],
    [-3, 1, 3, 1, 3, 3, -3, 3],
    [-2, 3, 0, 3, 0, 6, -2, 6],
  ],
  bus_stop: [
    [-5, -7, 5, -7, 5, 1, -5, 1],
    [-1, 1, 1, 1, 1, 5, 4, 5, 4, 7, -4, 7, -4, 5, -1, 5],
  ],
  metro_station: [
    [-7, 6, -7, -6, -4, -6, 0, 0, 4, -6, 7, -6, 7, 6, 4, 6, 4, -1, 0, 5, -4, -1, -4, 6],
  ],
  taxi_stand: [
    [-7, 4, -7, 0, -5, -1, -3.5, -4, 3.5, -4, 5, -1, 7, 0, 7, 4],
    [-2, -7, 2, -7, 2, -5, -2, -5],
  ],
  cemetery: [
    [-3, 4, -2, -6, 0, -8, 2, -6, 3, 4],
    [-6, 5, 6, 5, 6, 7, -6, 7],
  ],
  post_telecom: [
    [-7, -5, 7, -5, 0, 0],
    [-7, -3, 0, 2, 7, -3, 7, 5, -7, 5],
  ],
  airport: [
    [
      0, -8, 1.2, -6, 1.2, -2, 7, 2, 7, 3.6, 1.2, 2, 1, 5, 3.5, 6.5, 3.5, 7.6, 0, 7, -3.5, 7.6,
      -3.5, 6.5, -1, 5, -1.2, 2, -7, 3.6, -7, 2, -1.2, -2, -1.2, -6,
    ],
  ],
  fire: [
    [
      -0.8, -8, 2.7, -4.6, 3, -1.1, 5.1, -3.5, 6.2, 0.7, 5.5, 4, 3.4, 6.2, 0, 7.2, -3.8, 6.1, -5.9,
      3.6, -6.1, 0, -4, -3.8, -3, -0.8, -1, -3.8,
    ],
  ],
  school: [
    [-7, -5.7, -3, -5.1, -0.8, -3.8, -0.8, 6, -3.4, 4.8, -7, 4.4],
    [7, -5.7, 3, -5.1, 0.8, -3.8, 0.8, 6, 3.4, 4.8, 7, 4.4],
  ],
  culture: [
    [-7, 0, -6, -3, -3.8, -5, -0.8, -5.8, -0.8, -7.3, 0.8, -7.3, 0.8, -5.8, 3.8, -5, 6, -3, 7, 0],
    [-6, 1, -4, 1, -4, 4.5, -6, 4.5],
    [-1, 1, 1, 1, 1, 4.5, -1, 4.5],
    [4, 1, 6, 1, 6, 4.5, 4, 4.5],
    [-7, 5.1, 7, 5.1, 7, 6.7, -7, 6.7],
  ],
  hospital: [[-2, -6, 2, -6, 2, -2, 6, -2, 6, 2, 2, 2, 2, 6, -2, 6, -2, 2, -6, 2, -6, -2, -2, -2]],
  police: [[0, -7, 6, -5, 5, 1, 3.5, 4, 0, 7, -3.5, 4, -5, 1, -6, -5]],
  power: [[1, -7.6, -5.6, 1, 0, 1, -2, 7.6, 6, -2, 1, -2, 4, -7.6]],
  university: [
    [-8, -2.5, 0, -6, 8, -2.5, 0, 1.5],
    [-5, 0, 0, 3, 5, 0, 5, 4, 0, 6, -5, 4],
    [6, -2, 7, -2, 7, 4, 6, 4],
  ],
  park_eco: [
    [
      0, -8, 4, -2, 2, -2, 5, 2, 3, 2, 6, 5, 1, 5, 1, 7, -1, 7, -1, 5, -6, 5, -3, 2, -5, 2, -2, -2,
      -4, -2,
    ],
  ],
  freight_station: [
    [-7, -4, 1, -4, 1, 3, -7, 3],
    [2, -2, 5, -2, 7, 1, 7, 3, 2, 3],
  ],
  water: [[0, -7, 4.1, 0, 4.6, 2, 4, 4.5, 2, 6, -2, 6, -4, 4.5, -4.6, 2, -4.1, 0]],
});
const DETAIL = Object.freeze({
  busWindow: [-3, -5, 3, -5, 3, -2, -3, -2],
  taxiGlass: [-3, -1, -2, -3, 2, -3, 3, -1],
  wheelRadius: 3,
  wheelOffset: 4.6,
  wheelY: 3,
  bikeFrame: [
    [-4.6, 3, -2, -2, 1, 3, -4.6, 3],
    [-2, -2, 3, -2, 1, 3],
    [4.6, 3, 2.2, -5, 4.7, -5],
    [-2, -2, -3.2, -4.4, -5, -4.4],
  ],
  flame: [0, -1.8, 2.5, 2.1, 2.2, 4.6, 0, 6.2, -2.4, 4.6, -2.6, 2.4],
  recycleArrow: [
    -4, -4.3, -1, -7.1, 1, -7.1, 3.5, -3.2, 5.4, -4.2, 4.6, 0, 0.2, -0.9, 1.6, -1.9, -0.6, -5.4,
    -2.1, -3.3,
  ],
  arrows: 3,
});
const ANCHOR = Object.freeze([
  [0, -3, 0, 6],
  [-4, -1, 4, -1],
  [-6, 2, -4, 5, 0, 7, 4, 5, 6, 2],
  [-6, 4, -6, 2, -4, 3],
  [6, 4, 6, 2, 4, 3],
]);
const FACILITIES = Object.freeze<Partial<Record<ZoneCategory, Icon>>>({
  airport: 'airport',
  port: 'port',
  rail_hub: 'train_station',
  university: 'university',
  power: 'power',
  water_supply: 'water',
  sewage: 'sewage',
});

/**
 * 将图标坐标对转为局部矢量路径，可复用在设施点和图例上。
 * @throws 画布路径构造失败时抛出错误。
 */
function shape(ctx: Context, vertices: readonly number[]): void {
  ctx.beginPath();
  ctx.moveTo(vertices[0]!, vertices[1]!);
  for (let i = 2; i < vertices.length; i += 2) {
    ctx.lineTo(vertices[i]!, vertices[i + 1]!);
  }
}

/**
 * 用归一化矢量笔画绘制设施符号。火车与公交采用不同底色和车轮，停车换乘用横牌。
 * @throws 画布绘制失败时抛出错误。
 */
function glyph(ctx: Context, kind: Icon): void {
  const color = ICON_COLORS[kind];
  ctx.fillStyle = PAGE.white;
  for (const path of SHAPES[kind] ?? []) {
    shape(ctx, path);
    ctx.fill();
  }
  if (kind === 'bike_hub') {
    for (const side of [-1, 1]) {
      circle(ctx, side * DETAIL.wheelOffset, DETAIL.wheelY, DETAIL.wheelRadius, color);
      stroke(ctx, PAGE.white, ICON.glyphWidth);
    }
    for (const path of DETAIL.bikeFrame) {
      shape(ctx, path);
      stroke(ctx, PAGE.white, ICON.glyphWidth);
    }
  } else if (kind === 'bus_stop') {
    shape(ctx, DETAIL.busWindow);
    ctx.fillStyle = color;
    ctx.fill();
  } else if (kind === 'taxi_stand') {
    shape(ctx, DETAIL.taxiGlass);
    ctx.fillStyle = color;
    ctx.fill();
    for (const sign of [-1, 1]) {
      circle(ctx, sign * DETAIL.wheelOffset, ICON.axle, ICON.glyphWidth, PAGE.white);
    }
  } else if (kind === 'fire') {
    shape(ctx, DETAIL.flame);
    ctx.fillStyle = color;
    ctx.fill();
  } else if (kind === 'recycling') {
    for (let i = 0; i < DETAIL.arrows; i++) {
      shape(ctx, DETAIL.recycleArrow);
      ctx.fill();
      ctx.rotate(PAGE.turn / DETAIL.arrows);
    }
  } else if (kind === 'civic') {
    const points: number[] = [];
    for (let i = 0; i < ICON.starPoints; i++) {
      const a = (PAGE.turn * i) / ICON.starPoints - Math.PI / 2;
      let r: number = ICON.outer;
      if (i % 2) {
        r = ICON.inner;
      }
      points.push(Math.cos(a) * r, Math.sin(a) * r);
    }
    shape(ctx, points);
    ctx.fill();
  } else if (kind === 'port') {
    for (const path of ANCHOR) {
      shape(ctx, path);
      stroke(ctx, PAGE.white, ICON.glyphWidth);
    }
    circle(ctx, 0, -ICON.axle, ICON.anchorEye, color);
    stroke(ctx, PAGE.white, ICON.glyphWidth);
  } else if (kind === 'sewage') {
    for (const y of ICON.waveRows) {
      const w = ICON.waveWidth;
      const h = ICON.waveHeight;
      ctx.beginPath();
      ctx.moveTo(-w, y);
      ctx.bezierCurveTo(-w / 2, y - h, w / 2, y + h, w, y);
      stroke(ctx, PAGE.white, ICON.glyphWidth);
    }
  } else if (kind === 'park_ride') {
    font(ctx, ICON.letter, PAGE.bold);
    ctx.textAlign = 'center';
    ctx.fillText('P+R', 0, 0);
  } else if (kind === 'train_station' || kind === 'transit_hub') {
    const [x, y, w, h] = ICON.frame;
    ctx.beginPath();
    ctx.roundRect(x!, y!, w!, h!, ICON.rounding);
    ctx.fill();
    ctx.fillStyle = color;
    const [a, b, c, d] = ICON.windshield;
    ctx.fillRect(a!, b!, c!, d!);
    for (const sign of [-1, 1]) {
      circle(ctx, sign * ICON.windowInset, ICON.window * 2, ICON.window, color);
      let foot: number = ICON.wheels;
      if (kind === 'train_station') {
        foot = ICON.railFoot;
      }
      line(ctx, sign * ICON.wheels, ICON.axle - ICON.window, sign * foot, ICON.axle + ICON.window);
      stroke(ctx, PAGE.white, ICON.glyphWidth);
    }
  } else if (kind === 'freight_station') {
    for (const sign of [-1, 1]) {
      circle(ctx, sign * ICON.wheels, ICON.axle, ICON.glyphWidth, PAGE.white);
    }
  }
}

/**
 * 地图和图例共用同一份设施图标，局部变换避免字号和线宽泄漏。
 * @throws 画布绘制失败时抛出错误。
 */
function badge(ctx: Context, kind: Icon, p: Point2D, r: number): void {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.scale(r / ICON.radius, r / ICON.radius);
  if (kind === 'park_ride') {
    const [x, y, w, h] = ICON.roadSign;
    ctx.beginPath();
    ctx.roundRect(x!, y!, w!, h!, PAGE.round);
    ctx.fillStyle = ICON_COLORS[kind];
    ctx.fill();
  } else {
    circle(ctx, 0, 0, ICON.radius, ICON_COLORS[kind]);
  }
  stroke(ctx, PAGE.white, ICON.ring);
  glyph(ctx, kind);
  ctx.restore();
}

/**
 * 显式地标优先。片区内已有相应设施时不再推算中心图标，避免同一港站重复标注。
 * @throws 无。
 */
function places(plan: MapPlan, sheet: Sheet): Poi[] {
  const list: Poi[] = [];
  const visible = (kind: Icon): boolean => {
    if (sheet === 'traffic') {
      return FOCUS.transportIcons.has(kind);
    }
    if (sheet === 'industry') {
      return FOCUS.industryIcons.has(kind);
    }
    if (sheet === 'civic') {
      return FOCUS.civicIcons.has(kind);
    }
    return true;
  };
  const add = (poi: Poi): void => {
    if (!visible(poi.kind)) {
      return;
    }
    const duplicate = list.some(
      (p) =>
        p.kind === poi.kind &&
        Math.hypot(p.position.x - poi.position.x, p.position.y - poi.position.y) < ICON.dedup,
    );
    if (!duplicate) {
      list.push(poi);
    }
  };
  for (const item of plan.landmarks ?? []) {
    add(item);
  }
  for (const zone of plan.zones) {
    const kind = FACILITIES[zone.category];
    if (!kind) {
      continue;
    }
    const marked = plan.landmarks?.some((item) => {
      const freight = zone.category === 'rail_hub' && item.kind === 'freight_station';
      return (item.kind === kind || freight) && pointInPolygon(item.position, zone.polygon);
    });
    if (marked) {
      continue;
    }
    add({ name: zone.name, position: center(zone).point, kind });
  }
  return list;
}

const MASTER = Object.freeze({
  facilities: new Set<Icon>([
    'airport',
    'port',
    'train_station',
    'transit_hub',
    'civic',
    'university',
  ]),
  facilityLimit: 6,
  districtLimit: 15,
  greenWeight: 0.45,
  crossingRadius: 10,
  labelHeight: 21,
  paper: 'rgba(251,253,249,0.76)',
  ink: '#152e40',
});
const LABEL = Object.freeze({
  gap: 4,
  pin: 9.4,
  pinRim: 1.55,
  halo: 1.1,
  pinFont: 11,
  pinInk: '#172436',
  facilityFont: 10.5,
  facilityHeight: 19,
  facilityWidth: 110,
  pad: 7,
  title: 13.5,
  subtitle: 9.7,
  maxWidth: 147,
  height: 39,
  titleLine: 12,
  secondLine: 27,
  area: 3400,
  shift: 24,
  // 密集片区优先就近移位，再尝试外围空隙。各方向仍须通过多边形和碰撞校验。
  offsets: [
    [0, 0],
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
    [0, -2],
    [0, 2],
    [-2, 0],
    [2, 0],
    [-2, -2],
    [2, -2],
    [-2, 2],
    [2, 2],
  ] as const,
  edge: 15,
  exitWidth: 88,
  exitHeight: 21,
  exitInset: 15,
  exitLanes: 7,
  pointer: [-6, -5, 5, 0, -6, 5, -3, 0],
  inset: 6,
  bearings: [Math.PI, 0, -Math.PI / 2, Math.PI / 2],
  exits: ['←  至外部城市', '至外部城市  →', '↑  至外部城市', '至外部城市  ↓'],
});
const DESCRIPTION = Object.freeze<Record<ZoneCategory, string>>({
  residential_low: '低密居住 · 花园社区',
  residential_medium: '中密居住 · 邻里生活',
  residential_high: '高密居住 · 城市社区',
  mixed_use: '商住混合 · 街区生活',
  commercial: '商业服务 · 城市核心',
  office: '办公科教 · 创新集群',
  industrial: '工业制造 · 产业集群',
  oil: '石油工业 · 能源基地',
  ore: '矿石采掘 · 资源基地',
  agriculture: '农业种植 · 田园风貌',
  forestry: '林业采伐 · 山地林场',
  park: '公园绿地 · 生态休闲',
  airport: '国际机场 · 航空门户',
  port: '深水港口 · 海运物流',
  rail_hub: '铁路枢纽 · 综合换乘',
  university: '大学城 · 教育科研',
  power: '发电能源 · 电力供应',
  water_supply: '市政供水 · 水源保障',
  sewage: '污水处理 · 水体净化',
});

/**
 * 面积质心用于代表分区。若质心落在凹多边形外，取穿过边中点的最宽内部水平弦。
 * @throws 无。输入为经过规划校验的非空多边形。
 */
function center(zone: ZoneFeature): { point: Point2D; area: number } {
  const poly = zone.polygon;
  let sum = 0,
    x = 0,
    y = 0;
  for (const [i, p] of poly.entries()) {
    const q = poly[(i + 1) % poly.length]!;
    const cross = p.x * q.y - q.x * p.y;
    sum += cross;
    x += (p.x + q.x) * cross;
    y += (p.y + q.y) * cross;
  }
  const area = Math.abs(sum) / 2;
  let point = { x: x / (3 * sum), y: y / (3 * sum) };
  if (pointInPolygon(point, poly)) {
    return { point, area };
  }
  point = poly[0]!;
  let widest = 0;
  for (const [i, p] of poly.entries()) {
    const row = (p.y + poly[(i + 1) % poly.length]!.y) / 2;
    const hits: number[] = [];
    for (const [j, a] of poly.entries()) {
      const b = poly[(j + 1) % poly.length]!;
      if (a.y > row !== b.y > row) {
        hits.push(a.x + ((row - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
    }
    hits.sort((a, b) => a - b);
    for (let j = 1; j < hits.length; j += 2) {
      const span = hits[j]! - hits[j - 1]!;
      if (span > widest) {
        widest = span;
        point = { x: hits[j]! - span / 2, y: row };
      }
    }
  }
  return { point, area };
}

/**
 * 预留标注范围，保证后绘文字不会遮挡已有符号及标题。
 * @throws 无。
 */
function reserve(taken: Box[], box: Box): boolean {
  const { x, y, w, h } = box;
  const gap = LABEL.gap;
  if (x < gap || y < gap || x + w > PAGE.side - gap || y + h > PAGE.side - gap) {
    return false;
  }
  if (
    taken.some(
      (b) => x < b.x + b.w + gap && y < b.y + b.h + gap && x + w + gap > b.x && y + h + gap > b.y,
    )
  ) {
    return false;
  }
  taken.push(box);
  return true;
}

/**
 * 绘制互通及策略编号，避免依赖字体中带圈数字的覆盖范围。
 * @throws 画布绘制失败时抛出错误。
 */
function numberPin(ctx: Context, x: number, y: number, n: number, r: number = LABEL.pin): void {
  circle(ctx, x, y, r + LABEL.halo, PAGE.gold);
  circle(ctx, x, y, r, PAGE.gold);
  stroke(ctx, LABEL.pinInk, LABEL.pinRim);
  ctx.fillStyle = LABEL.pinInk;
  ctx.textAlign = 'center';
  font(ctx, (LABEL.pinFont * r) / LABEL.pin, PAGE.bold);
  ctx.fillText(String(n), x, y, r * 2 - LABEL.pinRim);
}

/**
 * 对真实高速端点按最近的图框边放置外联标志，沿同侧避开标题和相邻出口。
 * @throws 画布绘制失败时抛出错误。
 */
function exits(ctx: Context, plan: MapPlan, taken: Box[]): void {
  const w = LABEL.exitWidth,
    h = LABEL.exitHeight,
    gap = LABEL.exitInset;
  const clamp = (x: number, span: number): number =>
    Math.max(gap, Math.min(PAGE.side - span - gap, x - span / 2));
  for (const road of plan.roads) {
    if (road.tier !== 'highway') {
      continue;
    }
    for (const p of [road.points[0]!, road.points[road.points.length - 1]!]) {
      const sides = [p.x, PAGE.side - p.x, p.y, PAGE.side - p.y];
      const d = Math.min(...sides);
      if (d > LABEL.edge) {
        continue;
      }
      const side = sides.indexOf(d);
      const bearing = LABEL.bearings[side]!;
      ctx.save();
      const inset = LABEL.inset;
      const arrowX = Math.min(PAGE.side - inset, Math.max(inset, p.x));
      const arrowY = Math.min(PAGE.side - inset, Math.max(inset, p.y));
      ctx.translate(arrowX, arrowY);
      ctx.rotate(bearing);
      shape(ctx, LABEL.pointer);
      ctx.closePath();
      ctx.fillStyle = PAGE.gold;
      ctx.fill();
      stroke(ctx, ROAD.casing, PAGE.thin);
      ctx.restore();

      const slots = Array.from({ length: LABEL.exitLanes }, (_, i) => {
        const b = { x: clamp(p.x, w), y: clamp(p.y, h), w, h };
        const offset = i * (h + LABEL.gap);
        if (side === 0 || side === 1) {
          b.y = clamp(p.y + offset, h);
        } else if (side === 2) {
          b.y += offset;
        } else {
          b.y -= offset;
        }
        return b;
      });
      if (side >= 2) {
        const first = slots[0]!;
        slots.splice(
          1,
          0,
          { ...first, x: first.x - w - LABEL.gap },
          { ...first, x: first.x + w + LABEL.gap },
        );
      }
      const b = slots.find((slot) => reserve(taken, slot));
      if (!b) {
        continue;
      }
      card(ctx, b);
      font(ctx, LABEL.facilityFont, PAGE.bold);
      ctx.textAlign = 'center';
      ctx.fillStyle = PAGE.gold;
      ctx.fillText(LABEL.exits[side]!, b.x + w / 2, b.y + h / 2);
    }
  }
}

/**
 * 先铺半透明服务圈，再绘道路与站点，使道路在广场上仍然连续可辨。
 * @throws 画布渐变或路径构造失败时抛出错误。
 */
function plazas(ctx: Context, hubs: Poi[]): void {
  for (const {
    position: { x, y },
  } of hubs) {
    const glow = ctx.createRadialGradient(x, y, ICON.radius, x, y, ICON.plazaRadius);
    glow.addColorStop(0, ICON.plazaGlow);
    glow.addColorStop(1, ICON.plazaEdge);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, ICON.plazaRadius, 0, PAGE.turn);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, ICON.plazaRing, 0, PAGE.turn);
    stroke(ctx, ICON.plazaStroke, PAGE.thin);
  }
}

/**
 * 停车换乘使用横牌，其余图标使用圆形。预留实际外廓，防止侧边文字碰到白边。
 * @throws 无。
 */
function badgeBox({ position, kind }: Poi): Box {
  let w = ICON.radius * 2;
  if (kind === 'bus_stop') {
    w = ICON.trafficStopRadius * 2;
  }
  let h = w;
  if (kind === 'park_ride') {
    w = ICON.roadSign[2]!;
    h = ICON.roadSign[3]!;
  }
  w += ICON.ring;
  h += ICON.ring;
  return { x: position.x - w / 2, y: position.y - h / 2, w, h };
}

/**
 * 铭牌与徽章独立绘制，四个方向都放不下时只省去名称，不丢失设施点位。
 * @throws 画布测量或绘制失败时抛出错误。
 */
function facilityLabels(ctx: Context, items: Poi[], taken: Box[], limit = Infinity): void {
  font(ctx, LABEL.facilityFont, PAGE.bold);
  ctx.textAlign = 'center';
  for (const item of items) {
    const {
      position: { x, y },
      name,
    } = item;
    const bounds = badgeBox(item);
    const text = fit(ctx, name, LABEL.facilityWidth);
    const w = ctx.measureText(text).width + LABEL.pad * 2,
      h = LABEL.facilityHeight;
    const horizontal = bounds.w / 2 + LABEL.gap;
    const vertical = bounds.h / 2 + LABEL.gap;
    const slots = [
      { x: x + horizontal, y: y - h / 2, w, h },
      { x: x - horizontal - w, y: y - h / 2, w, h },
      { x: x - w / 2, y: y + vertical, w, h },
      { x: x - w / 2, y: y - vertical - h, w, h },
    ];
    const box = slots.find((b) => reserve(taken, b));
    if (box) {
      card(ctx, box);
      ctx.fillStyle = PAGE.white;
      ctx.fillText(text, box.x + w / 2, box.y + h / 2);
      if (--limit === 0) {
        return;
      }
    }
  }
}

/**
 * 同名片区只标面积最大的一块。卡片中心限制在该区内，避免挪到邻区造成误读。
 * @throws 画布测量或绘制失败时抛出错误。
 */
function districtLabels(ctx: Context, zones: ZoneFeature[], taken: Box[], sheet: Sheet): void {
  const seen = new Set<string>();
  const master = sheet === 'masterplan';
  const ranked = districtGroups(zones)
    .flatMap((parts) => {
      const centers = parts.map((zone) => ({ zone, ...center(zone) }));
      const area = centers.reduce((total, part) => total + part.area, 0);
      let score = area;
      const kind = parts[0]!.category;
      if (master && (kind === 'park' || kind === 'forestry')) {
        score *= MASTER.greenWeight;
      }
      return centers.map(({ zone, point }) => ({ zone, area, score, point }));
    })
    .filter(
      ({ zone: z }) =>
        !FACILITIES[z.category] && (sheet === 'masterplan' || FOCUS[sheet].has(z.category)),
    )
    .sort((a, b) => b.score - a.score);
  ctx.textAlign = 'center';
  for (const { zone, area, point } of ranked) {
    const key = districtKey(zone);
    if (master && seen.size >= MASTER.districtLimit) {
      break;
    }
    if (area < LABEL.area || seen.has(key)) {
      continue;
    }
    font(ctx, LABEL.title, PAGE.bold);
    const title = fit(ctx, districtName(zone), LABEL.maxWidth);
    const width = ctx.measureText(title).width;
    font(ctx, LABEL.subtitle);
    const text = DESCRIPTION[zone.category];
    let w = width + LABEL.pad * 2;
    let h: number = MASTER.labelHeight;
    if (!master) {
      w = Math.max(width, ctx.measureText(text).width) + LABEL.pad * 2;
      h = LABEL.height;
    }
    const slots = LABEL.offsets.map(([dx, dy]) => ({
      x: point.x + dx * LABEL.shift,
      y: point.y + dy * LABEL.shift,
    }));
    const p = slots.find(
      (q) =>
        pointInPolygon(q, zone.polygon) && reserve(taken, { x: q.x - w / 2, y: q.y - h / 2, w, h }),
    );
    if (!p) {
      continue;
    }
    seen.add(key);
    const y = p.y - h / 2;
    if (master) {
      card(ctx, { x: p.x - w / 2, y, w, h }, MASTER.paper);
      font(ctx, LABEL.title, PAGE.bold);
      ctx.fillStyle = MASTER.ink;
      ctx.fillText(title, p.x, p.y);
      continue;
    }
    card(ctx, { x: p.x - w / 2, y, w, h });
    ctx.fillStyle = PAGE.ice;
    ctx.fillText(text, p.x, y + LABEL.secondLine);
    font(ctx, LABEL.title, PAGE.bold);
    ctx.fillStyle = PAGE.white;
    ctx.fillText(title, p.x, y + LABEL.titleLine);
  }
}

const HEAD = Object.freeze({
  left: 27,
  top: 25,
  width: 540,
  titleY: 57,
  titleSize: 30,
  small: 12,
  summaryY: 89,
  halo: 3,
  line: 16,
  maxLines: 2,
  northX: 946,
  northY: 58,
  northTip: [0, -23, -14, 16, 0, 9, 14, 16],
  northShade: [0, -20, 0, 7, 12, 14],
  northText: 23,
  northSize: 15,
  sheetBox: {
    x: 769,
    y: 26,
    w: 137,
    h: 30,
  },
  sheetSize: 14,
  scaleRight: 959,
  scaleTop: 93,
  scaleTicks: [0, 1, 2, 4],
  tick: 5,
  scaleText: 10.5,
  scaleGap: 15,
  scaleMin: 127,
  scaleMax: 320,
  units: 2,
  northMargin: 20,
  blockHeight: 122,
});

/**
 * 比例尺按当前地图实际跨度换算。超出图框时同步缩放刻度值与像素间距。
 * @throws 画布绘制失败时抛出错误。
 */
function compass(ctx: Context, km: number, sheet: Sheet): Box[] {
  const { northX, northY, scaleTop, scaleRight, scaleTicks, tick, sheetBox } = HEAD;
  ctx.textAlign = 'center';
  font(ctx, HEAD.northSize, PAGE.bold);
  ctx.fillStyle = PAGE.white;
  ctx.fillText('N', northX, HEAD.northText);
  ctx.save();
  ctx.translate(northX, northY);
  shape(ctx, HEAD.northTip);
  ctx.fill();
  shape(ctx, HEAD.northShade);
  ctx.fillStyle = PAGE.line;
  ctx.fill();
  ctx.restore();
  card(ctx, sheetBox);
  font(ctx, HEAD.sheetSize, PAGE.bold);
  ctx.fillStyle = PAGE.gold;
  ctx.fillText(SHEETS[sheet], sheetBox.x + sheetBox.w / 2, sheetBox.y + sheetBox.h / 2);

  const total = scaleTicks[scaleTicks.length - 1]!;
  let step = 1;
  while ((total * step * PAGE.side) / km > HEAD.scaleMax) {
    step /= HEAD.units;
  }
  while ((total * step * PAGE.side) / km < HEAD.scaleMin) {
    step *= HEAD.units;
  }
  const unit = (step * PAGE.side) / km;
  const left = scaleRight - total * unit;
  font(ctx, HEAD.scaleText, PAGE.bold);
  ctx.fillStyle = PAGE.navy;
  ctx.fillRect(left, scaleTop, unit * total, tick);
  ctx.strokeStyle = PAGE.white;
  ctx.lineWidth = PAGE.thin;
  ctx.strokeRect(left, scaleTop, unit * total, tick);
  ctx.fillStyle = PAGE.white;
  for (const [i, value] of scaleTicks.entries()) {
    const x = left + unit * value;
    if (i % 2 === 0) {
      ctx.fillRect(x, scaleTop, unit * (scaleTicks[i + 1]! - value), tick);
    }
    let label = String(value * step);
    if (value === total) {
      label += ' km';
    }
    ctx.fillText(label, x, scaleTop + HEAD.scaleGap);
  }
  const x = sheetBox.x - HEAD.northMargin;
  const scaleX = left - HEAD.northMargin;
  const y = scaleTop - HEAD.tick;
  return [
    { x, y: 0, w: PAGE.side - x, h: y },
    { x: scaleX, y, w: PAGE.side - scaleX, h: HEAD.blockHeight - y },
  ];
}

/**
 * 以真实字宽断行，保留原规划标题、游戏版本和摘要。
 * @throws 画布测量或绘制失败时抛出错误。
 */
function heading(ctx: Context, plan: MapPlan): Box {
  const { left, top, width } = HEAD;
  ctx.save();
  ctx.strokeStyle = PAGE.card;
  ctx.lineWidth = HEAD.halo;
  ctx.textAlign = 'left';
  ctx.fillStyle = PAGE.aqua;
  font(ctx, HEAD.small, PAGE.bold);
  let game = 'Cities: Skylines';
  if (plan.gameVersion === 'cs2') {
    game += ' II';
  }
  ctx.fillText(game, left, top);
  ctx.fillStyle = PAGE.white;
  font(ctx, HEAD.titleSize, PAGE.bold);
  const title = fit(ctx, plan.title, width);
  ctx.strokeText(title, left, HEAD.titleY);
  ctx.fillText(title, left, HEAD.titleY);
  let used = ctx.measureText(title).width;
  ctx.fillStyle = PAGE.ice;
  font(ctx, HEAD.small);
  let rest = plan.summary.trim();
  for (let i = 0; i < HEAD.maxLines && rest; i++) {
    let text = fit(ctx, rest, width);
    if (i + 1 < HEAD.maxLines && text !== rest) {
      text = text.slice(0, -1);
    }
    rest = rest.slice(text.length);
    ctx.strokeText(text, left, HEAD.summaryY + i * HEAD.line);
    ctx.fillText(text, left, HEAD.summaryY + i * HEAD.line);
    used = Math.max(used, ctx.measureText(text).width);
  }
  ctx.restore();
  return { x: 0, y: 0, w: left + used, h: HEAD.blockHeight };
}

const FOOT = Object.freeze({
  columns: [22, 206, 409, 691],
  gutter: 16,
  heading: 13,
  headingY: 1023,
  first: 1048,
  row: 22,
  body: 11,
  symbol: 32,
  gap: 12,
  swatch: 11,
  colors: [
    ['residential_medium', '居住区'],
    ['commercial', '商业核心'],
    ['office', '办公科教'],
    ['industrial', '工业物流'],
    ['park', '公园生态'],
    ['water', '水域'],
  ] as const,
  routes: ['highway', 'arterial', 'collector', 'train', 'scenic', 'ramp'] as const,
  trafficRows: [
    ['highway', '高速公路'],
    ['arterial', '主干道'],
    ['collector', '次干/支路'],
    ['bus', '公交'],
    ['metro', '地铁'],
    ['train', '客运铁路'],
    ['freight_rail', '货运铁路'],
    ['tram', '有轨电车'],
    ['ferry', '轮渡'],
    ['monorail', '单轨'],
    ['cable_car', '缆车'],
    ['bike_route', '自行车'],
  ] as const,
  trafficPitch: 92,
  trafficSymbol: 27,
  trafficGap: 8,
  transportPlaces: [
    ['train_station', '火车站'],
    ['freight_station', '货运站'],
    ['metro_station', '地铁站'],
    ['bus_station', '公交总站'],
    ['bus_stop', '公交站'],
    ['transit_hub', '换乘枢纽'],
    ['airport', '机场'],
    ['port', '港口'],
    ['taxi_stand', '出租车站'],
    ['park_ride', '停车换乘'],
    ['bike_hub', '单车驿站'],
  ] as const,
  labels: ['高速公路', '主干道', '次干道与街坊支路', '客运与货运铁路', '风景绿道', '高速互通'],
  railPitch: 6,
  icons: [
    ['civic', '市政中心'],
    ['hospital', '医院'],
    ['police', '警察局'],
    ['fire', '消防局'],
    ['school', '中小学'],
    ['culture', '文体中心'],
    ['university', '大学城'],
    ['metro_station', '地铁站'],
    ['recycling', '环保回收'],
    ['train_station', '火车站'],
    ['freight_station', '货运站'],
    ['airport', '机场'],
    ['port', '港口'],
    ['bus_station', '公交总站'],
    ['bike_hub', '单车驿站'],
    ['power', '电厂'],
    ['water', '供水'],
    ['sewage', '排污'],
  ] as const,
  iconStep: 87,
  iconColumns: 3,
  iconRow: 22,
  radius: 8.6,
  iconText: 10,
  strategyCount: 4,
  strategyRow: 30,
  strategyTop: 1044,
  strategyText: 9.4,
  strategyWidth: 264,
  counter: 8.3,
  signature: 1167,
  dividerEnd: 1162,
  split: 3,
});

/**
 * 在同一行并列次干道与细支路的实样，保留交通图全部九种制式的空间。
 * @throws 画布绘制失败时抛出错误。
 */
function streetLegend(ctx: Context, x: number, y: number, width: number): void {
  const offset = FOOT.railPitch / 2;
  line(ctx, x, y - offset, x + width, y - offset);
  route(ctx, 'collector');
  line(ctx, x, y + offset, x + width, y + offset);
  route(ctx, 'local');
}

/**
 * 图例沿用各图纸实际显示的线路样式，交通专项另列全部制式。
 * @throws 画布绘制失败时抛出错误。
 */
function legend(ctx: Context, sheet: Sheet, scale: number): void {
  const [first, second, third] = FOOT.columns;
  const { symbol, gap, swatch } = FOOT;
  const x = first!,
    u = second!;
  for (const [i, [key, title]] of FOOT.colors.entries()) {
    const y = FOOT.first + i * FOOT.row;
    ctx.fillStyle = PAGE.water;
    if (key !== 'water') {
      ctx.fillStyle = ZONE_STYLE[key].fill;
    }
    ctx.fillRect(x, y - swatch / 2, symbol, swatch);
    font(ctx, FOOT.body);
    ctx.textAlign = 'left';
    ctx.fillStyle = PAGE.ice;
    ctx.fillText(title, x + symbol + gap, y);
    if (sheet === 'traffic') {
      continue;
    }
    const kind = FOOT.routes[i]!;
    line(ctx, u, y, u + symbol, y);
    if (kind === 'collector') {
      streetLegend(ctx, u, y, symbol);
    } else if (kind === 'ramp') {
      numberPin(ctx, u + symbol / 2, y, 1, FOOT.radius);
    } else if (kind === 'train') {
      const modes = SHEET_LINES[sheet];
      let row = y - ((modes.size - 1) * FOOT.railPitch) / 2;
      for (const mode of modes) {
        line(ctx, u, row, u + symbol, row);
        transitStroke(ctx, mode, transitGrade({ mode }), LINE[mode].color, LINE[mode].width, scale);
        row += FOOT.railPitch;
      }
    } else {
      route(ctx, kind);
    }
    font(ctx, FOOT.body);
    ctx.textAlign = 'left';
    ctx.fillStyle = PAGE.ice;

    let label = FOOT.labels[i]!;
    if (kind === 'train' && sheet === 'masterplan') {
      label = '地铁、电车、客货铁路与轮渡';
    } else if (kind === 'train' && sheet === 'civic') {
      label = '地铁、有轨电车与公交';
    }
    ctx.fillText(label, u + symbol + gap, y);
  }
  font(ctx, FOOT.iconText);
  // 交通图用两列实样标清九种制式。设施优先列出全部交通站点，余位保留常用公服。
  let icons: readonly (readonly [Icon, string])[] = FOOT.icons;
  if (sheet === 'traffic') {
    for (const [i, [kind, label]] of FOOT.trafficRows.entries()) {
      const px = u + Math.floor(i / FOOT.colors.length) * FOOT.trafficPitch;
      const y = FOOT.first + (i % FOOT.colors.length) * FOOT.row;
      line(ctx, px, y, px + FOOT.trafficSymbol, y);
      if (kind === 'collector') {
        streetLegend(ctx, px, y, FOOT.trafficSymbol);
      } else if (kind === 'highway' || kind === 'arterial') {
        route(ctx, kind);
      } else {
        const style = LINE[kind];
        transitStroke(ctx, kind, transitGrade({ mode: kind }), style.color, style.width, scale);
      }
      ctx.fillStyle = PAGE.ice;
      ctx.fillText(label, px + FOOT.trafficSymbol + FOOT.trafficGap, y);
    }
    icons = [
      ...FOOT.transportPlaces,
      ...FOOT.icons.filter(([kind]) => !FOCUS.transportIcons.has(kind)),
    ].slice(0, FOOT.icons.length);
  }
  for (const [i, [kind, text]] of icons.entries()) {
    const px = third! + FOOT.radius + (i % FOOT.iconColumns) * FOOT.iconStep;
    const py = FOOT.first + Math.floor(i / FOOT.iconColumns) * FOOT.iconRow;
    badge(ctx, kind, { x: px, y: py }, FOOT.radius);
    ctx.fillStyle = PAGE.ice;
    ctx.fillText(text, px + FOOT.radius + gap / 2, py);
  }
}

/**
 * 四栏在独立图幅内绘制。规划策略只取已有笔记，缺项留白。
 * @throws 画布测量或绘制失败时抛出错误。
 */
function footer(ctx: Context, plan: MapPlan, sheet: Sheet, scale: number): void {
  // 物理像素底色已覆盖完整画布，避免缩放后在最后半行重复进行抗锯齿混色。
  font(ctx, FOOT.heading, PAGE.bold);
  const headings = ['图例 LEGEND · 功能分区', '道路与交通', '主要设施图标', '规划策略'];
  ctx.textAlign = 'left';
  for (const [i, x] of FOOT.columns.entries()) {
    ctx.fillStyle = PAGE.white;
    ctx.fillText(headings[i]!, x, FOOT.headingY);
    if (i > 0) {
      line(ctx, x - FOOT.gutter, PAGE.side + FOOT.gutter, x - FOOT.gutter, FOOT.dividerEnd);
      stroke(ctx, PAGE.line, PAGE.thin);
    }
  }
  legend(ctx, sheet, scale);
  const left = FOOT.columns[FOOT.columns.length - 1]!;
  const x = left + FOOT.counter * 2 + FOOT.gap;
  for (const [i, note] of plan.notes.slice(0, FOOT.strategyCount).entries()) {
    const y = FOOT.strategyTop + i * FOOT.strategyRow;
    numberPin(ctx, left + FOOT.counter, y + FOOT.split, i + 1, FOOT.counter);
    ctx.textAlign = 'left';
    font(ctx, FOOT.body, PAGE.bold);
    ctx.fillStyle = PAGE.white;
    ctx.fillText(fit(ctx, note.title, FOOT.strategyWidth), x, y);
    font(ctx, FOOT.strategyText);
    ctx.fillStyle = PAGE.ice;
    ctx.fillText(fit(ctx, note.detail, FOOT.strategyWidth), x, y + FOOT.gap);
  }
  font(ctx, FOOT.strategyText, PAGE.bold);
  ctx.textAlign = 'right';
  ctx.fillStyle = PAGE.aqua;
  ctx.fillText('Skylines Map Planner', PAGE.side - FOOT.gutter, FOOT.signature);
}

/**
 * 给骨架交点留出视觉空间。只检查高速和主干，避免把密集街坊纳入两两求交。
 * @throws 无。
 */
function reserveCrossings(geometry: PlanGeometry, taken: Box[]): void {
  const segments = geometry.roads
    .filter((r) => r.tier === 'arterial' || r.tier === 'highway')
    .flatMap((road) =>
      road.points.slice(1).map((b, i) => {
        const a = road.points[i]!;
        return { road, a, b, left: Math.min(a.x, b.x) };
      }),
    )
    .sort((a, b) => a.left - b.left);
  const r = MASTER.crossingRadius;
  for (const [index, { road, a, b }] of segments.entries()) {
    const right = Math.max(a.x, b.x);
    for (let i = index + 1; i < segments.length; i++) {
      const other = segments[i]!;
      if (other.left > right) {
        break;
      }
      if (other.road === road) {
        continue;
      }
      const t = intersection(a, b, other.a, other.b);
      if (t !== null) {
        taken.push({
          x: a.x + (b.x - a.x) * t - r,
          y: a.y + (b.y - a.y) * t - r,
          w: 2 * r,
          h: 2 * r,
        });
      }
    }
  }
}

/**
 * 渲染总规或专项海报。建筑总规直接接收已解码地形、分期和裁图范围。
 * @throws 传入无效专项、不可读取的画布或损坏的底图时抛出错误。
 */
export function renderShowcasePoster(ctx: Context, plan: MapPlan, options: Options): void {
  const { size, terrainImage, geojsonOverlay } = options;
  const sheet = posterSheetSchema.parse(options.sheet ?? 'masterplan');
  if (sheet === 'plan') {
    return renderArchitecturalPlan(ctx, plan, options);
  }
  if (options.region) {
    throw new Error('局部范围仅适用于建筑总规图');
  }
  const scale = size / PAGE.side;
  const geometry = geometryAtPhase(plan, options.maxPhase);
  // 标题和摘要可单独修改，不属于几何缓存键。
  plan = { ...geometry, title: plan.title, summary: plan.summary };
  ctx.save();
  try {
    ctx.fillStyle = PAGE.navy;
    ctx.fillRect(0, 0, size, posterDimensions(size).height);
    if (terrainImage) {
      ctx.drawImage(terrainImage, 0, 0, size, size);
      if (options.photo) {
        ctx.fillStyle = PAGE.photoTint;
        ctx.fillRect(0, 0, size, size);
      }
    } else {
      sampleBackground(ctx, plan, options);
    }
    ctx.scale(scale, scale);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.textBaseline = 'middle';
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, PAGE.side, PAGE.side);
    ctx.clip();
    if (geojsonOverlay) {
      drawGeoJsonOverlay(ctx, geojsonOverlay, 1, PAGE.geoAlpha);
    }
    const landscape = districts(ctx, geometry, sheet);
    const items = places(plan, sheet);
    const hubs = items.filter((p) => ICON.hubs.has(p.kind));
    const local = items.filter((p) => !ICON.hubs.has(p.kind));
    plazas(ctx, hubs);
    network(ctx, geometry, sheet, scale);
    const fade = ctx.createLinearGradient(0, 0, 0, PAGE.side);
    fade.addColorStop(0, PAGE.fadeStart);
    fade.addColorStop(PAGE.topFade / PAGE.side, PAGE.fadeEnd);
    fade.addColorStop(1 - PAGE.bottomFade / PAGE.side, PAGE.fadeEnd);
    fade.addColorStop(1, PAGE.fadeBottom);
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, PAGE.side, PAGE.side);
    const taken = [heading(ctx, plan), ...compass(ctx, plan.mapSizeKm, sheet)];
    for (const [i, node] of plan.interchanges.entries()) {
      const { x, y } = node.position;
      const r = LABEL.pin;
      numberPin(ctx, x, y, i + 1);
      taken.push({ x: x - r, y: y - r, w: r * 2, h: r * 2 });
    }
    // 所有符号先占位，核心设施名称与片区卡片优先于普通设施名称。
    for (const item of items) {
      taken.push(badgeBox(item));
    }
    exits(ctx, plan, taken);
    for (const item of [...local, ...hubs]) {
      let radius: number = ICON.radius;
      if (sheet === 'traffic' && item.kind === 'bus_stop') {
        radius = ICON.trafficStopRadius;
      }
      badge(ctx, item.kind, item.position, radius);
    }
    if (sheet === 'masterplan') {
      reserveCrossings(geometry, taken);
      facilityLabels(
        ctx,
        hubs.filter((item) => MASTER.facilities.has(item.kind)),
        taken,
        MASTER.facilityLimit,
      );
    } else {
      facilityLabels(ctx, hubs, taken);
    }
    taken.push(...landscape);
    districtLabels(ctx, plan.zones, taken, sheet);
    if (sheet !== 'masterplan') {
      facilityLabels(ctx, local, taken);
    }
    ctx.restore();
    footer(ctx, plan, sheet, scale);
  } finally {
    ctx.restore();
  }
}
