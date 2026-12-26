import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  derivePlanGeometry,
  districtGroups,
  districtName,
  transitStopMarkers,
} from '../src/core/plan-geometry';
import { buildSameDistrictEdgeSet } from '../src/core/renderer';
import { validatePlan } from '../src/core/schema';
import { newProject } from '../src/core/projects';
import { auditPlan, generateLocalStreets } from '../src/core/planning';
import { projectPoint } from '../src/core/geometry-edit';
import type { MapPlan, Point2D, ZoneFeature } from '../src/types/planner';

const FIXTURE = Object.freeze({
  path: 'tests/planning-geometry.fixture.json',
  perimeter: 1040,
  arc: { x: 100, y: 134 },
  limit: 1000,
  tolerance: 1e-6,
  minContacts: 3,
});

/**
 * 与 C# 场景测试使用同一份控制点和分区数据。
 * @throws 文件不可读或要素不符合契约时透传异常。
 */
function fixture(): MapPlan {
  return validatePlan(JSON.parse(readFileSync(FIXTURE.path, 'utf8')));
}

/**
 * 统计实际提交给画布的边长，避免只验证分组而遗漏丁字缝。
 * @throws 无。
 */
function perimeter(zones: ZoneFeature[]): number {
  return [...buildSameDistrictEdgeSet(zones).values()]
    .flat()
    .reduce((sum, { a, b }) => sum + Math.hypot(a.x - b.x, a.y - b.y), 0);
}

it('与 Mod 同一基准：周期闭环、边界手柄及未指定曲线的短正交集散道', () => {
  const plan = fixture();
  const [ring, edge, short] = derivePlanGeometry(plan).roads;
  expect(ring!.points[0]).toMatchObject(FIXTURE.arc);
  expect(ring!.points.at(-1)).toMatchObject(FIXTURE.arc);
  expect(
    edge!.points.every(({ x, y }) => x >= 0 && y >= 0 && x <= FIXTURE.limit && y <= FIXTURE.limit),
  ).toBe(true);
  expect(edge!.points).toContainEqual(expect.objectContaining(plan.interchanges[0]!.position));
  expect(edge!.points[1]!.y).toBeLessThan(edge!.points[0]!.y);
  expect(edge!.points.at(-2)!.y).toBeGreaterThan(edge!.points[0]!.y);
  expect(short!.points.map(({ x, y }) => ({ x, y }))).toEqual(plan.roads.at(-1)!.points);
});

it('长边对两段短边抵消，部分重叠只保留外露部分，旧版括号序号与显式 ID 各按契约处理', () => {
  const { zones } = fixture();
  expect(perimeter(zones)).toBeCloseTo(FIXTURE.perimeter);
  expect(perimeter(zones.slice(0, 2))).toBeCloseTo(FIXTURE.perimeter);
  const old = zones.map((z, i) => ({
    ...z,
    districtId: undefined,
    name: ['南峰', ' 南峰  （2）', '南峰 (3) '][i]!,
  }));
  expect(districtGroups(old)).toHaveLength(1);
  expect(old.map(districtName)).toEqual(['南峰', '南峰', '南峰']);
  expect(perimeter(old)).toBeCloseTo(FIXTURE.perimeter);
  zones[1]!.districtId = 'other';
  expect(perimeter(zones)).toBeGreaterThan(FIXTURE.perimeter);
});

it('连续干道只报真实硬折和粗环，正交短街与平滑闭环不报', () => {
  const doc = newProject('cs2', '复核', null, 'diagram', null, 'geometry');
  doc.plan = fixture();
  doc.plan.roads.push({
    id: 'hard',
    name: '折线',
    tier: 'arterial',
    points: [
      { x: 400, y: 400 },
      { x: 403, y: 400 },
      { x: 404, y: 403 },
    ],
  });
  const findings = auditPlan(doc).findings;
  expect(findings.filter((f) => f.category === 'road_hard_corner').map((f) => f.featureId)).toEqual(
    ['hard'],
  );
  expect(findings.filter((f) => f.category === 'polygonal_loop').map((f) => f.featureId)).toEqual([
    'ring',
  ]);
});

const END = Object.freeze({
  start: { x: 0, y: 500 },
  stop: { x: 400, y: 500 },
  north: { x: 400, y: 420 },
  south: { x: 400, y: 580 },
  east: { x: 600, y: 500 },
  west: { x: 200, y: 500 },
  border: { x: 0, y: 420 },
  inset: 100,
  gateways: ['port', 'airport', 'rail_hub', 'university'] as const,
});

/** 模拟主干道从地图边界进入城区，在集散街中段形成丁字口。
 * @throws 无。
 */
function arterialSite(): ReturnType<typeof newProject> {
  const doc = newProject('cs2', '干道衔接', null, 'diagram', null, 'ends');
  doc.plan.roads = [
    { id: 'main', name: '大学南路', tier: 'arterial', points: [END.start, END.stop] },
    { id: 'side', name: '大学西路', tier: 'collector', points: [END.north, END.south] },
  ];
  return doc;
}

/** 单独提取主干道终点的设计提示。
 * @throws 工程几何无效时透传审计错误。
 */
function downgrades(doc: ReturnType<typeof newProject>): ReturnType<typeof auditPlan>['findings'] {
  return auditPlan(doc).findings.filter((f) => f.category === 'arterial_downgrade');
}

