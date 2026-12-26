import { createCanvas, loadImage } from '@napi-rs/canvas';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { strToU8, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { derivePlanGeometry, validPath } from '../src/core/plan-geometry';
import { pointInPolygon, projectPoint } from '../src/core/geometry-edit';
import { intersection } from '../src/core/planning/probe';
import { projectSchema } from '../src/core/schema';
import {
  analyzeMap,
  auditPlan,
  buildRelief,
  generateLocalStreets,
  probeMap,
} from '../src/core/planning';
import { newProject } from '../src/core/projects';
import { pngURL } from '../src/core/protocol/png';
import { frame } from '../src/core/protocol/coordinates';
import { bytesToBase64, describeWindDirection, encodeWaterMask } from '../src/core/survey';
import { encodeHeight } from '../src/core/terrain/height-png';
import type { Project } from '../src/core/schema';
import type { Point2D, ZoneFeature } from '../src/types/planner';
import { discoverMaps } from '../src/cli/discover';
import { Files } from '../src/cli/files';
import { saveStreets } from '../src/cli/plan-ops';
import { renderReview } from '../src/cli/review';

const fixture = Object.freeze({
  side: 20,
  resourceSide: 64,
  waterSide: 2048,
  riverColumn: 1011,
  metres: 1000,
  max: 65535,
});
const xy = (x: number, y: number): Point2D => ({
  x,
  y,
});
const rect = (x: number, y: number, w: number, h: number): Point2D[] => [
  xy(x, y),
  xy(x + w, y),
  xy(x + w, y + h),
  xy(x, y + h),
];
const zone = (category: ZoneFeature['category'], polygon: Point2D[]): ZoneFeature => ({
  id: category,
  name: category,
  category,
  polygon,
});

/**
 * 生成边长一公里、向东吹风、左半幅为水域的校准工程。水位与掩膜故意冲突。
 * @throws 高度图或掩膜编码错误时抛出错误。
 */
function project(slope = 0): Project {
  const { side, resourceSide } = fixture;
  const samples = Uint16Array.from({ length: side ** 2 }, (_, i) => (i % side) * slope);
  const terrain = pngURL(
    encodeHeight({
      side,
      samples,
    }),
  );
  const doc = newProject(
    'cs2',
    '测试图',
    terrain,
    'height',
    {
      sourceName: '测试路网',
      featureCount: 3,
      lines: [
        {
          kind: 'road',
          structure: 'elevated',
          points: [xy(0, 300), xy(1000, 300)],
        },
        {
          kind: 'road',
          transport: 'rail',
          structure: 'tunnel',
          points: [xy(0, 400), xy(1000, 400)],
        },
      ],
      polygons: [],
      connections: [
        {
          kind: 'road',
          position: xy(1000, 500),
          id: 'east',
          name: '东口',
        },
      ],
    },
    'test',
  );
  doc.plan.mapSizeKm = 1;
  doc.elevation = {
    minM: 0,
    maxM: fixture.max,
  };
  const high = new Uint8Array(resourceSide ** 2);
  high.fill(255, 0, 2);
  high[high.length - 1] = 200;
  const low = bytesToBase64(new Uint8Array(high.length));
  doc.landscape = {
    waterM: 1,
    survey: {
      seaLevelM: 0,
      waterMask: encodeWaterMask(
        side,
        Uint8Array.from(samples, (_, i) => Number(i % side < side / 2)),
      ),
      wind: {
        side: 2,
        meanX: 1,
        meanZ: 0,
        ...describeWindDirection(1, 0),
        samples: [1, 0, 1, 0, 1, 0, 1, 0],
      },
      resources: {
        side: resourceSide,
        fertile: bytesToBase64(high),
        ore: low,
        oil: low,
        fish: low,
        totals: { fertile: 321 },
      },
    },
  };
  return doc;
}

it('实测高程、掩膜优先、热点合并、交通分类和局部坐标', () => {
  const doc = project();
  expect(buildRelief(doc)?.waterM).toBeUndefined();
  const report = analyzeMap(doc);
  expect(report.elevation).toEqual({
    minM: 0,
    maxM: 0,
    meanM: 0,
    seaLevelM: 0,
  });
  expect(report.landSummary).toMatchObject({
    flatPct: 50,
    waterPct: 50,
  });
  expect(report.sectors).toHaveLength(25);
  expect(report.sectors[0]).toMatchObject({
    id: 'R1C1',
    cx: 100,
    cy: 100,
    suitability: 'water',
  });
  expect(report.sectors[24]?.suitability).toBe('prime');
  expect(report.wind?.prevailingTo).toBe('吹向东');
  expect(report.resources?.fertile?.hotspots).toHaveLength(2);
  expect(report.resources?.fertile?.hotspots[0]?.x).toBe(1000 / 64);
  expect(report.resources?.totals?.fertile).toBe(321);
  expect(report.existingNetwork.byTransport.road).toMatchObject({
    segments: 1,
    lengthM: 1000,
    elevated: 1,
  });
  expect(report.existingNetwork.byTransport.rail.tunnels).toBe(1);
  expect(report.existingNetwork.connections[0]?.direction).toBe('东');
  expect(report.tiles.total).toBe(529);
  const local = analyzeMap(doc, {
    minX: 600,
    maxX: 800,
    minY: 100,
    maxY: 200,
  });
  expect(local.sectors[0]).toMatchObject({
    cx: 620,
    cy: 110,
    waterPct: 0,
  });
  expect(local.resources?.fertile?.hotspots).toEqual([]);
  expect(report.unknowns).toEqual([]);
  expect(auditPlan(doc).summary.passed).toBe(true);
});

it('反向连接的公路合并成候选走廊，不与同端点铁路拼接', () => {
  const doc = project();
  doc.geojson!.lines[0]!.points = [xy(0, 300), xy(400, 300)];
  doc.geojson!.lines.push({
    kind: 'road',
    transport: 'road',
    points: [xy(1000, 300), xy(400, 300)],
  });
  doc.geojson!.lines[1]!.points = [xy(400, 300), xy(400, 700)];
  expect(analyzeMap(doc).existingNetwork.corridors[0]).toMatchObject({
    segments: 2,
    start: xy(0, 300),
    end: xy(1000, 300),
    lengthM: 1000,
  });
});

it('纵坡恰好 10% 时计入陡坡长度，缺水资料时不标记跨水长度为零', () => {
  const doc = project(5);
  delete doc.landscape!.survey!.waterMask;
  delete doc.landscape!.waterM;
  const result = probeMap(doc, { polyline: [xy(0, 0), xy(1000, 0)] });
  expect(result.steepM).toBeCloseTo(950);
  expect(result.overWaterM).toBeNull();
  expect(result.unknowns.join()).toContain('掩膜');
});

it('按实际高差计算纵坡，按统一水位插值岸线', () => {
  const doc = project(25);
  delete doc.landscape!.survey!.waterMask;
  doc.landscape!.waterM = 100;
  const line = probeMap(doc, { polyline: [xy(0, 500), xy(1000, 500)] });
  expect(line.overWaterM).toBeCloseTo(225);
  expect(line.maxGradePct).toBeCloseTo(50);
  expect(line.steepM).toBeCloseTo(750);
  expect(line.maxM).toBe(475);
  expect(analyzeMap(doc).hasWaterMask).toBe(false);
  expect(auditPlan(doc).unknowns.join()).toContain('掩膜');
});

it('窄河不足旧采样间距，折点跨越同一水格时只产生一个区间', () => {
  const doc = project();
  const { waterSide, riverColumn, metres } = fixture;
  const wet = new Uint8Array(waterSide ** 2);
  for (let row = 0; row < waterSide; row++) {
    wet[row * waterSide + riverColumn] = 1;
  }
  doc.landscape!.survey!.waterMask = encodeWaterMask(waterSide, wet);
  const unit = metres / waterSide;
  const center = (riverColumn + 0.5) * unit;
  const report = probeMap(doc, { polyline: [xy(0, 400), xy(center, 400), xy(1000, 400)] });
  expect(report.lengthM).toBeCloseTo(metres);
  expect(report.overWaterM).toBeCloseTo(unit);
  expect(report.crossings).toHaveLength(1);
  expect(report.crossings![0]!.start.x).toBeCloseTo(center - unit / 2);
  expect(report.crossings![0]!.end.x).toBeCloseTo(center + unit / 2);
  expect(report.start.distanceM).toBe(100);
  expect(report.end.distanceM).toBe(100);
  const area = probeMap(doc, { polygon: rect(0, 400, 1000, 10) });
  expect(area.waterPct).toBeCloseTo(100 / waterSide);
});

it('精确投影排除铁路，穿区道路两端可在区外，闭合地块统计资源覆盖', () => {
  const doc = project();
  const point = probeMap(doc, { point: xy(1000, 1000) });
  expect(point).toMatchObject({
    nearestRoadPoint: xy(1000, 300),
    distanceM: 700,
    kind: 'flat',
    resources: { fertile: 200 },
  });
  const polygon = rect(100, 100, 800, 500);
  const area = probeMap(doc, { polygon: [...polygon, polygon[0]!] });
  expect(area.areaKm2).toBeCloseTo(0.4);
  expect(area.roadSegments).toBe(1);
  expect(area.waterPct).toBeCloseTo(50);
  const resource = probeMap(doc, { polygon: rect(0, 0, 1000 / 64, 1000 / 64) });
  expect(resource.resources?.fertile).toEqual({
    coveragePct: 100,
    mean: 255,
  });
  expect(() =>
    probeMap(doc, {
      point: xy(0, 0),
      polygon,
    }),
  ).toThrow();
  expect(() => probeMap(doc, { point: xy(-1, 0) })).toThrow();
});

it('缺失栅格和未校准的高度图均不产生虚构实测值', () => {
  const doc = project();
  delete doc.elevation;
  delete doc.landscape;
  expect(analyzeMap(doc).elevation).toBe('unknown');
  expect(probeMap(doc, { point: xy(5, 5) })).toMatchObject({
    heightM: null,
    kind: null,
    gradePct: null,
    resources: null,
  });
  expect(probeMap(doc, { polyline: [xy(0, 0), xy(10, 0)] })).toMatchObject({
    overWaterM: null,
    steepM: null,
    crossings: null,
  });
  expect(probeMap(doc, { polygon: rect(0, 0, 100, 100) }).waterPct).toBeNull();
  const report = auditPlan(doc);
  expect(report.summary.passed).toBe(false);
  expect(report.unknowns).toHaveLength(4);
});

it('保守模式、分区改地备注和主动改地的工程量与严重程度', () => {
  const doc = project(25);
  doc.plan.zones = [
    zone('residential_low', rect(0, 0, 200, 200)),
    zone('park', rect(0, 300, 300, 100)),
    zone('commercial', rect(600, 200, 300, 300)),
  ];
  doc.plan.roads = [
    {
      id: 'road',
      name: '过河路',
      tier: 'arterial',
      points: [xy(0, 300), xy(1000, 300)],
    },
  ];
  const report = auditPlan(doc);
  expect(report.summary).toMatchObject({
    errors: 3,
    warnings: 1,
    advisories: 1,
  });
  expect(report.metrics.overWaterM).toBeCloseTo(500);
  expect(report.findings.find((f) => f.featureId === 'park')?.severity).toBe('warning');
  expect(
    report.findings.find((f) => f.category === 'road_water')?.measured?.overWaterM,
  ).toBeCloseTo(500);
  const active = auditPlan(doc, { terraforming: 'active' });
  expect(active.summary.errors).toBe(0);
  expect(active.summary.advisories).toBe(5);
  expect(active.findings[0]?.measured?.waterKm2).toBeCloseTo(0.04);
  doc.plan.zones[0]!.note = '围垦';
  doc.plan.zones[2]!.note = '平整台地';
  doc.plan.roads[0]!.note = '桥梁衔接隧道';
  expect(auditPlan(doc).metrics.crossings?.[0]?.overWaterM).toBeCloseTo(500);
  expect(auditPlan(doc).summary).toMatchObject({
    errors: 0,
    advisories: 3,
  });
});

it('北向风分量对应画布向上，远处和微风不触发警告', () => {
  const doc = project();
  doc.plan.zones = [
    zone('industrial', rect(600, 600, 50, 50)),
    zone('residential_low', rect(600, 400, 50, 50)),
    zone('residential_high', rect(600, 50, 50, 50)),
  ];
  const wind = doc.landscape!.survey!.wind!;
  wind.meanX = 0;
  wind.meanZ = 1;
  expect(auditPlan(doc).summary.warnings).toBe(1);
  wind.meanZ = 0.01;
  expect(auditPlan(doc).findings).toHaveLength(0);
});

it('风向反转、工业住宅小面积重叠、共享边界与普通重叠', () => {
  const doc = project();
  doc.plan.zones = [
    zone('industrial', rect(600, 200, 100, 100)),
    zone('residential_high', rect(695, 200, 100, 100)),
    zone('commercial', rect(795, 200, 100, 100)),
    zone('office', rect(800, 200, 100, 100)),
  ];
  const report = auditPlan(doc);
  expect(report.findings.filter((f) => f.category === 'zone_overlap')).toHaveLength(2);
  expect(report.summary.errors).toBe(2);
  expect(report.summary.warnings).toBe(1);
  doc.landscape!.survey!.wind!.meanX = -1;
  expect(auditPlan(doc).summary.errors).toBe(1);
  doc.landscape!.survey!.wind!.meanX = 0;
  expect(auditPlan(doc).summary.errors).toBe(1);
});

it('高速接入口、投影在中段的立交、悬空立交和孤立路网', () => {
  const doc = project();
  doc.plan.roads = [
    {
      id: 'main',
      tier: 'highway',
      name: '高速',
      points: [xy(600, 500), xy(1000, 500)],
    },
    {
      id: 'remote',
      tier: 'highway',
      name: '孤岛',
      points: [xy(600, 800), xy(800, 800)],
    },
  ];
  doc.plan.interchanges = [
    {
      id: 'near',
      name: '近',
      kind: 'stack',
      position: xy(800, 520),
    },
    {
      id: 'far',
      name: '远',
      kind: 'stack',
      position: xy(800, 600),
    },
  ];
  const report = auditPlan(doc);
  expect(report.metrics.components).toBe(2);
  expect(report.findings.map((f) => f.category).sort()).toEqual([
    'floating_interchange',
    'highway_access',
    'isolated_network',
  ]);
});

it('轻量发现忽略世界内容和损坏文件，区分 CRP 尾部、地图包与回传包', async () => {
  const root = await mkdtemp(join(tmpdir(), 'smp-discover-'));
  try {
    const metadata = strToU8(
      JSON.stringify({
        cityName: '港城',
        area: 100,
        buildableLand: 60,
      }),
    );
    await writeFile(
      join(root, 'save.cok'),
      zipSync({
        'city.SaveGameMetadata': metadata,
        'city.SaveGameData': strToU8('未解码的世界数据'),
      }),
    );
    await writeFile(join(root, 'bad.cok'), 'invalid');
    await writeFile(
      join(root, 'name.crp'),
      Buffer.concat([Buffer.alloc(50000), Buffer.from('MapMetaData\0山谷\0')]),
    );
    const head = {
      protocol: 'smp-bundle',
      version: 1,
      mapId: 'test',
      frame: frame('cs2'),
      kind: 'map-bundle',
      name: '测试',
      raster: 'x'.repeat(32000),
    };
    await writeFile(join(root, 'bundle.json'), JSON.stringify(head));
    await writeFile(
      join(root, 'other.json'),
      JSON.stringify({
        ...head,
        kind: 'overlay-bundle',
      }),
    );
    const list = await discoverMaps([root, root, join(root, 'missing')]);
    expect(list).toHaveLength(3);
    expect(list[0]?.format).toBe('map-bundle');
    expect(list[1]).toMatchObject({
      game: 'cs1',
      name: '山谷',
    });
    expect(list[2]).toMatchObject({
      kind: 'save',
      name: '港城',
      buildableAreaPct: 60,
    });
    await expect(discoverMaps(['..'], root)).rejects.toThrow('工作目录');
  } finally {
    await rm(root, {
      recursive: true,
      force: true,
    });
  }
});

it('五个 CLI 命令、局部复核、全层叠图与输出防覆盖', async () => {
  const root = await mkdtemp(join(tmpdir(), 'smp-review-'));
  const files = new Files(root);
  const bin = resolve('src/cli/bin.mjs');
  const run = async (...args: string[]): Promise<string> =>
    (await promisify(execFile)(process.execPath, [bin, ...args], { cwd: root })).stdout;
  try {
    const doc = project();
    doc.plan.zones = [zone('park', rect(100, 100, 200, 200))];
    const file = 'test.json';
    await files.save(file, doc);
    expect(JSON.parse(await run('discover', '--dir', '.'))).toEqual([]);
    expect(
      JSON.parse(await run('analyze-map', file, '--region', '0,0,200,200')).landSummary.waterPct,
    ).toBe(100);
    expect(JSON.parse(await run('probe-map', file, '--line', '0,0;1000,0')).overWaterM).toBeCloseTo(
      500,
    );
    await run('audit-plan', file, '--terraforming', 'active', '--out', 'audit.json');
    const audit = JSON.parse(await readFile(join(root, 'audit.json'), 'utf8'));
    expect(audit.summary.advisories).toBe(1);
    await run(
      'render-review',
      file,
      '--view',
      'crop',
      '--region',
      '0,0,600,400',
      '--size',
      '2048',
      '--out',
      'crop.png',
    );
    const crop = await files.image('crop.png');
    expect(crop.readUInt32BE(16)).toBe(2048);
    const options = {
      file,
      out: 'plan.png',
      view: 'plan',
      audit,
    } as const;
    const result = await renderReview(files, options);
    expect(result.png.equals(await files.image(options.out))).toBe(true);
    await expect(renderReview(files, options)).rejects.toThrow(/EEXIST/);
    await expect(
      renderReview(files, {
        file,
        view: 'crop',
        out: 'invalid.png',
      }),
    ).rejects.toThrow(/region/);
  } finally {
    await rm(root, {
      recursive: true,
      force: true,
    });
  }
}, 30000);

const STREETS = Object.freeze({
  styles: ['grid', 'waterfront', 'organic', 'campus'] as const,
  km: 14.336,
  side: 512,
  terrainSide: 128,
  hillPeriod: 5,
  hillAmplitude: 2000,
  high: 120,
  base: 4000,
  rise: 220,
  x: 25,
  y: 80,
  step: 240,
  width: 220,
  depth: 222,
  bayWest: 250,
  bayEast: 500,
  bayY: 120,
  bayRadius: 25,
  bayPeriod: 48,
  spine: 166,
  highway: 268,
  exit: 211,
  highwayGapM: 32,
  gridM: 112,
  crossM: 192,
  coastTransitionM: 128,
  maxCampusAxes: 1,
  toleranceM: 0.01,
  sample: 0.4,
  minLength: 8,
  // 闭合岛岸只保留首排主街，内部以正交网格承担划区。
  islandRadius: 28,
  islandMargin: 200,
  mainlandGapM: 460,
  coastM: [72],
  bayArcs: 1,
  coastToleranceM: 16,
  minimumAngle: 55,
  degrees: 180 / Math.PI,
  connectedPairs: 4,
  timeout: 30000,
});

/**
 * 在同一幅校准的起伏地形中布置四块同用途用地，只改变风貌。第二片区横跨弧形海湾。
 * @throws 高程图或测绘数据编码失败时透传错误。
 */
function streetProject(): Project {
  const doc = project();
  const { terrainSide, side } = STREETS;
  const samples = Uint16Array.from(
    { length: terrainSide ** 2 },
    (_, i) =>
      STREETS.base +
      Math.floor(i / terrainSide) * STREETS.rise +
      STREETS.hillAmplitude * Math.sin((i % terrainSide) / STREETS.hillPeriod),
  );
  doc.terrain = pngURL(encodeHeight({ side: terrainSide, samples }));
  doc.elevation = { minM: 0, maxM: STREETS.high };
  const water = Uint8Array.from({ length: side ** 2 }, (_, i) => {
    const x = (((i % side) + 0.5) * fixture.metres) / side;
    const y = ((Math.floor(i / side) + 0.5) * fixture.metres) / side;
    return Number(
      x > STREETS.bayWest &&
        x < STREETS.bayEast &&
        y < STREETS.bayY + STREETS.bayRadius * Math.cos(x / STREETS.bayPeriod),
    );
  });
  doc.landscape!.survey!.waterMask = encodeWaterMask(side, water);
  doc.plan.mapSizeKm = STREETS.km;
  doc.plan.zones = STREETS.styles.map((style, i) => ({
    ...zone(
      'commercial',
      rect(STREETS.x + STREETS.step * i, STREETS.y, STREETS.width, STREETS.depth),
    ),
    id: style,
    name: style,
    style,
  }));
  const start = xy(0, STREETS.spine);
  doc.plan.roads = [
    {
      id: 'axis',
      name: '联络道',
      tier: 'arterial',
      points: [start, xy(fixture.metres, STREETS.spine)],
    },
    {
      id: 'express',
      name: '绕城高速',
      tier: 'highway',
      points: [start, xy(0, STREETS.highway), xy(STREETS.exit, STREETS.highway)],
    },
  ];
  return doc;
}

/**
 * 对最终渲染中心线和写回的原始控制点分别验收，曲线中途不得跨水、越界或挤占高速。
 * @throws 违反几何或连通性约束时由断言报告道路编号。
 */
function checkStreets(doc: Project): void {
  const geometry = derivePlanGeometry(doc.plan);
  const highway = geometry.roads.find((r) => r.tier === 'highway')!;
  const mask = buildRelief(doc)!.waterMask!;
  const cell = (n: number): number => Math.floor((n * mask.side) / fixture.metres);
  expect(auditPlan(doc).metrics.components).toBe(1);
  for (const road of geometry.roads.filter(
    (r) => r.tier === 'local' || r.id.startsWith('collector-auto-'),
  )) {
    const area = doc.plan.zones.find((z) =>
      road.id.replace('collector-auto-', 'local-').startsWith('local-' + z.id + '-'),
    )!;
    expect(validPath(road.points, false), road.id).toBe(true);
    for (const p of [road.points[0]!, road.points.at(-1)!]) {
      const closed =
        road.points.at(-1)!.x === road.points[0]!.x && road.points.at(-1)!.y === road.points[0]!.y;
      const linked = geometry.roads.some(
        (r) =>
          r !== road &&
          r.tier !== 'highway' &&
          r.points.some(
            (q) =>
              (p.x === q.x && p.y === q.y) ||
              (closed && road.points.some((v) => q.x === v.x && q.y === v.y)),
          ),
      );
      expect(linked, road.id).toBe(true);
    }
    const safe = road.points.slice(1).every((b, i) => {
      const a = road.points[i]!;
      const count = Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) / STREETS.sample);
      for (let j = 0; j <= count; j++) {
        const p = xy(a.x + ((b.x - a.x) * j) / count, a.y + ((b.y - a.y) * j) / count);
        if (!pointInPolygon(p, area.polygon) || mask.cells[cell(p.y) * mask.side + cell(p.x)]) {
          return false;
        }
        for (let h = 1; h < highway.points.length; h++) {
          const q = projectPoint(p, highway.points[h - 1]!, highway.points[h]!);
          if (Math.hypot(p.x - q.x, p.y - q.y) * doc.plan.mapSizeKm < STREETS.highwayGapM) {
            return false;
          }
        }
      }
      return true;
    });
    expect(safe, road.id).toBe(true);
  }
}

