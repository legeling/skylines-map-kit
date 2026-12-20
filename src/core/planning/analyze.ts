import { z } from 'zod';
import type { GeoJsonLine, Point2D, OutsideConnection, GameVersion } from '../../types/planner';
import type { Project } from '../schema';
import { pngBytes } from '../protocol/png';
import {
  base64ToBytes,
  decodeWaterMask,
  describeWindDirection,
  type ResourceSurvey,
  type WindSurvey,
  type TileSurvey,
} from '../survey';
import { decodeHeight } from '../terrain/height-png';
import { probeAt } from '../terrain/analysis';
import type { Relief } from '../terrain/grid';

export const units = Object.freeze({
  side: 1000,
  metresPerKm: 1000,
  percent: 100,
});
const surveyRules = Object.freeze({
  divisions: 5,
  primeFlatPct: 70,
  primeWaterPct: 8,
  waterPct: 50,
  hillyPct: 35,
  highIntensity: 128,
  maxClusters: 5,
  corridorsPerTransport: 5,
  cs1Tiles: 9,
  cs2Tiles: 23,
});
export const fullMap = Object.freeze({
  minX: 0,
  minY: 0,
  maxX: units.side,
  maxY: units.side,
});
const coordinate = z.number().min(0).max(units.side);
export const regionSchema = z
  .strictObject({
    minX: coordinate,
    maxX: coordinate,
    minY: coordinate,
    maxY: coordinate,
  })
  .refine((r) => r.minX < r.maxX && r.minY < r.maxY, '区域需从左上到右下且面积非零');
export type Region = z.infer<typeof regionSchema>;
export const channels = Object.freeze(['fertile', 'ore', 'oil', 'fish'] as const);
export type Channel = (typeof channels)[number];
type ChannelData = Partial<Record<Channel, Uint8Array>>;
export interface SurveyData {
  relief: Relief | null;
  spanM: number;
  hasWater: boolean;
  side: number;
  resourceSide: number;
  available: Channel[];
  data: ChannelData;
  unknowns: string[];
}
type Elevation = {
  minM: number | null;
  maxM: number | null;
  meanM: number | null;
};
type Land = {
  flatPct: number | null;
  inclinePct: number | null;
  steepPct: number | null;
  waterPct: number | null;
};
export type LandSummary = Land & Elevation;
type Resources = Partial<Record<Channel, ReturnType<typeof hotspots>>> & {
  totals: ResourceSurvey['totals'] | null;
};
type TransportStats = {
  segments: number;
  lengthM: number;
  elevated: number;
  tunnels: number;
};
type Corridor = {
  transport: 'road' | 'rail';
  start: Point2D;
  end: Point2D;
  lengthM: number;
  segments: number;
};
export interface MapAnalysis {
  mapId: string | null;
  gameVersion: GameVersion;
  mapSizeKm: number;
  terrainLabel: string;
  hasElevation: boolean;
  hasWaterMask: boolean;
  region: Region;
  elevation: 'unknown' | (Elevation & { seaLevelM: number | null });
  landSummary: Land;
  sectors: (LandSummary & { id: string; cx: number; cy: number; suitability: string })[];
  wind: (Omit<WindSurvey, 'samples' | 'side'> & { downwind: string }) | null;
  resources: Resources | null;
  existingNetwork: {
    byTransport: Record<'road' | 'rail' | 'navigation' | 'air', TransportStats>;
    corridors: Corridor[];
    corridorBasis: string;
    connections: (OutsideConnection & { direction: string })[];
  };
  tiles: TileSurvey;
  unknowns: string[];
}

/**
 * 解码原始 PNG，仅采用经过米制标定的高程。掩膜与统一水位互斥，避免水位覆盖多级河湖。
 * @throws 高度图或水域掩膜损坏时抛出解码错误。
 */
