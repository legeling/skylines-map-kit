import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { placeAsset } from '../src/core/assets';
import { deriveCokMapId } from '../src/core/cok/project';
import { paintCalibration, paintConstruction } from '../src/core/construction';
import { derivePlanGeometry } from '../src/core/plan-geometry';
import { createDefaultLayers } from '../src/core/presets';
import { projectPoint } from '../src/core/geometry-edit';
import {
  auditPlan,
  extractNativeRoads,
  generateLocalStreets,
  measureNativeAlignment,
} from '../src/core/planning';
import { intersection } from '../src/core/planning/probe';
import { renderShowcasePoster } from '../src/core/poster-renderer';
import { pngURL } from '../src/core/protocol/png';
import type { Project } from '../src/core/schema';
import { encodeWaterMask } from '../src/core/survey';
import { encodeHeight } from '../src/core/terrain/height-png';
import { recoverWaterMaskFromRelief, shade } from '../src/core/terrain/shading';
import { blankPlan, newProject } from '../src/core/projects';
import { metresPerUnit, physicalRoadWidthM } from '../src/core/scale';
import type { GameVersion, InterchangeNode, MapPlan, Point2D } from '../src/types/planner';

/**
 * 独立的米制预期值，不引用被测常量，防止「拿实现验证实现」。
 */
const EXPECT = Object.freeze({
  localM: 16,
  arterialM: 24,
  highwayM: 36,
  onewayThreeLaneM: 16,
  turbineMinM: 600,
  turbineMaxM: 800,
  diamondMaxM: 400,
  anyMaxM: 950,
  crossGameToleranceM: 1,
  airportZoneM: [1520, 946] as const,
  smallZoneM: [500, 300] as const,
  canvas: 4096,
  bandSlackPx: 2,
  arm: 200,
  center: 500,
});

const KINDS: InterchangeNode['kind'][] = [
  'diamond',
  'trumpet',
  'cloverleaf',
  'stack',
  'roundabout',
  'turbine',
  'parclo',
  'y_stack',
];

/**
 * 立交测试路网：长直高速与支线十字相交，Y 形用三条 120° 高速，喇叭用 T 形。
 * @throws 无。
 */
function junctionPlan(
  game: GameVersion,
  kind: InterchangeNode['kind'],
  size?: InterchangeNode['size'],
): MapPlan {
  const plan = blankPlan(game, '米制立交');
  const at = (x: number, y: number): Point2D => ({ x: EXPECT.center + x, y: EXPECT.center + y });
  const origin = at(0, 0);
  if (kind === 'y_stack') {
    plan.roads = [0, 1, 2].map((i) => {
      const angle = (i * 2 * Math.PI) / 3 - Math.PI / 2;
      return {
        id: 'r' + i,
        name: 'r' + i,
        tier: 'highway' as const,
        points: [origin, at(Math.cos(angle) * EXPECT.arm, Math.sin(angle) * EXPECT.arm)],
      };
    });
  } else {
    let start = at(0, -EXPECT.arm);
    if (kind === 'trumpet') {
      start = origin;
    }
    plan.roads = [
      {
        id: 'main',
        name: '主线',
        tier: 'highway',
        points: [at(-EXPECT.arm, 0), at(EXPECT.arm, 0)],
      },
      { id: 'branch', name: '支线', tier: 'arterial', points: [start, at(0, EXPECT.arm)] },
    ];
  }
  plan.interchanges = [{ id: 'hub', name: '枢纽', position: origin, kind, size }];
  return plan;
}

/**
 * 读取立交米制外包尺寸，取长边。
 * @throws 无。
 */
function longSide(
  game: GameVersion,
  kind: InterchangeNode['kind'],
  size?: InterchangeNode['size'],
): number {
  const j = derivePlanGeometry(junctionPlan(game, kind, size)).junctions[0]!;
  expect(j.ramps.length, kind).toBeGreaterThan(0);
  return Math.max(j.footprintM.width, j.footprintM.height);
}

/**
 * 以米为单位在图幅中心造一个矩形分区。
 * @throws 无。
 */
