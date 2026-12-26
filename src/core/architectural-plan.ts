import { placeAsset } from './assets';
import { contours } from 'd3-contour';
import type {
  GeoJsonOverlay,
  MapPlan,
  Phase,
  Point2D as P,
  RoadTier,
  ZoneCategory,
  ZoneFeature,
} from '../types/planner';
import { districtGroups, districtName, zoneFrame, type PlanGeometry } from './plan-geometry';
import { geometryAtPhase } from './planning/phases';
import { buildRelief, fullMap, regionSchema, units, type Region } from './planning/analyze';
import { polygonInfo } from './planning/probe';
import { pointInPolygon, projectPoint } from './geometry-edit';
import {
  streetGraph,
  streetFaces,
  SpatialIndex,
  distance,
  type Line,
} from './planning/street-graph';
import { STREET, stationing, railTracks } from './planning/street-skeleton';
import { HILL } from './planning/terrain-streets';
import { GAME_GRID, metresPerUnit } from './scale';
import type { Project } from './schema';
import { decodeWaterMask } from './survey';
import { atUV, toMetres, isWet, type Relief } from './terrain/grid';

type Context = CanvasRenderingContext2D;
interface PlanOptions {
  size: number;
  project?: Project;
  roadsOnly?: boolean;
  region?: Region;
  maxPhase?: Phase;
  geojsonOverlay?: GeoJsonOverlay | null;
}
const INK = Object.freeze({
  paper: '#faf8ef',
  tunnel: '#a2b1ae',
  apron: '#d8d6ca',
  roof: '#87999e',
  hall: '#ac917d',
  pool: '#8cb7bb',
  campus: '#a49db3',
  land: '#e2e9cc',
  water: '#8dc5d9',
  shore: '#f9f2d8',
  contour: '#55785838',
  index: '#4f725764',
  canopy: '#65936c50',
  grove: '#7aa77547',
  park: '#b9d6a5',
  court: '#e4edd7',
  border: '#627376',
  rail: '#665c61',
  ties: '#f8eee4',
  median: '#fff6cf',
  dash: '#7394a8',
  ink: '#243e40',
  buffer: '#aac994',
  trunk: '#ad6c39',
  setback: '#fffff4',
  shadow: '#4f514e52',
  hill: [
    '#dbe6c4',
    '#d1e1bd',
    '#c6dbb4',
    '#b6d2a9',
    '#a8c49d',
    '#99b895',
    '#90ad8d',
    '#a2b696',
    '#bac3a6',
    '#d1d0b9',
  ],
  roads: Object.freeze({
    highway: '#f19a56',
    arterial: '#ffda60',
    collector: '#c7deec',
    collectorTwoLane: '#e8f0f3',
    local: '#fffef9',
  }),
  plots: Object.freeze<Partial<Record<ZoneCategory, string>>>({
    residential_high: '#86bc9a',
    residential_medium: '#94c7a3',
    residential_low: '#abd199',
    office: '#8cbadd',
    commercial: '#e5aa92',
    mixed_use: '#d7acbc',
    industrial: '#dfbf83',
  }),
});
const PRINT = Object.freeze({
  page: 2048,
  footer: 82,
  margin: 16,
  font: '"PingFang SC", "Microsoft YaHei", sans-serif',
  label: 21,
  labelWidth: 220,
  labelOffsets: [0, -0.22, 0.22, -0.36, 0.36],
  labelVisibleRatio: 0.14,
  railLegendX: 1290,
  parkLegendX: 1490,
  parkIcon: 24,
  labelGap: 42,
  labelHalo: 6,
  legend: 21,
  legendY: 41,
  legendStart: 53,
  legendStep: 310,
  legendLine: 74,
  legendOffset: 92,
  scaleEnd: 1988,
  scaleLimit: 245,
  scaleWidth: 4,
  scaleHeight: 9,
  scaleLabel: 19,
  defaultCollectorLanes: 2,
  wideCollectorLanes: 4,
  scaleSteps: [5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1],
  legendWeights: [18, 16, 13, 9],
  titles: ['高速公路', '主干道 · 4–6 车道', '次干道 · 2–4 车道', '支路 · 2 车道'],
  levels: ['highway', 'arterial', 'collector', 'local'] as const,
  walkM: 5,
  walkTurn: 0.32,
  portalM: 4,
  tunnelM: 6,
  forestStepM: 68,
  seed: 1,
  randomFactor: 1664525,
  randomIncrement: 1013904223,
  randomRange: 4294967296,
  leafM: 12,
  groveRate: 0.56,
  half: 0.5,
  contourLimit: 768,
  contourSteps: 90,
  contourMinM: 5,
  contourMajor: 5,
  contourPen: 0.9,
  contourFine: 0.55,
  coastM: 14,
  minCoast: 2,
  parkArea: 5600,
  maxArea: 155000,
  minDepth: 2,
  frontageCells: 4,
  lotGapM: 2,
  setbackM: 3,
  plotStroke: 0.8,
  edgePx: 1.5,
  superblockM: 54,
  railM: 10,
  railMin: 2,
  railTieM: 6,
  dashM: 9,
  dashMin: 3,
  dashWidthM: 1.2,
  medianM: 3,
  rampM: 12,
  minPen: 1,
  detailAt: 6,
  deckShadowM: 5,
  minimum: Object.freeze({
    local: 1.5,
    collector: 3.2,
    arterial: 5,
    highway: 6,
  }),
});
// 图案按米排布，裁图沿用全图的田界、树行和井位。
const INDUSTRY = Object.freeze({
  base: Object.freeze<Partial<Record<ZoneCategory, string>>>({
    agriculture: '#e9e4be',
    forestry: '#acc59d',
    ore: '#d9cabc',
    oil: '#c8cecd',
  }),
  crops: ['#d3d29f', '#ddd3a0', '#c4cca1'],
  fieldM: 168,
  furrowM: 24,
  ridgeM: 6,
  rowM: 38,
  crownM: 12,
  crown: '#749878',
  benches: [0.88, 0.71, 0.54, 0.37],
  scarp: '#ad9382',
  pit: '#bca99b',
  benchM: 8,
  wellStepM: 192,
  padM: 72,
  tankM: 20,
  rimM: 5,
  steel: '#839597',
  concrete: '#e8e6dd',
});