export function buildRelief(project: Project): Relief | null {
  if (project.terrainMode !== 'height' || !project.terrain) {
    return null;
  }
  const grid = decodeHeight(pngBytes(project.terrain));
  if (!project.elevation) {
    return null;
  }

  const meta = project.landscape;
  const relief: Relief = {
    ...grid,
    ...project.elevation,
    waterSurface: meta?.survey?.waterSurface ?? meta?.waterSurface,
  };
  if (meta?.survey?.waterMask) {
    relief.waterMask = decodeWaterMask(meta.survey.waterMask);
  } else if (meta?.waterM !== undefined) {
    relief.waterM = meta.waterM;
  }
  return relief;
}

/**
 * 为一次勘测或体检解码一次栅格，区分未测量、按水位估算和实测空值。
 * @throws 原始栅格损坏时抛出解码错误。
 */
export function surveyData(project: Project): SurveyData {
  const relief = buildRelief(project);
  const resources = project.landscape?.survey?.resources;
  const data: ChannelData = {};
  const unknowns: string[] = [];
  if (!relief) {
    unknowns.push('无实测高程，无法核验海拔与坡度');
  }
  if (!relief?.waterMask && relief?.waterM === undefined) {
    unknowns.push('无水域掩膜或水位，无法核验水域与跨水长度');
  }
  for (const key of channels) {
    const encoded = resources?.[key];
    if (encoded) {
      data[key] = base64ToBytes(encoded);
    }
  }
  const available = channels.filter((key) => data[key]);
  if (!available.length) {
    unknowns.push('无自然资源分布');
  } else if (available.length < channels.length) {
    unknowns.push('缺少资源通道 ' + channels.filter((key) => !data[key]).join('、'));
  }

  return {
    relief,
    spanM: project.plan.mapSizeKm * units.metresPerKm,
    hasWater: !!relief?.waterMask || relief?.waterM !== undefined,
    side: Math.max(relief?.side ?? 0, relief?.waterMask?.side ?? 0),
    resourceSide: resources?.side ?? 0,
    available,
    data,
    unknowns,
  };
}

/**
 * 按面积加权汇总原始坡度分类。缺水资料时保留实测坡度，水量单独置空。
 * @throws 无，调用方提供已解码的栅格。
 */
export class LandSamples {
  private weight = 0;
  private sum = 0;
  private low = Infinity;
  private high = -Infinity;
  private counts = {
    flat: 0,
    incline: 0,
    steep: 0,
    water: 0,
  };

  add(sample: ReturnType<typeof probeAt>, weight: number): void {
    this.weight += weight;
    this.sum += sample.height * weight;
    this.low = Math.min(this.low, sample.height);
    this.high = Math.max(this.high, sample.height);
    this.counts[sample.kind] += weight;
  }

  summary(hasWater: boolean): LandSummary {
    const pct = (value: number): number | null => {
      if (!this.weight) {
        return null;
      }
      return (value / this.weight) * units.percent;
    };
    let waterPct = null;
    if (hasWater) {
      waterPct = pct(this.counts.water);
    }
    let minM = null;
    let maxM = null;
    let meanM = null;
    if (this.weight) {
      minM = this.low;
      maxM = this.high;
      meanM = this.sum / this.weight;
    }
    return {
      flatPct: pct(this.counts.flat),
      inclinePct: pct(this.counts.incline),
      steepPct: pct(this.counts.steep),
      waterPct,
      minM,
      maxM,
      meanM,
    };
  }
}

/**
 * 对齐栅格边界并裁切首尾像元，局部查询小于单个像元时仍保留一个区间。
 * @throws 无，区域已通过坐标校验。
 */
export function cuts(min: number, max: number, side: number): number[] {
  const values = [min];
  const step = units.side / side;
  for (let i = Math.floor(min / step) + 1; i * step < max; i++) {
    values.push(i * step);
  }
  values.push(max);
  return values;
}

/**
 * 在区块内逐行扫描，边界像元按实际覆盖面积计入分块和区域总计。
 * @throws 无，缺高程时不采样。
 */
