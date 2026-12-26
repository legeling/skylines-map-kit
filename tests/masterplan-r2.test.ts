import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { Files } from '../src/cli/files';
import { saveDistricts } from '../src/cli/plan-ops';
import { validPath } from '../src/core/plan-geometry';
import { pointInPolygon } from '../src/core/geometry-edit';
import {
  analyzeCoverage,
  analyzeMap,
  auditPlan,
  generateDistricts,
  probeMap,
  type DistrictSeed,
} from '../src/core/planning';
import { lattice, paintCells } from '../src/core/planning/coverage';
import { polygonInfo, spans } from '../src/core/planning/probe';
import { newProject } from '../src/core/projects';
import { pngURL } from '../src/core/protocol/png';
import { projectSchema, validatePlan, type Project } from '../src/core/schema';
import { bytesToBase64, describeWindDirection, encodeWaterMask } from '../src/core/survey';
import { encodeHeight } from '../src/core/terrain/height-png';
import type { Point2D, ZoneCategory, ZoneFeature } from '../src/types/planner';
import { heightProject } from './height-project';

const testMap = Object.freeze({
  side: 64,
  span: 1000,
  heightMax: 65535,
  hot: 128,
  cold: 127,
  windSide: 2,
  slopeRise: 10,
  slopeCell: 48,
  forestRadius: 140,
  coastCells: 80,
  timeout: 30000,
  masterplan: 'masterplan',
});
const master = Object.freeze({
  mode: testMap.masterplan,
});
const point = (x: number, y: number): Point2D => ({
  x,
  y,
});
const seed = (id: string, category: ZoneCategory, x: number, y: number): DistrictSeed => ({
  id,
  name: id,
  category,
  x,
  y,
});
const box = (category: ZoneCategory, x: number, y: number, w: number, h: number): ZoneFeature => ({
  id: category,
  name: category,
  category,
  polygon: [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h)],
});

/**
 * 一公里实测平原。左上局部风向东、均值向西，三种热点沿北岸分布。
 * @throws 夹具数据与勘测契约不匹配时抛出异常。
 */
function plain(): Project {
  const { side, windSide, hot, cold } = testMap;
  const samples = new Uint16Array(side ** 2);
  const doc = newProject(
    'cs2',
    '平原',
    pngURL(
      encodeHeight({
        side,
        samples,
      }),
    ),
    'height',
    null,
    'masterplan-r2',
  );
  doc.plan.mapSizeKm = 1;
  doc.elevation = {
    minM: 0,
    maxM: testMap.heightMax,
  };
  const resource = (start: number): string => {
    const cells = new Uint8Array(side ** 2).fill(cold);
    for (let row = 0; row < side / 4; row++) {
      cells.fill(hot, row * side + start, row * side + start + side / 4);
    }
    return bytesToBase64(cells);
  };
  doc.landscape = {
    survey: {
      waterMask: encodeWaterMask(side, new Uint8Array(side ** 2)),
      wind: {
        side: windSide,
        meanX: -1,
        meanZ: 0,
        ...describeWindDirection(-1, 0),
        samples: [1, 0, -1, 0, -1, 0, -1, 0],
      },
      resources: {
        side,
        oil: resource(0),
        ore: resource(side / 4),
        fertile: resource(side / 2),
        fish: bytesToBase64(new Uint8Array(side ** 2)),
      },
    },
  };
  return projectSchema.parse(doc);
}

/**
 * 在所有顶点行之间独立检查水平区间并集，任何正宽度重叠都会超出容差。
 * @throws 检测到非法多边形或面积重叠时断言失败。
 */