// 以真实资产外框的百分比描述建筑、站台、硬地和处理池。
type Block = readonly [number, number, number, number, string];
const FACILITY = Object.freeze<Record<string, readonly Block[]>>({
  train_station: [
    [3, 9, 94, 7, INK.rail],
    [3, 22, 94, 12, INK.setback],
    [3, 39, 94, 7, INK.rail],
    [16, 51, 68, 22, INK.hall],
    [32, 73, 36, 25, INK.paper],
  ],
  cargo_train: [
    [2, 8, 96, 5, INK.rail],
    [2, 20, 96, 5, INK.rail],
    [2, 32, 96, 5, INK.rail],
    [5, 45, 56, 48, INK.setback],
    [66, 46, 29, 20, INK.roof],
    [66, 72, 29, 20, INK.roof],
  ],
  port: [
    [0, 0, 100, 12, INK.rail],
    [4, 15, 42, 12, INK.setback],
    [54, 15, 42, 12, INK.setback],
    [6, 48, 26, 43, INK.roof],
    [37, 48, 26, 43, INK.roof],
    [68, 48, 26, 43, INK.roof],
  ],
  airport: [
    [3, 10, 94, 10, INK.border],
    [8, 14, 84, 2, INK.setback],
    [6, 30, 88, 4, INK.roof],
    [10, 20, 3, 10, INK.roof],
    [87, 20, 3, 10, INK.roof],
    [23, 56, 54, 15, INK.roof],
    [44, 71, 12, 21, INK.hall],
  ],
  power: [
    [5, 10, 50, 43, INK.roof],
    [5, 60, 50, 30, INK.hall],
    [63, 10, 30, 80, INK.border],
  ],
  water_supply: [
    [7, 5, 86, 54, INK.pool],
    [14, 65, 72, 28, INK.roof],
  ],
  sewage: [
    [5, 6, 40, 56, INK.pool],
    [55, 6, 40, 56, INK.pool],
    [5, 69, 90, 24, INK.roof],
  ],
  university: [
    [6, 7, 88, 86, INK.court],
    [8, 9, 84, 17, INK.campus],
    [8, 32, 18, 58, INK.campus],
    [74, 32, 18, 58, INK.campus],
    [34, 67, 32, 23, INK.hall],
  ],
});

interface Frame {
  roadsOnly: boolean;
  ctx: Context;
  region: Region;
  px: number;
  km: number;
  geometry: PlanGeometry;
  rail: Line[];
  wet: (p: P) => boolean;
}
interface Segment {
  a: P;
  b: P;
  radius: number;
}
interface Rect {
  center: P;
  u: P;
  v: P;
  width: number;
  depth: number;
  polygon: Line;
  color: string;
}
const dot = (a: P, b: P): number => a.x * b.x + a.y * b.y;
const diff = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const along = (p: P, u: P, d: number): P => ({ x: p.x + u.x * d, y: p.y + u.y * d });

/** 折线使用工程坐标，所有图层共用同一裁切矩阵。
 * @throws 画布操作失败时透传错误。
 */
function path(ctx: Context, points: Line): void {
  if (!points.length) {
    return;
  }
  ctx.moveTo(points[0]!.x, points[0]!.y);
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i]!.x, points[i]!.y);
  }
}

/** 填充独立闭合面。
 * @throws 画布操作失败时透传错误。
 */