function sampleSector(context: SurveyData, region: Region, total: LandSamples): LandSummary {
  const local = new LandSamples();
  const { relief, spanM, side, hasWater } = context;
  if (!relief) {
    return local.summary(hasWater);
  }
  const xs = cuts(region.minX, region.maxX, side);
  const ys = cuts(region.minY, region.maxY, side);
  for (let j = 1; j < ys.length; j++) {
    const v = (Math.floor(((ys[j - 1]! + ys[j]!) * side) / (2 * units.side)) + 0.5) / side;
    const dy = ys[j]! - ys[j - 1]!;
    for (let i = 1; i < xs.length; i++) {
      const u = (Math.floor(((xs[i - 1]! + xs[i]!) * side) / (2 * units.side)) + 0.5) / side;
      const weight = dy * (xs[i]! - xs[i - 1]!);
      const sample = probeAt(relief, spanM, u, v);
      local.add(sample, weight);
      total.add(sample, weight);
    }
  }
  return local.summary(hasWater);
}

/**
 * 根据实测占比筛选候选用地，未知水况时不推荐优选平地。
 * @throws 无。
 */
function suitability(stats: ReturnType<LandSamples['summary']>): string {
  const { flatPct, waterPct, steepPct } = stats;
  if (flatPct === null || steepPct === null || waterPct === null) {
    return 'unknown';
  }
  if (waterPct >= surveyRules.waterPct) {
    return 'water';
  }
  if (steepPct > surveyRules.hillyPct) {
    return 'hilly';
  }
  if (flatPct >= surveyRules.primeFlatPct && waterPct <= surveyRules.primeWaterPct) {
    return 'prime';
  }
  return 'buildable';
}

/**
 * 用四邻域归并高强度像元，按覆盖面积排序，簇中心按区内实际覆盖面积加权。
 * @throws 无，通道长度由调查协议校验。
 */
function hotspots(
  data: Uint8Array,
  side: number,
  region: Region,
): { coveragePct: number; hotspots: (Point2D & { coveragePct: number })[] } {
  const step = units.side / side;
  const area = (region.maxX - region.minX) * (region.maxY - region.minY);
  const pending = new Map<number, { x: number; y: number; weight: number }>();
  let covered = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i]! < surveyRules.highIntensity) {
      continue;
    }
    const x = (i % side) * step;
    const y = Math.floor(i / side) * step;
    const left = Math.max(x, region.minX);
    const right = Math.min(x + step, region.maxX);
    const top = Math.max(y, region.minY);
    const bottom = Math.min(y + step, region.maxY);
    if (right <= left || bottom <= top) {
      continue;
    }
    const weight = (right - left) * (bottom - top);
    covered += weight;
    pending.set(i, {
      x: (left + right) / 2,
      y: (top + bottom) / 2,
      weight,
    });
  }

  const clusters = [];
  for (const seed of pending.keys()) {
    const stack = [seed];
    let x = 0;
    let y = 0;
    let weight = 0;
    while (stack.length) {
      const i = stack.pop()!;
      const cell = pending.get(i);
      if (!cell) {
        continue;
      }
      pending.delete(i);
      weight += cell.weight;
      x += cell.x * cell.weight;
      y += cell.y * cell.weight;
      stack.push(i - side, i + side);
      if (i % side > 0) {
        stack.push(i - 1);
      }
      if (i % side < side - 1) {
        stack.push(i + 1);
      }
    }
    clusters.push({
      x: x / weight,
      y: y / weight,
      coveragePct: (weight / area) * units.percent,
    });
  }
  return {
    coveragePct: (covered / area) * units.percent,
    hotspots: clusters
      .sort((a, b) => b.coveragePct - a.coveragePct)
      .slice(0, surveyRules.maxClusters),
  };
}

/**
 * 提取区域热点。原档资源总量始终指全图，不能用量化强度代替原档储量。
 * @throws 无。
 */
