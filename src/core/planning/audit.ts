import { z } from 'zod';
import { GAME_GRID, metresPerUnit } from '../scale';
import { measureNativeAlignment } from './native-roads';
import { derivePlanGeometry, type DerivedRoad } from '../plan-geometry';
import type { Junction } from '../interchanges';
import { placeAsset } from '../assets';
import type { Point2D, RoadFeature, ZoneFeature, ZoneCategory } from '../../types/planner';
import { pointInPolygon, projectPoint } from '../geometry-edit';
import { isWet, atUV, toMetres } from '../terrain/grid';
import {
  buildableMask,
  neighbors,
  flood,
  isGreen,
  isHot,
  lattice,
  measureCoverage,
  resourceChannel,
  specializations,
  type CoverageMetrics,
} from './coverage';
import type { Project } from '../schema';
import { cuts, isRoad, surveyData, surveyUnknowns, units, type SurveyData } from './analyze';
import {
  intersection,
  measureLand,
  measureRoute,
  nearestRoad,
  polygonInfo,
  scanPolygon,
  spans,
  type PolygonInfo,
} from './probe';
import { describeWindDirection, type WindSurvey } from '../survey';

const FRONTAGE = Object.freeze({
  urban: new Set<ZoneCategory>([
    'residential_low',
    'residential_medium',
    'residential_high',
    'mixed_use',
    'commercial',
    'office',
    'industrial',
  ]),
  maxSide: 4096,
  urbanShare: 0.5,
  sparseM: 1500,
  minAreaKm2: 0.25,
  minPct: 45,
  half: 0.5,
});

interface FrontageMetrics {
  urbanZonablePct: number | null;
  medianTileStreetM: number | null;
  sparseUrbanTiles: number;
}

const WATERWAY = Object.freeze({
  maxPortNavGapM: 350,
});

const limits = Object.freeze({
  waterPct: 8,
  parkWaterPct: 35,
  slopeWarningPct: 20,
  slopeErrorPct: 35,
  overlapPct: 15,
  overlapRows: 128,
  roadWarningPct: 10,
  roadErrorPct: 25,
  maxGradePct: 22,
  highwayAccess: 25,
  interchangeAccess: 20,
  windRange: 300,
  windDanger: 120,
  windAlignment: Math.SQRT1_2,
  precision: 2,
  areaPrecision: 4,
  grading: /填海|围垦|平坡|平整|台地|运河|改地|terraform|reclaim/i,
  structures: /隧道|高架|盘山|桥|跨江|tunnel|viaduct|bridge/i,
  crossing: /桥|跨江|隧道|bridge|tunnel/i,
});
const master = Object.freeze({
  minCoverage: 75,
  goalCoverage: 85,
  minDeveloped: 35,
  minResourcePct: 20,
  hotspotAreaPct: 1,
  plumeHalfWidth: 18,
  plumeSpread: 0.15,
  windComponents: 2,
  accessGap: lattice.step / 2,
  minTransit: 2,
  shoreLength: 8,
  pollution: new Set<ZoneCategory>(['industrial', 'oil', 'power']),
  sensitive: new Set<ZoneCategory>([
    'residential_low',
    'residential_medium',
    'residential_high',
    'mixed_use',
    'university',
  ]),
  housing: ['residential_low', 'residential_medium', 'residential_high'] as const,
  cs1Housing: ['residential_low', 'residential_high'] as const,
  utilities: ['power', 'water_supply', 'sewage'] as const,
  facilities: ['airport', 'university', 'rail_hub'] as const,
});
export const auditModeSchema = z.enum(['default', 'masterplan']);
export const terraformingSchema = z.enum(['conservative', 'active']);
export interface AuditOptions {
  mode?: z.infer<typeof auditModeSchema>;
  terraforming?: z.infer<typeof terraformingSchema>;
}
export interface AuditFinding {
  severity: 'error' | 'advisory' | 'warning';
  category: string;
  featureId?: string;
  featureName?: string;
  position?: Point2D;
  message: string;
  measured?: Record<string, number | string | null>;
}
export interface AuditReport {
  summary: {
    errors: number;
    advisories: number;
    warnings: number;
    unknowns: number;
    passed: boolean;
  };
  metrics: {
    coverage?: CoverageMetrics;
    frontage?: FrontageMetrics;
    zones: number;
    roads: number;
    interchanges: number;
    roadLengthM: number;
    overWaterM: number | null;
    crossings: { featureId: string; overWaterM: number }[] | null;
    steepM: number | null;
    components: number;
  };
  findings: AuditFinding[];
  unknowns: string[];
}
type District = PolygonInfo & { zone: ZoneFeature };
type Feature = Pick<ZoneFeature, 'id' | 'name'>;

/**
 * 统一记录检查对象与实测位置，方便复核图定位。
 * @throws 无。
 */
function finding(
  feature: Feature,
  position: Point2D,
  severity: AuditFinding['severity'],
  category: string,
  message: string,
  measured?: AuditFinding['measured'],
): AuditFinding {
  return {
    severity,
    category,
    featureId: feature.id,
    featureName: feature.name,
    position,
    message,
    measured,
  };
}

/**
 * 分开核算水域和陡坡，改地许可只改变严重程度，保留实测面积与比例。
 * @throws 无，缺测项由统一调查上下文记录。
 */