function fill(ctx: Context, line: Line, color: string): void {
  ctx.beginPath();
  path(ctx, line);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/** 按当前视口的地图单位描线。
 * @throws 画布操作失败时透传错误。
 */
function stroke(ctx: Context, points: Line, color: string, width: number): void {
  ctx.beginPath();
  path(ctx, points);
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

/** 以工程半径绘制圆形设施。
 * @throws 画布操作失败时透传错误。
 */
function disc(ctx: Context, p: P, r: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
  ctx.fill();
}

/**
 * 井场从地块中部向两边排布，外接圆完全落在地块内才绘制整座井场。
 * @throws 画布操作失败时透传错误。
 */
function oilPads(ctx: Context, outline: Line, width: number, depth: number): void {
  const ink = INDUSTRY;
  const half = ink.padM * PRINT.half;
  const radius = (ink.padM + ink.rimM) * PRINT.half * Math.SQRT2;
  const start = (span: number): number => {
    const count = Math.max(0, Math.floor((span - 2 * radius) / ink.wellStepM));
    return (span - count * ink.wellStepM) * PRINT.half;
  };
  const top = start(depth);
  ctx.strokeStyle = ink.steel;
  ctx.lineWidth = ink.rimM;
  for (let x = start(width); x < width; x += ink.wellStepM) {
    for (let y = top; y < depth; y += ink.wellStepM) {
      const p = { x, y };
      if (!pointInPolygon(p, outline)) {
        continue;
      }
      const clipped = outline.some(
        (a, i) => distance(p, projectPoint(p, a, outline[(i + 1) % outline.length]!)) < radius,
      );
      if (clipped) {
        continue;
      }
      ctx.fillStyle = ink.concrete;
      ctx.fillRect(x - half, y - half, ink.padM, ink.padM);
      ctx.strokeRect(x - half, y - half, ink.padM, ink.padM);
      disc(ctx, p, ink.tankM, ink.steel);
      disc(ctx, p, ink.tankM - ink.rimM, ink.concrete);
    }
  }
}

/**
 * 沿地块长边排列耕地、树阵和井场，矿坑按采场轮廓逐级内收。所有符号裁在用地内。
 * @throws 画布操作失败时透传错误。
 */
function industries({ ctx, geometry, km }: Frame): void {
  const ink = INDUSTRY;
  for (const { category, polygon } of geometry.zones) {
    const base = ink.base[category];
    if (!base) {
      continue;
    }
    const frame = zoneFrame(polygon);
    ctx.save();
    fill(ctx, polygon, base);
    ctx.clip();
    if (category === 'ore') {
      for (const scale of ink.benches) {
        const rim = polygon.map((p) => ({
          x: frame.x + (p.x - frame.x) * scale,
          y: frame.y + (p.y - frame.y) * scale,
        }));
        if (scale === ink.benches.at(-1)) {
          fill(ctx, rim, ink.pit);
        }
        stroke(ctx, [...rim, rim[0]!], ink.scarp, ink.benchM / km);
      }
    } else {
      ctx.translate(frame.x, frame.y);
      ctx.rotate(frame.angle);
      ctx.scale(1 / km, 1 / km);
      const width = frame.width * km;
      const depth = frame.depth * km;
      ctx.translate(-width * PRINT.half, -depth * PRINT.half);
      if (category === 'agriculture') {
        for (let x = 0; x < width; x += ink.fieldM) {
          for (let y = 0; y < depth; y += ink.furrowM) {
            const plot = Math.floor(x / ink.fieldM) + Math.floor(y / ink.fieldM);
            ctx.fillStyle = ink.crops[plot % ink.crops.length]!;
            ctx.fillRect(x, y, ink.fieldM - ink.ridgeM, ink.furrowM - ink.ridgeM);
          }
        }
      } else if (category === 'forestry') {
        for (let x = ink.rowM * PRINT.half; x < width; x += ink.rowM) {
          for (let y = ink.rowM * PRINT.half; y < depth; y += ink.rowM) {
            disc(ctx, { x, y }, ink.crownM, ink.crown);
          }
        }
      } else if (category === 'oil') {
        const u = { x: Math.cos(frame.angle), y: Math.sin(frame.angle) };
        const v = { x: -u.y, y: u.x };
        const outline = polygon.map((p) => ({
          x: dot(diff(p, frame), u) * km + width * PRINT.half,
          y: dot(diff(p, frame), v) * km + depth * PRINT.half,
        }));
        oilPads(ctx, outline, width, depth);
      }
    }
    ctx.restore();
  }
}

/** 以真实测绘值生成连续等高线。海拔统一时对水位插值，多级水域优先取独立掩膜。
 * @throws 原始掩膜损坏或画布操作失败时透传错误。
 */
function landscape(
  f: Frame,
  relief: Relief | null,
  mask: Relief['waterMask'],
  geo?: GeoJsonOverlay | null,
): void {
  const { ctx, px, km } = f;
  ctx.fillStyle = INK.land;
  ctx.fillRect(0, 0, units.side, units.side);
  const contour = (values: number[], n: number, level: number): void => {
    const shape = contours().size([n, n]).contour(values, level);
    ctx.beginPath();
    for (const ring of shape.coordinates.flat()) {
      path(
        ctx,
        ring.map(([x, y]) => ({ x: (x! * units.side) / n, y: (y! * units.side) / n })),
      );
      ctx.closePath();
    }
  };
  let water: number[] = [];
  let side = 0;
  if (relief) {
    side = Math.min(PRINT.contourLimit, relief.side);
    const h = Array.from({ length: side ** 2 }, (_, i) =>
      toMetres(
        relief,
        atUV(relief, ((i % side) + PRINT.half) / side, (Math.floor(i / side) + PRINT.half) / side),
      ),
    );
    const low = relief.waterM ?? h.reduce((a, b) => Math.min(a, b));
    const high = h.reduce((a, b) => Math.max(a, b));
    const interval =
      PRINT.contourMinM *
      Math.max(1, Math.ceil((high - low) / PRINT.contourSteps / PRINT.contourMinM));
    for (let m = interval; m < high - low; m += interval) {
      contour(h, side, low + m);
      const ratio = Math.sqrt(m / (high - low));
      ctx.fillStyle = INK.hill[Math.floor(ratio * INK.hill.length)]!;
      ctx.fill('evenodd');
    }
    for (let m = interval; m < high - low; m += interval) {
      contour(h, side, low + m);
      ctx.strokeStyle = INK.contour;
      ctx.lineWidth = PRINT.contourFine / px;
      if (m % (PRINT.contourMajor * interval) === 0) {
        ctx.strokeStyle = INK.index;
        ctx.lineWidth = PRINT.contourPen / px;
      }
      ctx.stroke();
    }
    if (relief.waterM !== undefined) {
      water = h.map((z) => low - z);
    }
  }
  // 公园树群使用固定随机序列，营林地另按行列排布。
  const step = PRINT.forestStepM / km;
  let seed: number = PRINT.seed;
  const random = (): number => {
    seed = (Math.imul(seed, PRINT.randomFactor) + PRINT.randomIncrement) >>> 0;
    return seed / PRINT.randomRange;
  };
  for (const z of f.geometry.zones) {
    if (z.category !== 'park') {
      continue;
    }
    const b = polygonInfo(z.polygon);
    fill(ctx, z.polygon, INK.park);
    ctx.save();
    ctx.clip();
    const turn = b.minY + (b.maxY - b.minY) * PRINT.walkTurn;
    stroke(
      ctx,
      [{ x: b.minX, y: turn }, b.center, { x: b.maxX, y: b.center.y }],
      INK.paper,
      PRINT.walkM / km,
    );
    stroke(ctx, [b.center, { x: b.center.x, y: b.maxY }], INK.paper, PRINT.walkM / km);
    ctx.restore();
    for (let x = b.minX; x < b.maxX; x += step) {
      for (let y = b.minY; y < b.maxY; y += step) {
        const p = { x: x + random() * step, y: y + random() * step };
        const radius = ((1 + random()) * PRINT.leafM) / km;
        if (random() > PRINT.groveRate || !pointInPolygon(p, z.polygon) || f.wet(p)) {
          continue;
        }
        disc(ctx, p, radius, INK.grove);
        disc(ctx, along(p, { x: 1, y: 1 }, radius * PRINT.half), radius * PRINT.half, INK.canopy);
      }
    }
  }
  // 道路围合面的通用底色在产业纹理下方，湖岸与水面覆盖两者。
  courts(f);
  industries(f);
  let threshold = 0;
  if (mask) {
    side = mask.side;
    water = Array.from(mask.cells);
    threshold = PRINT.half;
  }
  if (water.length) {
    contour(water, side, threshold);
    ctx.strokeStyle = INK.shore;
    ctx.lineWidth = Math.max(PRINT.coastM / km, PRINT.minCoast / px);
    ctx.stroke();
    ctx.fillStyle = INK.water;
    ctx.fill('evenodd');
  } else {
    for (const p of geo?.polygons ?? []) {
      if (p.kind === 'water') {
        ctx.beginPath();
        for (const ring of p.rings) {
          path(ctx, ring);
        }
        ctx.fillStyle = INK.water;
        ctx.fill('evenodd');
      }
    }
  }
}

/** 在四条分离轴上比较有向矩形，斜街和曲线路口不能只做包围盒判交。
 * @throws 无。
 */
function collides(a: Rect, b: Rect): boolean {
  const radius = (r: Rect, u: P): number =>
    Math.abs(dot(r.u, u)) * r.width + Math.abs(dot(r.v, u)) * r.depth;
  const d = diff(a.center, b.center);
  return [a.u, a.v, b.u, b.v].every(
    (axis) => Math.abs(dot(d, axis)) < radius(a, axis) + radius(b, axis),
  );
}

/** 将道路投到地块坐标系，按真实路幅扩张矩形后做线段裁剪。
 * @throws 无。
 */
function occupied(r: Rect, { a, b, radius }: Segment): boolean {
  const p = diff(a, r.center),
    q = diff(b, r.center);
  const d = diff(q, p);
  const x = dot(d, r.u),
    y = dot(d, r.v);
  const w = r.width + radius,
    h = r.depth + radius;
  const u = dot(p, r.u),
    v = dot(p, r.v);
  return (
    Math.abs(2 * u + x) <= 2 * w + Math.abs(x) &&
    Math.abs(2 * v + y) <= 2 * h + Math.abs(y) &&
    Math.abs(x * v - y * u) <= Math.abs(x) * h + Math.abs(y) * w
  );
}

/** 由街边切向生成整格宅地，退界留给街树与步行空间。
 * @throws 无。
 */
function rectangle(p: P, u: P, v: P, width: number, depth: number, color: string): Rect {
  const corners = (s: number, t: number): P => along(along(p, u, s * width), v, t * depth);
  return {
    center: p,
    u,
    v,
    width,
    depth,
    color,
    polygon: [corners(-1, -1), corners(1, -1), corners(1, 1), corners(-1, 1)],
  };
}

/** 以道路中心线净空和已接纳地块为硬约束，逐格减小进深。全图求解后再裁图，避免裁边变化。
 * @throws 分区几何退化时透传错误。
 */
function parcels(f: Frame): Rect[] {
  const { geometry, km } = f;
  const roads = new SpatialIndex<Segment>(),
    lots = new SpatialIndex<Rect>(),
    zones = new SpatialIndex<ZoneFeature>();
  const accepted: Rect[] = [];
  const block = (line: Line, radius: number): void => {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!,
        b = line[i]!;
      roads.add(a, b, { a, b, radius }, radius);
    }
  };
  for (const z of geometry.zones) {
    if (INK.plots[z.category]) {
      const b = polygonInfo(z.polygon);
      zones.add({ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY }, z);
    }
  }
  for (const r of geometry.roads) {
    if (r.grade !== 'tunnel') {
      block(r.points, r.physicalWidth * PRINT.half);
    }
  }
  for (const r of f.rail) {
    block(r, PRINT.railM / km);
  }
  for (const j of geometry.junctions) {
    for (const r of j.ramps) {
      block(r.points, PRINT.rampM / km);
    }
    if (j.ring) {
      block(j.ring.points, PRINT.rampM / km);
    }
  }
  const cell = GAME_GRID.cellM / km;
  const ground = geometry.roads.filter((r) => (r.grade ?? 'ground') === 'ground');
  for (const edge of streetGraph(ground).edges) {
    const road = ground[edge.index]!;
    if (road.tier !== 'local' && road.tier !== 'collector') {
      continue;
    }
    const line = stationing(edge.points);
    const pitch = cell * PRINT.frontageCells;
    const count = Math.floor(line.length / pitch);
    const inset = road.physicalWidth * PRINT.half + PRINT.setbackM / km;
    for (let i = 0; i < count; i++) {
      const s = (line.length - count * pitch) / 2 + (i + PRINT.half) * pitch;
      const a = line.at(s - pitch / 2),
        b = line.at(s + pitch / 2);
      const span = distance(a, b);
      if (!span) {
        continue;
      }
      const u = { x: (b.x - a.x) / span, y: (b.y - a.y) / span };
      for (const sign of [-1, 1]) {
        const v = { x: -sign * u.y, y: sign * u.x };
        for (
          let cells = GAME_GRID.zoneDepthCells[geometry.gameVersion];
          cells >= PRINT.minDepth;
          cells--
        ) {
          const depth = (cells * cell) / 2;
          const center = along(line.at(s), v, inset + depth);
          const zone = [...zones.query(center, center)].find((z) =>
            pointInPolygon(center, z.polygon),
          );
          if (!zone) {
            continue;
          }
          const lot = rectangle(
            center,
            u,
            v,
            (pitch - PRINT.lotGapM / km) / 2,
            depth,
            INK.plots[zone.category]!,
          );
          const radius = Math.hypot(lot.width, lot.depth);
          if (
            lot.polygon.some((p) => f.wet(p) || !pointInPolygon(p, zone.polygon)) ||
            [...roads.query(center, center, radius)].some((e) => occupied(lot, e)) ||
            [...lots.query(center, center, radius)].some((other) => collides(lot, other))
          ) {
            continue;
          }
          accepted.push(lot);
          lots.add(center, center, lot, radius);
          break;
        }
      }
    }
  }
  return accepted;
}

/** 小闭合面作为口袋公园，大街坊留出内院。桥面不参与地面走面。
 * @throws 退化分区会透传几何错误。
 */
function courts(f: Frame): void {
  const { ctx, km, geometry } = f;
  const ground = geometry.roads.filter(
    (r) => r.tier !== 'highway' && (r.grade ?? 'ground') === 'ground',
  );
  for (const face of streetFaces(ground)) {
    const area = face.area * km * km;
    if (area > PRINT.maxArea) {
      continue;
    }
    const center = polygonInfo(face.polygon).center;
    if (f.wet(center) || face.polygon.some(f.wet)) {
      continue;
    }
    let color = INK.court as string;
    if (area < PRINT.parkArea) {
      color = INK.park;
    }
    fill(ctx, face.polygon, color);
  }
}

/** 绘制普通沿街建筑，放大后补绘地块边线。
 * @throws 地块测算或画布操作失败时透传错误。
 */
function blocks(f: Frame): void {
  const { ctx, px } = f;
  for (const lot of parcels(f)) {
    fill(ctx, lot.polygon, lot.color);
    if (px > PRINT.detailAt) {
      ctx.strokeStyle = INK.setback;
      ctx.lineWidth = PRINT.plotStroke / px;
      ctx.stroke();
    }
  }
}

/**
 * 车站沿最近的铁路切线布置，码头以临水长边为泊位，临水侧朝向图块上缘。
 * @throws 分区退化时透传轮廓测量错误。
 */
function facilityAngle(f: Frame, zone: ZoneFeature): number | undefined {
  if (zone.category !== 'rail_hub' && zone.category !== 'port') {
    return undefined;
  }
  const { center } = polygonInfo(zone.polygon);
  let angle: number | undefined;
  if (zone.category === 'rail_hub') {
    let best = Infinity;
    for (const track of f.rail) {
      for (let i = 1; i < track.length; i++) {
        const a = track[i - 1]!;
        const b = track[i]!;
        const gap = distance(center, projectPoint(center, a, b));
        if (gap < best) {
          best = gap;
          angle = Math.atan2(b.y - a.y, b.x - a.x);
        }
      }
    }
    return angle;
  }
  let longest = 0;
  for (const [i, a] of zone.polygon.entries()) {
    const b = zone.polygon[(i + 1) % zone.polygon.length]!;
    const span = distance(a, b);
    if (span <= longest) {
      continue;
    }
    const mid = along(a, diff(b, a), PRINT.half);
    const normal = { x: (b.y - a.y) / span, y: (a.x - b.x) / span };
    for (const sign of [-1, 1]) {
      if (f.wet(along(mid, normal, (sign * PRINT.coastM) / f.km))) {
        angle = Math.atan2(sign * (b.y - a.y), sign * (b.x - a.x));
        longest = span;
        break;
      }
    }
  }
  return angle;
}

/**
 * 按分期可见的设施锚点选择原版占地，局部图只改变相机，不压缩放不下的资产。
 * @throws 占地测量或画布操作失败时透传错误。
 */
function facilities(f: Frame): void {
  const { ctx, geometry } = f;
  for (const zone of geometry.zones) {
    const spot = placeAsset(geometry, zone, facilityAngle(f, zone));
    if (!spot) {
      continue;
    }
    const blocks = FACILITY[spot.asset.id] ?? FACILITY[zone.category];
    if (!blocks) {
      continue;
    }
    fill(ctx, spot.corners, INK.apron);
    ctx.strokeStyle = INK.border;
    ctx.lineWidth = PRINT.minPen / f.px;
    ctx.stroke();
    ctx.save();
    ctx.translate(spot.center.x, spot.center.y);
    ctx.rotate(spot.angle);
    ctx.translate(-spot.width * PRINT.half, -spot.depth * PRINT.half);
    ctx.scale(spot.width / units.percent, spot.depth / units.percent);
    for (const [x, y, width, height, color] of blocks) {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, width, height);
    }
    ctx.restore();
  }
}