it('米制街坊、近岸主街、坡向组团与矩形服务环共用真实接点', () => {
  const doc = streetProject();
  const before = structuredClone(doc);
  const { roads, updatedPlan, stats } = generateLocalStreets(doc);
  expect(doc).toEqual(before);
  const planned = { ...doc, plan: updatedPlan };
  checkStreets(planned);
  expect(generateLocalStreets(planned).updatedPlan).toEqual(updatedPlan);
  expect(generateLocalStreets(planned, { replaceExisting: false }).roads).toEqual([]);
  const group = (style: string): typeof roads =>
    roads.filter((r) =>
      r.id.replace('collector-auto-', 'local-').startsWith('local-' + style + '-'),
    );
  const grid = group('grid');
  expect(grid.length).toBeGreaterThan(stats.byStyle.campus);
  for (const key of ['x', 'y'] as const) {
    const positions = grid
      .filter((r) => r.points.every((p) => p[key] === r.points[0]![key]))
      .map((r) => r.points[0]![key])
      .sort((a, b) => a - b);
    let pitch: number = STREETS.gridM;
    if (key === 'x') {
      pitch = STREETS.crossM;
    }
    expect(
      Math.abs(
        (positions.find((v) => v > positions[0]! + STREETS.toleranceM / STREETS.km)! -
          positions[0]!) *
          STREETS.km -
          pitch,
      ),
    ).toBeLessThan(STREETS.toleranceM);
  }
  const coast = group('waterfront');
  const arcs = coast.filter((r) => r.curve === 'spline');
  expect(arcs).toHaveLength(STREETS.bayArcs);
  expect(arcs.every((r) => r.points.length > 3 && new Set(r.points.map((p) => p.y)).size > 3)).toBe(
    true,
  );
  expect(coast.length).toBeGreaterThan(arcs.length);
  const garden = group('organic');
  expect(garden.length).toBeGreaterThan(0);
  expect(garden.every((r) => r.curve === 'spline')).toBe(true);
  for (const group of [coast]) {
    const rows = group.filter((r) => r.curve === 'fillet');
    expect(rows.length).toBeGreaterThan(STREETS.connectedPairs);
    for (const { points } of rows) {
      // 仅第一排按岸线法向转向，内陆段仍须保持严格共线。
      const body = points.filter(
        (p) =>
          !arcs.some((arc) =>
            arc.points.some((q, i) => {
              if (!i) {
                return false;
              }
              const projection = projectPoint(p, arc.points[i - 1]!, q);
              return (
                Math.hypot(p.x - projection.x, p.y - projection.y) * STREETS.km <=
                STREETS.coastTransitionM
              );
            }),
          ),
      );
      for (const p of body) {
        const projected = projectPoint(p, body[0]!, body.at(-1)!);
        expect(Math.hypot(p.x - projected.x, p.y - projected.y) * STREETS.km).toBeLessThan(
          STREETS.toleranceM,
        );
      }
    }
  }
  const campus = group('campus');
  expect(
    campus.some(
      (r) =>
        r.points.length > 3 &&
        r.points[0]!.x === r.points.at(-1)!.x &&
        r.points[0]!.y === r.points.at(-1)!.y,
    ),
  ).toBe(true);
  const axes = campus.filter((r) => r.points.length === 2);
  expect(axes.length).toBeLessThanOrEqual(STREETS.maxCampusAxes);
  const ring = campus.find((r) => r.points.length > 3)!.points;
  expect(
    ring
      .slice(1)
      .every(
        (p, i) =>
          Math.min(Math.abs(p.x - ring[i]!.x), Math.abs(p.y - ring[i]!.y)) * STREETS.km <
          STREETS.toleranceM,
      ),
  ).toBe(true);
  const flat = structuredClone(doc);
  delete flat.elevation;
  const fallback = generateLocalStreets(flat).roads.filter((r) => r.id.includes('-organic-'));
  expect(fallback.length).toBeGreaterThan(0);
  expect(fallback.every((r) => r.curve === 'spline')).toBe(true);
});

