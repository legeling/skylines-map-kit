import { HILL, sharedEdges, slopeAt, streetGrade } from './terrain-streets';
import { streetFaces, streetGraph, pointKey, mix, distance } from './street-graph';
import { STREET, railTracks, roadConflicts } from './street-skeleton';
import { streetBarriers, intrudes } from './streets';
import { z } from 'zod';
import { GAME_GRID, metresPerUnit } from '../scale';
import { measureNativeAlignment } from './native-roads';
import { hasPhasing, PHASES, visibleAtPhase } from './phases';
import {
  derivePlanGeometry,
  districtGroups,
  deriveTransitPath,
  onZoneEdge,
  type DerivedRoad,
} from '../plan-geometry';
import type { Junction } from '../interchanges';
import { placeAsset } from '../assets';
import type {
  Point2D,
  RoadFeature,
  Phase,
  RoadTier,
  TransitFeature,
  TransitMode,
  ZoneFeature,
  ZoneCategory,
} from '../../types/planner';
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
  sharedLengthM: 300,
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
  aggregateMinAreaKm2: 1,
  aggregateMinPct: 65,
  half: 0.5,
});

const URBAN_QUALITY = Object.freeze({
  minNonHighwayM: 10_000,
  maxArterialSharePct: 25,
  minUrbanZones: 20,
  quadVertices: 4,
  maxQuadSharePct: 50,
  deadEndEdgeMargin: 20,
  deadEndMinCount: 16,
  deadEndRawLimit: 40,
  deadEndMaxNodeSharePct: 8,
  hollowMaxDiameterM: Object.freeze({
    cs2: 160,
    cs1: 128,
  }),
  hollowExtremeDiameterM: Object.freeze({
    cs2: 260,
    cs1: 200,
  }),
  hollowGridSide: 512,
  hollowMinFaceAreaM2: 16_000,
  hollowMaxFaceAreaM2: 6_000_000,
  hollowMinCount: 4,
  hollowMaxZoneSharePct: 15,
  kinkMinDeg: 30,
  kinkMaxObliqueDeg: 75,
  kinkAcuteDeg: 110,
  kinkMinCount: 8,
  kinkRawLimit: 15,
  kinkMaxRoadSharePct: 15,
  kinkMinSegM: 12,
  precision: 1,
});

interface FrontageMetrics {
  urbanZonablePct: number | null;
  medianTileStreetM: number | null;
  sparseUrbanTiles: number;
}

const WATERWAY = Object.freeze({
  maxPortNavGapM: 350,
});

const ALIGNMENT = Object.freeze({
  gateways: new Set<ZoneCategory>(['port', 'airport', 'rail_hub', 'university']),
  hardTurn: 40,
  rightAngle: 90,
  tolerance: 15,
  significant: 5,
  maxCorners: 6,
  minCorners: 3,
  railTurn: 60,
  railJoinTurn: 45,
  railJoinDegree: 2,
  railEndpointTolerance: 1e-3,
  degrees: 180 / Math.PI,
  repeat: 1e-8,
});

const RAIL_MODES = Object.freeze(
  new Set<TransitMode>(['train', 'freight_rail', 'metro', 'monorail']),
);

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
  minResourcePct: 20,
  hotspotAreaPct: 1,
  plumeHalfWidth: 18,
  plumeSpread: 0.15,
  windComponents: 2,
  accessGap: lattice.step / 2,
  shoreLength: 8,
  pollution: new Set<ZoneCategory>(['industrial', 'oil', 'ore', 'power']),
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
    logicalDistricts: number;
    roadLengthByTierM: Record<RoadTier, number>;
    transitLengthM: number;
    landUseSharePct: Record<
      'residential' | 'commercial' | 'office' | 'industrial' | 'green' | 'other',
      number
    >;
    roadLengthM: number;
    overWaterM: number | null;
    crossings: { featureId: string; overWaterM: number }[] | null;
    localGradeOver6M: number | null;
    localGradeOver8M: number | null;
    collectorGradeOver8M: number | null;
    groundGradeOver8M: number | null;
    arterialMinJunctionGapM: number | null;
    arterialAccessMinGapM: number | null;
    localDirectToArterial: number;
    railBridges: number;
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
  if (isGreen(zone.category) || steepPct === null || steepPct <= limits.slopeWarningPct) {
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
  const { relief } = data;
  if (
    (!road.grade || road.grade === 'ground') &&
    relief &&
    metrics.localGradeOver6M !== null &&
    metrics.localGradeOver8M !== null
  ) {
    const grade = streetGrade(road.points, data.spanM / units.side, ({ x, y }) =>
      toMetres(relief, atUV(relief, x / units.side, y / units.side)),
    );
    metrics.groundGradeOver8M = (metrics.groundGradeOver8M ?? 0) + grade.over8M;
    if (road.tier === 'local') {
      metrics.localGradeOver6M += grade.over6M;
      metrics.localGradeOver8M += grade.over8M;
    }
    if (road.tier === 'collector') {
      metrics.collectorGradeOver8M = (metrics.collectorGradeOver8M ?? 0) + grade.over8M;
    }
  }
  const route = measureRoute(data, road.points);
  const { lengthM, overWaterM, steepM, maxGradePct } = route;
  metrics.roadLengthM += lengthM;
  metrics.roadLengthByTierM[road.tier] += lengthM;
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
 * 跨层投影不构成平交。坡道换层要求首尾共点，立交接臂由派生结果单独加入。
 * @throws 无。
 */
function connected(a: RoadFeature, b: RoadFeature): boolean {
  const left = a.points;
  const right = b.points;
  if ((a.grade ?? 'ground') !== (b.grade ?? 'ground')) {
    return [left[0]!, left.at(-1)!].some((p) =>
      [right[0]!, right.at(-1)!].some((q) => p.x === q.x && p.y === q.y),
    );
  }
  for (let i = 1; i < left.length; i++) {
    for (let j = 1; j < right.length; j++) {
      if (intersection(left[i - 1]!, left[i]!, right[j - 1]!, right[j]!) !== null) {
        return true;
      }
    }
  }
  return (
    left.some((p) => (nearestRoad(p, [right], 1).distanceM ?? Infinity) <= ALIGNMENT.repeat) ||
    right.some((p) => (nearestRoad(p, [left], 1).distanceM ?? Infinity) <= ALIGNMENT.repeat)
  );
}

type Links = Map<DerivedRoad, Map<DerivedRoad, Phase | undefined>>;

/**
 * 沿 X 扫描相交包围盒，提前建立一次全图邻接表。分期只切换边的开放时间。
 * @throws 无。
 */
function roadLinks(roads: DerivedRoad[], junctions: Junction[]): Links {
  const graph: Links = new Map(roads.map((r) => [r, new Map()]));
  const boxes = roads
    .map((road) => {
      const x = road.points.map((p) => p.x);
      const y = road.points.map((p) => p.y);
      return {
        road,
        minX: Math.min(...x),
        maxX: Math.max(...x),
        minY: Math.min(...y),
        maxY: Math.max(...y),
      };
    })
    .sort((a, b) => a.minX - b.minX);
  for (const [i, a] of boxes.entries()) {
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j]!;
      if (b.minX > a.maxX + ALIGNMENT.repeat) {
        break;
      }
      if (
        a.minY > b.maxY + ALIGNMENT.repeat ||
        b.minY > a.maxY + ALIGNMENT.repeat ||
        !connected(a.road, b.road)
      ) {
        continue;
      }
      graph.get(a.road)!.set(b.road, undefined);
      graph.get(b.road)!.set(a.road, undefined);
    }
  }
  for (const { node, arms } of junctions) {
    for (const a of arms) {
      const neighbors = graph.get(a.road)!;
      for (const b of arms) {
        const earlier = (node.phase ?? 0) < (neighbors.get(b.road) ?? 0);
        if (a.road !== b.road && (!neighbors.has(b.road) || earlier)) {
          neighbors.set(b.road, node.phase);
        }
      }
    }
  }
  return graph;
}