/** 以浅虚线连接地下段，洞口横线按真实路幅和端点切向绘制。
 * @throws 画布操作失败时透传错误。
 */
function tunnels(f: Frame, dash: number): void {
  const { ctx, geometry, km, px } = f;
  for (const road of geometry.roads) {
    if (road.grade !== 'tunnel') {
      continue;
    }
    const line = road.points;
    ctx.setLineDash([dash, dash]);
    stroke(ctx, line, INK.tunnel, Math.max(PRINT.tunnelM / km, PRINT.edgePx / px));
    ctx.setLineDash([]);
    for (const [a, b] of [
      [line[0]!, line[1]!],
      [line.at(-1)!, line.at(-2)!],
    ] as const) {
      const span = distance(a, b);
      const normal = { x: (b.y - a.y) / span, y: (a.x - b.x) / span };
      const half = Math.max(road.physicalWidth * PRINT.half, PRINT.dashMin / px);
      stroke(
        ctx,
        [along(a, normal, -half), along(a, normal, half)],
        INK.border,
        Math.max(PRINT.portalM / km, PRINT.edgePx / px),
      );
    }
  }
}

/** 按层级统一描边再铺面，桥头共享接点，保留铁轨在桥下的连续性。
 * @throws 画布绘制失败时透传错误。
 */