function checkLand(d: District, data: SurveyData, active: boolean, out: AuditFinding[]): void {
  const { zone, center } = d;
  const { waterPct, steepPct, areaKm2 } = measureLand(data, d);
  const grading = active || limits.grading.test(zone.note ?? '');
  const park = zone.category === 'park';
  let waterLimit: number = limits.waterPct;
  let severity: AuditFinding['severity'] = 'error';
  if (park) {
    waterLimit = limits.parkWaterPct;
    severity = 'warning';
  }
  if (grading) {
    severity = 'advisory';
  }
  if (waterPct !== null && waterPct > waterLimit) {
    const waterKm2 = (areaKm2 * waterPct) / units.percent;
    let action = '核验滨水边界';
    if (grading) {
      action = '需填海或调整水系';
    }
    out.push(
      finding(
        zone,
        center,
        severity,
        'zone_water',
        `水域占 ${waterPct.toFixed(limits.precision)}%，${action} ${waterKm2.toFixed(limits.areaPrecision)} km²`,
        {
          waterPct,
          waterKm2,
        },
      ),
    );
  }
  if (steepPct === null || steepPct <= limits.slopeWarningPct) {
    return;
  }
  severity = 'warning';
  if (steepPct > limits.slopeErrorPct) {
    severity = 'error';
  }
  if (grading) {
    severity = 'advisory';
  }
  const steepKm2 = (areaKm2 * steepPct) / units.percent;
  out.push(
    finding(
      zone,
      center,
      severity,
      'zone_slope',
      `陡坡占 ${steepPct.toFixed(limits.precision)}%，需整坡或避让 ${steepKm2.toFixed(limits.areaPrecision)} km²`,
      {
        steepPct,
        steepKm2,
      },
    ),
  );
}

/**
 * 在共同包围盒内求两组扫描区间的交长，按较小地块面积计算被占比例。
 * @throws 无，无公共面积时返回零。
 */
function overlap(a: District, b: District): number {
  const top = Math.max(a.minY, b.minY);
  const bottom = Math.min(a.maxY, b.maxY);
  if (bottom <= top || a.maxX <= b.minX || b.maxX <= a.minX) {
    return 0;
  }
  const step = (bottom - top) / limits.overlapRows;
  let area = 0;
  for (let row = 0; row < limits.overlapRows; row++) {
    const y = top + (row + 0.5) * step;
    const ax = spans(a.polygon, y);
    const bx = spans(b.polygon, y);
    let i = 0;
    let j = 0;
    while (i < ax.length && j < bx.length) {
      const right = Math.min(ax[i + 1]!, bx[j + 1]!);
      area += Math.max(0, right - Math.max(ax[i]!, bx[j]!)) * step;
      if (ax[i + 1]! < bx[j + 1]!) {
        i += 2;
      } else {
        j += 2;
      }
    }
  }
  return Math.min(1, area / Math.min(a.area, b.area)) * units.percent;
}

/**
 * 从工业区指向住宅，画布向南为正，风场 Z 向北为正，点积前反转纵轴。
 * @throws 无，无主导风或风场时跳过。
 */
function checkWind(
  industry: District,
  home: District,
  wind: WindSurvey | undefined,
  out: AuditFinding[],
): void {
  if (!wind) {
    return;
  }
  const { meanX, meanZ } = wind;
  if (
    describeWindDirection(meanX, meanZ).prevailingTo === describeWindDirection(0, 0).prevailingTo
  ) {
    return;
  }
  const x = home.center.x - industry.center.x;
  const z = industry.center.y - home.center.y;
  const distance = Math.hypot(x, z);
  if (!distance || distance > limits.windRange) {
    return;
  }
  const alignment = (x * meanX + z * meanZ) / (distance * Math.hypot(meanX, meanZ));
  if (alignment < limits.windAlignment) {
    return;
  }
  let severity: AuditFinding['severity'] = 'warning';
  if (distance <= limits.windDanger) {
    severity = 'error';
  }
  out.push(
    finding(
      industry.zone,
      industry.center,
      severity,
      'industrial_wind',
      `工业区位于住宅「${home.zone.name}」上风向，需核验污染缓冲带`,
      {
        distanceUnits: distance,
        alignment,
        residentialId: home.zone.id,
      },
    ),
  );
}

/**
 * 每对分区只比较一次，工业与住宅相交不受一般重叠阈值豁免。
 * @throws 无。
 */
function checkDistricts(
  districts: District[],
  wind: WindSurvey | undefined,
  out: AuditFinding[],
): void {
  for (let i = 0; i < districts.length; i++) {
    const a = districts[i]!;
    for (let j = i + 1; j < districts.length; j++) {
      const b = districts[j]!;
      const industry = [a, b].find((d) => d.zone.category === 'industrial');
      const home = [a, b].find((d) => d.zone.category.startsWith('residential_'));
      const overlapPct = overlap(a, b);
      let severity: AuditFinding['severity'] = 'warning';
      if (industry && home) {
        checkWind(industry, home, wind, out);
        severity = 'error';
      } else if (overlapPct <= limits.overlapPct) {
        continue;
      }
      if (overlapPct > 0) {
        out.push(
          finding(
            a.zone,
            a.center,
            severity,
            'zone_overlap',
            `与「${b.zone.name}」重叠，占较小分区 ${overlapPct.toFixed(limits.precision)}%`,
            {
              overlapPct,
              otherId: b.zone.id,
            },
          ),
        );
      }
    }
  }
}

