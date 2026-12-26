import { expect, it } from 'vitest';
import { derivePlanGeometry, deriveRoadPath } from '../src/core/plan-geometry';
import { pointInPolygon, projectPoint } from '../src/core/geometry-edit';
import { intersection } from '../src/core/planning/probe';
import { auditPlan, generateDistricts, generateLocalStreets } from '../src/core/planning';
import { STREET } from '../src/core/planning/street-skeleton';
import { physicalRoadWidthM } from '../src/core/scale';
import { streetGraph, streetFaces } from '../src/core/planning/street-graph';
import { streetGrade, HILL } from '../src/core/planning/terrain-streets';
import { newProject } from '../src/core/projects';
import { projectSchema, type Project } from '../src/core/schema';
import { encodeWaterMask } from '../src/core/survey';
import { pngURL } from '../src/core/protocol/png';
import { encodeHeight } from '../src/core/terrain/height-png';
import type { Point2D, RoadFeature, ZoneFeature } from '../src/types/planner';

const F = Object.freeze({
  side: 256,
  length: 1000,
  km: 1,
  codesPerM: 100,
  top: 65535,
  edge: 40,
  begin: 30,
  seam: 500,
  baseY: 850,
  mild: 0.05,
  steep: 0.17,
  hill: 0.1,
  flat: 0.02,
  minimumCrossings: 4,
  seedX: 180,
  quarter: 250,
  tolerance: 0.01,
  maxFourWay: 0.15,
  maxDiameterM: 150,
  probeStepM: 5,
  townKm: 3,
  minBridges: 3,
  maxBridgeGapM: 750,
});
const xy = (x: number, y: number): Point2D => ({ x, y });
const rect = (a: number, b: number): Point2D[] => [
  xy(a, F.begin),
  xy(b, F.begin),
  xy(b, F.length - F.begin),
  xy(a, F.length - F.begin),
];

/**
 * 一公里、向东抬升的实测高程图。按厘米编码，区分采样引入的误差和真实超坡。
 * @throws 高度编码失败时透传错误。
 */
function hillside(grade: number): Project {
  const side = F.side;
  const samples = Uint16Array.from({ length: side ** 2 }, (_, i) =>
    Math.round(((i % side) / (side - 1)) * F.length * grade * F.codesPerM),
  );
  const doc = newProject(
    'cs2',
    '坡面',
    pngURL(encodeHeight({ side, samples })),
    'height',
    null,
    'hill',
  );
  doc.plan.mapSizeKm = F.km;
  doc.elevation = { minM: 0, maxM: F.top / F.codesPerM };
  doc.plan.zones = [
    {
      id: 'land',
      name: '花园',
      category: 'residential_low',
      style: 'organic',
      polygon: rect(F.edge, F.length - F.edge),
    },
  ];
  doc.plan.roads = [
    {
      id: 'spine',
      name: '山脚路',
      tier: 'collector',
      points: [xy(0, F.baseY), xy(F.length, F.baseY)],
    },
  ];
  return doc;
}

/**
 * 仅西区有外部接入，东区必须靠共享主街到达。两侧分期不同且长边对接两短边。
 * @throws 高度编码失败时透传错误。
 */
function town(): Project {
  const doc = hillside(0);
  const east = rect(F.seam, F.length - F.edge);
  east.push(xy(F.seam, F.seam));
  doc.plan.zones = [
    {
      id: 'west',
      name: '高密城',
      phase: 1,
      style: 'grid',
      category: 'residential_high',
      polygon: rect(F.edge, F.seam),
    },
    { id: 'east', name: '创新园', phase: 2, style: 'grid', category: 'office', polygon: east },
  ];
  doc.plan.roads[0]!.points = [xy(F.seedX, 0), xy(F.seedX, F.length)];
  return doc;
}

const atSeam = (road: RoadFeature): Point2D[] =>
  road.points.filter((p) => Math.abs(p.x - F.seam) < F.tolerance);
