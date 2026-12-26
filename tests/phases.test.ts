import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import {
  auditPlan,
  generateLocalStreets,
  geometryAtPhase,
  hasPhasing,
  summarizePhase,
  visibleAtPhase,
} from '../src/core/planning';
import { derivePlanGeometry, deriveTransitPath } from '../src/core/plan-geometry';
import { harbor } from '../src/content/plans/harbor';
import { twinRivers } from '../src/content/plans/twinRivers';
import { intersection, nearestRoad } from '../src/core/planning/probe';
import { newProject } from '../src/core/projects';
import { planSchema, type Project } from '../src/core/schema';
import type { GameVersion, Point2D, RoadFeature, ZoneFeature } from '../src/types/planner';

const GRID = Object.freeze({
  center: 500,
  left: 300,
  right: 700,
  top: 420,
  bottom: 580,
  oldEntrances: { cs1: 40, cs2: 28 },
  maxRatio: 0.7,
});
const CLI_TIMEOUT_MS = 30_000;
const P = Object.freeze({ start: 1, next: 2, late: 3, final: 4 } as const);
const point = (x: number, y: number): Point2D => ({ x, y });
const road = (
  id: string,
  points: Point2D[],
  tier: RoadFeature['tier'] = 'arterial',
): RoadFeature => ({ id, name: id, points, tier });
const district = (id: string, left: number, right: number): ZoneFeature => ({
  id,
  name: id,
  category: 'residential_medium',
  style: 'grid',
  phase: P.next,
  polygon: [
    point(left, GRID.top),
    point(right, GRID.top),
    point(right, GRID.bottom),
    point(left, GRID.bottom),
  ],
});

/**
 * 同一主干贯穿东西两端，按两代实际图幅及路幅进行接入口对照。
 * @throws 工程构造失败时透传原始错误。
 */
function town(game: GameVersion = 'cs2'): Project {
  const doc = newProject(game, '施工对照', null, 'diagram', null, 'phase');
  doc.plan.roads = [road('main', [point(0, GRID.center), point(1000, GRID.center)])];
  doc.plan.zones = [district('urban', GRID.left, GRID.right)];
  return doc;
}

it('按全图锚点派生后筛选，旧工程默认全显，分片只在首次出现时计新增', () => {
  const { plan } = town();
  const main = plan.roads[0]!;
  main.phase = P.start;
  main.points = [point(0, 500), point(500, 500), point(500, 800)];
  plan.roads.push({ ...road('future', [point(500, 500), point(700, 500)]), phase: P.late });
  plan.interchanges = [
    { id: 'ic', name: '互通', kind: 'stack', position: point(500, 500), phase: P.final },
  ];
  plan.notes = [
    {
      id: 'n',
      title: '批注',
      detail: '标注',
      severity: 'tip',
      position: point(100, 100),
      phase: P.next,
    },
  ];
  plan.transit = [{ id: 't', name: '公交', mode: 'bus', stops: main.points, phase: P.next }];
  plan.landmarks = [
    { id: 'l', name: '市政', kind: 'civic', position: point(200, 500), phase: P.late },
  ];
  plan.zones = [
    { ...district('west', 300, 500), districtId: 'town' },
    { ...district('east', 500, 700), districtId: 'town' },
  ];
  const parsed = planSchema.parse(plan);
  expect(hasPhasing(parsed)).toBe(true);
  const full = derivePlanGeometry(parsed);
  const first = geometryAtPhase(parsed, P.start);
  expect(first.roads).toHaveLength(1);
  expect(first.roads[0]!.points).toBe(full.roads[0]!.points);
  expect(first.roads[0]!.points).toContainEqual(expect.objectContaining(point(500, 500)));
  expect([
    first.notes,
    first.transit,
    first.landmarks,
    first.zones,
    first.junctions,
    first.interchanges,
  ]).toEqual([[], [], [], [], [], []]);
  expect(geometryAtPhase(parsed, P.final)).toEqual(full);
  expect(summarizePhase(parsed, P.next).added).toEqual({
    roadKm: 0,
    logicalDistricts: 1,
    facilities: 0,
    transitLines: 1,
  });
  expect(summarizePhase(parsed, P.late).cumulative.facilities).toBe(1);
  expect(summarizePhase(parsed, P.start).added.roadKm).toBeCloseTo(plan.mapSizeKm * 0.8);
  expect(visibleAtPhase(undefined, P.start)).toBe(true);
  expect(visibleAtPhase(P.final)).toBe(true);
  expect(planSchema.safeParse({ ...plan, roads: [{ ...main, phase: 0 }] }).success).toBe(false);
  const legacy = town();
  delete legacy.plan.zones[0]!.phase;
  expect(hasPhasing(legacy.plan)).toBe(false);
  expect(geometryAtPhase(legacy.plan, P.start)).toEqual(derivePlanGeometry(legacy.plan));
  expect(auditPlan(legacy).findings.some((f) => f.category.startsWith('phase_'))).toBe(false);
});