function disjoint(zones: ZoneFeature[]): void {
  const rows = new Set<number>();
  for (const zone of zones) {
    expect(validPath(zone.polygon, true), zone.id).toBe(true);
    for (const p of zone.polygon) {
      rows.add(p.y);
    }
  }
  const ys = [...rows].sort((a, b) => a - b);
  let overlap = 0;
  for (let j = 1; j < ys.length; j++) {
    const intervals = [];
    for (const zone of zones) {
      const xs = spans(zone.polygon, (ys[j - 1]! + ys[j]!) / 2);
      for (let i = 1; i < xs.length; i += 2) {
        intervals.push({
          start: xs[i - 1]!,
          end: xs[i]!,
        });
      }
    }
    let right = 0;
    for (const interval of intervals.sort((a, b) => a.start - b.start)) {
      overlap += Math.max(0, right - interval.start) * (ys[j]! - ys[j - 1]!);
      right = Math.max(right, interval.end);
    }
  }
  expect(overlap).toBeCloseTo(0);
}

it('并集不重复计数，绿地和开发地分别计量，两块连续空白按面积排序', () => {
  const doc = plain();
  doc.plan.zones = [
    box('commercial', 250, 0, 250, 1000),
    box('office', 250, 0, 125, 1000),
    box('forestry', 375, 0, 250, 1000),
  ];
  const result = analyzeCoverage(doc);
  expect(result).toMatchObject({
    buildableAreaKm2: 1,
    buildableCoveragePct: 37.5,
    developedCoveragePct: 25,
    greenCoveragePct: 12.5,
  });
  expect(result.uncoveredBuildable).toHaveLength(2);
  expect(result.uncoveredBuildable[0]).toMatchObject({
    center: point(812.5, 500),
    areaKm2: 0.375,
    bounds: {
      minX: 625,
      minY: 0,
      maxX: 1000,
      maxY: 1000,
    },
  });
  doc.plan.zones = [box('park', 0, 0, 1000, 1000)];
  const audit = auditPlan(doc, master);
  expect(audit.metrics.coverage?.buildableCoveragePct).toBe(100);
  expect(audit.findings.some((f) => f.category === 'low_developed_coverage')).toBe(false);
  doc.plan.zones = [box('commercial', 0, 0, 750, 1000)];
  expect(auditPlan(doc, master).findings.some((f) => f.category === 'low_coverage')).toBe(false);
});

it('排除陡坡和水域，缺少任一依据均不假定全图可建', () => {
  const doc = plain();
  const { side } = testMap;
  const samples = Uint16Array.from(
    { length: side ** 2 },
    (_, i) => Math.max(0, (i % side) - side / 2) * 10,
  );
  doc.terrain = pngURL(
    encodeHeight({
      side,
      samples,
    }),
  );
  doc.landscape!.survey!.waterMask = encodeWaterMask(
    side,
    Uint8Array.from(samples, (_, i) => Number(i % side < side / 4)),
  );
  const covered = analyzeCoverage(doc);
  expect(covered.buildableAreaKm2).toBeCloseTo(0.25, 1);
  delete doc.landscape!.survey!.waterMask;
  expect(analyzeCoverage(doc).buildableCoveragePct).toBeNull();
  expect(analyzeCoverage(doc).unknowns.length).toBeGreaterThan(0);
  expect(() => generateDistricts(doc, { seeds: [seed('a', 'office', 300, 100)] })).toThrow(/水域/);
  doc.terrain = null;
  expect(auditPlan(doc, master).metrics.coverage?.buildableCoveragePct).toBeNull();
});

it(
  '合成河谷中三个相互隔离的陆地种子，按短切口分片后无孔、无重叠且可直接加载',
  () => {
    const doc = heightProject('cs2', true);
    const seeds = [
      seed('north', 'office', 307, 537),
      seed('south', 'mixed_use', 861, 943),
      seed('west', 'park', 127, 994),
    ];
    const { zones, updatedPlan, stats } = generateDistricts(doc, { seeds });
    expect(stats.buildableCoveragePct).toBe(
      analyzeCoverage({ ...doc, plan: updatedPlan }).buildableCoveragePct,
    );
    expect(stats.generated).toBeGreaterThan(seeds.length);
    expect(stats.uncovered[0]?.center.x).toBeGreaterThan(seeds[1]!.x);
    for (const { id } of seeds) {
      expect(zones.some((zone) => zone.id === id)).toBe(true);
    }
    expect(validatePlan(updatedPlan).zones).toHaveLength(zones.length);
    disjoint(zones);
    expect(doc.plan.zones).toEqual([]);
  },
  testMap.timeout,
);