it('共享边界统一扫描并按分期拆分，每个贯通点坐标精确一致且可重复生成', () => {
  const doc = town();
  const { roads, updatedPlan } = generateLocalStreets(doc);
  const stations = (phase: number): number[] =>
    roads
      .filter((r) => r.phase === phase)
      .flatMap(atSeam)
      .map((p) => p.y)
      .sort((a, b) => a - b);
  expect(new Set(stations(1)).size).toBeGreaterThanOrEqual(F.minimumCrossings);
  expect(stations(1)).toEqual(stations(2));
  expect(generateLocalStreets({ ...doc, plan: updatedPlan }).updatedPlan).toEqual(updatedPlan);
  expect(projectSchema.safeParse({ ...doc, plan: updatedPlan }).success).toBe(true);
  expect(
    auditPlan({ ...doc, plan: updatedPlan }).findings.some(
      (f) => f.category === 'flat_boundary_gap',
    ),
  ).toBe(false);
});

it('地面铁路和高速隔断格网，高架及隧道不截断真实平地', () => {
  const doc = town();
  const points = [xy(F.seam, 0), xy(F.seam, F.length)];
  doc.plan.roads.push({ id: 'barrier', name: '高速', tier: 'highway', points });
  expect(generateLocalStreets(doc).roads.flatMap(atSeam)).toHaveLength(0);
  for (const grade of ['elevated', 'tunnel'] as const) {
    doc.plan.roads.at(-1)!.grade = grade;
    expect(generateLocalStreets(doc).roads.flatMap(atSeam).length).toBeGreaterThan(0);
  }
  doc.plan.transit = [{ id: 'track', mode: 'train', name: '铁路', stops: points }];
  const { roads, updatedPlan } = generateLocalStreets(doc);
  expect(roads.filter((r) => r.grade !== 'elevated').flatMap(atSeam)).toHaveLength(0);
  expect(auditPlan({ ...doc, plan: updatedPlan }).metrics.railBridges).toBeGreaterThan(0);
});

it('共边局部有铁路时只允许独立高架段跨线，桥头在同一坐标交接分期', () => {
  const doc = town();
  const a = xy(F.seam, F.quarter),
    b = xy(F.seam, F.baseY);
  doc.plan.transit = [{ id: 'rail', mode: 'train', name: '铁路', stops: [a, b] }];
  const { updatedPlan } = generateLocalStreets(doc);
  const local = derivePlanGeometry(updatedPlan).roads.filter(
    (r) => r.tier === 'local' || r.id.startsWith('collector-auto-'),
  );
  const crossing = local.filter((r) =>
    r.points.some((p, i) => i > 0 && intersection(a, b, r.points[i - 1]!, p) !== null),
  );
  expect(crossing.length).toBeGreaterThan(0);
  for (const road of crossing) {
    expect(road.grade).toBe('elevated');
    expect(road.tier).toBe('collector');
    expect(road.lanes).toBe(STREET.corridorLanes);
    expect(
      crossing.some(
        (r) =>
          r.phase !== road.phase &&
          atSeam(r).some((q) => atSeam(road).some((p) => p.x === q.x && p.y === q.y)),
      ),
    ).toBe(true);
  }
});

it('水域即使仅宽一个掩膜像元，也不能让跨区扫描线贯穿', () => {
  const doc = town();
  const cells = Uint8Array.from({ length: F.side ** 2 }, (_, i) =>
    Number(i % F.side === F.side / 2),
  );
  doc.landscape = { survey: { waterMask: encodeWaterMask(F.side, cells) } };
  expect(generateLocalStreets(doc).roads.every((r) => r.phase === 1)).toBe(true);
});

it('两侧各有内街而平地共边不贯通时给出建议，铁路阻隔不误报', () => {
  const doc = town();
  for (const x of [F.quarter, F.length - F.quarter]) {
    doc.plan.roads.push({
      id: 'hand-' + x,
      name: '内街',
      tier: 'local',
      points: [xy(x, F.quarter), xy(x, F.baseY)],
    });
  }
  const gaps = (): number =>
    auditPlan(doc).findings.filter((f) => f.category === 'flat_boundary_gap').length;
  expect(gaps()).toBe(1);
  doc.plan.transit = [
    { id: 'rail', mode: 'train', name: '站线', stops: [xy(F.seam, 0), xy(F.seam, F.length)] },
  ];
  expect(gaps()).toBe(0);
});