/**
 * 统计地面道路超坡长度及跨水长度，已标明工法的线路保留工程提示。
 * @throws 无。
 */
function checkRoute(
  road: RoadFeature,
  data: SurveyData,
  active: boolean,
  metrics: AuditReport['metrics'],
  out: AuditFinding[],
): void {
  const route = measureRoute(data, road.points);
  const { lengthM, overWaterM, steepM, maxGradePct } = route;
  metrics.roadLengthM += lengthM;
  const note = road.note ?? '';
  if (overWaterM !== null && metrics.overWaterM !== null) {
    metrics.overWaterM += overWaterM;
    if (overWaterM > 0) {
      metrics.crossings?.push({
        featureId: road.id,
        overWaterM,
      });
    }
    if (overWaterM > 0 && !limits.crossing.test(note)) {
      out.push(
        finding(
          road,
          route.crossings![0]!.start,
          'advisory',
          'road_water',
          `跨水总长 ${overWaterM.toFixed(limits.precision)} m，请核验桥位、桥长或隧道方案`,
          {
            overWaterM,
          },
        ),
      );
    }
  }
  if (steepM === null || maxGradePct === null || metrics.steepM === null) {
    return;
  }
  metrics.steepM += steepM;
  const steepPct = (steepM / lengthM) * units.percent;
  if (steepPct <= limits.roadWarningPct && maxGradePct <= limits.maxGradePct) {
    return;
  }
  let severity: AuditFinding['severity'] = 'warning';
  if (steepPct > limits.roadErrorPct || maxGradePct > limits.maxGradePct) {
    severity = 'error';
  }
  if (active || limits.structures.test(note)) {
    severity = 'advisory';
  }
  out.push(
    finding(
      road,
      route.steepest!,
      severity,
      'road_slope',
      `纵坡至少 10% 的路段占 ${steepPct.toFixed(limits.precision)}%，最大纵坡 ${maxGradePct.toFixed(limits.precision)}%，请核验竖向设计`,
      {
        steepPct,
        steepM,
        maxGradePct,
      },
    ),
  );
}

/**
 * 判断规划折线是否共点或相交，共线时用投影检查端点落在线段内部的情况。
 * @throws 无。
 */
function connected(a: Point2D[], b: Point2D[]): boolean {
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      if (intersection(a[i - 1]!, a[i]!, b[j - 1]!, b[j]!) !== null) {
        return true;
      }
    }
  }
  return (
    a.some((p) => nearestRoad(p, [b], 1).distanceM === 0) ||
    b.some((p) => nearestRoad(p, [a], 1).distanceM === 0)
  );
}

/**
 * 按平面交点遍历连通分量，多个互不连接的路网分别检查对外接入。
 * @throws 无。
 */
function components(
  roads: RoadFeature[],
  access: Set<RoadFeature>,
  hasTargets: boolean,
  out: AuditFinding[],
): number {
  const unseen = new Set(roads);
  let count = 0;
  for (const root of unseen) {
    count++;
    unseen.delete(root);
    const group = new Set([root]);
    for (const road of group) {
      for (const other of unseen) {
        if (connected(road.points, other.points)) {
          group.add(other);
          unseen.delete(other);
        }
      }
    }
    if ((group.size < roads.length || hasTargets) && ![...group].some((r) => access.has(r))) {
      out.push(
        finding(
          root,
          root.points[0]!,
          'warning',
          'isolated_network',
          `该路网有 ${group.size} 条路，未发现与其他路网的接入节点`,
        ),
      );
    }
  }
  return count;
}

/**
 * 检查高速节点到既有公路或公路外接的投影距离，以及立交到高速和既有公路的距离。
 * @throws 无，无参考道路时距离为空。
 */
function checkTopology(project: Project, out: AuditFinding[]): number {
  const { roads, interchanges } = project.plan;
  const existing = (project.geojson?.lines ?? []).filter(isRoad).map((line) => line.points);
  const exits = (project.geojson?.connections ?? []).filter((c) => c.kind === 'road');
  const highways = roads.filter((r) => r.tier === 'highway').map((r) => r.points);
  const access = new Set<RoadFeature>();
  const targets = [...existing, ...exits.map((c) => [c.position, c.position])];
  if (targets.length) {
    for (const road of roads) {
      let min = Infinity;
      for (const point of road.points) {
        min = Math.min(min, nearestRoad(point, targets, 1).distanceM ?? Infinity);
      }
      if (min <= limits.highwayAccess) {
        access.add(road);
      } else if (road.tier === 'highway') {
        out.push(
          finding(
            road,
            road.points[0]!,
            'warning',
            'highway_access',
            '高速各节点均远离既有公路和公路外接，请核验接入口',
            {
              distanceUnits: min,
            },
          ),
        );
      }
    }
  }
  const anchors = [...highways, ...existing];
  for (const node of interchanges) {
    const distanceUnits = nearestRoad(node.position, anchors, 1).distanceM;
    if (distanceUnits === null || distanceUnits > limits.interchangeAccess) {
      out.push(
        finding(
          node,
          node.position,
          'error',
          'floating_interchange',
          '悬空立交，附近没有规划高速或既有公路',
          {
            distanceUnits,
          },
        ),
      );
    }
  }
  return components(roads, access, targets.length > 0, out);
}

