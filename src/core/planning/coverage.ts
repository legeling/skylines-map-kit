import type { Point2D, ZoneCategory, ZoneFeature } from '../../types/planner';
import type { Project } from '../schema';
import { probeAt } from '../terrain/analysis';
import { validPath } from '../plan-geometry';
import { surveyData, units, type Channel, type Region, type SurveyData } from './analyze';
import { polygonInfo, spans } from './probe';

const grid = Object.freeze({
  side: 256,
  minGapCells: 4,
  green: 1,
  developed: 2,
  // 与 analyze.ts 的 surveyRules.highIntensity 保持一致。
  highIntensity: 128,
});
export const lattice = Object.freeze({
  side: grid.side,
  count: grid.side ** 2,
  step: units.side / grid.side,
});
export const specializations = Object.freeze({
  oil: 'oil',
  ore: 'ore',
  agriculture: 'fertile',
} as const);

export interface CoverageGap {
  id: string;
  areaKm2: number;
  center: Point2D;
  bounds: Region;
}
export interface DevelopmentMetrics {
  buildableAreaKm2: number;
  developedAreaKm2: number;
  greenAreaKm2: number;
  unassignedAreaKm2: number;
  /** 范围外未被建设占用的自然面积，含山水和绿地。 */
  outsideDevelopmentKm2: number;
  uncoveredBuildable: CoverageGap[];
}
export interface CoverageMetrics {
  developmentMetrics?: DevelopmentMetrics;
  buildableAreaKm2: number | null;
  buildableCoveragePct: number | null;
  developedCoveragePct: number | null;
  greenCoveragePct: number | null;
  uncoveredBuildable: CoverageGap[];
  unknowns: string[];
}

/**
 * 将资源专精用地映射至勘测通道，其他类别不参与资源竞争。
 * @throws 无。
 */
export function resourceChannel(category: ZoneCategory): Channel | undefined {
  if (category === 'oil' || category === 'ore' || category === 'agriculture') {
    return specializations[category];
  }
  return undefined;
}

/**
 * 判定资源格是否达到勘测报告的热点强度。
 * @throws 无。
 */
export function isHot(strength: number): boolean {
  return strength >= grid.highIntensity;
}

/**
 * 区分绿地与建设用地，供并集统计和道路可达性共用。
 * @throws 无。
 */
export function isGreen(category: ZoneCategory): boolean {
  return category === 'park' || category === 'forestry';
}

/**
 * 将规划格的一维行列号转换为中心坐标。
 * @throws 无。
 */
export function cellCenter(axis: number): number {
  return (axis + 0.5) * lattice.step;
}

/**
 * 构造可建陆地掩膜，直接读取原始水域和坡度分类，缺乏依据时不推定为平地。
 * @throws 无，缺测返回空值。
 */
export function buildableMask(data: SurveyData): Uint8Array | null {
  return terrainMask(data, false);
}

/**
 * 生态用地只排除水域。建设覆盖率仍由独立的可建掩膜统计。
 * @throws 无，数据不全时返回空值。
 */
export function landMask(data: SurveyData): Uint8Array | null {
  return terrainMask(data, true);
}

/**
 * 两种掩膜使用同一套格心采样，避免山脚与水边产生半格偏移。
 * @throws 无。
 */
function terrainMask(data: SurveyData, includeSlopes: boolean): Uint8Array | null {
  if (!data.relief || !data.hasWater) {
    return null;
  }
  const mask = new Uint8Array(lattice.count);
  for (let i = 0; i < mask.length; i++) {
    const u = cellCenter(i % grid.side) / units.side;
    const v = cellCenter(Math.floor(i / grid.side)) / units.side;
    const { kind } = probeAt(data.relief, data.spanM, u, v);
    if (includeSlopes) {
      mask[i] = Number(kind !== 'water');
    } else {
      mask[i] = Number(kind === 'flat' || kind === 'incline');
    }
  }
  return mask;
}

/**
 * 按格心与多边形扫描线交点填充，左闭右开使共边只计一次。
 * @throws 面积退化时抛出错误，调用前须验证多边形。
 */
export function paintCells(polygon: Point2D[], visit: (index: number) => void): void {
  const info = polygonInfo(polygon);
  const first = (n: number): number => Math.ceil(n / lattice.step - 0.5);
  for (let y = first(info.minY); y < first(info.maxY); y++) {
    const edges = spans(polygon, cellCenter(y));
    for (let i = 1; i < edges.length; i += 2) {
      const end = first(edges[i]!);
      for (let x = first(edges[i - 1]!); x < end; x++) {
        visit(y * grid.side + x);
      }
    }
  }
}

/**
 * 按所有开发组团的并集标记格心。未声明范围的工程沿用全图统计。
 * @throws 开发边界退化时抛出错误。
 */
export function developmentMask(areas: Project['developmentAreas']): Uint8Array | undefined {
  if (!areas) {
    return undefined;
  }
  const mask = new Uint8Array(lattice.count);
  for (const area of areas) {
    paintCells(area.polygon, (i) => {
      mask[i] = 1;
    });
  }
  return mask;
}

/**
 * 枚举四邻域，显式阻止一行末格与下一行首格相连。
 * @throws 无。
 */
export function neighbors(i: number): number[] {
  const cells: number[] = [];
  if (i % grid.side > 0) {
    cells.push(i - 1);
  }
  if (i % grid.side < grid.side - 1) {
    cells.push(i + 1);
  }
  if (i >= grid.side) {
    cells.push(i - grid.side);
  }
  if (i < lattice.count - grid.side) {
    cells.push(i + grid.side);
  }
  return cells;
}