function rectZone(
  game: GameVersion,
  widthM: number,
  depthM: number,
): { plan: MapPlan; polygon: Point2D[] } {
  const plan = blankPlan(game, '设施');
  const unit = metresPerUnit(plan);
  const w = widthM / unit / 2;
  const d = depthM / unit / 2;
  const polygon = [
    { x: EXPECT.center - w, y: EXPECT.center - d },
    { x: EXPECT.center + w, y: EXPECT.center - d },
    { x: EXPECT.center + w, y: EXPECT.center + d },
    { x: EXPECT.center - w, y: EXPECT.center + d },
  ];
  return { plan, polygon };
}

describe('真实路幅', () => {
  it('按车道与单双向给出游戏米制路宽', () => {
    expect(physicalRoadWidthM({ tier: 'local' })).toBe(EXPECT.localM);
    expect(physicalRoadWidthM({ tier: 'arterial' })).toBe(EXPECT.arterialM);
    expect(physicalRoadWidthM({ tier: 'highway' })).toBe(EXPECT.highwayM);
    expect(physicalRoadWidthM({ tier: 'highway', lanes: 3, oneway: true })).toBe(
      EXPECT.onewayThreeLaneM,
    );
  });
});

describe('立交真实尺寸', () => {
  it('两代地图上同一立交的米制尺寸一致，且全部回到数百米量级', () => {
    for (const kind of KINDS) {
      const cs2 = longSide('cs2', kind);
      const cs1 = longSide('cs1', kind);
      expect(Math.abs(cs2 - cs1), kind).toBeLessThanOrEqual(EXPECT.crossGameToleranceM);
      expect(cs2, kind).toBeLessThan(EXPECT.anyMaxM);
    }
  });

  it('涡轮落在 600–800 m，菱形不超过 400 m', () => {
    const turbine = longSide('cs2', 'turbine');
    expect(turbine).toBeGreaterThanOrEqual(EXPECT.turbineMinM);
    expect(turbine).toBeLessThanOrEqual(EXPECT.turbineMaxM);
    expect(longSide('cs2', 'diamond')).toBeLessThanOrEqual(EXPECT.diamondMaxM);
  });

  it('紧凑、标准、舒展三档依次放大', () => {
    const compact = longSide('cs2', 'turbine', 'compact');
    const standard = longSide('cs2', 'turbine', 'standard');
    const loose = longSide('cs2', 'turbine', 'loose');
    expect(compact).toBeLessThan(standard);
    expect(standard).toBeLessThan(loose);
  });

  it('二代标准档八类立交通过曲率与纵坡复核，紧凑涡轮给出纵坡提示', () => {
    for (const kind of KINDS) {
      const j = derivePlanGeometry(junctionPlan('cs2', kind)).junctions[0]!;
      expect(j.checks, kind).toEqual([]);
    }
    const compact = derivePlanGeometry(junctionPlan('cs2', 'turbine', 'compact')).junctions[0]!;
    expect(compact.checks.some((c) => c.includes('纵坡'))).toBe(true);
  });
});

describe('原版设施真实占地', () => {
  it('1520×946 m 的机场片区放不下国际机场，改放支线机场', () => {
    const { plan, polygon } = rectZone('cs2', ...EXPECT.airportZoneM);
    const seat = placeAsset(plan, { id: 'z', category: 'airport', polygon })!;
    expect(seat.fits).toBe(true);
    expect(seat.asset.id).toBe('regional_airport');
  });

  it('过小的机场片区报告缺口，且不压缩资产尺寸', () => {
    const { plan, polygon } = rectZone('cs2', ...EXPECT.smallZoneM);
    const seat = placeAsset(plan, { id: 'z', category: 'airport', polygon })!;
    expect(seat.fits).toBe(false);
    expect(seat.shortfallM).toBeGreaterThan(0);
    const unit = metresPerUnit(plan);
    expect(Math.max(seat.width, seat.depth) * unit).toBeGreaterThan(EXPECT.smallZoneM[0]);
  });
});