it('只有显式开发斜边生成收边样条，至少两条格网街精准接到真实曲线', () => {
  const doc = hillside(0);
  const zone = doc.plan.zones[0]!;
  zone.style = 'grid';
  zone.polygon.splice(1, 1, xy(F.seam - F.edge, F.begin), xy(F.length - F.edge, F.seam + F.edge));
  expect(generateLocalStreets(doc).roads.some((r) => r.curve === 'spline')).toBe(false);
  doc.developmentAreas = [
    {
      id: zone.id,
      name: zone.name,
      polygon: zone.polygon,
    },
  ];
  const { updatedPlan } = generateLocalStreets(doc);
  const locals = derivePlanGeometry(updatedPlan).roads.filter(
    (r) => r.tier === 'local' || r.id.startsWith('collector-auto-'),
  );
  const arcs = locals.filter((r) => r.curve === 'spline');
  expect(arcs).toHaveLength(1);
  const contacts = locals.filter(
    (r) =>
      r.curve === 'fillet' &&
      r.points.some((q) => arcs[0]!.points.some((p) => p.x === q.x && p.y === q.y)),
  );
  expect(contacts.length).toBeGreaterThanOrEqual(2);
});

it('连续坡面闭合集散环与曲线支路共点，台地维持有机风貌，陡坡停止开发', () => {
  const doc = hillside(F.mild);
  const { roads, updatedPlan } = generateLocalStreets(doc);
  expect(roads.length).toBeGreaterThan(0);
  const paths = derivePlanGeometry(updatedPlan).roads.slice(doc.plan.roads.length);
  for (const road of paths) {
    expect(road.curve).toBe('spline');
    expect(streetGrade(road.points, F.km, (p) => p.x * F.mild).max).toBeLessThanOrEqual(
      HILL.maximum,
    );
  }
  const nodes = streetGraph(paths).nodes.filter((n) => n.edges.length >= 3);
  expect(nodes.filter((n) => n.edges.length >= 4).length / nodes.length).toBeLessThanOrEqual(
    F.maxFourWay,
  );
  // 到街坊边界的距离为 1-Lipschitz，半格对角线给出保守上界。
  for (const { polygon } of streetFaces(paths)) {
    let max = 0;
    const x = polygon.map((p) => p.x),
      y = polygon.map((p) => p.y);
    for (let u = Math.min(...x); u <= Math.max(...x); u += F.probeStepM) {
      for (let v = Math.min(...y); v <= Math.max(...y); v += F.probeStepM) {
        const p = xy(u, v);
        if (!pointInPolygon(p, polygon)) {
          continue;
        }
        let radius = Infinity;
        for (const [i, q] of polygon.entries()) {
          const near = projectPoint(p, q, polygon[(i + 1) % polygon.length]!);
          radius = Math.min(radius, Math.hypot(u - near.x, v - near.y));
        }
        max = Math.max(max, radius);
      }
    }
    expect(2 * max + Math.SQRT2 * F.probeStepM).toBeLessThanOrEqual(F.maxDiameterM);
  }
  expect(streetFaces(paths.filter((r) => r.tier === 'collector')).length).toBeGreaterThan(0);
  expect(auditPlan({ ...doc, plan: updatedPlan }).metrics.localGradeOver8M).toBe(0);
  const terrace = generateLocalStreets(hillside(F.flat)).roads;
  expect(terrace.length).toBeGreaterThan(0);
  expect(terrace.every((r) => r.curve === 'spline')).toBe(true);
  expect(generateLocalStreets(hillside(F.steep)).roads).toHaveLength(0);
});

it('连接坡道过陡时只保留有入口且具备回转净空的有限尽端', () => {
  const doc = hillside(F.hill);
  const { roads, updatedPlan } = generateLocalStreets(doc);
  expect(roads.length).toBeGreaterThan(0);
  for (const road of roads) {
    expect(road.points[0]!.y).toBe(F.baseY);
    expect(road.points.at(-1)!.y).not.toBe(F.baseY);
    const path = deriveRoadPath(road, updatedPlan);
    expect(path.at(-1)!.distance).toBeLessThanOrEqual(HILL.terminalM + F.tolerance);
    expect(path.at(-1)!.distance).toBeGreaterThanOrEqual(HILL.minTailM);
    expect(streetGrade(path, F.km, (p) => p.x * F.hill).over8M).toBe(0);
  }
  doc.plan.roads = [];
  expect(generateLocalStreets(doc).roads).toHaveLength(0);
});