it('多源权重、幂等结果、三岔共边逐段反向复用，覆盖整个平原', () => {
  const doc = plain();
  const seeds = [
    seed('a', 'residential_low', 125, 250),
    { ...seed('b', 'commercial', 750, 175), weight: 1.3 },
    seed('c', 'office', 500, 800),
  ];
  const result = generateDistricts(doc, { seeds });
  expect(result).toEqual(generateDistricts(doc, { seeds }));
  expect(result.stats.buildableCoveragePct).toBe(100);
  expect(result.stats.uncovered).toEqual([]);
  expect(result.zones).toHaveLength(seeds.length);
  disjoint(result.zones);
  const edges = new Set<string>();
  for (const { polygon } of result.zones) {
    let prev = polygon[polygon.length - 1]!;
    for (const p of polygon) {
      const border =
        (p.x === prev.x && (p.x === 0 || p.x === testMap.span)) ||
        (p.y === prev.y && (p.y === 0 || p.y === testMap.span));
      if (!border) {
        edges.add(JSON.stringify([prev, p]));
      }
      prev = p;
    }
  }
  expect(edges.size).toBeGreaterThan(0);
  for (const edge of edges) {
    expect(edges.has(JSON.stringify(JSON.parse(edge).reverse()))).toBe(true);
  }
  expect(result.zones.reduce((sum, z) => sum + polygonInfo(z.polygon).area, 0)).toBeCloseTo(
    testMap.span ** 2,
  );
});

it('斜岸与双种子共边消除直角台阶，不侵水且公共弧逐段反向一致', () => {
  const doc = plain();
  const { side, count, step } = lattice;
  const { coastCells, span } = testMap;
  const water = Uint8Array.from({ length: count }, (_, i) =>
    Number((i % side) + Math.floor(i / side) < coastCells),
  );
  doc.landscape!.survey!.waterMask = encodeWaterMask(side, water);
  const seeds = [seed('west', 'office', 250, 300), seed('east', 'mixed_use', 750, 700)];
  const { zones, stats } = generateDistricts(doc, { seeds });
  expect(zones).toHaveLength(seeds.length);
  expect(stats.buildableCoveragePct).toBe(100);
  disjoint(zones);

  // 岸线位于第一排陆格内，共边远离西北岸。两类弧均须有斜段，且不能靠删除弧段通过。
  const coast = (p: Point2D): boolean => p.x + p.y <= (coastCells + 1) * step;
  const frame = (n: number): boolean => n === 0 || n === span;
  const shared = new Set<string>();
  let turns = 0;
  let slopingCoast = false;
  let slopingBorder = false;
  let wetCells = 0;
  for (const { polygon } of zones) {
    paintCells(polygon, (i) => {
      wetCells += water[i]!;
    });
    for (const [i, b] of polygon.entries()) {
      const a = polygon[(i + polygon.length - 1) % polygon.length]!;
      const c = polygon[(i + 1) % polygon.length]!;
      const corner = (a.x === b.x && b.y === c.y) || (a.y === b.y && b.x === c.x);
      if (corner && !frame(b.x) && !frame(b.y)) {
        turns++;
      }
      if ((a.x === b.x && frame(b.x)) || (a.y === b.y && frame(b.y))) {
        continue;
      }
      const sloping = a.x !== b.x && a.y !== b.y;
      if (coast(a) && coast(b)) {
        slopingCoast ||= sloping;
        continue;
      }
      slopingBorder ||= sloping;
      shared.add(JSON.stringify([a, b]));
    }
  }
  expect(wetCells).toBe(0);
  expect(turns).toBe(0);
  expect(slopingCoast && slopingBorder).toBe(true);
  for (const edge of shared) {
    expect(shared.has(JSON.stringify(JSON.parse(edge).reverse()))).toBe(true);
  }
});