describe('施工描红与校准图', () => {
  it('高速路面带按 36 m 真实路幅落到 4096 像素上', () => {
    const plan = blankPlan('cs2', '描红');
    plan.roads = [
      {
        id: 'h',
        name: '高速',
        tier: 'highway',
        points: [
          { x: 100, y: EXPECT.center },
          { x: 900, y: EXPECT.center },
        ],
      },
    ];
    const canvas = createCanvas(EXPECT.canvas, EXPECT.canvas);
    const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
    paintConstruction(ctx, plan, createDefaultLayers(), EXPECT.canvas);
    const column = EXPECT.canvas / 2;
    const data = ctx.getImageData(column, 0, 1, EXPECT.canvas).data;
    let inked = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! > 0) {
        inked++;
      }
    }
    const expected = EXPECT.highwayM / ((plan.mapSizeKm * 1000) / EXPECT.canvas);
    expect(Math.abs(inked - expected)).toBeLessThanOrEqual(EXPECT.bandSlackPx);
  });

  it('校准图在四角和中心都有标记，其余区域保持透明', () => {
    const plan = blankPlan('cs2', '校准');
    const size = 2048;
    const canvas = createCanvas(size, size);
    const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
    paintCalibration(ctx, plan, size);
    const alpha = (x: number, y: number): number => ctx.getImageData(x, y, 1, 1).data[3]!;
    expect(alpha(1, 1)).toBeGreaterThan(0);
    expect(alpha(size - 2, size - 2)).toBeGreaterThan(0);
    expect(alpha(size / 2, size / 2)).toBeGreaterThan(0);
    expect(alpha(size / 4 + 7, size / 3 + 5)).toBe(0);
  });
});

describe('地图指纹', () => {
  it('改动第一列以外的地形也会改变 mapId', () => {
    const side = 64;
    const samples = new Uint16Array(side * side);
    const elevation = { minM: 0, maxM: 100 };
    const before = deriveCokMapId('Test', { side, samples }, elevation);
    const edited = samples.slice();
    const middle = (side / 2) * side + side / 2;
    for (let i = middle - side * 4; i < middle + side * 4; i++) {
      edited[i] = 9000;
    }
    const after = deriveCokMapId('Test', { side, samples: edited }, elevation);
    expect(after).not.toBe(before);
  });
});

const PHASE = Object.freeze({
  map: 1000,
  mask: 256,
  pairedM: 20,
  driftM: 150,
  join: 0.6,
  nativeY: 300,
  railY: 700,
  rampX: 350,
  rampLength: 10,
  precisionM: 0.01,
  mainGapM: 32,
  rampGapM: 18,
  formerGapM: 401,
  districtM: 1400,
  officeM: 1100,
  tiles: Object.freeze({
    cs2: 23,
    cs1: 9,
  }),
  streetM: Object.freeze({
    cs2: [112, 192],
    cs1: [80, 160],
  }),
  industrialM: Object.freeze({
    cs2: [128, 240],
    cs1: [96, 208],
  }),
  coastM: Object.freeze({
    cs2: 72,
    cs1: 56,
  }),
  localWidthM: 16,
  coastalSlackM: 12,
  localDepthM: Object.freeze({
    cs2: 56,
    cs1: 40,
  }),
  percent: 100,
  sampleTolerancePct: 2,
  sparseLimitM: 1500,
  gradeOffset: 0.2,
  roofSamples: 160,
  roofSize: 1024,
  roofRise: 15,
  roofMin: 50,
  chordLimit: 2.7,
  roofZoneM: 3000,
});

/**
 * 实测高程恒定的干地，水陆只由独立掩膜决定，不借用样板城的预制道路。
 * @throws 栅格编码失败时透传错误。
 */
function surveyed(plan: MapPlan): Project {
  const side = PHASE.mask;
  const terrain = pngURL(encodeHeight({ side, samples: new Uint16Array(side ** 2) }));
  const doc = newProject(plan.gameVersion, plan.title, terrain, 'height', null, 'scale');
  doc.plan = plan;
  doc.elevation = {
    minM: 0,
    maxM: EXPECT.center,
  };
  doc.landscape = { survey: { waterMask: encodeWaterMask(side, new Uint8Array(side ** 2)) } };
  return doc;
}

/**
 * 双幅车道反向数字化，其中一幅在中途断成两段。另设独立高架匝道和铁路。
 * @throws 合成测绘数据编码失败时透传错误。
 */