/**
 * 复核规划。仅在没有错误且必需调查资料齐全时标记通过，提示和警告保留在明细中。
 * @throws 改地模式非法、几何退化或原始栅格损坏时抛出错误。
 */
export function auditPlan(project: Project, options: AuditOptions = {}): AuditReport {
  const data = surveyData(project);
  const active = terraformingSchema.parse(options.terraforming ?? 'conservative') === 'active';
  const unknowns = surveyUnknowns(project, data);
  const findings: AuditFinding[] = [];
  const mode = auditModeSchema.parse(options.mode ?? 'default');
  const { zones, roads, interchanges, junctions } = derivePlanGeometry(project.plan);
  const metrics: AuditReport['metrics'] = {
    zones: zones.length,
    roads: roads.length,
    interchanges: interchanges.length,
    roadLengthM: 0,
    overWaterM: null,
    crossings: null,
    steepM: null,
    components: 0,
  };
  if (data.hasWater) {
    metrics.overWaterM = 0;
    metrics.crossings = [];
  }
  if (data.relief) {
    metrics.steepM = 0;
  }

  const districts = zones.map((zone) => ({
    zone,
    ...polygonInfo(zone.polygon),
  }));
  for (const d of districts) {
    checkLand(d, data, active, findings);
  }
  let meanWind = project.landscape?.survey?.wind;
  if (mode === 'masterplan') {
    // 局部风场取代全图平均风，避免平均风和局部风相反时对同一片区重复告警。
    meanWind = undefined;
    const mask = buildableMask(data);
    metrics.coverage = measureCoverage(mask, project.plan.zones, data.spanM);
    unknowns.push(...metrics.coverage.unknowns);
    checkCoverage(metrics.coverage, findings);
    metrics.frontage = checkFrontage(project, roads, districts, mask, findings);
    for (const offset of measureNativeAlignment(project.plan, project.geojson ?? undefined)) {
      const { featureId, featureName, position, medianOffsetM, share } = offset;
      findings.push(
        finding(
          { id: featureId, name: featureName },
          position,
          'warning',
          'native_alignment',
          `规划高速与原生公路平行错位，中位偏移 ${Math.round(medianOffsetM)} 米，请核对原生线位。`,
          { medianOffsetM, share },
        ),
      );
    }
    checkResources(data, districts, findings);
    if (project.plan.gameVersion === 'cs2') {
      checkPlumes(districts, project.landscape?.survey?.wind, findings);
    }
    checkSystems(project, data, mask, findings);
    checkAccess(project, districts, roads, findings);
  }
  checkDistricts(districts, meanWind, findings);
  for (const road of roads) {
    checkRoute(road, data, active, metrics, findings);
  }
  metrics.components = checkTopology(project, findings);
  checkJunctions(junctions, findings);
  checkAssets(project.plan, zones, findings);
  checkWaterways(project, roads, districts, findings);
  const errors = findings.filter((f) => f.severity === 'error').length;
  return {
    summary: {
      errors,
      advisories: findings.filter((f) => f.severity === 'advisory').length,
      warnings: findings.filter((f) => f.severity === 'warning').length,
      unknowns: unknowns.length,
      passed: errors === 0 && unknowns.length === 0,
    },
    metrics,
    findings,
    unknowns,
  };
}

/**
 * 检查可建覆盖和建设用地两道门槛，最大的连续空白作为复核定位点。
 * @throws 无，缺测值单独进入 unknowns，不当作零或达标。
 */
function checkCoverage(metrics: CoverageMetrics, out: AuditFinding[]): void {
  const { buildableCoveragePct, developedCoveragePct, uncoveredBuildable } = metrics;
  if (buildableCoveragePct === null || developedCoveragePct === null) {
    return;
  }
  const largest = uncoveredBuildable[0];
  if (buildableCoveragePct < master.goalCoverage) {
    let severity: AuditFinding['severity'] = 'warning';
    if (buildableCoveragePct < master.minCoverage) {
      severity = 'error';
    }
    out.push({
      severity,
      category: 'low_coverage',
      position: largest?.center,
      message: `可建陆地覆盖率 ${buildableCoveragePct.toFixed(limits.precision)}%，建议达到 ${master.goalCoverage}%`,
      measured: {
        buildableCoveragePct,
        largestGapKm2: largest?.areaKm2 ?? null,
      },
    });
  }
  if (developedCoveragePct < master.minDeveloped) {
    out.push({
      severity: 'error',
      category: 'low_developed_coverage',
      position: largest?.center,
      message: `建设用地仅占可建陆地 ${developedCoveragePct.toFixed(limits.precision)}%，低于 ${master.minDeveloped}%`,
      measured: { developedCoveragePct },
    });
  }
}

/**
 * 按资源原始格网裁切分区面积，完全脱离热点时报错，少量命中时提醒核验。
 * @throws 无，未勘测通道不参与判断。
 */
