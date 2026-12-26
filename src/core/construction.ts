import { geometryAtPhase } from './planning/phases';
import type { GeoJsonOverlay, MapPlan, Phase, Point2D, RenderOptions } from '../types/planner';
import { placeAsset } from './assets';
import { roadSections } from './interchanges';
import {
  districtGroups,
  derivePlanGeometry,
  deriveTransitPath,
  transitStopMarkers,
  type DerivedRoad,
} from './plan-geometry';
import { completeLayers } from './preset-index';
import {
  buildSameDistrictEdgeSet,
  strokeZoneBoundary,
  traceDistrict,
  LANDMARK_COLORS,
  TRANSIT_COLOR,
  ZONE_STYLE,
  transitGrade,
} from './renderer';
import { GAME_GRID, metresPerUnit } from './scale';

/**
 * 游戏内施工描红的笔法。所有宽度带 `Px` 的为输出像素，路面带宽则用真实路幅（规划单位），
 * 这样 4096 图在游戏里每个 8 m 小格约 2.3 像素，玩家可以直接沿着中心线和路面带铺路。
 */
const CONSTRUCTION = Object.freeze({
  frame: 1000,
  bandAlpha: 0.38,
  tunnelBandAlpha: 0.16,
  centerPx: 1.25,
  zoneFillAlpha: 0.1,
  zoneEdgePx: 1.5,
  assetEdgePx: 2,
  assetCorePx: 1,
  assetDashPx: [8, 5],
  crossPx: 7,
  noteCrossPx: 5,
  stopPx: 3,
  transitPx: 2,
  tunnelDashPx: [6, 4],
  road: Object.freeze<Record<DerivedRoad['tier'], string>>({
    highway: '#ff8a1f',
    arterial: '#f5c518',
    collector: '#38bdf8',
    local: '#e8eef3',
  }),
  ramp: '#ffb04d',
  assetFit: '#ffffff',
  assetMiss: '#ff3b3b',
  assetCore: '#0f172a',
  note: '#f8fafc',
});

/**
 * 校准图的笔法：区块网格、四角与中心十字、正北箭头、1 km 比例尺和游戏原生路网锚点。
 */
const CALIBRATION = Object.freeze({
  gridPx: 1,
  gridShadowPx: 2,
  borderPx: 3,
  bracketRatio: 0.06,
  bracketPx: 4,
  crossRatio: 0.04,
  ringRatio: 0.015,
  crossPx: 3,
  northTop: 18,
  northHalf: 9,
  northHeight: 26,
  fontPx: 28,
  scaleX: 40,
  scaleY: 955,
  scaleMetres: 1000,
  scaleSegments: 5,
  scaleBarPx: 10,
  anchorPx: 1.5,
  light: '#ffffff',
  dark: 'rgba(15, 23, 42, 0.75)',
  grid: 'rgba(255, 255, 255, 0.6)',
  anchor: '#22d3ee',
  north: '#ef4444',
});

/** 施工描红的五个可开关图层，与 `smp-bundle` overlay 图层一一对应。 */
type PaintLayer = 'zones' | 'arterials' | 'highways' | 'transit' | 'notes';

/**
 * 沿折线描一笔。宽度单位为规划单位。
 * @throws 画布绘制失败时透传异常。
 */