function nativeMap(): Project {
  const doc = surveyed(blankPlan('cs2', '原生路网'));
  const { map, nativeY, railY, rampX, rampLength, join } = PHASE;
  const gap = PHASE.pairedM / metresPerUnit(doc.plan) / 2;
  const at = (x: number, y: number): Point2D => ({ x, y });
  doc.geojson = {
    sourceName: '双幅基准',
    featureCount: 7,
    lines: [
      { kind: 'road', points: [at(0, nativeY - gap), at(EXPECT.center, nativeY - gap)] },
      {
        kind: 'road',
        transport: 'road',
        points: [at(map, nativeY - gap), at(EXPECT.center + join, nativeY - gap)],
      },
      { kind: 'road', points: [at(map, nativeY + gap), at(0, nativeY + gap)] },
      {
        kind: 'road',
        structure: 'elevated',
        points: [at(rampX, nativeY), at(rampX, nativeY + rampLength)],
      },
      {
        kind: 'road',
        structure: 'elevated',
        points: [at(rampX, nativeY + rampLength), at(rampX + rampLength, nativeY + rampLength)],
      },
      { kind: 'road', transport: 'rail', points: [at(0, railY), at(EXPECT.center, railY)] },
      { kind: 'road', transport: 'rail', points: [at(map, railY), at(EXPECT.center, railY)] },
    ],
    connections: [0, map].map((x) => ({
      id: String(x),
      name: '外接' + x,
      kind: 'road',
      position: at(x, nativeY),
    })),
    polygons: [],
  };
  return doc;
}

it('原生双幅高速合成单条边界中线，保留铁路与高架匝道簇', () => {
  const doc = nativeMap();
  const { highways, railways, interchanges } = extractNativeRoads(doc);
  expect(highways).toHaveLength(1);
  expect(highways[0]).toMatchObject({
    tier: 'highway',
    lanes: 6,
    curve: 'fillet',
    note: '原生高速（锁定基准）',
  });
  expect(highways[0]!.points.map((p) => p.x).sort((a, b) => a - b)).toEqual([0, PHASE.map]);
  expect(highways[0]!.points.every((p) => p.y === PHASE.nativeY)).toBe(true);
  expect(railways).toHaveLength(1);
  expect(railways[0]).toHaveLength(3);
  expect(interchanges).toHaveLength(1);
  expect(interchanges[0]!.segments).toBe(2);
  expect(interchanges[0]!.radiusM).toBeGreaterThan(0);
});

it('分流处对幅切换到另一侧时中线断开，不横穿隔离带', () => {
  const doc = nativeMap();
  const { nativeY, map, pairedM } = PHASE;
  const gap = pairedM / metresPerUnit(doc.plan);
  const geo = doc.geojson!;
  geo.connections = [];
  geo.lines = [
    {
      kind: 'road',
      points: [
        { x: 0, y: nativeY },
        { x: map, y: nativeY },
      ],
    },
    {
      kind: 'road',
      points: [
        { x: EXPECT.center, y: nativeY - gap },
        { x: 0, y: nativeY - gap },
      ],
    },
    {
      kind: 'road',
      points: [
        { x: map, y: nativeY + gap },
        { x: EXPECT.center, y: nativeY + gap },
      ],
    },
  ];
  geo.featureCount = geo.lines.length;
  const { highways } = extractNativeRoads(doc);
  expect(highways).toHaveLength(2);
  for (const road of highways) {
    const heights = road.points.map((p) => p.y);
    expect(Math.max(...heights) - Math.min(...heights)).toBeCloseTo(0);
    expect(Math.abs(heights[0]! - nativeY)).toBeCloseTo(gap / 2);
  }
});

it('原生对齐只报告持续平行错位，垂直相交和正确中线不误报', () => {
  const doc = nativeMap();
  const { highways } = extractNativeRoads(doc);
  const base = highways[0]!;
  const y = PHASE.nativeY + PHASE.driftM / metresPerUnit(doc.plan);
  doc.plan.roads = [
    base,
    { ...base, id: 'shift', points: base.points.map((p) => ({ ...p, y })) },
    { ...base, id: 'cross', points: base.points.map((p) => ({ x: EXPECT.center, y: p.x })) },
  ];
  const offsets = measureNativeAlignment(doc.plan, doc.geojson!);
  expect(offsets).toHaveLength(1);
  expect(offsets[0]!.featureId).toBe('shift');
  expect(offsets[0]!.medianOffsetM).toBeCloseTo(PHASE.driftM - PHASE.pairedM / 2);
  const report = auditPlan(doc, { mode: 'masterplan' });
  expect(report.findings.filter((f) => f.category === 'native_alignment')).toMatchObject([
    { severity: 'warning', featureId: 'shift' },
  ]);
  expect(auditPlan(doc).findings.some((f) => f.category === 'native_alignment')).toBe(false);
});