it('锁定机场、斜边港口和指定公园保持原始顶点，湖泊及无种子岛不生长', () => {
  const doc = plain();
  const { side } = testMap;
  const water = Uint8Array.from({ length: side ** 2 }, (_, i) => Number(i % side === side - 4));
  for (let row = 16; row < 24; row++) {
    water.fill(1, row * side + 40, row * side + 48);
  }
  doc.landscape!.survey!.waterMask = encodeWaterMask(side, water);
  const port = box('port', 500, 600, 100, 200);
  port.polygon[0]!.x += 40;
  doc.plan.zones = [box('airport', 110, 130, 270, 120), port, box('park', 200, 500, 100, 120)];
  const seeds = [seed('housing', 'residential_medium', 80, 300)];
  const result = generateDistricts(doc, {
    seeds,
    lockedIds: ['park'],
  });
  expect(result.zones.slice(0, 3)).toEqual(doc.plan.zones);
  expect(result.stats.locked).toBe(3);
  expect(result.stats.uncovered[0]?.center.x).toBeGreaterThan(950);
  expect(result.stats.uncovered).toHaveLength(1);
  const filledArea = result.zones.reduce((sum, z) => sum + polygonInfo(z.polygon).area, 0);
  const occupiedArea = (side * (side - 4) - 8 ** 2) * (testMap.span / side) ** 2;
  expect(filledArea).toBeCloseTo(occupiedArea);
  expect(result.stats.buildableCoveragePct).toBe(
    analyzeCoverage({ ...doc, plan: result.updatedPlan }).buildableCoveragePct,
  );
  disjoint(result.zones);
  const open = generateDistricts(doc, {
    seeds,
    preserveLocked: false,
  });
  expect(open.stats.locked).toBe(0);
  expect(open.stats.uncovered).toHaveLength(1);
});

it('高速阻力改变分界，半径限制保留未到达的可建格，微小片区可并入邻居', () => {
  const doc = plain();
  doc.plan.roads = [
    {
      id: 'highway',
      name: '高速',
      tier: 'highway',
      points: [point(400, 0), point(400, 1000)],
    },
  ];
  const seeds = [seed('west', 'office', 350, 500), seed('east', 'commercial', 650, 500)];
  const west = (roadBarriers: boolean): number =>
    polygonInfo(
      generateDistricts(doc, {
        seeds,
        roadBarriers,
      }).zones[0]!.polygon,
    ).maxX;
  expect(west(true)).toBeLessThan(west(false));
  const tiny = { ...seeds[0]!, maxRadius: lattice.step };
  const limited = generateDistricts(doc, {
    seeds: [tiny],
  });
  expect(limited.stats.uncovered[0]?.areaKm2).toBeGreaterThan(0.99);
  const merged = generateDistricts(doc, {
    seeds: [tiny, seeds[1]!],
    minCells: 10,
  });
  expect(merged.zones.map((z) => z.id)).toEqual(['east']);
  expect(() => generateDistricts(doc, { seeds: [seeds[0]!, seeds[0]!] })).toThrow(/重复/);
});

it('锁定设施冲突不能生成零重叠方案，贴边设施可以保留', () => {
  const doc = plain();
  const seeds = [seed('a', 'office', 700, 700)];
  doc.plan.zones = [box('power', 100, 100, 200, 100), box('sewage', 200, 100, 200, 100)];
  expect(() => generateDistricts(doc, { seeds })).toThrow(/重叠/);
  doc.plan.zones[1] = box('sewage', 300, 100, 200, 100);
  const result = generateDistricts(doc, { seeds });
  expect(result.stats.locked).toBe(2);
  disjoint(result.zones);
});