/**
 * 遍历累计可用的道路及换层接入边，未标期的旧要素始终可用。
 * @throws 无。
 */
function components(graph: Links, through?: Phase): DerivedRoad[][] {
  const unseen = new Set([...graph.keys()].filter((r) => visibleAtPhase(r.phase, through)));
  const result: DerivedRoad[][] = [];
  for (const root of unseen) {
    unseen.delete(root);
    const group = [root];
    for (const road of group) {
      for (const [other, phase] of graph.get(road)!) {
        if (visibleAtPhase(phase, through) && unseen.delete(other)) {
          group.push(other);
        }
      }
    }
    result.push(group);
  }
  return result;
}

/**
 * 只有终局能连通、当前却缺少接出路径才是时序问题。没有外接测绘时检查未来才合拢的子网。
 * @throws 无。
 */
function phaseNetworks(
  graph: Links,
  final: DerivedRoad[][],
  access: Set<DerivedRoad>,
  out: AuditFinding[],
): void {
  const owner = new Map<DerivedRoad, DerivedRoad[]>();
  for (const group of final) {
    for (const road of group) {
      owner.set(road, group);
    }
  }
  const external = new Set(final.filter((group) => group.some((r) => access.has(r))));
  const reported = new Set<DerivedRoad>();
  for (const phase of PHASES) {
    const groups = components(graph, phase);
    const seen = new Set<DerivedRoad[]>();
    for (const group of groups) {
      const whole = owner.get(group[0]!)!;
      let missing = seen.has(whole);
      seen.add(whole);
      if (external.has(whole)) {
        missing = !group.some((r) => access.has(r));
      }
      if (!missing || group.some((r) => reported.has(r))) {
        continue;
      }
      const root = group[0]!;
      reported.add(root);
      out.push(
        finding(
          root,
          root.points[0]!,
          'warning',
          'phase_disconnected',
          '截至第' + phase + '期，该路网仍需远期道路或立交才能接通。',
          { phase },
        ),
      );
    }
  }
}

/**
 * 只核对主干道两端的实际接路。相邻道路可能只在中段相交，换层还需共用端点。
 * @throws 无。
 */
function checkArterialEnds(plan: Project['plan'], graph: Links, out: AuditFinding[]): void {
  const hubs = new Set(plan.interchanges.map((node) => pointKey(node.position)));
  const gateways = plan.zones.filter((zone) => ALIGNMENT.gateways.has(zone.category));
  for (const [road, links] of graph) {
    if (road.tier !== 'arterial' || road.grade === 'tunnel') {
      continue;
    }
    const first = road.points[0]!;
    const last = road.points.at(-1)!;
    if (pointKey(first) === pointKey(last)) {
      continue;
    }
    for (const { x, y } of [first, last]) {
      const p = { x, y };
      if (x === 0 || y === 0 || x === units.side || y === units.side || hubs.has(pointKey(p))) {
        continue;
      }
      let branch: DerivedRoad | undefined;
      for (const other of links.keys()) {
        const line = other.points;
        if ((road.grade ?? 'ground') === (other.grade ?? 'ground')) {
          if ((nearestRoad(p, [line], 1).distanceM ?? Infinity) > ALIGNMENT.repeat) {
            continue;
          }
        } else if (pointKey(p) !== pointKey(line[0]!) && pointKey(p) !== pointKey(line.at(-1)!)) {
          continue;
        }
        if (other.tier === 'arterial' || other.tier === 'highway') {
          branch = undefined;
          break;
        }
        branch ??= other;
      }
      if (!branch) {
        continue;
      }
      const atGateway = gateways.some(
        ({ polygon }) =>
          pointInPolygon(p, polygon) ||
          polygon.some((a, i) => onZoneEdge(p, a, polygon[(i + 1) % polygon.length]!)),
      );
      if (atGateway) {
        continue;
      }
      out.push(
        finding(
          road,
          p,
          'advisory',
          'arterial_downgrade',
          `「${road.name}」在「${branch.name}」处仅接集散道或支路。建议顺着车流方向延接至相邻主干道。若这里是港口、机场、车站或大学的入口，请标明门户用地和终点。`,
          { otherId: branch.id, tier: branch.tier },
        ),
      );
    }
  }
}

/**
 * 检查高速节点到既有公路或公路外接的投影距离，以及立交到高速和既有公路的距离。
 * @throws 无，无参考道路时距离为空。
 */
function checkTopology(
  project: Project,
  roads: DerivedRoad[],
  junctions: Junction[],
  out: AuditFinding[],
): number {
  const { interchanges } = project.plan;
  const existing = (project.geojson?.lines ?? []).filter(isRoad).map((line) => line.points);
  const exits = (project.geojson?.connections ?? []).filter((c) => c.kind === 'road');
  const highways = roads.filter((r) => r.tier === 'highway').map((r) => r.points);
  const access = new Set<DerivedRoad>();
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
  const graph = roadLinks(roads, junctions);
  checkArterialEnds(project.plan, graph, out);
  const final = components(graph);
  for (const group of final) {
    if ((group.length < roads.length || targets.length) && !group.some((r) => access.has(r))) {
      const root = group[0]!;
      out.push(
        finding(
          root,
          root.points[0]!,
          'warning',
          'isolated_network',
          '该路网有 ' + group.length + ' 条路，未发现与其他路网的接入节点',
        ),
      );
    }
  }
  if (hasPhasing(project.plan)) {
    // 纯规划缺少测绘外接点时，只把确实通到图幅边缘的道路作为对外锚点。
    if (!targets.length) {
      for (const road of roads) {
        if (
          [road.points[0]!, road.points.at(-1)!].some(
            (p) => p.x === 0 || p.y === 0 || p.x === units.side || p.y === units.side,
          )
        ) {
          access.add(road);
        }
      }
    }
    phaseNetworks(graph, final, access, out);
    for (const { node, arms } of junctions) {
      const late = arms.find(
        (a) => a.road.tier === 'highway' && !visibleAtPhase(a.road.phase, node.phase),
      );
      if (late) {
        out.push(
          finding(
            node,
            node.position,
            'warning',
            'phase_interchange_dependency',
            '立交先于接入高速「' + late.road.name + '」建设。',
            { phase: node.phase! },
          ),
        );
      }
    }
  }
  return final.length;
}