/**
 * 取两条实际道路间最小净距，显式检测中段相交，避免仅检查控制点。
 * @throws 无。
 */
function separation(a: Point2D[], b: Point2D[]): number {
  let gap = Infinity;
  const measure = (p: Point2D, u: Point2D, v: Point2D): void => {
    const q = projectPoint(p, u, v);
    gap = Math.min(gap, Math.hypot(p.x - q.x, p.y - q.y));
  };
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      const u = a[i - 1]!,
        v = a[i]!,
        c = b[j - 1]!,
        d = b[j]!;
      if (intersection(u, v, c, d) !== null) {
        return 0;
      }
      measure(u, c, d);
      measure(v, c, d);
      measure(c, u, v);
      measure(d, u, v);
    }
  }
  return gap;
}

for (const game of ['cs2', 'cs1'] as const) {
  it(game + ' 商业和工业按各自双轴米制铺路，工业默认采用网格', () => {
    const { plan, polygon } = rectZone(game, PHASE.districtM, PHASE.districtM);
    plan.roads = [
      {
        id: 'axis',
        name: '中轴',
        tier: 'arterial',
        points: [
          { x: 0, y: EXPECT.center },
          { x: PHASE.map, y: EXPECT.center },
        ],
      },
    ];
    for (const category of ['commercial', 'industrial'] as const) {
      plan.zones = [{ id: category, name: category, category, polygon }];
      const { roads, stats, updatedPlan } = generateLocalStreets(plan);
      expect(stats.byStyle.grid).toBe(roads.length);
      expect(generateLocalStreets(updatedPlan).updatedPlan).toEqual(updatedPlan);
      let pitch = PHASE.streetM[game];
      if (category === 'industrial') {
        pitch = PHASE.industrialM[game];
      }
      for (const [i, key] of (['y', 'x'] as const).entries()) {
        const positions = roads
          .filter((r) => r.points.every((p) => p[key] === r.points[0]![key]))
          .map((r) => r.points[0]![key])
          .sort((a, b) => a - b);
        // 同轴两段可分别在内街收口，按不同坐标量取街距。
        const actual =
          (positions.find((v) => v > positions[0]! + PHASE.precisionM / metresPerUnit(plan))! -
            positions[0]!) *
          metresPerUnit(plan);
        expect(Math.abs(actual - pitch[i]!)).toBeLessThan(PHASE.precisionM);
      }
    }
  });

  it(game + ' 立交旁按真实匝道与高速退让，原 401 米禁建范围内可铺街坊', () => {
    const plan = junctionPlan(game, 'diamond');
    const { polygon } = rectZone(game, PHASE.districtM, PHASE.districtM);
    plan.zones = [{ id: 'core', name: '中心', category: 'commercial', polygon }];
    const { updatedPlan } = generateLocalStreets(plan);
    const { roads, junctions } = derivePlanGeometry(updatedPlan);
    const main = roads.find((r) => r.tier === 'highway')!;
    const locals = roads.filter((r) => r.tier === 'local');
    const km = metresPerUnit(plan);
    const hub = junctions[0]!;
    const nearest = Math.min(
      ...locals.flatMap((r) =>
        r.points.map((p) => Math.hypot(p.x - EXPECT.center, p.y - EXPECT.center) * km),
      ),
    );
    expect(nearest).toBeLessThan(PHASE.formerGapM);
    for (const r of locals) {
      expect(separation(r.points, main.points) * km).toBeGreaterThanOrEqual(PHASE.mainGapM);
      for (const ramp of hub.ramps) {
        expect(separation(r.points, ramp.points) * km).toBeGreaterThanOrEqual(PHASE.rampGapM);
      }
    }
  });

  it(game + ' 滨水单大道与内陆正交街坊按真实净深布街', () => {
    const { plan, polygon } = rectZone(game, PHASE.districtM, PHASE.officeM);
    const doc = surveyed(plan);
    plan.zones = [{ id: 'coast', name: '滨海办公', category: 'office', polygon }];
    plan.roads = [
      {
        id: 'spine',
        name: '入海大道',
        tier: 'arterial',
        points: [
          { x: EXPECT.center, y: 0 },
          { x: EXPECT.center, y: PHASE.map },
        ],
      },
    ];
    const side = PHASE.mask;
    const rows = Math.round((polygon[0]!.y * side) / PHASE.map);
    const water = new Uint8Array(side ** 2);
    water.fill(1, 0, rows * side);
    doc.landscape!.survey!.waterMask = encodeWaterMask(side, water);
    const { roads, stats } = generateLocalStreets(doc);
    expect(stats.byZone[0]!.style).toBe('waterfront');
    const setbacks = roads
      .filter((r) => r.curve === 'spline')
      .map((r) => (r.points[0]!.y - (rows * PHASE.map) / side) * metresPerUnit(plan));
    expect(setbacks).toHaveLength(1);
    expect(Math.abs(setbacks[0]! - PHASE.coastM[game])).toBeLessThan(PHASE.coastalSlackM);
    const streets = roads.filter(
      ({ curve, points }) =>
        curve === 'fillet' &&
        Math.abs(points[0]!.x - points.at(-1)!.x) > Math.abs(points[0]!.y - points.at(-1)!.y),
    );
    expect(streets.length).toBeGreaterThan(1);
    const [a, b] = streets[0]!.points;
    const dx = b!.x - a!.x;
    const dy = b!.y - a!.y;
    // 主干开口退让后，首排可能由两侧短街组成。量取最近的不同排，而非数组中的下一条。
    const pitch = Math.min(
      ...streets
        .map(({ points }) => {
          const p = points[0]!;
          return (
            (Math.abs(dx * (p.y - a!.y) - dy * (p.x - a!.x)) / Math.hypot(dx, dy)) *
            metresPerUnit(plan)
          );
        })
        .filter((m) => m > PHASE.precisionM),
    );
    expect(pitch - PHASE.localWidthM).toBeCloseTo(2 * PHASE.localDepthM[game], 1);
    plan.roads.push({
      id: 'coastal',
      name: '现有滨海大道',
      tier: 'collector',
      points: [
        { x: 0, y: roads.find((r) => r.curve === 'spline')!.points[0]!.y },
        { x: PHASE.map, y: roads.find((r) => r.curve === 'spline')!.points[0]!.y },
      ],
    });
    const reused = generateLocalStreets(doc).roads;
    expect(reused.length).toBeGreaterThan(1);
    expect(reused.some((r) => r.curve === 'spline')).toBe(false);
  });

  it(game + ' 单个购地区块按真实沿街深度计量，高架和隧道均不计入地面路长', () => {
    const plan = blankPlan(game, '购地');
    const tileM = (plan.mapSizeKm * PHASE.map) / PHASE.tiles[game];
    const { polygon } = rectZone(game, tileM, tileM);
    plan.zones = [{ id: 'urban', name: '街区', category: 'office', polygon }];
    plan.roads = (['ground', 'tunnel', 'elevated'] as const).map((grade, i) => ({
      id: grade,
      name: grade,
      tier: 'collector',
      grade,
      points: [
        { x: 0, y: EXPECT.center + ((i * tileM) / metresPerUnit(plan)) * PHASE.gradeOffset },
        {
          x: PHASE.map,
          y: EXPECT.center + ((i * tileM) / metresPerUnit(plan)) * PHASE.gradeOffset,
        },
      ],
    }));
    const doc = surveyed(plan);
    const report = auditPlan(doc, { mode: 'masterplan' });
    const measured = report.metrics.frontage!;
    expect(measured.medianTileStreetM).toBeCloseTo(tileM);
    expect(measured.sparseUrbanTiles).toBe(Number(tileM < PHASE.sparseLimitM));
    const expected = (PHASE.percent * PHASE.localDepthM[game] * 2) / tileM;
    expect(Math.abs(measured.urbanZonablePct! - expected)).toBeLessThan(PHASE.sampleTolerancePct);
    expect(
      report.findings.some((f) => f.category === 'sparse_streets' && f.severity === 'warning'),
    ).toBe(true);
    expect(auditPlan(doc).metrics.frontage).toBeUndefined();
    plan.roads[0]!.tier = 'arterial';
    const restricted = auditPlan(doc, { mode: 'masterplan' });
    expect(restricted.metrics.frontage?.urbanZonablePct).toBe(0);
    expect(restricted.metrics.frontage?.medianTileStreetM).toBe(0);
    expect(restricted.findings.find((f) => f.category === 'sparse_streets')?.message).toContain(
      '检查街坊进深、边缘收口或收缩过宽的开发边界',
    );
  });
}