it('坡向组团与跨切片滨水长街在实际渲染中心线上保持近直角街口', () => {
  const doc = streetProject();
  const coast = doc.plan.zones.find((z) => z.style === 'waterfront')!;
  const x = STREETS.x + STREETS.step;
  const half = STREETS.width / 2;
  // 模拟同一片区的多面拆分，切缝不应截断海滨长街。
  coast.polygon = rect(x, STREETS.y, half, STREETS.depth);
  doc.plan.zones.push({
    ...coast,
    id: coast.id + '-2',
    polygon: rect(x + half, STREETS.y, half, STREETS.depth),
  });
  const { updatedPlan } = generateLocalStreets(doc);
  const { roads } = derivePlanGeometry(updatedPlan);
  for (const style of ['organic', 'waterfront']) {
    const locals = roads.filter((road) =>
      road.id.replace('collector-auto-', 'local-').startsWith('local-' + style + '-'),
    );
    if (style === 'waterfront') {
      expect(
        locals.some(
          ({ curve, points }) =>
            curve === 'spline' &&
            points.some((p) => p.x < x + half) &&
            points.some((p) => p.x > x + half),
        ),
      ).toBe(true);
    }
    const segments = locals.flatMap(({ id, points }) =>
      points.slice(1).map((b, i) => ({ id, a: points[i]!, b })),
    );
    const pairs = new Set<string>();
    for (const [i, { id, a, b }] of segments.entries()) {
      for (let j = 0; j < i; j++) {
        const { id: other, a: c, b: d } = segments[j]!;
        if (id === other || intersection(a, b, c, d) === null) {
          continue;
        }
        const dot = (b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y);
        const scale = Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(d.x - c.x, d.y - c.y);
        const angle = Math.acos(Math.min(1, Math.abs(dot) / scale)) * STREETS.degrees;
        const pair = id + ' / ' + other;
        // 双向回转弯的两段在同一切线上连续，不能当作两条相交直街量夹角。
        if (style === 'waterfront') {
          expect(angle, pair).toBeGreaterThanOrEqual(STREETS.minimumAngle);
        }
        pairs.add(pair);
      }
    }
    expect(pairs.size, style).toBeGreaterThanOrEqual(STREETS.connectedPairs);
  }
});