function checkResources(data: SurveyData, districts: District[], out: AuditFinding[]): void {
  const matched = new Set<string>();
  const scale = data.resourceSide / units.side;
  for (const d of districts) {
    const key = resourceChannel(d.zone.category);
    if (!key) {
      continue;
    }
    const cells = data.data[key];
    if (!cells) {
      continue;
    }
    let area = 0;
    scanPolygon(d, data.resourceSide, (x, y, weight) => {
      const index = Math.floor(y * scale) * data.resourceSide + Math.floor(x * scale);
      if (isHot(cells[index]!)) {
        area += weight;
      }
    });
    const hotspotPct = (area * units.percent) / d.area;
    let severity: AuditFinding['severity'] = 'error';
    if (area > 0) {
      matched.add(key);
      severity = 'warning';
    }
    if (hotspotPct < master.minResourcePct) {
      out.push(
        finding(
          d.zone,
          d.center,
          severity,
          'resource_mismatch',
          `专精区内 ${key} 热点仅占 ${hotspotPct.toFixed(limits.precision)}%，请调整边界或选址`,
          {
            hotspotPct,
            channel: key,
          },
        ),
      );
    }
  }

  for (const key of Object.values(specializations)) {
    const cells = data.data[key];
    if (!cells || matched.has(key)) {
      continue;
    }
    const hotCount = cells.reduce((sum, value) => sum + Number(isHot(value)), 0);
    const hotspotPct = (hotCount * units.percent) / cells.length;
    if (hotspotPct >= master.hotspotAreaPct) {
      const index = cells.indexOf(cells.reduce((peak, n) => Math.max(peak, n), 0));
      out.push({
        severity: 'advisory',
        category: 'missing_specialization',
        position: {
          x: ((index % data.resourceSide) + 0.5) / scale,
          y: (Math.floor(index / data.resourceSide) + 0.5) / scale,
        },
        message: `${key} 热点占全图 ${hotspotPct.toFixed(limits.precision)}%（可选开发，不玩该类工业可忽略）`,
        measured: {
          channel: key,
          hotspotPct,
        },
      });
    }
  }
}

/**
 * 在局部风坐标中按四个半平面裁剪敏感地块，取进入有限羽流的最小纵向距离。
 * @throws 无，无相交面积时返回空值。
 */
function plumeDistance(source: District, target: District, dx: number, dy: number): number | null {
  const local = (p: Point2D): Point2D => ({
    x: (p.x - source.center.x) * dx + (p.y - source.center.y) * dy,
    y: (p.y - source.center.y) * dx - (p.x - source.center.x) * dy,
  });
  const edge = source.polygon.reduce((max, p) => Math.max(max, local(p).x), 0);
  let points = target.polygon.map(local);
  const sides = [
    (p: Point2D): number => p.x,
    (p: Point2D): number => edge + limits.windRange - p.x,
    (p: Point2D): number => master.plumeHalfWidth + master.plumeSpread * p.x - p.y,
    (p: Point2D): number => master.plumeHalfWidth + master.plumeSpread * p.x + p.y,
  ];
  for (const distance of sides) {
    const clipped: Point2D[] = [];
    let a = points[points.length - 1]!;
    for (const b of points) {
      const da = distance(a);
      const db = distance(b);
      if (da < 0 !== db < 0) {
        const t = da / (da - db);
        clipped.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
        });
      }
      if (db >= 0) {
        clipped.push(b);
      }
      a = b;
    }
    if (clipped.length < 3) {
      return null;
    }
    points = clipped;
  }
  const area = points.reduce((sum, p, i) => {
    const next = points[(i + 1) % points.length]!;
    return sum + p.x * next.y - p.y * next.x;
  }, 0);
  if (!area) {
    return null;
  }
  return Math.max(0, points.reduce((min, p) => Math.min(min, p.x), Infinity) - edge);
}

/**
 * 从每个污染源所在地读取局部风向。风场向北为正，投影到规划坐标时反转纵轴。
 * @throws 无，局部微风不使用全图均值替代。
 */
function checkPlumes(
  districts: District[],
  wind: WindSurvey | undefined,
  out: AuditFinding[],
): void {
  if (!wind) {
    return;
  }
  const sensitive = districts.filter((d) => master.sensitive.has(d.zone.category));
  const axis = (n: number): number =>
    Math.max(0, Math.min(wind.side - 1, Math.floor((n * wind.side) / units.side)));
  for (const source of districts) {
    if (!master.pollution.has(source.zone.category)) {
      continue;
    }
    const i = (axis(source.center.y) * wind.side + axis(source.center.x)) * master.windComponents;
    const x = wind.samples[i]!;
    const z = wind.samples[i + 1]!;
    if (describeWindDirection(x, z).prevailingTo === describeWindDirection(0, 0).prevailingTo) {
      continue;
    }
    const speed = Math.hypot(x, z);
    for (const target of sensitive) {
      const distance = plumeDistance(source, target, x / speed, -z / speed);
      if (distance === null) {
        continue;
      }
      let severity: AuditFinding['severity'] = 'warning';
      if (distance <= limits.windDanger) {
        severity = 'error';
      }
      out.push(
        finding(
          source.zone,
          source.center,
          severity,
          'industrial_wind',
          `局部下风向羽流进入「${target.zone.name}」，请调整污染源或增加缓冲带`,
          {
            sensitiveId: target.zone.id,
            distanceUnits: distance,
            windX: x,
            windZ: z,
          },
        ),
      );
    }
  }
}

/**
 * 寻找连续的临水可建格，孤立的小水点不作为港口选址依据。
 * @throws 无，缺高程或水域数据时无法判定。
 */