it('既有公路贴边或穿越可接入，铁路不算接入，航道触发港口提示', () => {
  const doc = plain();
  doc.plan.zones = [
    box('office', 100, 100, 200, 100),
    box('commercial', 500, 100, 200, 100),
    box('university', 500, 700, 200, 100),
    box('forestry', 800, 700, 100, 100),
  ];
  doc.geojson = {
    sourceName: '交通',
    featureCount: 3,
    polygons: [],
    lines: [
      {
        kind: 'road',
        transport: 'road',
        points: [point(0, 100), point(400, 100), point(900, 170)],
      },
      {
        kind: 'road',
        transport: 'rail',
        points: [point(0, 750), point(900, 750)],
      },
      {
        kind: 'water',
        transport: 'navigation',
        points: [point(0, 900), point(900, 900)],
      },
    ],
  };
  const issues = auditPlan(doc, master).findings;
  expect(issues.filter((f) => f.category === 'unreachable_zone').map((f) => f.featureId)).toEqual([
    'university',
  ]);
  expect(issues.some((f) => f.category === 'missing_port')).toBe(true);
});

it('油、矿、农热点使用相同强度阈值，竞争时资源种子优先占据热点', () => {
  const doc = plain();
  const seeds = [
    seed('oil', 'oil', 125, 125),
    seed('ore', 'ore', 375, 125),
    seed('farm', 'agriculture', 625, 125),
    seed('jobs', 'office', 500, 380),
    seed('homes', 'residential_high', 900, 160),
  ];
  const result = generateDistricts(doc, { seeds });
  disjoint(result.zones);
  const oil = result.zones.find((z) => z.id === 'oil')!;
  const probe = probeMap(doc, { polygon: oil.polygon });
  expect(probe.resources!.oil!.mean).toBeGreaterThan(127.5);
  expect(analyzeMap(doc).resources?.oil?.coveragePct).toBe(6.25);
  expect(result.stats.buildableCoveragePct).toBe(100);
  doc.plan = result.updatedPlan;
  expect(auditPlan(doc, master).findings.filter((f) => f.category === 'resource_mismatch')).toEqual(
    [],
  );
  doc.plan.zones = [box('oil', 700, 700, 100, 100)];
  const issues = auditPlan(doc, master).findings;
  expect(issues.find((f) => f.category === 'resource_mismatch')?.severity).toBe('error');
  expect(issues.filter((f) => f.category === 'missing_specialization')).toHaveLength(3);
});

it('稀疏方案保留真实工程错误，局部风向与平均风相反时按羽流交叠定位敏感用地', () => {
  const doc = plain();
  doc.plan.zones = [
    box('oil', 60, 80, 50, 50),
    box('residential_medium', 180, 80, 60, 60),
    box('university', 300, 100, 200, 150),
    box('office', 700, 700, 100, 100),
    box('park', 800, 200, 150, 150),
  ];
  expect(auditPlan(doc)).toEqual(auditPlan(doc, { mode: 'default' }));
  expect(auditPlan(doc).metrics.coverage).toBeUndefined();
  const report = auditPlan(doc, master);
  const errors = report.findings.filter((f) => f.severity === 'error');
  expect(report.findings.some((f) => f.category === 'low_coverage')).toBe(false);
  expect(report.metrics.coverage?.uncoveredBuildable.length).toBeGreaterThan(0);
  expect(errors.filter((f) => f.category === 'missing_utility')).toHaveLength(3);
  expect(errors.filter((f) => f.category === 'unreachable_zone')).toHaveLength(4);
  expect(errors.find((f) => f.category === 'industrial_wind')?.measured?.sensitiveId).toBe(
    'residential_medium',
  );
  expect(
    report.findings.some((f) => f.category === 'industrial_wind' && f.severity === 'warning'),
  ).toBe(true);
  doc.landscape!.survey!.wind!.samples[0] = -1;
  expect(auditPlan(doc, master).findings.some((f) => f.category === 'industrial_wind')).toBe(false);
});