it('短弦样条按整条路的里程排楼，地面道路两侧均出现连续屋顶', () => {
  const { plan, polygon } = rectZone('cs2', PHASE.roofZoneM, PHASE.roofZoneM);
  plan.zones = [{ id: 'front', name: '沿街', category: 'residential_medium', polygon }];
  const points = Array.from({ length: PHASE.roofSamples + 1 }, (_, i) => ({
    x: EXPECT.center + i - PHASE.roofSamples / 2,
    y: EXPECT.center + PHASE.roofRise * Math.sin((Math.PI * i) / PHASE.roofSamples),
  }));
  plan.roads = [{ id: 'bend', name: '月弯路', tier: 'local', curve: 'spline', points }];
  const path = derivePlanGeometry(plan).roads[0]!.points;
  expect(path.slice(1).every((p, i) => p.distance - path[i]!.distance < PHASE.chordLimit)).toBe(
    true,
  );

  // 在真实画布上统计闭合楼基，扣除相同背景、字标与分区边界的路径。
  const draw = (grade: 'ground' | 'elevated'): number => {
    plan.roads[0]!.grade = grade;
    const size = PHASE.roofSize;
    const ctx = createCanvas(size, size).getContext('2d');
    const close = ctx.closePath.bind(ctx);
    let shapes = 0;
    ctx.closePath = () => {
      shapes++;
      close();
    };
    renderShowcasePoster(ctx as unknown as CanvasRenderingContext2D, plan, {
      size,
      terrainImage: createCanvas(1, 1) as unknown as CanvasImageSource,
    });
    return shapes;
  };
  expect(draw('ground') - draw('elevated')).toBeGreaterThan(PHASE.roofMin);
});