it('闭合岛岸只保留一条近岸大道，内部使用正交街坊', () => {
  const doc = streetProject();
  const { side, islandRadius, islandMargin, km } = STREETS;
  const center = fixture.metres / 2;
  const setback = (p: Point2D): number =>
    (islandRadius - Math.hypot(p.x - center, p.y - center)) * km;
  const water = Uint8Array.from({ length: side ** 2 }, (_, i) => {
    const x = (((i % side) + 0.5) * fixture.metres) / side;
    const y = ((Math.floor(i / side) + 0.5) * fixture.metres) / side;
    return Number(setback(xy(x, y)) < 0);
  });
  doc.landscape!.survey!.waterMask = encodeWaterMask(side, water);
  doc.plan.zones = [
    {
      ...zone(
        'mixed_use',
        rect(center - islandMargin, center - islandMargin, islandMargin * 2, islandMargin * 2),
      ),
      style: 'waterfront',
    },
  ];
  doc.plan.roads = [
    {
      id: 'bridge',
      name: '海岛中轴',
      tier: 'arterial',
      points: [xy(0, center), xy(fixture.metres, center)],
    },
  ];
  const { updatedPlan } = generateLocalStreets(doc);
  const locals = derivePlanGeometry(updatedPlan).roads.filter(
    (r) => r.tier === 'local' || r.id.startsWith('collector-auto-'),
  );
  const rings = locals.filter((r) => r.curve === 'spline');
  expect(rings).toHaveLength(STREETS.coastM.length);
  expect(locals.length).toBeGreaterThan(rings.length);
  for (const [i, road] of rings.entries()) {
    const mean = road.points.reduce((sum, p) => sum + setback(p), 0) / road.points.length;
    expect(Math.abs(mean - STREETS.coastM[i]!)).toBeLessThan(STREETS.coastToleranceM);
    expect(road.points[0]!.x).toBe(road.points.at(-1)!.x);
    expect(road.points[0]!.y).toBe(road.points.at(-1)!.y);
  }
  expect(
    locals.every((r) => r.points.every((p) => setback(p) > 0 && setback(p) < STREETS.mainlandGapM)),
  ).toBe(true);
  expect(auditPlan({ ...doc, plan: updatedPlan }).metrics.components).toBe(1);
});