it('完整满图方案具备市政、设施、接驳道路与多线轨交，零错误通过', () => {
  const doc = plain();
  const categories: ZoneCategory[] = [
    'residential_low',
    'residential_medium',
    'residential_high',
    'commercial',
    'office',
    'university',
    'airport',
    'rail_hub',
    'water_supply',
    'sewage',
    'power',
    'park',
  ];
  const width = testMap.span / categories.length;
  doc.plan.zones = categories.map((c, i) => box(c, i * width, 0, width, testMap.span));
  const wind = doc.landscape!.survey!.wind!;
  wind.samples = [1, 0, 1, 0, 1, 0, 1, 0];
  doc.plan.roads = [
    {
      id: 'access',
      name: '大道',
      tier: 'arterial',
      points: [point(0, 500), point(1000, 500)],
    },
  ];
  doc.plan.transit = [
    {
      id: 'metro',
      name: '一号线',
      mode: 'metro',
      stops: [point(0, 200), point(1000, 200)],
    },
    {
      id: 'train',
      name: '二号线',
      mode: 'train',
      stops: [point(0, 800), point(1000, 800)],
    },
  ];
  const report = auditPlan(projectSchema.parse(doc), master);
  expect(report.findings.filter((f) => f.severity === 'error')).toEqual([]);
  expect(report.summary.passed).toBe(true);
  expect(report.metrics.coverage?.buildableCoveragePct).toBe(100);
});

it(
  'CLI 与工具函数支持文件和内联种子，工程完整往返，拒绝覆盖和越界',
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'smp-r2-'));
    const file = 'input.json';
    const seedsFile = 'seeds.json';
    const seeds = [seed('a', 'office', 100, 100), seed('b', 'park', 800, 900)];
    const bin = resolve('src/cli/bin.mjs');
    const run = async (...args: string[]): Promise<string> =>
      (await promisify(execFile)(process.execPath, [bin, ...args], { cwd })).stdout;
    try {
      const doc = plain();
      await writeFile(join(cwd, file), JSON.stringify(doc));
      await writeFile(join(cwd, seedsFile), JSON.stringify(seeds));
      const cli = JSON.parse(
        await run(
          'generate-districts',
          file,
          '--seeds',
          seedsFile,
          '--out',
          'planned.json',
          '--no-road-barriers',
          '--no-preserve-locked',
        ),
      );
      expect(cli.stats.buildableCoveragePct).toBe(100);
      const planned = projectSchema.parse(
        JSON.parse(await readFile(join(cwd, 'planned.json'), 'utf8')),
      );
      expect(planned.landscape).toEqual(doc.landscape);
      expect(planned.mapId).toBe(doc.mapId);
      expect(planned.plan.zones).toHaveLength(2);
      const report = JSON.parse(await run('audit-plan', 'planned.json', '--mode', 'masterplan'));
      expect(report.metrics.coverage.buildableCoveragePct).toBe(100);
      const files = new Files(cwd);
      for (const source of [{ seeds }, { seedsFile }]) {
        const out = Object.keys(source)[0] + '.planned.json';
        const summary = await saveDistricts(files, {
          file,
          out,
          ...source,
        });
        expect(summary.stats).toEqual(cli.stats);
        expect(JSON.parse(await run('audit-plan', out, '--mode', 'masterplan'))).toEqual(report);
      }
      const developmentAreas = [
        {
          id: 'town',
          name: '主城',
          polygon: box('office', 0, 0, testMap.span, testMap.span).polygon,
        },
      ];
      const bounded = 'bounded.json';
      await writeFile(join(cwd, seedsFile), JSON.stringify({ seeds, developmentAreas }));
      await run('generate-districts', file, '--seeds', seedsFile, '--out', bounded);
      const saved = await files.document(bounded);
      expect(saved.project?.developmentAreas).toEqual(developmentAreas);
      expect(saved.plan).not.toHaveProperty('developmentAreas');
      for (const args of [
        { file, seeds, out: file },
        { file, seeds, seedsFile, out: 'bad.json' },
        { file, seedsFile: resolve('package.json'), out: 'bad.json' },
      ]) {
        await expect(saveDistricts(files, args)).rejects.toThrow();
      }
      expect(JSON.parse(await readFile(join(cwd, file), 'utf8'))).toEqual(doc);
    } finally {
      await rm(cwd, {
        recursive: true,
        force: true,
      });
    }
  },
  testMap.timeout,
);