it('跨层投影不连接，共同端点或已建互通才换层，高速穿区不提供临街接入', () => {
  const doc = town();
  const main = doc.plan.roads[0]!;
  main.tier = 'highway';
  const bridge = {
    ...road('bridge', [point(500, 0), point(500, 1000)]),
    grade: 'elevated' as const,
  };
  doc.plan.roads.push(bridge);
  const initial = auditPlan(doc, { mode: 'masterplan' });
  expect(initial.metrics.components).toBe(2);
  expect(initial.findings.some((f) => f.category === 'unreachable_zone')).toBe(true);
  doc.plan.interchanges = [
    { id: 'ic', name: '互通', kind: 'stack', position: point(500, 500), phase: P.start },
  ];
  main.phase = P.late;
  const report = auditPlan(doc);
  expect(report.metrics.components).toBe(1);
  expect(report.findings.map((f) => f.category)).toEqual(
    expect.arrayContaining(['phase_interchange_dependency', 'phase_unreachable_zone']),
  );
  doc.plan.interchanges = [];
  bridge.points[0] = main.points[0]!;
  expect(auditPlan(doc).metrics.components).toBe(1);
});

it('按累计子网识别晚建接出道路并计算实际派生里程、分片及用地构成', () => {
  const doc = town();
  doc.geojson = {
    sourceName: '外接',
    lines: [],
    polygons: [],
    featureCount: 1,
    connections: [{ id: 'out', name: '西口', kind: 'road', position: point(0, 500) }],
  };
  doc.plan.roads = [
    { ...road('inner', [point(300, 500), point(700, 500)]), phase: P.start },
    { ...road('link', [point(0, 500), point(300, 500)], 'collector'), phase: P.late },
  ];
  doc.plan.transit = [
    {
      id: 't',
      name: '巴士',
      mode: 'bus',
      stops: [point(0, 500), point(300, 250), point(700, 500)],
    },
  ];
  doc.plan.zones = [
    { ...district('a', 300, 400), districtId: 'west' },
    { ...district('b', 400, 500), districtId: 'west' },
    { ...district('p', 500, 700), category: 'park' },
  ];
  const { findings, metrics } = auditPlan(doc);
  expect(
    findings.filter((f) => f.category === 'phase_disconnected').map((f) => f.featureId),
  ).toEqual(['inner']);
  expect(findings.some((f) => f.category === 'phase_unreachable_zone')).toBe(false);
  expect(metrics.logicalDistricts).toBe(2);
  expect(metrics.landUseSharePct).toEqual({
    residential: 50,
    commercial: 0,
    office: 0,
    industrial: 0,
    green: 50,
    other: 0,
  });
  expect(metrics.roadLengthByTierM.arterial).toBeCloseTo(400 * doc.plan.mapSizeKm);
  expect(metrics.roadLengthByTierM.collector).toBeCloseTo(300 * doc.plan.mapSizeKm);
  expect(metrics.transitLengthM).toBeCloseTo(
    deriveTransitPath(doc.plan.transit[0]!.stops).at(-1)!.distance * doc.plan.mapSizeKm,
  );
  doc.plan.roads[1]!.phase = P.start;
  expect(auditPlan(doc).findings.some((f) => f.category === 'phase_disconnected')).toBe(false);
});

it.each(['cs1', 'cs2'] as const)('%s 入口退至内街，主干不移位，不新增孤岛或不可达片区', (game) => {
  const doc = town(game);
  const { roads, updatedPlan } = generateLocalStreets(doc);
  const crossings = new Set(
    roads.flatMap((r) => r.points.filter((p) => p.y === GRID.center).map((p) => p.x)),
  );
  expect(crossings.size).toBeGreaterThan(0);
  expect(crossings.size).toBeLessThanOrEqual(GRID.oldEntrances[game] * GRID.maxRatio);
  expect(roads.every((r) => r.phase === P.next)).toBe(true);
  expect(updatedPlan.roads[0]!.points.every((p) => p.y === GRID.center)).toBe(true);
  expect(updatedPlan.roads[0]!.points.length).toBe(crossings.size + 2);
  const report = auditPlan({ ...doc, plan: updatedPlan }, { mode: 'masterplan' });
  expect(report.metrics.components).toBe(1);
  expect(
    report.findings.filter((f) => ['unreachable_zone', 'isolated_network'].includes(f.category)),
  ).toEqual([]);
  expect(generateLocalStreets(updatedPlan).updatedPlan).toEqual(updatedPlan);
});