it('按原始高程累计超坡里程，桥隧不计入地面支路，缺高程返回未知', () => {
  const doc = hillside(F.hill);
  const road: RoadFeature = {
    ...doc.plan.roads[0]!,
    tier: 'local',
    points: [xy(F.quarter, F.seam), xy(F.length - F.quarter, F.seam)],
  };
  doc.plan.roads = [road, { ...road, id: 'bridge', grade: 'elevated' }];
  const { metrics } = auditPlan(doc);
  expect(metrics.localGradeOver6M).toBeCloseTo(F.seam);
  expect(metrics.localGradeOver8M).toBeCloseTo(F.seam);
  delete doc.elevation;
  expect(auditPlan(doc).metrics.localGradeOver8M).toBeNull();
});

it('分区生长按派生曲线阻隔，桥隧与关闭屏障完全相同', () => {
  const doc = hillside(0);
  doc.plan.zones = [];
  doc.landscape = { survey: { waterMask: encodeWaterMask(F.side, new Uint8Array(F.side ** 2)) } };
  const road: RoadFeature = {
    id: 'arc',
    name: '弯道',
    tier: 'highway',
    curve: 'spline',
    points: [xy(F.quarter, 0), xy(F.seam, F.quarter), xy(F.quarter, F.length)],
  };
  doc.plan.roads = [road];
  const seeds = town().plan.zones.map(({ id, name, category }: ZoneFeature, i) => ({
    id,
    name,
    category,
    x: F.seedX + i * F.seam,
    y: F.seam,
  }));
  const zones = (roadBarriers: boolean): ZoneFeature[] =>
    generateDistricts(doc, { seeds, roadBarriers }).zones;
  const free = zones(false);
  const blocked = zones(true);
  expect(blocked).not.toEqual(free);
  const original = road.points;
  road.points = deriveRoadPath(road, doc.plan).map(({ x, y }) => ({ x, y }));
  delete road.curve;
  expect(zones(true)).toEqual(blocked);
  road.points = original;
  for (const grade of ['tunnel', 'elevated'] as const) {
    road.grade = grade;
    expect(zones(true)).toEqual(free);
  }
});

it('主线只接集散口，分期跨铁路桥按实测里程均布且重复生成不累加', () => {
  const doc = town();
  doc.plan.mapSizeKm = F.townKm;
  doc.plan.roads[0]!.tier = 'arterial';
  doc.plan.transit = [
    { id: 'rail', name: '干线', mode: 'train', stops: [xy(F.seam, 0), xy(F.seam, F.length)] },
  ];
  const { updatedPlan, roads } = generateLocalStreets(doc);
  const { metrics } = auditPlan({ ...doc, plan: updatedPlan });
  expect(metrics.arterialMinJunctionGapM).toBeGreaterThanOrEqual(STREET.accessM);
  expect(metrics.localDirectToArterial).toBe(0);
  expect(metrics.railBridges).toBeGreaterThanOrEqual(F.minBridges);
  const decks = roads.filter((r) => r.grade === 'elevated');
  const positions = [...new Set(decks.flatMap(atSeam).map((p) => p.y))].sort((a, b) => a - b);
  expect(positions.length).toBe(metrics.railBridges);
  const ordinary = roads.filter(
    (r) =>
      r.tier === 'collector' &&
      !r.grade &&
      r.points.some((p) => p.x === F.seedX) &&
      !positions.includes(r.points[0]!.y),
  );
  expect(ordinary.length).toBeGreaterThan(0);
  expect(ordinary.every((r) => r.lanes === EDGE.lanes)).toBe(true);
  let prev = 0;
  for (const station of positions.concat(F.length)) {
    expect((station - prev) * F.townKm).toBeLessThanOrEqual(F.maxBridgeGapM);
    prev = station;
  }
  for (const y of positions) {
    const corridor = roads.filter(
      (r) =>
        r.tier === 'collector' &&
        r.lanes === STREET.corridorLanes &&
        r.points.every((p) => p.y === y),
    );
    const nodes = streetGraph(corridor).nodes;
    expect(nodes.filter((n) => n.edges.length === 1)).toHaveLength(2);
    expect(Math.min(...nodes.map((n) => n.x))).toBeLessThanOrEqual(F.seedX);
    expect(Math.max(...nodes.map((n) => n.x))).toBeGreaterThan(F.length - F.seedX);
  }
  expect(generateLocalStreets({ ...doc, plan: updatedPlan }).updatedPlan).toEqual(updatedPlan);
});