it('主干道只在实际降级的端点提示一次，地图边界、中段接路和悬空端点不报', () => {
  const doc = arterialSite();
  doc.plan.roads.push({
    id: 'parallel',
    name: '西路',
    tier: 'arterial',
    points: [END.west, END.north],
  });
  doc.plan.roads.push({
    id: 'border',
    name: '界路',
    tier: 'local',
    points: [END.start, END.border],
  });
  const main = doc.plan.roads[0]!;
  const results = downgrades(doc).filter((f) => f.featureId === main.id);
  expect(results).toMatchObject([
    {
      severity: 'advisory',
      position: END.stop,
      measured: { otherId: 'side' },
    },
  ]);
  main.points = [END.east, END.start];
  expect(downgrades(doc).some((f) => f.featureId === main.id)).toBe(false);
});

it('跨层仅共端点接通，高架接支路会提示，隧道和主干道延续段不报', () => {
  const doc = arterialSite();
  const [main, side] = doc.plan.roads;
  main!.grade = 'elevated';
  side!.tier = 'local';
  expect(downgrades(doc)).toEqual([]);
  side!.points = [END.stop, END.south];
  expect(downgrades(doc)).toMatchObject([{ featureId: 'main', position: END.stop }]);
  main!.grade = 'tunnel';
  expect(downgrades(doc)).toEqual([]);
  main!.grade = 'ground';
  doc.plan.roads.push({
    id: 'next',
    name: '跨线桥',
    tier: 'arterial',
    grade: 'elevated',
    points: [END.stop, END.east],
  });
  expect(downgrades(doc)).toEqual([]);
  doc.plan.roads.at(-1)!.tier = 'highway';
  expect(downgrades(doc)).toEqual([]);
});

it('门户内部、门户边界与立交免提示，普通住宅用地仍提示', () => {
  const doc = arterialSite();
  const polygon = [
    { x: END.west.x, y: END.north.y },
    END.north,
    END.south,
    { x: END.west.x, y: END.south.y },
  ];
  for (const category of END.gateways) {
    doc.plan.zones = [{ id: 'gate', name: '门户', category, polygon }];
    expect(downgrades(doc)).toEqual([]);
  }
  doc.plan.zones[0]!.polygon = polygon.map((p) => ({ x: p.x + END.inset, y: p.y }));
  expect(downgrades(doc)).toEqual([]);
  doc.plan.zones[0]!.category = 'residential_low';
  expect(downgrades(doc)).toHaveLength(1);
  doc.plan.interchanges = [{ id: 'hub', name: '南门', kind: 'diamond', position: END.stop }];
  expect(downgrades(doc)).toEqual([]);
});

it('街坊接入真实样条而不改写主路控制点，重新生成保持幂等', () => {
  const plan = fixture();
  plan.interchanges = [];
  plan.zones = [{ ...plan.zones[0]!, category: 'commercial', style: 'grid' }];
  plan.roads = [
    {
      id: 'curve',
      name: '滨海大道',
      tier: 'arterial',
      curve: 'spline',
      points: [
        { x: 50, y: 550 },
        { x: 150, y: 590 },
        { x: 245, y: 620 },
        { x: 350, y: 540 },
      ],
    },
  ];
  const before = derivePlanGeometry(plan).roads[0]!.points;
  const { roads, updatedPlan } = generateLocalStreets(plan);
  expect(updatedPlan.roads[0]).toEqual(plan.roads[0]);
  expect(derivePlanGeometry(updatedPlan).roads[0]!.points).toEqual(before);
  const onLine = (p: Point2D, line: Point2D[]): boolean =>
    line.slice(1).some((b, i) => {
      const q = projectPoint(p, line[i]!, b);
      return Math.hypot(q.x - p.x, q.y - p.y) < FIXTURE.tolerance;
    });
  const contacts = roads
    .flatMap((r) => r.points)
    .filter((p) => onLine(p, before) && !onLine(p, plan.roads[0]!.points));
  expect(contacts.length).toBeGreaterThan(FIXTURE.minContacts);
  expect(generateLocalStreets(updatedPlan).updatedPlan).toEqual(updatedPlan);
});

it('密集弯曲铁路仅在真实车站地标处保留站点，城市公交过滤弯道加密折点', () => {
  const denseRail = Array.from({ length: 40 }, (_, index) => ({
    x: 100 + index * 4,
    y: 200 + Math.sin(index * 0.2) * 3,
  }));
  const station = denseRail[15]!;
  const railStops = transitStopMarkers({ mode: 'train', stops: denseRail }, [
    {
      id: 's1',
      name: '原湾站',
      kind: 'train_station',
      position: { x: station.x + 1, y: station.y },
    },
  ]);
  expect(railStops).toEqual([station]);

  const noStationRail = transitStopMarkers({ mode: 'freight_rail', stops: denseRail }, [
    { id: 's2', name: '远端港', kind: 'port', position: { x: 800, y: 800 } },
  ]);
  expect(noStationRail).toEqual([]);

  const urbanBus = [
    { x: 100, y: 100 },
    { x: 104, y: 102 },
    { x: 108, y: 104 },
    { x: 125, y: 104 },
    { x: 130, y: 106 },
    { x: 160, y: 106 },
  ];
  expect(transitStopMarkers({ mode: 'bus', stops: urbanBus })).toEqual([
    { x: 100, y: 100 },
    { x: 125, y: 104 },
    { x: 160, y: 106 },
  ]);
});