function network(f: Frame): void {
  const { ctx, km, px, geometry } = f;
  const width = (road: PlanGeometry['roads'][number]): number =>
    Math.max(road.physicalWidth, PRINT.minimum[road.tier] / px);
  const rim = PRINT.edgePx / px;
  const ink = (tier: RoadTier): string => {
    if (tier === 'highway' && !f.roadsOnly) {
      return INK.trunk;
    }
    return INK.border;
  };
  const dash = Math.max(PRINT.dashM / km, PRINT.dashMin / px);
  const ground = geometry.roads.filter((r) => (r.grade ?? 'ground') === 'ground');
  for (const r of ground) {
    if (!f.roadsOnly && r.tier === 'arterial') {
      stroke(ctx, r.points, INK.buffer, PRINT.superblockM / km);
    }
  }
  for (const track of f.rail) {
    const w = Math.max(PRINT.railM / km, PRINT.railMin / px);
    stroke(ctx, track, INK.rail, w);
    ctx.setLineDash([PRINT.railTieM / km, PRINT.railTieM / km]);
    stroke(ctx, track, INK.ties, w * PRINT.half);
    ctx.setLineDash([]);
  }
  const draw = (roads: typeof ground, above: boolean): void => {
    for (const r of roads) {
      if (above) {
        stroke(ctx, r.points, INK.shadow, width(r) + (2 * PRINT.deckShadowM) / km);
      }
      stroke(ctx, r.points, ink(r.tier), width(r) + rim);
      if (r.note === STREET.tailNote) {
        disc(ctx, r.points.at(-1)!, HILL.terminalClearanceM / km + rim / 2, INK.border);
      }
    }
    for (const tier of PRINT.levels.slice().reverse()) {
      for (const r of roads) {
        if (r.tier !== tier) {
          continue;
        }
        let color: string = INK.roads[tier];
        if (
          tier === 'collector' &&
          (r.lanes ?? PRINT.defaultCollectorLanes) < PRINT.wideCollectorLanes
        ) {
          color = INK.roads.collectorTwoLane;
        }
        if (f.roadsOnly) {
          color = INK.border;
        }
        stroke(ctx, r.points, color, width(r));
        if (r.note === STREET.tailNote) {
          disc(ctx, r.points.at(-1)!, HILL.terminalClearanceM / km, color);
        }
      }
    }
    if (f.roadsOnly) {
      return;
    }
    for (const r of roads) {
      const pen = Math.max(PRINT.minPen / px, PRINT.medianM / km);
      if (r.tier === 'highway' || r.tier === 'arterial') {
        stroke(ctx, r.points, INK.median, pen);
      }
      if (
        r.tier === 'collector' &&
        (r.lanes ?? PRINT.defaultCollectorLanes) >= PRINT.wideCollectorLanes &&
        px > PRINT.detailAt
      ) {
        ctx.setLineDash([dash, dash]);
        stroke(ctx, r.points, INK.dash, Math.max(PRINT.minPen / px, PRINT.dashWidthM / km));
        ctx.setLineDash([]);
      }
    }
  };
  draw(ground, false);
  tunnels(f, dash);
  for (const j of geometry.junctions) {
    const paths = j.ramps.map((r) => r.points);
    if (j.ring) {
      paths.push(j.ring.points);
    }
    for (const line of paths) {
      stroke(ctx, line, ink('highway'), PRINT.rampM / km + rim);
    }
    if (f.roadsOnly) {
      continue;
    }
    for (const line of paths) {
      stroke(ctx, line, INK.roads.highway, PRINT.rampM / km);
    }
  }
  draw(
    geometry.roads.filter((r) => r.grade === 'elevated'),
    true,
  );
}