const EDGE = Object.freeze({
  mainY: 90,
  bendY: 152,
  gapM: 9.3,
  overlapM: -10.7,
  limitM: 100,
  minDepthM: 65,
  maxDepthM: 140,
  lanes: 2,
  widthM: 16,
  wideM: 24,
  shared: 2,
  shoreX: 880,
  shoreShift: 28,
  shoreBandM: 224,
  probes: [320, 440, 560, 680],
});

it('同层路幅净距以真实车道宽度计，合法十字口、共线接点、跨层不误报', () => {
  const doc = hillside(0);
  const main = doc.plan.roads[0]!;
  main.lanes = STREET.corridorLanes;
  expect(physicalRoadWidthM(main)).toBe(EDGE.wideM);
  const y = F.baseY - EDGE.gapM;
  const close: RoadFeature = {
    id: 'close',
    name: '支路',
    tier: 'local',
    points: [xy(F.quarter, y), xy(F.seam, y)],
  };
  expect(physicalRoadWidthM(close)).toBe(EDGE.widthM);
  doc.plan.roads.push(close);
  const conflicts = (): ReturnType<typeof auditPlan>['findings'] =>
    auditPlan(doc).findings.filter((f) => f.category === 'road_clearance');
  expect(conflicts()[0]?.severity).toBe('error');
  expect(conflicts()[0]?.measured?.clearanceM).toBeCloseTo(EDGE.overlapM);
  const touching = F.baseY - (EDGE.wideM + EDGE.widthM) / 2;
  close.points = [xy(F.quarter, touching), xy(F.seam, touching)];
  expect(conflicts()).toHaveLength(0);
  close.points = [xy(F.quarter, y), xy(F.seam, y)];
  close.grade = 'elevated';
  expect(conflicts()).toHaveLength(0);
  delete close.grade;
  close.points = [xy(F.seam, F.quarter), xy(F.seam, F.length)];
  expect(conflicts()).toHaveLength(0);
  main.points[1]!.x = F.seam;
  close.points = [xy(F.seam, F.baseY), xy(F.length, F.baseY)];
  expect(conflicts()).toHaveLength(0);
  close.points[0]!.x = F.quarter;
  expect(conflicts()).toHaveLength(1);
  // 先共线重叠再从同一节点折出，不能被相邻的合法接点豁免。
  close.points = [xy(F.seam, F.baseY), xy(F.quarter, F.baseY), xy(F.quarter, F.seam)];
  main.points.splice(1, 0, xy(F.quarter, F.baseY));
  expect(conflicts()).toHaveLength(1);
});

it.each(['waterfront', 'organic'] as const)(
  '连续平原的 %s 与主城共享轴线、模数和分期接缝',
  (style) => {
    const doc = town();
    const original = generateLocalStreets(doc);
    doc.plan.zones[1]!.style = style;
    const next = generateLocalStreets(doc);
    expect(next.roads).toEqual(original.roads);
    const collectors = next.roads.filter((r) => r.tier === 'collector');
    expect(collectors.length).toBeGreaterThan(0);
    expect(collectors.every((r) => r.lanes === EDGE.lanes)).toBe(true);
    expect(
      generateLocalStreets(
        { ...doc, plan: next.updatedPlan },
        {
          zoneIds: ['east'],
        },
      ).updatedPlan,
    ).toEqual(next.updatedPlan);
  },
);