function resourceSummary(project: Project, data: SurveyData, region: Region): Resources | null {
  const survey = project.landscape?.survey?.resources;
  if (!survey) {
    return null;
  }
  const result: Partial<Record<Channel, ReturnType<typeof hotspots>>> = {};
  for (const key of data.available) {
    result[key] = hotspots(data.data[key]!, survey.side, region);
  }
  return {
    ...result,
    totals: survey.totals ?? null,
  };
}

/**
 * 未标交通方式的旧公路线按道路计，排除共享 road 图层的铁路线与步道。
 * @throws 无。
 */
export function isRoad(line: GeoJsonLine): boolean {
  return line.transport === 'road' || (!line.transport && line.kind === 'road');
}

/**
 * 沿度数为二的端点延伸同类线路。遇到分岔停止，避免自行推断干线走向。
 * @throws 无，闭环由未访问线段集合保证终止。
 */
function mainCorridors(lines: Corridor[]): Corridor[] {
  const index = new Map<string, Corridor[]>();
  const key = (line: Corridor, p: Point2D): string => [line.transport, p.x, p.y].join('/');
  for (const line of lines) {
    for (const p of [line.start, line.end]) {
      const id = key(line, p);
      const edges = index.get(id) ?? [];
      edges.push(line);
      index.set(id, edges);
    }
  }
  const unseen = new Set(lines);
  const merged: Corridor[] = [];
  for (const line of unseen) {
    unseen.delete(line);
    const chain = { ...line };
    for (const end of ['start', 'end'] as const) {
      let edges = index.get(key(chain, chain[end]))!;
      while (edges.length === 2) {
        const next = edges.find((edge) => unseen.has(edge));
        if (!next) {
          break;
        }
        unseen.delete(next);
        const id = key(chain, chain[end]);
        chain[end] = next.start;
        if (key(next, next.start) === id) {
          chain[end] = next.end;
        }
        chain.lengthM += next.lengthM;
        chain.segments++;
        edges = index.get(key(chain, chain[end]))!;
      }
    }
    merged.push(chain);
  }
  return ['road', 'rail'].flatMap((mode) =>
    merged
      .filter((c) => c.transport === mode)
      .sort((a, b) => b.lengthM - a.lengthM)
      .slice(0, surveyRules.corridorsPerTransport),
  );
}

/**
 * 汇总原始线要素。协议没有公路等级，按长度列出公路与铁路主走廊候选。
 * @throws 无。
 */
function networkSummary(project: Project): MapAnalysis['existingNetwork'] {
  const empty = (): TransportStats => ({
    segments: 0,
    lengthM: 0,
    elevated: 0,
    tunnels: 0,
  });
  const byTransport = {
    road: empty(),
    rail: empty(),
    air: empty(),
    navigation: empty(),
  };
  const corridors: Corridor[] = [];
  const scale = (project.plan.mapSizeKm * units.metresPerKm) / units.side;
  for (const line of project.geojson?.lines ?? []) {
    let mode = line.transport;
    if (isRoad(line)) {
      mode = 'road';
    }
    if (!mode || mode === 'path') {
      continue;
    }
    const stats = byTransport[mode];
    stats.segments++;
    stats.elevated += Number(line.structure === 'elevated');
    stats.tunnels += Number(line.structure === 'tunnel');
    let lengthM = 0;
    for (let i = 1; i < line.points.length; i++) {
      const a = line.points[i - 1]!;
      const b = line.points[i]!;
      lengthM += Math.hypot(b.x - a.x, b.y - a.y) * scale;
    }
    stats.lengthM += lengthM;
    if (mode === 'road' || mode === 'rail') {
      corridors.push({
        transport: mode,
        start: line.points[0]!,
        end: line.points[line.points.length - 1]!,
        lengthM,
        segments: 1,
      });
    }
  }
  const connections = (project.geojson?.connections ?? []).map((c) => ({
    ...c,
    direction: describeWindDirection(
      c.position.x - units.side / 2,
      units.side / 2 - c.position.y,
    ).prevailingTo.replace('吹向', ''),
  }));
  return {
    byTransport,
    corridors: mainCorridors(corridors),
    corridorBasis: '沿无分岔端点合并后按长度排序。原始公路未标等级，高速走廊需复核。',
    connections,
  };
}