it('局部重算保留手绘支路与未选片区，并继承分期', () => {
  const doc = town();
  const drawn = road('hand', [point(200, 500), point(200, 600)], 'local');
  doc.plan.roads.push(drawn);
  doc.plan.zones = [district('west', 300, 450), district('east', 550, 700)];
  const { updatedPlan } = generateLocalStreets(doc);
  const east = updatedPlan.roads.filter((r) => /^(local|collector-auto)-east-/.test(r.id));
  expect(east.length).toBeGreaterThan(0);
  updatedPlan.zones[0]!.phase = P.final;
  const next = generateLocalStreets(updatedPlan, { zoneIds: ['west'] });
  expect(next.updatedPlan.roads).toContainEqual(drawn);
  expect(next.updatedPlan.roads.filter((r) => /^(local|collector-auto)-east-/.test(r.id))).toEqual(
    east,
  );
  expect(next.roads.length).toBeGreaterThan(0);
  expect(
    next.roads.every((r) => r.phase === P.final && /^(local|collector-auto)-west-/.test(r.id)),
  ).toBe(true);
});

it(
  'CLI 总图、施工图和局部复核只绘制累计要素，拒绝越界期次',
  { timeout: CLI_TIMEOUT_MS },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'smp-phase-'));
    const bin = resolve('src/cli/bin.mjs');
    const doc = town();
    const run = (...args: string[]): Promise<unknown> =>
      promisify(execFile)(process.execPath, [bin, ...args], { cwd: dir });
    try {
      await writeFile(join(dir, 'plan.json'), JSON.stringify(doc));
      for (const args of [
        ['render', 'plan.json', '--mode', 'showcase'],
        ['render', 'plan.json', '--mode', 'cs2'],
        ['render-review', 'plan.json', '--view', 'crop', '--region', '100,100,900,900'],
      ]) {
        const paths = ['early.png', 'late.png'].map((name) => args.at(-1)! + name);
        for (const [i, path] of paths.entries()) {
          await run(...args, '--phase', String(i + P.start), '--out', path);
        }
        const [first, second] = await Promise.all(paths.map((path) => readFile(join(dir, path))));
        expect(first!.equals(second!)).toBe(false);
      }
      await expect(run('render', 'plan.json', '--phase', '5')).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

const SAMPLES = Object.freeze({
  timeoutMs: 30_000,
  // 保持相同骨架及生成参数，仅关闭入口退让测得；同一交点的双侧接入只计一次。
  baseline: [159, 319],
  toleranceM: 0.001,
  decimals: 4,
});

/**
 * 从派生线形直接量交点，补齐端点贴线和共线，避免以拆分后的支路条数代替直交口数。
 * @throws 无。
 */
function countEntrances(plan: Project['plan']): number {
  const roads = derivePlanGeometry(plan).roads;
  const main = roads.filter((r) => r.tier === 'arterial').map((r) => r.points);
  const hits = new Set<string>();
  const mark = (p: Point2D): void => {
    hits.add(p.x.toFixed(SAMPLES.decimals) + ',' + p.y.toFixed(SAMPLES.decimals));
  };
  const crossing = (a: Point2D, b: Point2D): void => {
    for (const path of main) {
      for (let i = 1; i < path.length; i++) {
        const p = path[i - 1]!;
        const q = path[i]!;
        const t = intersection(p, q, a, b);
        if (t !== null) {
          mark(point(p.x + t * (q.x - p.x), p.y + t * (q.y - p.y)));
        }
      }
    }
  };
  for (const { points } of roads.filter((r) => r.tier === 'local')) {
    for (const [i, p] of points.entries()) {
      if ((nearestRoad(p, main, plan.mapSizeKm).distanceM ?? Infinity) < SAMPLES.toleranceM) {
        mark(p);
      }
      if (i) {
        crossing(points[i - 1]!, p);
      }
    }
  }
  return hits.size;
}

it('两座样板城按原骨架重布街坊，直交口至少减少三成且主线零位移', () => {
  for (const [index, sample] of [harbor, twinRivers].entries()) {
    const base = { ...sample.plan, roads: sample.plan.roads.filter((r) => r.tier !== 'local') };
    const { updatedPlan } = generateLocalStreets(base);
    const before = derivePlanGeometry(base);
    const after = derivePlanGeometry(updatedPlan);
    expect(countEntrances(updatedPlan)).toBeLessThanOrEqual(
      SAMPLES.baseline[index]! * GRID.maxRatio,
    );
    for (const r of before.roads.filter((r) => r.tier === 'arterial')) {
      const path = after.roads.find((x) => x.id === r.id)!.points;
      const aligned = (a: Point2D[], b: Point2D[]): boolean =>
        a.every((p) => nearestRoad(p, [b], base.mapSizeKm).distanceM === 0);
      expect(aligned(path, r.points) && aligned(r.points, path), r.id).toBe(true);
    }
    const report = auditPlan({ ...town(), plan: updatedPlan }, { mode: 'masterplan' });
    expect(report.metrics.components).toBe(1);
    expect(
      report.findings.filter((f) => ['unreachable_zone', 'isolated_network'].includes(f.category)),
    ).toEqual([]);
  }
}, SAMPLES.timeoutMs);