/** 仅给可见片区标注一次，超出边界或相互遮挡时舍弃小片区。
 * @throws 区域退化时透传错误。
 */
function names(f: Frame, unit: number): void {
  const { ctx, region, geometry } = f;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 ' + PRINT.label * unit + 'px ' + PRINT.font;
  const taken: P[] = [];
  for (const group of districtGroups(geometry.zones)) {
    const z = group
      .slice()
      .sort((a, b) => polygonInfo(b.polygon).area - polygonInfo(a.polygon).area)[0]!;
    const box = polygonInfo(z.polygon);
    const x0 = Math.max(box.minX, region.minX),
      x1 = Math.min(box.maxX, region.maxX);
    const y0 = Math.max(box.minY, region.minY),
      y1 = Math.min(box.maxY, region.maxY);
    if (x0 >= x1 || y0 >= y1) {
      continue;
    }
    const text = districtName(z);
    const w = Math.max(PRINT.labelWidth * unit, ctx.measureText(text).width);
    const h = PRINT.labelGap * unit;
    if ((x1 - x0) * (y1 - y0) < w * h * PRINT.labelVisibleRatio) {
      continue;
    }
    // 片区中心可能位于裁图外或落在主线立交上，优先在可见地块内避开主路。
    const candidates = PRINT.labelOffsets.flatMap((dy) =>
      PRINT.labelOffsets.map((dx) => ({
        x: (x0 + x1) / 2 + dx * (x1 - x0),
        y: (y0 + y1) / 2 + dy * (y1 - y0),
      })),
    );
    candidates.unshift(box.center);
    const p = candidates.find((q) => {
      if (
        q.x - w / 2 < region.minX ||
        q.x + w / 2 > region.maxX ||
        q.y - h < region.minY ||
        q.y + h > region.maxY ||
        taken.some((r) => Math.abs(q.x - r.x) < w && Math.abs(q.y - r.y) < h) ||
        f.wet(q) ||
        !pointInPolygon(q, z.polygon)
      ) {
        return false;
      }
      return !geometry.roads.some(
        (r) =>
          (r.tier === 'arterial' || r.tier === 'highway') &&
          r.points.some((v, i) => {
            if (!i) {
              return false;
            }
            const t = projectPoint(q, v, r.points[i - 1]!);
            return Math.abs(t.x - q.x) < w / 2 && Math.abs(t.y - q.y) < h / 2;
          }),
      );
    });
    if (!p) {
      continue;
    }
    ctx.strokeStyle = INK.paper;
    ctx.fillStyle = INK.ink;
    ctx.lineWidth = PRINT.labelHalo * unit;
    ctx.strokeText(text, p.x, p.y);
    ctx.fillText(text, p.x, p.y);
    taken.push(p);
  }
}