function hasShore(data: SurveyData, mask: Uint8Array | null): boolean {
  const { relief } = data;
  if (!relief || !mask) {
    return false;
  }
  const { side } = lattice;
  const shore = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) {
      continue;
    }
    const u = ((i % side) + 0.5) / side;
    const v = (Math.floor(i / side) + 0.5) / side;
    if (isWet(relief, u, v, toMetres(relief, atUV(relief, u, v)))) {
      for (const n of neighbors(i)) {
        if (mask[n]) {
          shore[n] = 1;
        }
      }
    }
  }
  const seen = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    if (shore[i] && !seen[i] && flood(shore, i, seen).length >= master.shoreLength) {
      return true;
    }
  }
  return false;
}

/**
 * 逐项核对住宅梯度、商业办公、市政、大型设施与多线轨交。仅轮渡不计入轨交。
 * @throws 无。
 */
function checkSystems(
  project: Project,
  data: SurveyData,
  mask: Uint8Array | null,
  out: AuditFinding[],
): void {
  const categories = new Set(project.plan.zones.map((zone) => zone.category));
  const missing = (
    category: string,
    message: string,
    severity: AuditFinding['severity'] = 'warning',
  ): void => {
    out.push({
      category,
      message,
      severity,
    });
  };
  let expectedHousing: readonly ZoneCategory[] = master.housing;
  if (project.plan.gameVersion === 'cs1') {
    expectedHousing = master.cs1Housing;
  }
  const housing = expectedHousing.filter((key) => !categories.has(key));
  if (housing.length === expectedHousing.length && !categories.has('mixed_use')) {
    missing('missing_housing', '缺少居住用地', 'error');
  } else if (housing.length) {
    missing('housing_gradient', '居住密度梯度缺少 ' + housing.join('、'));
  }
  if (!categories.has('commercial') && !categories.has('office') && !categories.has('mixed_use')) {
    missing('missing_employment', '缺少商业、办公或混合就业用地', 'error');
  }
  for (const key of master.utilities) {
    if (!categories.has(key)) {
      missing('missing_utility', '缺少关键市政设施 ' + key, 'error');
    }
  }
  for (const key of master.facilities) {
    if (!categories.has(key)) {
      missing('missing_facility', '缺少大型设施 ' + key);
    }
  }
  const shipping =
    project.geojson?.lines.some((line) => line.transport === 'navigation') ||
    project.geojson?.connections?.some((c) => c.kind === 'ship');
  if (!categories.has('port') && (shipping || hasShore(data, mask))) {
    missing('missing_port', '检测到航道或连续可建岸线，建议核验港口选址');
  }
  const transit = project.plan.transit.filter((route) => route.mode !== 'ferry').length;
  if (transit < master.minTransit) {
    missing('insufficient_transit', `轨交仅 ${transit} 条，建议至少 ${master.minTransit} 条`);
  }
}

/**
 * 包围盒粗筛后检查穿越、内部和贴边道路。半格容差补偿格心离散化误差。
 * @throws 无。
 */
function reaches(d: District, a: Point2D, b: Point2D): boolean {
  const gap = master.accessGap;
  if (
    Math.max(a.x, b.x) < d.minX - gap ||
    Math.min(a.x, b.x) > d.maxX + gap ||
    Math.max(a.y, b.y) < d.minY - gap ||
    Math.min(a.y, b.y) > d.maxY + gap
  ) {
    return false;
  }
  if (pointInPolygon(a, d.polygon) || pointInPolygon(b, d.polygon)) {
    return true;
  }
  const near = (p: Point2D, start: Point2D, end: Point2D): boolean => {
    const q = projectPoint(p, start, end);
    return (p.x - q.x) ** 2 + (p.y - q.y) ** 2 <= gap ** 2;
  };
  let prev = d.polygon[d.polygon.length - 1]!;
  for (const p of d.polygon) {
    if (
      intersection(a, b, prev, p) !== null ||
      near(p, a, b) ||
      near(a, prev, p) ||
      near(b, prev, p)
    ) {
      return true;
    }
    prev = p;
  }
  return false;
}

/**
 * 仅认规划道路和既有公路，铁路、航道和外接点不能替代临街道路。
 * @throws 无。
 */
function checkAccess(
  project: Project,
  districts: District[],
  roads: RoadFeature[],
  out: AuditFinding[],
): void {
  const paths = [...roads, ...(project.geojson?.lines ?? []).filter(isRoad)].map(
    (line) => line.points,
  );
  for (const d of districts) {
    if (isGreen(d.zone.category)) {
      continue;
    }
    const access = paths.some((path) => path.some((p, i) => i > 0 && reaches(d, path[i - 1]!, p)));
    if (!access) {
      out.push(
        finding(d.zone, d.center, 'error', 'unreachable_zone', '片区内部及边界均未发现可接入公路'),
      );
    }
  }
}

/** 立交至少需要两条接入臂，少于两条即为悬空立交。 */
const JUNCTION_MIN_ARMS = 2;

/**
 * 立交施工复核：有路可接却无法成型的立交，以及曲率、纵坡不达标的匝道，均作为警告并附米制外包尺寸。
 * @throws 无。
 */