/**
 * 用四邻域广度优先遍历同标签连通块；访问标记由调用方复用。
 * @throws 无。
 */
export function flood(labels: Uint8Array | Int32Array, start: number, seen: Uint8Array): number[] {
  const cells = [start];
  seen[start] = 1;
  for (let k = 0; k < cells.length; k++) {
    for (const next of neighbors(cells[k]!)) {
      if (!seen[next] && labels[next] === labels[start]) {
        seen[next] = 1;
        cells.push(next);
      }
    }
  }
  return cells;
}

/**
 * 汇总缺口面积、格心质心及外包矩形。凹形缺口选距质心最近的内部格供定位。
 * @throws 无。
 */
function gaps(open: Uint8Array, cellArea: number): CoverageGap[] {
  const seen = new Uint8Array(open.length);
  const result: CoverageGap[] = [];
  for (let i = 0; i < open.length; i++) {
    if (!open[i] || seen[i]) {
      continue;
    }
    const cells = flood(open, i, seen);
    if (cells.length < grid.minGapCells) {
      continue;
    }
    let sx = 0;
    let sy = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = 0;
    let maxY = 0;
    for (const cell of cells) {
      const x = cell % grid.side;
      const y = Math.floor(cell / grid.side);
      sx += cellCenter(x);
      sy += cellCenter(y);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + 1);
      maxY = Math.max(maxY, y + 1);
    }
    const center = {
      x: sx / cells.length,
      y: sy / cells.length,
    };
    const index =
      Math.floor(center.y / lattice.step) * grid.side + Math.floor(center.x / lattice.step);
    if (!cells.includes(index)) {
      const distance = (k: number): number =>
        (cellCenter(k % grid.side) - center.x) ** 2 +
        (cellCenter(Math.floor(k / grid.side)) - center.y) ** 2;
      const best = cells.reduce((a, b) => {
        if (distance(b) < distance(a)) {
          return b;
        }
        return a;
      });
      center.x = cellCenter(best % grid.side);
      center.y = cellCenter(Math.floor(best / grid.side));
    }
    result.push({
      id: 'gap-' + i,
      areaKm2: cells.length * cellArea,
      center,
      bounds: {
        minX: minX * lattice.step,
        minY: minY * lattice.step,
        maxX: maxX * lattice.step,
        maxY: maxY * lattice.step,
      },
    });
  }
  return result.sort((a, b) => b.areaKm2 - a.areaKm2);
}

/**
 * 对已校准的掩膜和有效分区计算并集。建设用地优先，重叠绿地不能重复贡献面积。
 * @throws 无，无可建格时分母不存在，百分比返回空值。
 */
export function measureCoverage(
  mask: Uint8Array | null,
  zones: ZoneFeature[],
  spanM: number,
  areas?: Project['developmentAreas'],
): CoverageMetrics {
  const result: CoverageMetrics = {
    buildableAreaKm2: null,
    buildableCoveragePct: null,
    developedCoveragePct: null,
    greenCoveragePct: null,
    uncoveredBuildable: [],
    unknowns: [],
  };
  if (!mask) {
    result.unknowns.push('缺少实测高程或水域依据，无法计算可建陆地覆盖率');
    return result;
  }
  const coverage = new Uint8Array(mask.length);
  for (const zone of zones) {
    if (!validPath(zone.polygon, true)) {
      continue;
    }
    let value: number = grid.developed;
    if (isGreen(zone.category)) {
      value = grid.green;
    }
    paintCells(zone.polygon, (i) => {
      coverage[i] = Math.max(value, coverage[i]!);
    });
  }
  const open = mask.slice();
  let total = 0;
  let developed = 0;
  let green = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) {
      continue;
    }
    total++;
    if (coverage[i]) {
      open[i] = 0;
    }
    developed += Number(coverage[i] === grid.developed);
    green += Number(coverage[i] === grid.green);
  }
  const area = (spanM / units.metresPerKm / grid.side) ** 2;
  const scope = developmentMask(areas);
  if (scope) {
    let buildable = 0;
    let built = 0;
    let parks = 0;
    let natural = 0;
    const missing = open.slice();
    for (let i = 0; i < scope.length; i++) {
      if (!scope[i]) {
        natural += Number(coverage[i] !== grid.developed);
        missing[i] = 0;
      } else if (mask[i]) {
        buildable++;
        built += Number(coverage[i] === grid.developed);
        parks += Number(coverage[i] === grid.green);
      }
    }
    result.developmentMetrics = {
      buildableAreaKm2: buildable * area,
      developedAreaKm2: built * area,
      greenAreaKm2: parks * area,
      unassignedAreaKm2: (buildable - built - parks) * area,
      outsideDevelopmentKm2: natural * area,
      uncoveredBuildable: gaps(missing, area),
    };
  }
  result.buildableAreaKm2 = total * area;
  if (!total) {
    result.unknowns.push('未检测到可建陆地，覆盖率无有效分母');
    return result;
  }
  result.buildableCoveragePct = ((developed + green) * units.percent) / total;
  result.developedCoveragePct = (developed * units.percent) / total;
  result.greenCoveragePct = (green * units.percent) / total;
  result.uncoveredBuildable = gaps(open, area);
  return result;
}

/**
 * 在统一规划栅格上计算工程原始分区的可建面积与未规划缺口。
 * @throws 高程或勘测栅格损坏时抛出解码错误。
 */
export function analyzeCoverage(project: Project): CoverageMetrics {
  const data = surveyData(project);
  return measureCoverage(
    buildableMask(data),
    project.plan.zones,
    data.spanM,
    project.developmentAreas,
  );
}