/** 图例的比例尺按当前视口重新换算，禁止把全图标尺直接贴到裁图上。
 * @throws 画布操作失败时透传错误。
 */
function legend(ctx: Context, pixelsPerM: number): void {
  const y = PRINT.page - PRINT.legendY;
  ctx.fillStyle = INK.ink;
  ctx.font = '500 ' + PRINT.legend + 'px ' + PRINT.font;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  for (const [i, tier] of PRINT.levels.entries()) {
    const x = PRINT.legendStart + i * PRINT.legendStep;
    const line = [
      { x, y },
      { x: x + PRINT.legendLine, y },
    ];
    const weight = PRINT.legendWeights[i]!;
    stroke(ctx, line, INK.border, weight + PRINT.edgePx * 2);
    stroke(ctx, line, INK.roads[tier], weight);
    if (i < 2) {
      stroke(ctx, line, INK.median, PRINT.edgePx * 2);
    }
    ctx.fillText(PRINT.titles[i]!, x + PRINT.legendOffset, y);
  }
  const rail = [
    { x: PRINT.railLegendX, y },
    { x: PRINT.railLegendX + PRINT.legendLine, y },
  ];
  stroke(ctx, rail, INK.rail, PRINT.legendWeights.at(-1)!);
  ctx.setLineDash([PRINT.dashM, PRINT.dashM]);
  stroke(ctx, rail, INK.ties, PRINT.scaleWidth);
  ctx.setLineDash([]);
  ctx.fillText('铁路', PRINT.railLegendX + PRINT.legendOffset, y);
  ctx.fillStyle = INK.park;
  ctx.fillRect(PRINT.parkLegendX, y - PRINT.parkIcon / 2, PRINT.parkIcon, PRINT.parkIcon);
  ctx.fillStyle = INK.ink;
  ctx.fillText('公园绿地', PRINT.parkLegendX + PRINT.labelGap, y);
  const step = PRINT.scaleSteps.find((n) => n * pixelsPerM < PRINT.scaleLimit);
  if (!step) {
    return;
  }
  const end = PRINT.scaleEnd,
    start = end - step * pixelsPerM;
  ctx.textAlign = 'right';
  ctx.fillText(step + ' m', start - PRINT.scaleLabel, y);
  stroke(
    ctx,
    [
      { x: start, y: y - PRINT.scaleHeight },
      { x: start, y },
      { x: end, y },
      { x: end, y: y - PRINT.scaleHeight },
    ],
    INK.ink,
    PRINT.scaleWidth,
  );
}