it('总规体检提示主干道占比过高、批量四顶点切块与小块拆分疏街', () => {
  const plan = blankPlan('cs2', '平衡检验');
  const cellSpan = 30;
  const cols = 5;
  const rows = 4;
  const origin = 200;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x0 = origin + col * cellSpan;
      const y0 = origin + row * cellSpan;
      plan.zones.push({
        id: `q-${row}-${col}`,
        name: `方格${row}-${col}`,
        category: 'residential_medium',
        polygon: [
          { x: x0, y: y0 },
          { x: x0 + cellSpan, y: y0 },
          { x: x0 + cellSpan, y: y0 + cellSpan },
          { x: x0, y: y0 + cellSpan },
        ],
      });
    }
  }
  plan.roads = [
    {
      id: 'art-1',
      name: '一干道',
      tier: 'arterial',
      lanes: 4,
      points: [
        { x: 100, y: 260 },
        { x: 900, y: 260 },
      ],
    },
    {
      id: 'col-1',
      name: '一次干道',
      tier: 'collector',
      lanes: 2,
      points: [
        { x: 200, y: 200 },
        { x: 350, y: 200 },
      ],
    },
  ];
  const report = auditPlan(surveyed(plan), { mode: 'masterplan' });
  expect(
    report.findings.some((f) => f.category === 'arterial_overuse' && f.severity === 'warning'),
  ).toBe(true);
  expect(
    report.findings.some(
      (f) => f.category === 'rectangular_urban_zones' && f.severity === 'advisory',
    ),
  ).toBe(true);
  expect(
    report.findings.some((f) => f.category === 'sparse_streets' && f.severity === 'warning'),
  ).toBe(true);
});

const EXTRA_CHECKS = Object.freeze({
  stubCount: 18,
  stubOriginX: 160,
  stubStepX: 35,
  stubBaseY: 300,
  stubEndY: 360,
  waterTestSide: 64,
  waterMinM: 0,
  waterMaxM: 1000,
  waterSpanM: 14_336,
  riverMinX: 24,
  riverMaxX: 36,
  landHeightRaw: 30_000,
});

it('总规体检检出过多非闭合断头短线并触发 dead_end_streets 警告', () => {
  const plan = blankPlan('cs2', '断头路校验');
  plan.roads = [
    {
      id: 'spine',
      name: '中轴',
      tier: 'collector',
      lanes: 2,
      points: [
        { x: 120, y: EXTRA_CHECKS.stubBaseY },
        { x: 860, y: EXTRA_CHECKS.stubBaseY },
      ],
    },
  ];
  for (let i = 0; i < EXTRA_CHECKS.stubCount; i++) {
    const x = EXTRA_CHECKS.stubOriginX + i * EXTRA_CHECKS.stubStepX;
    plan.roads.push({
      id: `stub-${i}`,
      name: `断头支路${i}`,
      tier: 'local',
      lanes: 2,
      points: [
        { x, y: EXTRA_CHECKS.stubBaseY },
        { x, y: EXTRA_CHECKS.stubEndY },
      ],
    });
  }
  const report = auditPlan(surveyed(plan), { mode: 'masterplan' });
  expect(
    report.findings.some((f) => f.category === 'dead_end_streets' && f.severity === 'warning'),
  ).toBe(true);
});