function checkJunctions(junctions: Junction[], out: AuditFinding[]): void {
  for (const j of junctions) {
    let minRadiusM: number | null = null;
    if (Number.isFinite(j.minRadiusM)) {
      minRadiusM = Math.round(j.minRadiusM);
    }
    const measured = {
      widthM: Math.round(j.footprintM.width),
      heightM: Math.round(j.footprintM.height),
      minRadiusM,
      size: j.node.size ?? 'standard',
    };
    // 接入臂不足两条属于悬空立交，已由拓扑检查报告；有路可接却没生成匝道才在此提示。
    if (j.arms.length >= JUNCTION_MIN_ARMS && !j.ramps.length && j.diagnostics.length) {
      out.push(
        finding(
          j.node,
          j.node.position,
          'warning',
          'junction_fit',
          j.diagnostics.join('；'),
          measured,
        ),
      );
    }
    for (const message of j.checks) {
      out.push(finding(j.node, j.node.position, 'warning', 'junction_fit', message, measured));
    }
  }
}

/**
 * 固定设施分区必须能完整放下真实尺寸的原版资产，放不下时报告缺口，不压缩资产。
 * @throws 无。
 */
function checkAssets(
  plan: Project['plan'],
  zones: { id: string; name: string; category: ZoneFeature['category']; polygon: Point2D[] }[],
  out: AuditFinding[],
): void {
  for (const zone of zones) {
    const seat = placeAsset(plan, zone);
    if (!seat || seat.fits) {
      continue;
    }
    const [cellsW, cellsD] = seat.asset.cells;
    let message = `放不下${seat.asset.label}（${cellsW}×${cellsD} 格），需扩大分区或改选更小的设施`;
    if (seat.shortfallM > 0) {
      message = `放不下${seat.asset.label}（${cellsW}×${cellsD} 格），至少还差约 ${Math.round(seat.shortfallM)} m`;
    }
    out.push(
      finding(zone, seat.center, 'warning', 'asset_fit', message, {
        asset: seat.asset.id,
        shortfallM: Math.round(seat.shortfallM),
      }),
    );
  }
}

/**
 * 核对航道相关选址：港口须贴近航道布置；跨航道道路须采用高架桥或隧道，避免地面路阻断通航。
 * @throws 无。
 */
function checkWaterways(
  project: Project,
  roads: DerivedRoad[],
  districts: District[],
  out: AuditFinding[],
): void {
  const channels = (project.geojson?.lines ?? []).filter(
    (line) => line.transport === 'navigation' && line.points.length >= 2,
  );
  if (!channels.length) {
    return;
  }
  const km = metresPerUnit(project.plan);

  for (const district of districts) {
    if (district.zone.category !== 'port') {
      continue;
    }
    const samples = [district.center, ...district.polygon];
    let nearestUnits = Infinity;
    for (const channel of channels) {
      for (let i = 1; i < channel.points.length; i++) {
        const start = channel.points[i - 1]!;
        const end = channel.points[i]!;
        for (const sample of samples) {
          const projected = projectPoint(sample, start, end);
          const gap = Math.hypot(sample.x - projected.x, sample.y - projected.y);
          if (gap < nearestUnits) {
            nearestUnits = gap;
          }
        }
      }
    }
    const gapM = nearestUnits * km;
    if (gapM > WATERWAY.maxPortNavGapM) {
      out.push(
        finding(
          district.zone,
          district.center,
          'warning',
          'port_navigation',
          `港口距最近航道约 ${Math.round(gapM)} m，建议将港池贴近航道布置并核对通航水深。`,
          { distanceM: Math.round(gapM) },
        ),
      );
    }
  }

  for (const road of roads) {
    if (road.grade === 'elevated' || road.grade === 'tunnel') {
      continue;
    }
    let hitPoint: Point2D | null = null;
    for (let i = 1; i < road.points.length && !hitPoint; i++) {
      const a = road.points[i - 1]!;
      const b = road.points[i]!;
      for (const channel of channels) {
        for (let j = 1; j < channel.points.length; j++) {
          const cross = intersection(a, b, channel.points[j - 1]!, channel.points[j]!);
          if (cross !== null) {
            hitPoint = {
              x: a.x + (b.x - a.x) * cross,
              y: a.y + (b.y - a.y) * cross,
            };
            break;
          }
        }
        if (hitPoint) {
          break;
        }
      }
    }
    if (hitPoint) {
      out.push(
        finding(
          road,
          hitPoint,
          'warning',
          'navigation_clearance',
          '跨越航道但未设为高架桥或隧道，请核对通航净高或开合桥方案。',
        ),
      );
    }
  }
}

/**
 * 沿购地网格的横纵边界切分道路。片段中点决定唯一归属，贴边道路不重复计长。
 * @throws 无。
 */
function tileLengths(
  a: Point2D,
  b: Point2D,
  tiles: number,
  lengths: Float64Array,
  km: number,
): void {
  const times = [0, 1];
  for (const key of ['x', 'y'] as const) {
    const lo = Math.min(a[key], b[key]);
    const hi = Math.max(a[key], b[key]);
    for (const edge of cuts(lo, hi, tiles).slice(1, -1)) {
      times.push((edge - a[key]) / (b[key] - a[key]));
    }
  }
  times.sort((u, v) => u - v);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy) * km;
  const tile = (v: number): number => Math.min(tiles - 1, Math.floor((v * tiles) / units.side));
  for (let i = 1; i < times.length; i++) {
    const t = (times[i - 1]! + times[i]!) / 2;
    const index = tile(a.y + dy * t) * tiles + tile(a.x + dx * t);
    lengths[index]! += length * (times[i]! - times[i - 1]!);
  }
}

/**
 * 只扫描弦段两侧半路幅加划区进深的窄带，避免斜穿全图的长路触发整图扫描。
 * @throws 无。
 */