/**
 * 忽略共线插点，统计真正改变走向的顶点。闭环把首尾同一点只计算一次。
 * @throws 无。
 */
function turns(points: Point2D[]): {
  closed: boolean;
  corners: { point: Point2D; angle: number }[];
} {
  const line = points.filter(
    (p, i) => !i || Math.hypot(p.x - points[i - 1]!.x, p.y - points[i - 1]!.y) > ALIGNMENT.repeat,
  );
  const first = line[0];
  const last = line.at(-1);
  const closed =
    !!first && !!last && Math.hypot(last.x - first.x, last.y - first.y) <= ALIGNMENT.repeat;
  if (closed) {
    line.pop();
  }
  const corners: { point: Point2D; angle: number }[] = [];
  for (const [i, point] of line.entries()) {
    if (!closed && (!i || i === line.length - 1)) {
      continue;
    }
    const a = line[(i + line.length - 1) % line.length]!;
    const b = line[(i + 1) % line.length]!;
    const x = point.x - a.x;
    const y = point.y - a.y;
    const u = b.x - point.x;
    const v = b.y - point.y;
    const angle = Math.abs(Math.atan2(x * v - y * u, x * u + y * v)) * ALIGNMENT.degrees;
    if (angle >= ALIGNMENT.significant) {
      corners.push({ point, angle });
    }
  }
  return { closed, corners };
}

/**
 * 粗环按控制走向统计，硬折按实际中心线判定，已被圆角消解的弯道不重复报警。
 * @throws 无。
 */
function checkAlignment(raw: RoadFeature, road: DerivedRoad, out: AuditFinding[]): void {
  if (road.tier === 'local' || raw.curve === 'spline' || (raw.scenic && raw.curve !== 'fillet')) {
    return;
  }
  const { closed, corners } = turns(raw.points);
  if (closed && corners.length >= ALIGNMENT.minCorners && corners.length <= ALIGNMENT.maxCorners) {
    out.push(
      finding(
        raw,
        corners[0]!.point,
        'warning',
        'polygonal_loop',
        '闭环转向点过少，建议按沿线地形补足控制点或使用周期样条。',
        { corners: corners.length },
      ),
    );
    return;
  }
  if (road.tier === 'collector') {
    return;
  }
  const hard = turns(road.points).corners.find(
    ({ angle }) =>
      angle > ALIGNMENT.hardTurn && Math.abs(angle - ALIGNMENT.rightAngle) > ALIGNMENT.tolerance,
  );
  if (hard) {
    out.push(
      finding(
        raw,
        hard.point,
        'warning',
        'road_hard_corner',
        '连续干道存在非正交硬折角，请核查转弯半径或改用穿点样条。',
        { angle: hard.angle },
      ),
    );
  }
}

/**
 * 计算两个非零方向向量的转向角（度）。零向量返回 0。
 * @throws 无。
 */
function turnDegrees(dx1: number, dy1: number, dx2: number, dy2: number): number {
  const len1 = Math.hypot(dx1, dy1);
  const len2 = Math.hypot(dx2, dy2);
  if (len1 <= ALIGNMENT.repeat || len2 <= ALIGNMENT.repeat) {
    return 0;
  }
  return Math.abs(Math.atan2(dx1 * dy2 - dy1 * dx2, dx1 * dx2 + dy1 * dy2)) * ALIGNMENT.degrees;
}

/**
 * 检查轨道交通（铁路、货运专线、地铁、单轨）单线急弯与分段拼接硬折角。
 * 仅对同制式且恰有两条线路首尾相接的度-2 接点报警，避免误报多向枢纽站。
 * @throws 无。
 */
function checkTransitAlignment(lines: TransitFeature[], out: AuditFinding[]): void {
  interface RailEnd {
    line: TransitFeature;
    point: Point2D;
    /** 沿线路离开该端点的单位切向方向。 */
    awayX: number;
    awayY: number;
  }

  const railLines = lines.filter((line) => RAIL_MODES.has(line.mode));
  const endpoints: RailEnd[] = [];

  for (const line of railLines) {
    const clean = line.stops.filter(
      (p, i) =>
        !i || Math.hypot(p.x - line.stops[i - 1]!.x, p.y - line.stops[i - 1]!.y) > ALIGNMENT.repeat,
    );
    if (clean.length < 2) {
      continue;
    }

    const sharp = turns(clean).corners.find(({ angle }) => angle > ALIGNMENT.railTurn);
    if (sharp) {
      out.push(
        finding(
          line,
          sharp.point,
          'warning',
          'rail_hard_corner',
          '轨道线路存在过急转弯，请在弯道前后补足大半径过渡点。',
          { angle: sharp.angle },
        ),
      );
    }

    const first = clean[0]!;
    const second = clean[1]!;
    const last = clean[clean.length - 1]!;
    const beforeLast = clean[clean.length - 2]!;
    if (Math.hypot(last.x - first.x, last.y - first.y) <= ALIGNMENT.repeat) {
      continue;
    }
    endpoints.push(
      {
        line,
        point: first,
        awayX: second.x - first.x,
        awayY: second.y - first.y,
      },
      {
        line,
        point: last,
        awayX: beforeLast.x - last.x,
        awayY: beforeLast.y - last.y,
      },
    );
  }

  const visited = new Set<number>();
  for (let i = 0; i < endpoints.length; i++) {
    if (visited.has(i)) {
      continue;
    }
    const anchor = endpoints[i]!;
    const cluster: RailEnd[] = [anchor];
    visited.add(i);
    for (let j = i + 1; j < endpoints.length; j++) {
      if (visited.has(j)) {
        continue;
      }
      const other = endpoints[j]!;
      if (
        other.line.mode === anchor.line.mode &&
        Math.hypot(other.point.x - anchor.point.x, other.point.y - anchor.point.y) <=
          ALIGNMENT.railEndpointTolerance
      ) {
        cluster.push(other);
        visited.add(j);
      }
    }
    if (cluster.length !== ALIGNMENT.railJoinDegree) {
      continue;
    }
    const firstEnd = cluster[0]!;
    const secondEnd = cluster[1]!;
    if (firstEnd.line.id === secondEnd.line.id) {
      continue;
    }
    // 线路 1 驶入接点的方向为 -away1，线路 2 驶离接点的方向为 away2。
    const angle = turnDegrees(-firstEnd.awayX, -firstEnd.awayY, secondEnd.awayX, secondEnd.awayY);
    if (angle > ALIGNMENT.railJoinTurn) {
      out.push(
        finding(
          firstEnd.line,
          firstEnd.point,
          'warning',
          'rail_hard_corner',
          `轨道分段 ${firstEnd.line.name} 与 ${secondEnd.line.name} 在弯道处硬接形成尖角，请合并为连续线或把分段接点移至平直段。`,
          { angle },
        ),
      );
    }
  }
}