it('未指定风貌时按功能和临水关系推导，显式风貌优先', () => {
  const doc = streetProject();
  const categories = ['residential_high', 'mixed_use', 'residential_low', 'university'] as const;
  for (const [i, z] of doc.plan.zones.entries()) {
    delete z.style;
    z.category = categories[i]!;
  }
  const { stats } = generateLocalStreets(doc);
  expect(stats.byZone.map((z) => z.style)).toEqual(['grid', 'waterfront', 'waterfront', 'campus']);
  expect(stats.byZone.every((z) => z.generated > 0)).toBe(true);
  delete doc.elevation;
  delete doc.landscape;
  expect(generateLocalStreets(doc).stats.byZone.find((z) => z.id === 'organic')?.style).toBe(
    'grid',
  );
});

it(
  'CLI 与工具函数生路保留测绘原件，输出一致，拒绝覆盖',
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'smp-street-'));
    const file = 'source.json';
    const out = 'planned.json';
    const bin = resolve('src/cli/bin.mjs');
    const run = (...args: string[]): Promise<{ stdout: string }> =>
      promisify(execFile)(process.execPath, [bin, 'generate-streets', ...args], { cwd });
    try {
      const doc = streetProject();
      const files = new Files(cwd);
      await files.save(file, doc);
      const cli = JSON.parse(
        (
          await run(
            file,
            '--out',
            out,
            '--minimum-length',
            String(STREETS.minLength),
            '--keep-existing',
          )
        ).stdout,
      );
      const read = async (name: string): Promise<Project> =>
        projectSchema.parse(JSON.parse(await readFile(join(cwd, name), 'utf8')));
      const saved = await read(out);
      expect(saved.landscape).toEqual(doc.landscape);
      expect(saved.terrain).toBe(doc.terrain);
      expect(saved.geojson).toEqual(doc.geojson);
      expect(cli.stats.generated).toBe(saved.plan.roads.length - doc.plan.roads.length);
      expect(cli.stats.byZone).toHaveLength(STREETS.styles.length);
      checkStreets(saved);
      const direct = await saveStreets(files, {
        file,
        out: 'direct.json',
        minimumLength: STREETS.minLength,
        replaceExisting: false,
      });
      expect(direct.stats).toEqual(cli.stats);
      expect(await read('direct.json')).toEqual(saved);
      await expect(
        saveStreets(files, {
          file,
          out,
          minimumLength: STREETS.minLength,
          replaceExisting: false,
        }),
      ).rejects.toThrow();
      await expect(run(file, '--out', out)).rejects.toThrow(/EEXIST/);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
  STREETS.timeout,
);