it.each(['park', 'forestry'] as const)('生态分区 %s 覆盖山坡但不增加平地绿地率', (category) => {
  const doc = plain();
  const { side, slopeRise, slopeCell, forestRadius, span } = testMap;
  const samples = Uint16Array.from(
    { length: side ** 2 },
    (_, i) => Math.max(0, (i % side) - side / 2) * slopeRise,
  );
  doc.terrain = pngURL(encodeHeight({ side, samples }));
  const east = (span * slopeCell) / side;
  const center = span / 2;
  const forest = { ...seed('ridge', category, east, center), maxRadius: forestRadius };
  expect(() => generateDistricts(doc, { seeds: [{ ...forest, category: 'office' }] })).toThrow(
    /不可建/,
  );
  const { updatedPlan, zones } = generateDistricts(doc, { seeds: [forest] });
  expect(zones).toHaveLength(1);
  expect(zones[0]!.districtId).toBe(forest.id);
  expect(pointInPolygon(point(east, center), zones[0]!.polygon)).toBe(true);
  const result = { ...doc, plan: updatedPlan };
  expect(analyzeCoverage(result).greenCoveragePct).toBe(0);
  expect(auditPlan(result).findings.some((f) => f.category === 'zone_slope')).toBe(false);
  const mixed = generateDistricts(doc, {
    seeds: [seed('town', 'commercial', center / 2, center), forest],
  });
  for (const zone of mixed.zones.filter((z) => z.category === 'commercial')) {
    expect(zone.polygon.every((p) => p.x <= center + lattice.step)).toBe(true);
  }
});

it('锁定设施留洞，周围公园按短轴切开并保留同一片区标识和名称', () => {
  const doc = plain();
  const airport = box('airport', 400, 420, 200, 160);
  doc.plan.zones = [airport];
  const park = seed('forest', 'park', 100, 500);
  const { zones } = generateDistricts(doc, { seeds: [park] });
  const parts = zones.filter((z) => z.category === 'park');
  expect(parts).toHaveLength(2);
  for (const part of parts) {
    expect(part.districtId).toBe(park.id);
    expect(part.name).toBe(park.name);
    expect(pointInPolygon(point(500, 500), part.polygon)).toBe(false);
  }
  disjoint(zones);
});

const AREA = Object.freeze({
  start: 125,
  end: 625,
  cut: 375,
  tip: 853,
  park: [200, 200, 60, 60] as const,
  power: [510, 200, 50, 50] as const,
  inside: 300,
  holeSide: 2,
  half: 0.5,
  quarter: 0.25,
  epsilon: 1e-7,
});

it('斜边与凹口按矢量裁切，保育面和设施原样锁定，越界种子按原坐标报错', () => {
  const doc = plain();
  const { start, end, cut, tip } = AREA;
  const polygon = [
    point(start, start),
    point(tip, start),
    point(tip, cut),
    point(cut, cut),
    point(end, tip),
    point(start, tip),
  ];
  doc.developmentAreas = [{ id: 'west', name: '西城', polygon }];
  doc.plan.zones = [box('park', ...AREA.park), box('power', ...AREA.power)];
  const seeds = [seed('city', 'office', AREA.inside, AREA.inside)];
  const result = generateDistricts(projectSchema.parse(doc), { seeds });
  expect(result.stats.locked).toBe(doc.plan.zones.length);
  expect(result.zones.slice(0, result.stats.locked)).toEqual(doc.plan.zones);
  expect(result.stats.developmentMetrics!.developedAreaKm2).toBeGreaterThan(AREA.quarter);
  disjoint(result.zones);
  for (const zone of result.zones.slice(result.stats.locked)) {
    for (const [i, a] of zone.polygon.entries()) {
      const b = zone.polygon[(i + 1) % zone.polygon.length]!;
      const checks = [a, point((a.x + b.x) * AREA.half, (a.y + b.y) * AREA.half)];
      for (const p of checks) {
        const bound = cut + ((p.y - cut) * (end - cut)) / (tip - cut);
        expect(p.x).toBeGreaterThanOrEqual(start - AREA.epsilon);
        expect(p.y).toBeGreaterThanOrEqual(start - AREA.epsilon);
        expect(Math.max(p.x, p.y)).toBeLessThanOrEqual(tip + AREA.epsilon);
        if (p.y > cut + AREA.epsilon) {
          expect(p.x).toBeLessThanOrEqual(bound + AREA.epsilon);
        }
      }
    }
  }
  expect(() =>
    generateDistricts(doc, {
      seeds: [seed('outside', 'office', end - 1, end + 1)],
    }),
  ).toThrow(/outside.*624.*626.*开发边界/);
  expect(generateDistricts({ ...doc, plan: result.updatedPlan }, { seeds })).toEqual(result);
});