it('弯曲主干内侧以双车道服务街收口，末排等分进深且净距合格', () => {
  const doc = hillside(0);
  doc.plan.zones[0]!.style = 'grid';
  const main = doc.plan.roads[0]!;
  main.tier = 'arterial';
  main.curve = 'spline';
  main.lanes = STREET.corridorLanes;
  main.points = [xy(0, EDGE.mainY), xy(F.seam, EDGE.bendY), xy(F.length, EDGE.mainY)];
  const { updatedPlan, roads } = generateLocalStreets(doc);
  const service = roads.find((r) => r.curve === 'spline');
  expect(service).toMatchObject({ tier: 'collector', lanes: EDGE.lanes });
  expect(updatedPlan.roads[0]).toEqual(main);
  const paths = derivePlanGeometry(updatedPlan).roads;
  const report = auditPlan({ ...doc, plan: updatedPlan });
  expect(report.findings.filter((f) => f.category === 'road_clearance')).toEqual([]);
  expect(report.metrics.localDirectToArterial).toBe(0);
  for (const x of EDGE.probes) {
    const hits: number[] = [];
    for (const road of paths) {
      for (let i = 1; i < road.points.length; i++) {
        const a = road.points[i - 1]!;
        const b = road.points[i]!;
        if (a.x > x !== b.x > x) {
          hits.push(a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x));
        }
      }
    }
    hits.sort((a, b) => a - b);
    expect(hits[1]! - hits[0]!).toBeLessThan(EDGE.limitM);
    for (let i = 1; i <= EDGE.shared; i++) {
      const depth = hits[i + 1]! - hits[i]!;
      expect(depth).toBeGreaterThan(EDGE.minDepthM);
      expect(depth).toBeLessThan(EDGE.maxDepthM);
    }
  }
});

it('生成期避让已建宽路，保留用户的四车道和无冲突的其余街坊', () => {
  const doc = town();
  const original = generateLocalStreets(doc);
  const row = original.roads.find(
    (r) => r.points.every((p) => p.y === r.points[0]!.y) && r.phase === 2,
  )!;
  const y = row.points[0]!.y + EDGE.gapM;
  const manual: RoadFeature = {
    id: 'manual',
    name: '既有走廊',
    tier: 'collector',
    lanes: STREET.corridorLanes,
    points: [xy(F.seam, y), xy(F.length, y)],
  };
  doc.plan.roads.push(manual);
  const next = generateLocalStreets(doc);
  expect(next.roads.length).toBeGreaterThan(0);
  expect(next.updatedPlan.roads.find((r) => r.id === manual.id)?.lanes).toBe(STREET.corridorLanes);
  expect(next.roads.some((r) => r.points.every((p) => p.y === row.points[0]!.y))).toBe(false);
  const report = auditPlan({ ...doc, plan: next.updatedPlan });
  expect(report.findings.filter((f) => f.category === 'road_clearance')).toEqual([]);
});

it('真实曲岸只改变平原末排，内陆街道跨越功能边界后保持同向', () => {
  const doc = town();
  doc.plan.zones[1]!.style = 'waterfront';
  const cells = Uint8Array.from({ length: F.side ** 2 }, (_, i) => {
    const x = ((i % F.side) * F.length) / F.side;
    const y = Math.floor(i / F.side) / F.side;
    return Number(x > EDGE.shoreX + EDGE.shoreShift * Math.sin(y * Math.PI));
  });
  doc.landscape = { survey: { waterMask: encodeWaterMask(F.side, cells) } };
  const { roads, updatedPlan } = generateLocalStreets(doc);
  const shore = roads.filter((r) => r.curve === 'spline');
  expect(shore).toHaveLength(1);
  const limit = EDGE.shoreX - EDGE.shoreBandM;
  expect(shore[0]!.points.every((p) => p.x > limit)).toBe(true);
  const through = roads.filter((r) => r.phase === 2 && atSeam(r).length > 0);
  expect(through.length).toBeGreaterThanOrEqual(F.minimumCrossings);
  for (const road of through) {
    const seam = atSeam(road)[0]!;
    expect(
      road.points.filter((p) => p.x < limit).every((p) => Math.abs(p.y - seam.y) < F.tolerance),
    ).toBe(true);
    expect(roads.some((r) => r.phase === 1 && atSeam(r).some((p) => p.y === seam.y))).toBe(true);
  }
  expect(
    auditPlan({ ...doc, plan: updatedPlan }).findings.filter(
      (f) => f.category === 'road_clearance',
    ),
  ).toEqual([]);
});