function strokeLine(
  ctx: CanvasRenderingContext2D,
  points: readonly Point2D[],
  width: number,
  color: string,
  dash: number[] = [],
): void {
  if (points.length < 2) {
    return;
  }
  ctx.beginPath();
  for (const [i, p] of points.entries()) {
    if (!i) {
      ctx.moveTo(p.x, p.y);
    } else {
      ctx.lineTo(p.x, p.y);
    }
  }
  ctx.setLineDash(dash);
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * 真实路面带 + 细中心线。隧道只画淡色路面带与虚线中心线，提示地下走向。
 * @throws 画布绘制失败时透传异常。
 */
function lane(
  ctx: CanvasRenderingContext2D,
  points: readonly Point2D[],
  width: number,
  color: string,
  px: number,
  tunnel = false,
): void {
  const alpha = ctx.globalAlpha;
  let band: number = CONSTRUCTION.bandAlpha;
  let dash: number[] = [];
  if (tunnel) {
    band = CONSTRUCTION.tunnelBandAlpha;
    dash = CONSTRUCTION.tunnelDashPx.map((d) => d * px);
  }
  ctx.lineCap = 'butt';
  ctx.globalAlpha = alpha * band;
  strokeLine(ctx, points, width, color);
  ctx.globalAlpha = alpha;
  ctx.lineCap = 'round';
  strokeLine(ctx, points, CONSTRUCTION.centerPx * px, color, dash);
}

/**
 * 画路网：隧道整线虚化，其余按立交裁剪后的可见区段画真实路面带。
 * @throws 画布绘制失败时透传异常。
 */
function roads(
  ctx: CanvasRenderingContext2D,
  geometry: ReturnType<typeof derivePlanGeometry>,
  highway: boolean,
  px: number,
): void {
  for (const road of geometry.roads) {
    if ((road.tier === 'highway') !== highway) {
      continue;
    }
    const color = CONSTRUCTION.road[road.tier];
    if (road.grade === 'tunnel') {
      lane(ctx, road.points, road.physicalWidth, color, px, true);
      continue;
    }
    for (const part of roadSections(road, geometry.junctions)) {
      lane(ctx, part.points, road.physicalWidth, color, px);
    }
  }
}

/**
 * 立交匝道与环道使用真实匝道宽度（单车道 8 m、环道 16 m）。
 * @throws 画布绘制失败时透传异常。
 */
function ramps(
  ctx: CanvasRenderingContext2D,
  geometry: ReturnType<typeof derivePlanGeometry>,
  px: number,
): void {
  for (const j of geometry.junctions) {
    if (j.ring) {
      lane(ctx, j.ring.points, j.ring.width, CONSTRUCTION.ramp, px);
    }
    for (const r of j.ramps) {
      lane(ctx, r.points, r.width, CONSTRUCTION.ramp, px);
    }
  }
}

/**
 * 分区只画细边与极淡底色，不遮挡游戏里的地形、资源色和划区格；
 * 固定设施按原版真实尺寸画外框，放不下时用红色虚线标出。
 * @throws 画布绘制失败时透传异常。
 */
function zones(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  geometry: ReturnType<typeof derivePlanGeometry>,
  px: number,
): void {
  const alpha = ctx.globalAlpha;
  const shared = buildSameDistrictEdgeSet(geometry.zones);
  for (const parts of districtGroups(geometry.zones)) {
    const style = ZONE_STYLE[parts[0]!.category];
    traceDistrict(ctx, parts, 1);
    ctx.globalAlpha = alpha * CONSTRUCTION.zoneFillAlpha;
    ctx.fillStyle = style.fill;
    ctx.fill();
    ctx.globalAlpha = alpha;
    ctx.lineWidth = CONSTRUCTION.zoneEdgePx * px;
    ctx.strokeStyle = style.stroke;
    for (const part of parts) {
      strokeZoneBoundary(ctx, part, 1, shared);
    }
  }

  for (const zone of geometry.zones) {
    const seat = placeAsset(plan, zone);
    if (!seat) {
      continue;
    }
    let color: string = CONSTRUCTION.assetFit;
    let dash: number[] = [];
    if (!seat.fits) {
      color = CONSTRUCTION.assetMiss;
      dash = CONSTRUCTION.assetDashPx.map((d) => d * px);
    }
    const outline = [...seat.corners, seat.corners[0]!];
    strokeLine(
      ctx,
      outline,
      (CONSTRUCTION.assetEdgePx + CONSTRUCTION.assetCorePx) * px,
      CONSTRUCTION.assetCore,
    );
    strokeLine(ctx, outline, CONSTRUCTION.assetEdgePx * px, color, dash);
    cross(ctx, seat.center, CONSTRUCTION.crossPx * px, color, px);
  }
}

/**
 * 画一个十字定位标记。
 * @throws 画布绘制失败时透传异常。
 */
function cross(
  ctx: CanvasRenderingContext2D,
  at: Point2D,
  half: number,
  color: string,
  px: number,
): void {
  ctx.lineCap = 'butt';
  strokeLine(
    ctx,
    [
      { x: at.x - half, y: at.y },
      { x: at.x + half, y: at.y },
    ],
    CONSTRUCTION.centerPx * px,
    color,
  );
  strokeLine(
    ctx,
    [
      { x: at.x, y: at.y - half },
      { x: at.x, y: at.y + half },
    ],
    CONSTRUCTION.centerPx * px,
    color,
  );
}

/**
 * 公共交通只画线路中心线和站点小圆点，地铁等地下线用虚线。
 * @throws 画布绘制失败时透传异常。
 */
function transit(ctx: CanvasRenderingContext2D, plan: MapPlan, px: number): void {
  for (const line of plan.transit) {
    const color = TRANSIT_COLOR.night[line.mode];
    let dash: number[] = [];
    if (transitGrade(line) === 'tunnel') {
      dash = CONSTRUCTION.tunnelDashPx.map((d) => d * px);
    }
    ctx.lineCap = 'round';
    strokeLine(ctx, deriveTransitPath(line.stops), CONSTRUCTION.transitPx * px, color, dash);
    for (const stop of transitStopMarkers(line, plan.landmarks)) {
      ctx.beginPath();
      ctx.arc(stop.x, stop.y, CONSTRUCTION.stopPx * px, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
  }
}

/**
 * 标注层只画设施与备注的定位十字，不写任何文字，避免遮挡游戏地面。
 * @throws 画布绘制失败时透传异常。
 */
function notes(ctx: CanvasRenderingContext2D, plan: MapPlan, px: number): void {
  for (const landmark of plan.landmarks ?? []) {
    cross(ctx, landmark.position, CONSTRUCTION.crossPx * px, LANDMARK_COLORS[landmark.kind], px);
  }
  for (const note of plan.notes) {
    cross(ctx, note.position, CONSTRUCTION.noteCrossPx * px, CONSTRUCTION.note, px);
  }
}

/**
 * 在当前变换（规划单位）下绘制游戏内施工描红，不清空画布。`pixelsPerUnit` 决定细线的像素宽度，
 * 供导出整图和网页预览的任意缩放共用。只画可见且透明度大于零的五个施工图层。
 * @throws 画布绘制失败时透传异常。
 */
export function drawConstruction(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  source: RenderOptions['layers'],
  pixelsPerUnit: number,
  maxPhase?: Phase,
): void {
  const layers = completeLayers(source);
  const geometry = geometryAtPhase(plan, maxPhase);
  const px = 1 / pixelsPerUnit;
  const shown = (id: PaintLayer): number => {
    const layer = layers[id];
    if (!layer.visible) {
      return 0;
    }
    return layer.opacity;
  };
  const steps: [PaintLayer, () => void][] = [
    ['zones', () => zones(ctx, plan, geometry, px)],
    ['arterials', () => roads(ctx, geometry, false, px)],
    [
      'highways',
      () => {
        roads(ctx, geometry, true, px);
        ramps(ctx, geometry, px);
      },
    ],
    ['transit', () => transit(ctx, geometry, px)],
    ['notes', () => notes(ctx, geometry, px)],
  ];
  ctx.save();
  ctx.lineJoin = 'round';
  for (const [id, draw] of steps) {
    const opacity = shown(id);
    if (opacity <= 0) {
      continue;
    }
    ctx.globalAlpha = opacity;
    draw();
  }
  ctx.restore();
}

/**
 * 绘制整张游戏内施工描红：真实路幅、真实匝道、细边分区和固定设施真实外框，透明背景、无文字。
 * @throws 画布绘制失败时透传异常。
 */
export function paintConstruction(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  source: RenderOptions['layers'],
  size: number,
  maxPhase?: Phase,
): void {
  const scale = size / CONSTRUCTION.frame;
  ctx.save();
  ctx.clearRect(0, 0, size, size);
  ctx.scale(scale, scale);
  drawConstruction(ctx, plan, source, scale, maxPhase);
  ctx.restore();
}

/**
 * 绘制整张对位校准图，透明背景。
 * @throws 画布绘制失败时透传异常。
 */
export function paintCalibration(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  size: number,
  anchors: GeoJsonOverlay | null = null,
): void {
  const scale = size / CONSTRUCTION.frame;
  ctx.save();
  ctx.clearRect(0, 0, size, size);
  ctx.scale(scale, scale);
  drawCalibration(ctx, plan, scale, anchors);
  ctx.restore();
}

/**
 * 在当前变换（规划单位）下绘制对位校准：完整图幅边框、四角与中心十字、正北箭头、1 km 比例尺、
 * 购地区块网格，以及游戏存档里读出的原生道路（与游戏里的真实道路逐米重合，最适合对位）。
 * 进游戏先用这张图把四角、中心和原生道路对齐，再切换到施工描红层。
 * @throws 画布绘制失败时透传异常。
 */
export function drawCalibration(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  pixelsPerUnit: number,
  anchors: GeoJsonOverlay | null = null,
): void {
  const px = 1 / pixelsPerUnit;
  const side = CONSTRUCTION.frame;
  ctx.save();

  if (anchors) {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const line of anchors.lines) {
      if (line.kind !== 'road') {
        continue;
      }
      strokeLine(ctx, line.points, CALIBRATION.anchorPx * px, CALIBRATION.anchor);
    }
  }

  const tiles = GAME_GRID.tileGrid[plan.gameVersion];
  ctx.lineCap = 'butt';
  for (let i = 1; i < tiles; i++) {
    const at = (i * side) / tiles;
    for (const [width, color] of [
      [CALIBRATION.gridShadowPx, CALIBRATION.dark],
      [CALIBRATION.gridPx, CALIBRATION.grid],
    ] as const) {
      strokeLine(
        ctx,
        [
          { x: at, y: 0 },
          { x: at, y: side },
        ],
        width * px,
        color,
      );
      strokeLine(
        ctx,
        [
          { x: 0, y: at },
          { x: side, y: at },
        ],
        width * px,
        color,
      );
    }
  }

  ctx.lineWidth = CALIBRATION.borderPx * px;
  ctx.strokeStyle = CALIBRATION.light;
  ctx.strokeRect(0, 0, side, side);

  const bracket = side * CALIBRATION.bracketRatio;
  for (const [x, y, dx, dy] of [
    [0, 0, 1, 1],
    [side, 0, -1, 1],
    [side, side, -1, -1],
    [0, side, 1, -1],
  ] as const) {
    strokeLine(
      ctx,
      [
        { x: x + dx * bracket, y },
        { x, y },
        { x, y: y + dy * bracket },
      ],
      CALIBRATION.bracketPx * px,
      CALIBRATION.light,
    );
  }

  const middle = side / 2;
  const arm = side * CALIBRATION.crossRatio;
  strokeLine(
    ctx,
    [
      { x: middle - arm, y: middle },
      { x: middle + arm, y: middle },
    ],
    CALIBRATION.crossPx * px,
    CALIBRATION.light,
  );
  strokeLine(
    ctx,
    [
      { x: middle, y: middle - arm },
      { x: middle, y: middle + arm },
    ],
    CALIBRATION.crossPx * px,
    CALIBRATION.light,
  );
  ctx.beginPath();
  ctx.arc(middle, middle, side * CALIBRATION.ringRatio, 0, Math.PI * 2);
  ctx.lineWidth = CALIBRATION.crossPx * px;
  ctx.stroke();

  // 只在正北放箭头，图像旋转或翻转时一眼可见。
  ctx.beginPath();
  ctx.moveTo(middle, CALIBRATION.northTop);
  ctx.lineTo(middle + CALIBRATION.northHalf, CALIBRATION.northTop + CALIBRATION.northHeight);
  ctx.lineTo(middle - CALIBRATION.northHalf, CALIBRATION.northTop + CALIBRATION.northHeight);
  ctx.closePath();
  ctx.fillStyle = CALIBRATION.north;
  ctx.fill();
  ctx.font = `bold ${CALIBRATION.fontPx * px}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = CALIBRATION.light;
  ctx.fillText(
    'N',
    middle,
    CALIBRATION.northTop + CALIBRATION.northHeight + CALIBRATION.northHalf / 2,
  );

  // 1 km 比例尺按真实米制换算，二代约 70 个规划单位、初代约 58 个。
  const length = CALIBRATION.scaleMetres / metresPerUnit(plan);
  const segment = length / CALIBRATION.scaleSegments;
  const bar = CALIBRATION.scaleBarPx * px;
  for (let i = 0; i < CALIBRATION.scaleSegments; i++) {
    let color: string = CALIBRATION.light;
    if (i % 2) {
      color = CALIBRATION.dark;
    }
    ctx.fillStyle = color;
    ctx.fillRect(CALIBRATION.scaleX + i * segment, CALIBRATION.scaleY, segment, bar);
  }
  ctx.lineWidth = px;
  ctx.strokeStyle = CALIBRATION.light;
  ctx.strokeRect(CALIBRATION.scaleX, CALIBRATION.scaleY, length, bar);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = CALIBRATION.light;
  ctx.fillText('0', CALIBRATION.scaleX, CALIBRATION.scaleY - bar / 2);
  ctx.textAlign = 'right';
  ctx.fillText('1 km', CALIBRATION.scaleX + length, CALIBRATION.scaleY - bar / 2);
  ctx.restore();
}