it('检测远离航道的港口与非高架跨航道道路，高架与隧道放行', () => {
  const doc = newProject('cs2', '水运体检', null, 'diagram', null);
  doc.geojson = {
    sourceName: 'shipping.geojson',
    featureCount: 1,
    polygons: [],
    lines: [
      {
        kind: 'road',
        transport: 'navigation',
        points: [
          { x: 100, y: 500 },
          { x: 900, y: 500 },
        ],
      },
    ],
  };
  doc.plan.zones = [
    {
      id: 'port-far',
      name: '远离航道港',
      category: 'port',
      polygon: [
        { x: 200, y: 120 },
        { x: 280, y: 120 },
        { x: 280, y: 180 },
        { x: 200, y: 180 },
      ],
    },
    {
      id: 'port-near',
      name: '深水良港',
      category: 'port',
      polygon: [
        { x: 500, y: 470 },
        { x: 580, y: 470 },
        { x: 580, y: 510 },
        { x: 500, y: 510 },
      ],
    },
  ];
  doc.plan.roads = [
    {
      id: 'ground-cross',
      name: '地面穿航道路',
      tier: 'arterial',
      grade: 'ground',
      points: [
        { x: 300, y: 350 },
        { x: 300, y: 650 },
      ],
    },
    {
      id: 'bridge-cross',
      name: '高架跨航桥',
      tier: 'arterial',
      grade: 'elevated',
      points: [
        { x: 700, y: 350 },
        { x: 700, y: 650 },
      ],
    },
    {
      id: 'tunnel-cross',
      name: '海底隧道',
      tier: 'arterial',
      grade: 'tunnel',
      points: [
        { x: 800, y: 350 },
        { x: 800, y: 650 },
      ],
    },
  ];
  const report = auditPlan(doc);
  expect(
    report.findings.filter((f) => f.category === 'port_navigation').map((f) => f.featureId),
  ).toEqual(['port-far']);
  expect(
    report.findings.filter((f) => f.category === 'navigation_clearance').map((f) => f.featureId),
  ).toEqual(['ground-cross']);
});