type LandShare = AuditReport['metrics']['landUseSharePct'];
const SHARE_DIGITS = 1;

/**
 * 以原用地面积为分母，混合用地归居住，资源生产归工业，山林与公园归生态。
 * @throws 无。
 */
function landShare(zones: ZoneFeature[]): LandShare {
  const result: LandShare = {
    residential: 0,
    commercial: 0,
    office: 0,
    industrial: 0,
    green: 0,
    other: 0,
  };
  let total = 0;
  for (const { category, polygon } of zones) {
    const area = polygonInfo(polygon).area;
    total += area;
    let key: keyof LandShare = 'other';
    if (isGreen(category)) {
      key = 'green';
    } else if (category.startsWith('residential_') || category === 'mixed_use') {
      key = 'residential';
    } else if (category === 'commercial' || category === 'office') {
      key = category;
    } else if (category === 'industrial' || category in specializations) {
      key = 'industrial';
    }
    result[key] += area;
  }
  if (total > 0) {
    for (const key of Object.keys(result) as (keyof LandShare)[]) {
      result[key] = Number(((result[key] * units.percent) / total).toFixed(SHARE_DIGITS));
    }
  }
  return result;
}

/**
 * 只量相邻路口之间的主线里程。另列含集散口的相邻段，以区分原骨架和新增接入。
 * 跨区桥梁可能按分期拆成两段，按实测铁路上的物理交点去重。
 * @throws 工程铁路几何无效时透传错误。
 */
function junctionMetrics(
  project: Project,
  roads: DerivedRoad[],
): Pick<
  AuditReport['metrics'],
  'arterialMinJunctionGapM' | 'arterialAccessMinGapM' | 'localDirectToArterial' | 'railBridges'
> {
  const km = metresPerUnit(project.plan);
  const ground = roads.filter((r) => (r.grade ?? 'ground') === 'ground');
  const graph = streetGraph(ground);
  const junctions = new Set(
    graph.nodes.filter((n) => new Set(n.edges.map((e) => e.index)).size > 1),
  );
  let localDirectToArterial = 0;
  let arterialMinJunctionGapM: number | null = null;
  let arterialAccessMinGapM: number | null = null;
  for (const n of junctions) {
    const tiers = new Set(n.edges.map((e) => ground[e.index]!.tier));
    if (tiers.has('arterial') && tiers.has('local')) {
      localDirectToArterial++;
    }
  }
  for (const e of graph.edges) {
    if (ground[e.index]!.tier !== 'arterial' || !junctions.has(e.from) || !junctions.has(e.to)) {
      continue;
    }
    const gap = (e.end - e.start) * km;
    arterialMinJunctionGapM = Math.min(arterialMinJunctionGapM ?? Infinity, gap);
    if ([e.from, e.to].some((n) => n.edges.some((a) => ground[a.index]!.tier === 'collector'))) {
      arterialAccessMinGapM = Math.min(arterialAccessMinGapM ?? Infinity, gap);
    }
  }
  const bridges = new Set<string>();
  const tracks = railTracks(project.plan, project);
  for (const road of roads.filter((r) => r.grade === 'elevated')) {
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1]!,
        b = road.points[i]!;
      for (const track of tracks) {
        for (let j = 1; j < track.length; j++) {
          const t = intersection(a, b, track[j - 1]!, track[j]!);
          if (t !== null) {
            bridges.add(pointKey(mix(a, b, t)));
          }
        }
      }
    }
  }
  return {
    arterialMinJunctionGapM,
    arterialAccessMinGapM,
    localDirectToArterial,
    railBridges: bridges.size,
  };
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
  const geometry = derivePlanGeometry(project.plan);
  const { zones, roads, interchanges, junctions } = geometry;
  const metrics: AuditReport['metrics'] = {
    zones: zones.length,
    roads: roads.length,
    interchanges: interchanges.length,
    logicalDistricts: districtGroups(zones).length,
    roadLengthByTierM: { highway: 0, arterial: 0, collector: 0, local: 0 },
    transitLengthM:
      project.plan.transit.reduce(
        (sum, line) => sum + (deriveTransitPath(line.stops).at(-1)?.distance ?? 0),
        0,
      ) * metresPerUnit(project.plan),
    landUseSharePct: landShare(project.plan.zones),
    roadLengthM: 0,
    overWaterM: null,
    crossings: null,
    localGradeOver6M: null,
    localGradeOver8M: null,
    collectorGradeOver8M: null,
    groundGradeOver8M: null,
    ...junctionMetrics(project, roads),
    steepM: null,
    components: 0,
  };
  if (data.hasWater) {
    metrics.overWaterM = 0;
    metrics.crossings = [];
  }
  if (data.relief) {
    metrics.steepM = 0;
    metrics.localGradeOver6M = 0;
    metrics.localGradeOver8M = 0;
    metrics.collectorGradeOver8M = 0;
    metrics.groundGradeOver8M = 0;
  }

  const districts = zones.map((zone) => ({
    zone,
    ...polygonInfo(zone.polygon),
  }));
  for (const d of districts) {
    checkLand(d, data, active, findings);
  }
  let meanWind: WindSurvey | undefined;
  if (project.plan.gameVersion === 'cs2') {
    meanWind = project.landscape?.survey?.wind;
  }
  if (mode === 'masterplan') {
    // 局部风场取代全图平均风，避免平均风和局部风相反时对同一片区重复告警。
    meanWind = undefined;
    const mask = buildableMask(data);
    metrics.coverage = measureCoverage(
      mask,
      project.plan.zones,
      data.spanM,
      project.developmentAreas,
    );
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
    checkWaterSources(project, districts, findings, unknowns);
  }
  if (mode === 'masterplan' || hasPhasing(project.plan)) {
    checkAccess(project, districts, roads, findings, mode === 'masterplan');
  }
  checkFlatSeams(project, data, geometry, findings);
  checkDistricts(districts, meanWind, findings);
  for (const [index, road] of roads.entries()) {
    checkAlignment(project.plan.roads[index]!, road, findings);
    checkRoute(road, data, active, metrics, findings);
  }
  if (mode === 'masterplan') {
    checkUrbanBalance(project, data, metrics, geometry, findings);
  }
  for (const conflict of roadConflicts(roads, metresPerUnit(project.plan))) {
    const { first, second, position, centerM, clearanceM } = conflict;
    const other = roads[first]!;
    findings.push(
      finding(
        roads[second]!,
        position,
        'error',
        'road_clearance',
        `与「${other.name}」同层路幅重叠，实体净距 ${clearanceM.toFixed(limits.precision)} 米。`,
        { otherId: other.id, centerM, clearanceM },
      ),
    );
  }
  checkTransitAlignment(project.plan.transit, findings);
  metrics.components = checkTopology(project, roads, junctions, findings);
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
 * 只提示显式开发组团内有定位信息的连续遗漏，山水腹地不参与评价。
 * @throws 无，缺测情况由覆盖统计报告。
 */