it('建筑底图与无水高程差分能完整还原高于海平面的内陆河道水掩膜', () => {
  const side = EXTRA_CHECKS.waterTestSide;
  const samples = new Uint16Array(side * side);
  samples.fill(EXTRA_CHECKS.landHeightRaw);
  const expectedWet = new Uint8Array(side * side);
  for (let y = 0; y < side; y++) {
    for (let x = EXTRA_CHECKS.riverMinX; x <= EXTRA_CHECKS.riverMaxX; x++) {
      expectedWet[y * side + x] = 1;
    }
  }
  const reliefRgba = shade(
    {
      side,
      samples,
      minM: EXTRA_CHECKS.waterMinM,
      maxM: EXTRA_CHECKS.waterMaxM,
      waterM: 10,
      waterMask: {
        side,
        cells: expectedWet,
      },
    },
    {
      spanM: EXTRA_CHECKS.waterSpanM,
      side,
      palette: 'architectural',
      contours: true,
    },
  );
  const recovered = recoverWaterMaskFromRelief({
    reliefRgba,
    side,
    heightGrid: {
      side,
      samples,
    },
    minM: EXTRA_CHECKS.waterMinM,
    maxM: EXTRA_CHECKS.waterMaxM,
    spanM: EXTRA_CHECKS.waterSpanM,
    seaLevelM: 10,
  });
  let matches = 0;
  for (let i = 0; i < expectedWet.length; i++) {
    if (recovered.cells[i] === expectedWet[i]) {
      matches++;
    }
  }
  expect(matches / expectedWet.length).toBeGreaterThan(0.98);
});

it('总规体检检出空心大环街坊与骨架生硬急折告警', () => {
  const plan = blankPlan('cs2', '空心与急折校验');
  plan.zones = [
    {
      id: 'hollow-1',
      name: '空心大区',
      category: 'residential_medium',
      polygon: [
        { x: 300, y: 300 },
        { x: 350, y: 300 },
        { x: 350, y: 350 },
        { x: 300, y: 350 },
      ],
    },
  ];
  // 50 规划单位 ≈ 717m，围成巨型空心方环（无任何内部支路）。
  plan.roads = [
    {
      id: 'ring-top',
      name: '北环',
      tier: 'collector',
      lanes: 2,
      points: [
        { x: 300, y: 300 },
        { x: 350, y: 300 },
      ],
    },
    {
      id: 'ring-right',
      name: '东环',
      tier: 'collector',
      lanes: 2,
      points: [
        { x: 350, y: 300 },
        { x: 350, y: 350 },
      ],
    },
    {
      id: 'ring-bottom',
      name: '南环',
      tier: 'collector',
      lanes: 2,
      points: [
        { x: 350, y: 350 },
        { x: 300, y: 350 },
      ],
    },
    {
      id: 'ring-left',
      name: '西环',
      tier: 'collector',
      lanes: 2,
      points: [
        { x: 300, y: 350 },
        { x: 300, y: 300 },
      ],
    },
  ];
  // 再加 8 条带 45° 生硬折拐的非曲线骨架干道。
  for (let i = 0; i < 8; i++) {
    const baseY = 500 + i * 25;
    plan.roads.push({
      id: `kink-${i}`,
      name: `折线干道${i}`,
      tier: 'collector',
      lanes: 2,
      points: [
        { x: 200, y: baseY },
        { x: 260, y: baseY },
        { x: 310, y: baseY + 50 },
      ],
    });
  }
  const report = auditPlan(surveyed(plan), { mode: 'masterplan' });
  expect(
    report.findings.some((f) => f.category === 'hollow_urban_block' && f.severity === 'warning'),
  ).toBe(true);
  expect(
    report.findings.some((f) => f.category === 'abrupt_road_kink' && f.severity === 'warning'),
  ).toBe(true);
});