it('检测轨道交通单线急弯与弯道硬拼接，平滑连续线放行', () => {
  const doc = newProject('cs1', '轨道线形体检', null, 'diagram', null);
  doc.plan.transit = [
    {
      id: 'fr-1',
      name: '西岸货运专线',
      mode: 'freight_rail',
      stops: [
        { x: 0, y: 607 },
        { x: 347, y: 616 },
        { x: 330, y: 760 },
      ],
    },
    {
      id: 'fr-2',
      name: '南港货运支线',
      mode: 'freight_rail',
      stops: [
        { x: 330, y: 760 },
        { x: 470, y: 840 },
        { x: 580, y: 845 },
      ],
    },
  ];
  const bad = auditPlan(doc).findings.filter((f) => f.category === 'rail_hard_corner');
  expect(bad.length).toBeGreaterThanOrEqual(2);

  doc.plan.transit = [
    {
      id: 'fr-smooth',
      name: '西岸至南港连续货运线',
      mode: 'freight_rail',
      stops: [
        { x: 0, y: 607 },
        { x: 180, y: 610 },
        { x: 280, y: 625 },
        { x: 335, y: 665 },
        { x: 350, y: 730 },
        { x: 390, y: 795 },
        { x: 470, y: 838 },
        { x: 580, y: 845 },
      ],
    },
  ];
  expect(auditPlan(doc).findings.filter((f) => f.category === 'rail_hard_corner')).toEqual([]);
});