function checkCoverage(metrics: CoverageMetrics, out: AuditFinding[]): void {
  const scope = metrics.developmentMetrics;
  const gap = scope?.uncoveredBuildable[0];
  if (scope && gap) {
    out.push({
      severity: 'advisory',
      category: 'development_gap',
      position: gap.center,
      message: '开发范围内有未分配的连续可建地，请核对街坊用途、保留空间或开发边界。',
      measured: {
        unassignedAreaKm2: scope.unassignedAreaKm2,
        gapAreaKm2: gap.areaKm2,
      },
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
 * 核对取水锚点和供水用地与污染源的直接冲突。水面高程不能替代河流流向，
 * 供水类型及地下水污染范围无法从通用水务锚点推断。
 * @throws 无，缺少实测数据时报告待核实项。
 */
function checkWaterSources(
  project: Project,
  districts: District[],
  out: AuditFinding[],
  unknowns: string[],
): void {
  const intakes = (project.plan.landmarks ?? []).filter((item) => item.kind === 'water');
  const supplies = districts.filter((d) => d.zone.category === 'water_supply');
  if (!supplies.length && !intakes.length) {
    return;
  }
  const classic = project.plan.gameVersion === 'cs1';
  let subject = '地下水泵';
  if (classic) {
    subject = '水塔';
  }
  for (const source of districts) {
    if (!master.pollution.has(source.zone.category) && source.zone.category !== 'sewage') {
      continue;
    }
    const report = (feature: Feature, position: Point2D): void => {
      out.push(
        finding(
          feature,
          position,
          'error',
          'water_pollution',
          `供水位置与「${source.zone.name}」污染用地重叠，请将${subject}或取水口移出污染范围。`,
          { sourceId: source.zone.id },
        ),
      );
    };
    for (const intake of intakes) {
      if (pointInPolygon(intake.position, source.polygon)) {
        report(intake, intake.position);
      }
    }
    for (const supply of supplies) {
      if (overlap(source, supply) > 0) {
        report(supply.zone, supply.center);
      }
    }
  }
  // 仅预留供水用地的旧工程未指定取水点和供水方式，不推断具体设备。
  if (!intakes.length) {
    return;
  }
  if (districts.some((d) => d.zone.category === 'sewage')) {
    unknowns.push('缺少实测水流方向，请核实上游取水、下游排污及静水回流风险。');
  }
  if (classic) {
    unknowns.push('缺少地面污染实测范围，请核实水塔与污染源的隔离距离。');
  } else {
    unknowns.push('缺少地下水污染栅格，请核实地下水泵选址和污染范围。');
  }
}

/**
 * 按代际核对住宅、就业和基本市政，港口选址以实际岸线或航道为依据。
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
  const shipping =
    project.geojson?.lines.some((line) => line.transport === 'navigation') ||
    project.geojson?.connections?.some((c) => c.kind === 'ship');
  if (!categories.has('port') && (shipping || hasShore(data, mask))) {
    missing('missing_port', '检测到航道或连续可建岸线，建议核验港口选址');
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
  checkFinal: boolean,
): void {
  const local = roads.filter((r) => r.tier !== 'highway' && (r.grade ?? 'ground') === 'ground');
  const existing = (project.geojson?.lines ?? []).filter((line) => isRoad(line) && !line.structure);
  for (const d of districts) {
    if (isGreen(d.zone.category)) {
      continue;
    }
    const nearby = ({ points }: { points: Point2D[] }): boolean =>
      points.some((p, i) => i > 0 && reaches(d, points[i - 1]!, p));
    if (existing.some(nearby)) {
      continue;
    }
    const matches = local.filter(nearby);
    if (checkFinal && !matches.length) {
      out.push(
        finding(d.zone, d.center, 'error', 'unreachable_zone', '片区内部及边界均未发现可接入公路'),
      );
    }
    const phase = d.zone.phase;
    if (phase !== undefined && !matches.some((r) => visibleAtPhase(r.phase, phase))) {
      out.push(
        finding(
          d.zone,
          d.center,
          'warning',
          'phase_unreachable_zone',
          '第' + phase + '期建设片区尚无可接入的地面道路。',
          { phase },
        ),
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
    if (
      (road.tier !== 'local' && road.tier !== 'collector') ||
      (road.grade && road.grade !== 'ground')
    ) {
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
  let urbanTotalAreaKm2 = 0;
  let emittedDistrictSparse = false;
  const land = (n: number): number => Math.floor(((n + FRONTAGE.half) * lattice.side) / side);
  for (const d of districts) {
    if (!FRONTAGE.urban.has(d.zone.category)) {
      continue;
    }
    const districtAreaKm2 = d.area * (km / units.metresPerKm) ** 2;
    urbanTotalAreaKm2 += districtAreaKm2;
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
    if (!area || districtAreaKm2 < FRONTAGE.minAreaKm2) {
      continue;
    }
    const pct = (units.percent * covered) / area;
    if (pct < FRONTAGE.minPct) {
      emittedDistrictSparse = true;
      out.push(
        finding(
          d.zone,
          d.center,
          'warning',
          'sparse_streets',
          `沿街可建率仅 ${pct.toFixed(1)}%，请检查街坊进深、边缘收口或收缩过宽的开发边界。`,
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
    // 防止把疏街城区拆成大量小于 0.25 km² 的小方块后完全绕过单区疏街告警。
    if (
      !emittedDistrictSparse &&
      urbanTotalAreaKm2 >= FRONTAGE.aggregateMinAreaKm2 &&
      metrics.urbanZonablePct < FRONTAGE.aggregateMinPct
    ) {
      out.push({
        severity: 'warning',
        category: 'sparse_streets',
        message: `整体城镇沿街可建率仅 ${metrics.urbanZonablePct.toFixed(1)}%，请检查小块拆分分区是否缺少连贯支路网。`,
        measured: {
          urbanZonablePct: metrics.urbanZonablePct,
          urbanAreaKm2: urbanTotalAreaKm2,
        },
      });
    }
  }
  if (urban.length) {
    metrics.medianTileStreetM =
      (urban[Math.floor(urban.length / 2)]! + urban[Math.floor((urban.length - 1) / 2)]!) / 2;
  }
  return metrics;
}

/**
 * 计算两段向量之间的转向角（度），范围 0–180，0 表示直行，180 表示掉头。
 * @throws 无。
 */
function turnAngleDeg(a: Point2D, b: Point2D, c: Point2D): number {
  const v1x = b.x - a.x;
  const v1y = b.y - a.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 <= ALIGNMENT.repeat || l2 <= ALIGNMENT.repeat) {
    return 0;
  }
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  return Math.acos(cos) * ALIGNMENT.degrees;
}

/**
 * 判断转向角是否属于“既非直行、也非正交 90° 路口”的生硬折拐或锐角发卡弯。
 * @throws 无。
 */
function isAbruptKinkAngle(deg: number): boolean {
  if (deg >= URBAN_QUALITY.kinkMinDeg && deg <= URBAN_QUALITY.kinkMaxObliqueDeg) {
    return true;
  }
  return deg >= URBAN_QUALITY.kinkAcuteDeg;
}

/**
 * 检查城镇建设分区闭合街坊内是否存在过大无路空心洞，以及骨架干道是否存在过多非曲线生硬急折。
 * @throws 无。
 */
/**
 * 在规则工作网格上光栅化所有地面非高速道路并执行正反向两遍 Chamfer 距离变换，
 * 以便 O(1) 查询任意样点到最近地面道路的精确米制距离。
 * @throws 无。
 */
function roadDistanceFieldM(roads: RoadFeature[], km: number, side: number): Float32Array {
  const total = side * side;
  const dist = new Float32Array(total);
  dist.fill(side * 2);
  const cellM = (units.side * km) / side;
  const mark = (x: number, y: number): void => {
    const gx = Math.min(side - 1, Math.max(0, Math.floor((x * side) / units.side)));
    const gy = Math.min(side - 1, Math.max(0, Math.floor((y * side) / units.side)));
    dist[gy * side + gx] = 0;
  };
  for (const road of roads) {
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1]!;
      const b = road.points[i]!;
      const steps = Math.max(1, Math.ceil((distance(a, b) * side) / units.side) * 2);
      for (let s = 0; s <= steps; s++) {
        const p = mix(a, b, s / steps);
        mark(p.x, p.y);
      }
    }
  }
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const idx = y * side + x;
      let d = dist[idx]!;
      if (d === 0) {
        continue;
      }
      if (x > 0) {
        d = Math.min(d, dist[idx - 1]! + 1);
      }
      if (y > 0) {
        d = Math.min(d, dist[idx - side]! + 1);
        if (x > 0) {
          d = Math.min(d, dist[idx - side - 1]! + Math.SQRT2);
        }
        if (x + 1 < side) {
          d = Math.min(d, dist[idx - side + 1]! + Math.SQRT2);
        }
      }
      dist[idx] = d;
    }
  }
  for (let y = side - 1; y >= 0; y--) {
    for (let x = side - 1; x >= 0; x--) {
      const idx = y * side + x;
      let d = dist[idx]!;
      if (x + 1 < side) {
        d = Math.min(d, dist[idx + 1]! + 1);
      }
      if (y + 1 < side) {
        d = Math.min(d, dist[idx + side]! + 1);
        if (x > 0) {
          d = Math.min(d, dist[idx + side - 1]! + Math.SQRT2);
        }
        if (x + 1 < side) {
          d = Math.min(d, dist[idx + side + 1]! + Math.SQRT2);
        }
      }
      dist[idx] = d;
    }
  }
  for (let i = 0; i < total; i++) {
    dist[i] = dist[i]! * cellM;
  }
  return dist;
}