it('开发组团取并集，边界外自然面积和范围内分项独立于全图覆盖率', () => {
  const doc = plain();
  const { start, cut, end, half, quarter } = AREA;
  const west = box('office', 0, 0, cut, testMap.span);
  const east = box('park', start, 0, cut, testMap.span);
  doc.developmentAreas = [west, east].map(({ id, name, polygon }) => ({ id, name, polygon }));
  doc.plan.zones = [
    box('office', 0, 0, start, testMap.span),
    box('park', start, 0, start, testMap.span),
  ];
  const report = auditPlan(doc, master);
  expect(report.metrics.coverage?.developmentMetrics).toMatchObject({
    buildableAreaKm2: half,
    developedAreaKm2: start / testMap.span,
    greenAreaKm2: start / testMap.span,
    unassignedAreaKm2: quarter,
    outsideDevelopmentKm2: half,
  });
  expect(report.findings.find((f) => f.category === 'development_gap')).toMatchObject({
    severity: 'advisory',
    position: point(cut, testMap.span * half),
  });
  expect(report.metrics.coverage!.uncoveredBuildable[0]!.center.x).toBe(end);
  expect(projectSchema.safeParse({ ...doc, developmentAreas: [west] }).success).toBe(false);
});

it('四片开发范围围出的亚格空地在矢量化后仍为空地', () => {
  const doc = plain();
  const mid = testMap.span * AREA.half;
  const side = mid - 1;
  const bands = [
    box('office', 0, 0, testMap.span, side),
    box('office', 0, mid + 1, testMap.span, side),
    box('office', 0, 0, side, testMap.span),
    box('office', mid + 1, 0, side, testMap.span),
  ];
  const developmentAreas = bands.map(({ polygon }, i) => ({
    polygon,
    id: 'area-' + i,
    name: '开发组团',
  }));
  const { zones } = generateDistricts(doc, {
    developmentAreas,
    seeds: [seed('town', 'office', AREA.start, AREA.start)],
  });
  disjoint(zones);
  expect(zones.some((z) => pointInPolygon(point(mid, mid), z.polygon))).toBe(false);
  const area = zones.reduce((sum, z) => sum + polygonInfo(z.polygon).area, 0);
  expect(area).toBeCloseTo(testMap.span ** 2 - AREA.holeSide ** 2);
});

it.each(['cs1', 'cs2'] as const)('%s 取水点置于工业用地内报错，污染扩散与水流缺测另列', (game) => {
  const doc = plain();
  doc.plan.gameVersion = game;
  doc.plan.landmarks = [
    {
      id: 'supply',
      name: '供水',
      kind: 'water',
      position: point(AREA.cut, AREA.cut),
    },
  ];
  doc.plan.zones = [
    box('industrial', AREA.start, AREA.start, AREA.end, AREA.end),
    box('sewage', AREA.end, AREA.end, AREA.start, AREA.start),
  ];
  const report = auditPlan(doc, master);
  expect(report.findings.find((f) => f.category === 'water_pollution')).toMatchObject({
    featureId: 'supply',
    severity: 'error',
  });
  expect(report.unknowns.join()).toContain('水流');
  if (game === 'cs1') {
    expect(report.unknowns.join()).toContain('水塔');
  } else {
    expect(report.unknowns.join()).toContain('地下水');
  }
});