const CROP = Object.freeze({
  region: {
    minX: 200,
    minY: 100,
    maxX: 600,
    maxY: 500,
  },
  size: 2048,
  hospital: [229, 57, 78],
  marker: xy(350, 250),
  channels: 4,
  centerX: 794,
  centerY: 770,
  half: 0.5,
  tolerancePx: 1,
  timeoutMs: 30_000,
});

it(
  '局部复核 PNG 中医院图标中心与视口投影偏差不超过一个像素',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'smp-crop-'));
    try {
      const doc = project();
      doc.plan.landmarks = [
        {
          id: 'hospital',
          name: '医院',
          kind: 'hospital',
          position: CROP.marker,
        },
      ];
      const file = 'medical.json';
      await writeFile(join(root, file), JSON.stringify(doc));
      const { png } = await renderReview(new Files(root), {
        file,
        out: 'hospital.png',
        view: 'crop',
        region: CROP.region,
        size: CROP.size,
      });
      const ctx = createCanvas(CROP.size, CROP.size).getContext('2d');
      ctx.drawImage(await loadImage(png), 0, 0);
      const { data } = ctx.getImageData(0, 0, CROP.size, CROP.size);
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < data.length; i += CROP.channels) {
        if (
          data[i] === CROP.hospital[0] &&
          data[i + 1] === CROP.hospital[1] &&
          data[i + 2] === CROP.hospital[2]
        ) {
          xs.push((i / CROP.channels) % CROP.size);
          ys.push(Math.floor(i / CROP.channels / CROP.size));
        }
      }
      expect(xs.length).toBeGreaterThan(0);
      const center = (values: number[]): number =>
        (Math.min(...values) + Math.max(...values) + 1) * CROP.half;
      expect(Math.hypot(center(xs) - CROP.centerX, center(ys) - CROP.centerY)).toBeLessThanOrEqual(
        CROP.tolerancePx,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  CROP.timeoutMs,
);