/**
 * 检查城镇建设分区闭合街坊内是否存在过大无路空心洞，以及骨架干道是否存在过多非曲线生硬急折。
 * @throws 无。
 */
function checkHollowBlocksAndKinks(
  project: Project,
  data: SurveyData,
  geometry: ReturnType<typeof derivePlanGeometry>,
  out: AuditFinding[],
): void {
  const km = metresPerUnit(project.plan);
  const urbanZones = project.plan.zones
    .filter((zone) => FRONTAGE.urban.has(zone.category))
    .map((zone) => ({ zone, info: polygonInfo(zone.polygon) }));

  const groundNonHw = geometry.roads.filter(
    (road) => road.tier !== 'highway' && (!road.grade || road.grade === 'ground'),
  );

  if (urbanZones.length > 0 && groundNonHw.length > 0) {
    const mask = buildableMask(data);
    const side = URBAN_QUALITY.hollowGridSide;
    const distM = roadDistanceFieldM(groundNonHw, km, side);
    const faces = streetFaces(groundNonHw);
    const limitM = URBAN_QUALITY.hollowMaxDiameterM[project.plan.gameVersion];
    const extremeM = URBAN_QUALITY.hollowExtremeDiameterM[project.plan.gameVersion];
    const hollowZoneIds = new Set<string>();
    let hollowFaces = 0;
    let worstDiameterM = 0;
    let worstPos: Point2D | undefined;

    for (const face of faces) {
      const areaM2 = face.area * km * km;
      if (
        areaM2 < URBAN_QUALITY.hollowMinFaceAreaM2 ||
        areaM2 > URBAN_QUALITY.hollowMaxFaceAreaM2
      ) {
        continue;
      }
      const box = polygonInfo(face.polygon);
      const overlappingUrban = urbanZones.filter(
        ({ info }) =>
          info.maxX >= box.minX &&
          info.minX <= box.maxX &&
          info.maxY >= box.minY &&
          info.minY <= box.maxY,
      );
      if (overlappingUrban.length === 0) {
        continue;
      }
      const minGx = Math.max(0, Math.floor((box.minX * side) / units.side));
      const maxGx = Math.min(side - 1, Math.ceil((box.maxX * side) / units.side));
      const minGy = Math.max(0, Math.floor((box.minY * side) / units.side));
      const maxGy = Math.min(side - 1, Math.ceil((box.maxY * side) / units.side));
      let faceMaxDiamM = 0;
      let facePos: Point2D | undefined;
      let faceZoneId: string | undefined;

      for (let gy = minGy; gy <= maxGy; gy++) {
        const y = ((gy + FRONTAGE.half) * units.side) / side;
        for (let gx = minGx; gx <= maxGx; gx++) {
          const diamM = 2 * distM[gy * side + gx]!;
          if (diamM <= limitM || diamM <= faceMaxDiamM) {
            continue;
          }
          const x = ((gx + FRONTAGE.half) * units.side) / side;
          const pt = { x, y };
          if (!pointInPolygon(pt, face.polygon)) {
            continue;
          }
          if (mask) {
            const mx = Math.min(
              lattice.side - 1,
              Math.max(0, Math.floor((gx * lattice.side) / side)),
            );
            const my = Math.min(
              lattice.side - 1,
              Math.max(0, Math.floor((gy * lattice.side) / side)),
            );
            if (!mask[my * lattice.side + mx]) {
              continue;
            }
          }
          const ownerZone = overlappingUrban.find(({ zone }) => pointInPolygon(pt, zone.polygon));
          if (!ownerZone) {
            continue;
          }
          faceMaxDiamM = diamM;
          facePos = pt;
          faceZoneId = ownerZone.zone.id;
        }
      }

      if (faceMaxDiamM > limitM && facePos && faceZoneId) {
        hollowFaces++;
        hollowZoneIds.add(faceZoneId);
        if (faceMaxDiamM > worstDiameterM) {
          worstDiameterM = faceMaxDiamM;
          worstPos = facePos;
        }
      }
    }

    const hollowSharePct = (units.percent * hollowZoneIds.size) / urbanZones.length;
    if (
      (hollowFaces >= URBAN_QUALITY.hollowMinCount &&
        hollowSharePct >= URBAN_QUALITY.hollowMaxZoneSharePct) ||
      worstDiameterM >= extremeM
    ) {
      out.push({
        severity: 'warning',
        category: 'hollow_urban_block',
        position: worstPos,
        message: `有 ${hollowZoneIds.size} 个城镇分区（${hollowFaces} 处闭合街坊）存在直径超过 ${limitM}m 的无路空心洞（最大约 ${Math.round(worstDiameterM)}m），请精简外框大环骨架并将内部街坊交给 generate-streets 密铺，或把大块空地明确划为公园。`,
        measured: {
          hollowZones: hollowZoneIds.size,
          hollowFaces,
          worstDiameterM: Math.round(worstDiameterM),
          hollowSharePct: Number(hollowSharePct.toFixed(URBAN_QUALITY.precision)),
        },
      });
    }
  }

  // 检出非曲线骨架干道内部的生硬折拐与锐角急弯。
  const skeletonRoads = project.plan.roads.filter(
    (road) =>
      (road.tier === 'arterial' || road.tier === 'collector') &&
      !road.id.startsWith('collector-auto-') &&
      road.curve !== 'spline',
  );
  if (skeletonRoads.length > 0) {
    let kinkCount = 0;
    let worstAngleDeg = 0;
    let worstKinkPos: Point2D | undefined;
    const minSegUnits = URBAN_QUALITY.kinkMinSegM / km;

    for (const road of skeletonRoads) {
      for (let i = 1; i < road.points.length - 1; i++) {
        const a = road.points[i - 1]!;
        const b = road.points[i]!;
        const c = road.points[i + 1]!;
        if (distance(a, b) < minSegUnits || distance(b, c) < minSegUnits) {
          continue;
        }
        const deg = turnAngleDeg(a, b, c);
        if (isAbruptKinkAngle(deg)) {
          kinkCount++;
          if (deg > worstAngleDeg) {
            worstAngleDeg = deg;
            worstKinkPos = b;
          }
        }
      }
    }

    // 同步核查同名干道首尾续接处的隐蔽硬折。
    const byName = new Map<string, RoadFeature[]>();
    for (const road of skeletonRoads) {
      if (!road.name) {
        continue;
      }
      const key = road.tier + ':' + road.name;
      const list = byName.get(key) ?? [];
      list.push(road);
      byName.set(key, list);
    }
    for (const group of byName.values()) {
      if (group.length < 2) {
        continue;
      }
      for (let i = 0; i < group.length; i++) {
        const r1 = group[i]!;
        if (r1.points.length < 2) {
          continue;
        }
        const ends1: Array<[Point2D, Point2D]> = [
          [r1.points[1]!, r1.points[0]!],
          [r1.points.at(-2)!, r1.points.at(-1)!],
        ];
        for (let j = i + 1; j < group.length; j++) {
          const r2 = group[j]!;
          if (r2.points.length < 2) {
            continue;
          }
          const ends2: Array<[Point2D, Point2D]> = [
            [r2.points[0]!, r2.points[1]!],
            [r2.points.at(-1)!, r2.points.at(-2)!],
          ];
          for (const [prev, joint1] of ends1) {
            for (const [joint2, next] of ends2) {
              if (distance(joint1, joint2) > STREET.epsilon) {
                continue;
              }
              const deg = turnAngleDeg(prev, joint1, next);
              if (isAbruptKinkAngle(deg)) {
                kinkCount++;
                if (deg > worstAngleDeg) {
                  worstAngleDeg = deg;
                  worstKinkPos = joint1;
                }
              }
            }
          }
        }
      }
    }

    const kinkSharePct = (units.percent * kinkCount) / skeletonRoads.length;
    if (
      kinkCount >= URBAN_QUALITY.kinkMinCount &&
      (kinkSharePct >= URBAN_QUALITY.kinkMaxRoadSharePct || kinkCount >= URBAN_QUALITY.kinkRawLimit)
    ) {
      out.push({
        severity: 'warning',
        category: 'abrupt_road_kink',
        position: worstKinkPos,
        message: `骨架主/次干道存在 ${kinkCount} 处非曲线生硬折拐或锐角弯（最大 ${Math.round(worstAngleDeg)}°），平原干道请走笔直正交轴线，沿河/沿山道路请改用 curve: "spline" 大半径缓弯。`,
        measured: {
          kinkCount,
          skeletonRoads: skeletonRoads.length,
          worstAngleDeg: Math.round(worstAngleDeg),
        },
      });
    }
  }
}