function paintFront(
  a: Point2D,
  b: Point2D,
  radius: number,
  step: number,
  side: number,
  front: Uint8Array,
): void {
  const lo = Math.min(a.y, b.y) - radius;
  const hi = Math.max(a.y, b.y) + radius;
  const xAt = (y: number): number =>
    a.x + (b.x - a.x) * Math.max(0, Math.min(1, (y - a.y) / (b.y - a.y)));
  for (let row = Math.max(0, Math.floor(lo / step)); row < side && row * step <= hi; row++) {
    const y = (row + FRONTAGE.half) * step;
    let left = a.x;
    let right = b.x;
    if (a.y !== b.y) {
      left = xAt(y - radius);
      right = xAt(y + radius);
    }
    const start = Math.max(0, Math.floor((Math.min(left, right) - radius) / step));
    const end = Math.min(side, Math.ceil((Math.max(left, right) + radius) / step));
    for (let col = start; col < end; col++) {
      const x = (col + FRONTAGE.half) * step;
      const q = projectPoint({ x, y }, a, b);
      if ((x - q.x) ** 2 + (y - q.y) ** 2 <= radius ** 2) {
        front[row * side + col] = 1;
      }
    }
  }
}

/**
 * 用对齐购地区块、以一个划区单元为目标格宽的扫描线遍历城市分区。
 * @throws 无。
 */
function urbanCells(d: District, step: number, visit: (x: number, y: number) => void): void {
  const first = (n: number): number => Math.ceil(n / step - FRONTAGE.half);
  for (let y = first(d.minY); y < first(d.maxY); y++) {
    const xs = spans(d.polygon, (y + FRONTAGE.half) * step);
    for (let i = 1; i < xs.length; i += 2) {
      const end = first(xs[i]!);
      for (let x = first(xs[i - 1]!); x < end; x++) {
        visit(x, y);
      }
    }
  }
}

/**
 * 路长按实际派生线位计量，沿街率只统计可建陆地并对重叠用地去重。
 * 缺少地形时仍能量取购地区块路长，沿街可建率保持未知。
 * @throws 无。
 */
function checkFrontage(
  project: Project,
  roads: DerivedRoad[],
  districts: District[],
  mask: Uint8Array | null,
  out: AuditFinding[],
): FrontageMetrics {
  const { gameVersion } = project.plan;
  const km = metresPerUnit(project.plan);
  const tiles = GAME_GRID.tileGrid[gameVersion];
  // 超大自定义图幅限制栅格内存，标准图幅保持约 8 米采样。
  const perTile = Math.min(
    Math.floor(FRONTAGE.maxSide / tiles),
    Math.ceil((units.side * km) / tiles / GAME_GRID.cellM),
  );
  const side = tiles * perTile;
  const step = units.side / side;
  const lengths = new Float64Array(tiles ** 2);
  const counts = new Uint32Array(tiles ** 2);
  const front = new Uint8Array(side ** 2);
  const seen = new Uint8Array(side ** 2);
  for (const road of roads) {
    if (road.tier === 'highway' || (road.grade && road.grade !== 'ground')) {
      continue;
    }
    const radius =
      road.physicalWidth / 2 + (GAME_GRID.zoneDepthCells[gameVersion] * GAME_GRID.cellM) / km;
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1]!;
      const b = road.points[i]!;
      tileLengths(a, b, tiles, lengths, km);
      if (mask) {
        paintFront(a, b, radius, step, side, front);
      }
    }
  }
  let total = 0;
  let served = 0;
  const land = (n: number): number => Math.floor(((n + FRONTAGE.half) * lattice.side) / side);
  for (const d of districts) {
    if (!FRONTAGE.urban.has(d.zone.category)) {
      continue;
    }
    let area = 0;
    let covered = 0;
    urbanCells(d, step, (x, y) => {
      const index = y * side + x;
      const fresh = !seen[index];
      if (fresh) {
        counts[Math.floor(y / perTile) * tiles + Math.floor(x / perTile)]!++;
        seen[index] = 1;
      }
      if (!mask?.[land(y) * lattice.side + land(x)]) {
        return;
      }
      area++;
      covered += front[index]!;
      if (fresh) {
        total++;
        served += front[index]!;
      }
    });
    if (!area || d.area * (km / units.metresPerKm) ** 2 < FRONTAGE.minAreaKm2) {
      continue;
    }
    const pct = (units.percent * covered) / area;
    if (pct < FRONTAGE.minPct) {
      out.push(
        finding(
          d.zone,
          d.center,
          'warning',
          'sparse_streets',
          `沿街可建率仅 ${pct.toFixed(1)}%，建议补齐街坊支路。`,
          { urbanZonablePct: pct },
        ),
      );
    }
  }
  const urban = lengths.filter((_, i) => counts[i]! > perTile ** 2 * FRONTAGE.urbanShare).sort();
  const metrics: FrontageMetrics = {
    urbanZonablePct: null,
    medianTileStreetM: null,
    sparseUrbanTiles: urban.filter((m) => m < FRONTAGE.sparseM).length,
  };
  if (total) {
    metrics.urbanZonablePct = (units.percent * served) / total;
  }
  if (urban.length) {
    metrics.medianTileStreetM =
      (urban[Math.floor(urban.length / 2)]! + urban[Math.floor((urban.length - 1) / 2)]!) / 2;
  }
  return metrics;
}