/**
 * 补充体检与勘测共有的缺测项，按水位估测时明确原始掩膜未提供。
 * @throws 无。
 */
export function surveyUnknowns(project: Project, data: SurveyData): string[] {
  const unknowns = [...data.unknowns];
  if (!project.landscape?.survey?.wind) {
    unknowns.push('无风场数据，无法核验下风向影响');
  }
  if (data.hasWater && !data.relief?.waterMask) {
    unknowns.push('无原始水域掩膜，水域仅按统一水位估算');
  }
  return unknowns;
}

/**
 * 复用风场契约的微风判定和八方位，将下风侧转换成图上坐标提示。
 * @throws 无，微风时不指定下风区。
 */
function downwindHint(meanX: number, meanZ: number): string {
  const direction = describeWindDirection(meanX, meanZ).prevailingTo;
  const axes: string[] = [];
  if (direction.includes('东')) {
    axes.push('x 增大');
  } else if (direction.includes('西')) {
    axes.push('x 减小');
  }
  if (direction.includes('南')) {
    axes.push('y 增大');
  } else if (direction.includes('北')) {
    axes.push('y 减小');
  }
  if (!axes.length) {
    return direction;
  }
  return direction + '，下风侧为' + axes.join('、') + '的区域';
}

/**
 * 对全图或指定矩形分块勘测。风场、既有路网、资源总量和地块保留全图语义。
 * @throws 区域非法或原始栅格损坏时抛出错误。
 */
export function analyzeMap(project: Project, region: Region = fullMap): MapAnalysis {
  regionSchema.parse(region);
  const context = surveyData(project);
  const survey = project.landscape?.survey;
  const { gameVersion, mapSizeKm } = project.plan;
  const total = new LandSamples();
  const sectors = [];
  const n = surveyRules.divisions;
  const width = (region.maxX - region.minX) / n;
  const height = (region.maxY - region.minY) / n;
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const minX = region.minX + col * width;
      const minY = region.minY + row * height;
      const stats = sampleSector(
        context,
        {
          minX,
          minY,
          maxX: minX + width,
          maxY: minY + height,
        },
        total,
      );
      sectors.push({
        id: `R${row + 1}C${col + 1}`,
        cx: minX + width / 2,
        cy: minY + height / 2,
        ...stats,
        suitability: suitability(stats),
      });
    }
  }

  const { minM, maxM, meanM, ...landSummary } = total.summary(context.hasWater);
  let elevation: MapAnalysis['elevation'] = 'unknown';
  if (context.relief) {
    elevation = {
      minM,
      maxM,
      meanM,
      seaLevelM: survey?.seaLevelM ?? project.landscape?.waterM ?? null,
    };
  }

  let wind = null;
  if (survey?.wind) {
    const { prevailingFrom, prevailingTo, meanX, meanZ } = survey.wind;
    wind = {
      prevailingFrom,
      prevailingTo,
      meanX,
      meanZ,
      downwind: downwindHint(meanX, meanZ),
    };
  }
  let gridSide: number = surveyRules.cs2Tiles;
  if (gameVersion === 'cs1') {
    gridSide = surveyRules.cs1Tiles;
  }
  return {
    mapId: project.mapId ?? null,
    gameVersion,
    mapSizeKm,
    terrainLabel: project.terrainLabel,
    hasElevation: !!context.relief,
    hasWaterMask: !!context.relief?.waterMask,
    region,
    elevation,
    landSummary,
    sectors,
    wind,
    resources: resourceSummary(project, context, region),
    existingNetwork: networkSummary(project),
    tiles: survey?.tiles ?? {
      gridSide,
      total: gridSide ** 2,
    },
    unknowns: surveyUnknowns(project, context),
  };
}