/**
 * 核对总规路网层级失衡、批量矩形切块、空心街坊、生硬折拐与过多非闭合断头路。
 * @throws 无。
 */
function checkUrbanBalance(
  project: Project,
  data: SurveyData,
  metrics: AuditReport['metrics'],
  geometry: ReturnType<typeof derivePlanGeometry>,
  out: AuditFinding[],
): void {
  const { arterial, collector, local } = metrics.roadLengthByTierM;
  const nonHighwayM = arterial + collector + local;
  if (nonHighwayM >= URBAN_QUALITY.minNonHighwayM) {
    const arterialSharePct = (units.percent * arterial) / nonHighwayM;
    if (arterialSharePct > URBAN_QUALITY.maxArterialSharePct) {
      out.push({
        severity: 'warning',
        category: 'arterial_overuse',
        message: `非高速道路中主干道占比达 ${arterialSharePct.toFixed(URBAN_QUALITY.precision)}%，请精简多余主干道并将社区街道降回 2 车道集散道或支路，确保沿街生成建筑地块。`,
        measured: {
          arterialSharePct,
          arterialM: arterial,
          nonHighwayM,
        },
      });
    }
  }

  const urbanZones = project.plan.zones.filter((zone) => FRONTAGE.urban.has(zone.category));
  if (urbanZones.length >= URBAN_QUALITY.minUrbanZones) {
    const quadCount = urbanZones.filter(
      (zone) => zone.polygon.length === URBAN_QUALITY.quadVertices,
    ).length;
    const quadSharePct = (units.percent * quadCount) / urbanZones.length;
    if (quadSharePct > URBAN_QUALITY.maxQuadSharePct) {
      out.push({
        severity: 'advisory',
        category: 'rectangular_urban_zones',
        message: `城镇分区中四顶点矩形占 ${quadSharePct.toFixed(URBAN_QUALITY.precision)}%（${quadCount}/${urbanZones.length}），请核实是否由 generate-districts 顺地形生长而非手工批量切块。`,
        measured: {
          quadSharePct,
          quadCount,
          urbanZones: urbanZones.length,
        },
      });
    }
  }

  const nonHighwayRoads = geometry.roads.filter((road) => road.tier !== 'highway');
  if (nonHighwayRoads.length > 0) {
    const graph = streetGraph(nonHighwayRoads);
    const margin = URBAN_QUALITY.deadEndEdgeMargin;
    let deadEnds = 0;
    for (const node of graph.nodes) {
      if (node.edges.length !== 1) {
        continue;
      }
      if (
        node.x <= margin ||
        node.x >= units.side - margin ||
        node.y <= margin ||
        node.y >= units.side - margin
      ) {
        continue;
      }
      const road = nonHighwayRoads[node.edges[0]!.index]!;
      if (road.note === STREET.tailNote) {
        continue;
      }
      deadEnds++;
    }
    const deadEndSharePct = (units.percent * deadEnds) / graph.nodes.length;
    if (
      deadEnds >= URBAN_QUALITY.deadEndMinCount &&
      (deadEndSharePct >= URBAN_QUALITY.deadEndMaxNodeSharePct ||
        deadEnds >= URBAN_QUALITY.deadEndRawLimit)
    ) {
      out.push({
        severity: 'warning',
        category: 'dead_end_streets',
        message: `非高速路网存在 ${deadEnds} 处非闭合断头端点（占节点 ${deadEndSharePct.toFixed(URBAN_QUALITY.precision)}%），请勿在 generate-streets 后手工脚本插断头短线，应通过顺畅骨架主次轴并重跑 generate-streets 生成完整街网。`,
        measured: {
          deadEnds,
          graphNodes: graph.nodes.length,
          deadEndSharePct,
        },
      });
    }
  }

  checkHollowBlocksAndKinks(project, data, geometry, out);
}