/**
 * 导出纯建筑总规。先派生完整几何再按分期过滤，局部图只改变相机，不重建街道。
 * @throws 非法裁切、原始栅格损坏或画布操作失败时抛出错误。
 */
export function renderArchitecturalPlan(ctx: Context, plan: MapPlan, options: PlanOptions): void {
  const { size, project } = options;
  const geometry = geometryAtPhase(plan, options.maxPhase);
  const region = regionSchema.parse(options.region ?? fullMap);
  const scale = size / PRINT.page;
  const w = region.maxX - region.minX,
    h = region.maxY - region.minY;
  const px =
    Math.min((PRINT.page - 2 * PRINT.margin) / w, (PRINT.page - PRINT.margin - PRINT.footer) / h) *
    scale;
  const km = metresPerUnit(plan);
  const geo = options.geojsonOverlay ?? project?.geojson;
  let relief: Relief | null = null;
  const roadsOnly = options.roadsOnly ?? false;
  if (!roadsOnly && project) {
    relief = buildRelief(project);
  }
  let mask = relief?.waterMask;
  if (!roadsOnly && !mask && project?.landscape?.survey?.waterMask) {
    mask = decodeWaterMask(project.landscape.survey.waterMask);
  }
  const wet = (p: P): boolean => {
    const u = p.x / units.side,
      v = p.y / units.side;
    if (mask) {
      const cell = (n: number): number =>
        Math.min(mask.side - 1, Math.max(0, Math.floor(n * mask.side)));
      return !!mask.cells[cell(v) * mask.side + cell(u)];
    }
    if (relief) {
      return isWet(relief, u, v, toMetres(relief, atUV(relief, u, v)));
    }
    return (
      geo?.polygons.some(
        (area) =>
          area.kind === 'water' &&
          area.rings.filter((ring) => pointInPolygon(p, ring)).length % 2 === 1,
      ) ?? false
    );
  };
  let rail: Line[] = [];
  if (!roadsOnly) {
    rail = railTracks(geometry, { geojson: geo ?? null });
  }
  const f = { ctx, geometry, region, px, km, rail, wet, roadsOnly };
  ctx.save();
  try {
    ctx.fillStyle = INK.paper;
    ctx.fillRect(0, 0, size, size);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.scale(scale, scale);
    if (!roadsOnly) {
      legend(ctx, px / km / scale);
    }
    ctx.translate(
      (PRINT.page - (w * px) / scale) / 2,
      (PRINT.page - PRINT.footer + PRINT.margin - (h * px) / scale) / 2,
    );
    ctx.scale(px / scale, px / scale);
    ctx.translate(-region.minX, -region.minY);
    ctx.beginPath();
    ctx.rect(region.minX, region.minY, w, h);
    ctx.clip();
    if (!roadsOnly) {
      landscape(f, relief, mask, geo);
      blocks(f);
      facilities(f);
    }
    network(f);
    if (!roadsOnly) {
      names(f, scale / px);
    }
  } finally {
    ctx.restore();
  }
}