/**
 * 两侧均已布街才提示连通机会。使用原始地块共边和派生道路中心线，
 * 不把圆角、无测绘数据或由铁路隔断的边界误判为格网缺口。
 * @throws 测绘高程无效时透传采样错误。
 */
function checkFlatSeams(
  project: Project,
  data: SurveyData,
  geometry: ReturnType<typeof derivePlanGeometry>,
  out: AuditFinding[],
): void {
  const { relief } = data;
  if (!relief) {
    return;
  }
  const km = metresPerUnit(project.plan);
  const height = ({ x, y }: Point2D): number =>
    toMetres(relief, atUV(relief, x / units.side, y / units.side));
  const obstacles = streetBarriers(project.plan, geometry, project);
  const streets = geometry.roads.filter(
    (r) => r.tier === 'local' && (!r.grade || r.grade === 'ground'),
  );
  const areas = project.plan.zones
    .filter((z) => FRONTAGE.urban.has(z.category) && (!z.style || z.style === 'grid'))
    .filter((z) => streets.some((r) => r.points.some((p) => pointInPolygon(p, z.polygon))));
  const passable = (p: Point2D): boolean =>
    !isWet(relief, p.x / units.side, p.y / units.side, height(p)) &&
    slopeAt(p, km, height) <= HILL.flat &&
    !obstacles.some((o) => intrudes(p, p, o));
  // 桥上接缝同样表示两侧已经贯通。只碰到共边而没有另一侧续接的端点不计入。
  const local = geometry.roads.filter(
    (r) => r.tier === 'local' || r.id.startsWith('collector-auto-'),
  );
  const crossing = (a: Point2D, b: Point2D): boolean => {
    const sides = new Map<string, number>();
    for (const { points } of local) {
      for (let i = 1; i < points.length; i++) {
        const c = points[i - 1]!,
          d = points[i]!;
        // 共边拆分后的桥头会因浮点插值落在参数区间外一两个舍入单位。
        // 两个方向仍须共点且分处共边两侧，单侧触点不算贯通。
        let t = intersection(c, d, a, b);
        if (t === null && distance(c, projectPoint(c, a, b)) <= HILL.epsilon) {
          t = 0;
        }
        if (t === null && distance(d, projectPoint(d, a, b)) <= HILL.epsilon) {
          t = 1;
        }
        if (t === null) {
          continue;
        }
        if (t > HILL.epsilon && t < 1 - HILL.epsilon) {
          return true;
        }
        let point = c;
        let peer = d;
        if (t > HILL.half) {
          point = d;
          peer = c;
        }
        const key = pointKey(point);
        const sign = Math.sign((b.x - a.x) * (peer.y - point.y) - (b.y - a.y) * (peer.x - point.x));
        if (sign && sides.get(key) === -sign) {
          return true;
        }
        sides.set(key, sign);
      }
    }
    return false;
  };
  for (const [i, zone] of areas.entries()) {
    for (const other of areas.slice(i + 1)) {
      const edges = sharedEdges(zone, other);
      if (!edges.length || edges.some(([a, b]) => crossing(a, b))) {
        continue;
      }
      let length = 0;
      for (const [a, b] of edges) {
        const span = Math.hypot(b.x - a.x, b.y - a.y) * km;
        const steps = Math.ceil(span / HILL.cellM);
        for (let j = 0; j < steps; j++) {
          const t = (j + HILL.half) / steps;
          if (passable({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })) {
            length += span / steps;
          }
        }
      }
      if (length >= FRONTAGE.sharedLengthM) {
        out.push(
          finding(
            zone,
            edges[0]![0],
            'advisory',
            'flat_boundary_gap',
            zone.name + ' 与 ' + other.name + ' 之间有连续平地，两侧街坊尚无直接接点。',
            { neighbor: other.id, passableM: Math.round(length) },
          ),
        );
      }
    }
  }
}
