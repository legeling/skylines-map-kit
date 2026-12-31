import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it, vi } from 'vitest';
import { renderArchitecturalPlan, type PlanOptions } from '../src/core/architectural-plan';
import { exportMasterplanPosterPng } from '../src/core/exporter';
import { buildRelief } from '../src/core/planning/analyze';
import { heightProject } from './height-project';
import {
  posterDimensions,
  posterSheetSchema,
  renderShowcasePoster,
} from '../src/core/poster-renderer';
import { createDefaultLayers, SAMPLE_PRESETS } from '../src/core/presets';
import {
  derivePlanGeometry,
  deriveRoadPath,
  deriveTransitPath,
  onZoneEdge,
} from '../src/core/plan-geometry';
import { generateLocalStreets } from '../src/core/planning/streets';
import { sampleTerrainField } from '../src/core/sample-relief';
import { auditPlan } from '../src/core/planning/audit';
import { intersection, nearestRoad } from '../src/core/planning/probe';
import { renderBlueprint, LANDMARK_COLORS } from '../src/core/renderer';
import { planSchema, landmarkKindSchema, transitModeSchema } from '../src/core/schema';
import { blankPlan, newProject, presetProject } from '../src/core/projects';
import { paintInk } from '../src/core/protocol/draw-ink';
import { paintConstruction } from '../src/core/construction';
import { pngURL } from '../src/core/protocol/png';
import { encodeHeight } from '../src/core/terrain/height-png';
import { shade } from '../src/core/terrain/shading';
import { Files, patch, revise } from '../src/cli/files';
import type {
  LandmarkKind,
  MapPlan,
  Point2D,
  RoadFeature,
  ZoneCategory,
} from '../src/types/planner';

const NETWORK = Object.freeze({
  stationAccess: 28,
  step: 2,
  localLanes: 2,
  units: 1,
  epsilon: 1e-6,
  stations: new Set<LandmarkKind>([
    'train_station',
    'freight_station',
    'metro_station',
    'bus_station',
    'transit_hub',
  ]),
});

/**
 * 求有限线段接触点。平行时检查两侧端点，避免漏掉相切或共线搭接。
 * @throws 无。
 */
function contacts(a: Point2D, b: Point2D, c: Point2D, d: Point2D): Point2D[] {
  const t = intersection(a, b, c, d);
  if (t !== null) {
    return [
      {
        x: a.x + t * (b.x - a.x),
        y: a.y + t * (b.y - a.y),
      },
    ];
  }
  return [a, b, c, d].filter((p) => onZoneEdge(p, a, b) && onZoneEdge(p, c, d));
}

/**
 * 检查整条派生中心线。高架和隧道可以跨线，端点仍须避开高速。
 * @throws 次干道接触高速、地面主干道越界或桥隧端点直插高速时断言失败。
 */
function checkHighway(
  road: RoadFeature,
  highway: RoadFeature,
  nodes: MapPlan['interchanges'],
): void {
  const separated = road.grade === 'elevated' || road.grade === 'tunnel';
  const ends = [road.points[0]!, road.points.at(-1)!];
  const check = (p: Point2D): void => {
    const atPoint = (q: Point2D): boolean => Math.hypot(q.x - p.x, q.y - p.y) <= NETWORK.epsilon;
    const junction = nodes.some((node) => atPoint(node.position));
    const crossing = separated && !ends.some(atPoint);
    const allowed = road.tier === 'arterial' && (junction || crossing);
    expect(allowed, `${road.id} / ${highway.id} (${p.x}, ${p.y})`).toBe(true);
  };

  for (let i = 1; i < road.points.length; i++) {
    const a = road.points[i - 1]!;
    const b = road.points[i]!;
    for (let j = 1; j < highway.points.length; j++) {
      contacts(a, b, highway.points[j - 1]!, highway.points[j]!).forEach(check);
    }
  }
}

/**
 * 对真实派生道路加密采样，防止只检查端点而漏掉内部跨水的支路。
 * @throws 无。
 */
function dryRoad(road: RoadFeature, field: ReturnType<typeof sampleTerrainField>): boolean {
  return road.points.slice(1).every((b, i) => {
    const a = road.points[i]!;
    const steps = Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) / NETWORK.step);
    for (let j = 0; j <= steps; j++) {
      const t = j / steps;
      if (field.shore(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t) <= 0) {
        return false;
      }
    }
    return true;
  });
}

describe.each(SAMPLE_PRESETS)('样板城拓扑 $id', (preset) => {
  const { plan } = preset;
  const { roads } = derivePlanGeometry(plan);
  const streets = roads.filter((r) => r.tier !== 'highway');
  const highways = roads.filter((r) => r.tier === 'highway');

  it('路网单连通，建设用地可达，次干道与支路两端均有精确接点', () => {
    const report = auditPlan(presetProject(preset, ''), { mode: 'masterplan' });
    expect(report.metrics.components).toBe(1);
    expect(report.findings.filter((f) => f.category === 'unreachable_zone')).toEqual([]);
    const locals = streets.filter((r) => r.tier === 'local');
    expect(locals.length).toBeGreaterThan(0);
    const field = sampleTerrainField(preset.terrainKind);
    for (const road of locals) {
      expect(road).toMatchObject({ lanes: NETWORK.localLanes, curve: 'fillet' });
      expect(dryRoad(road, field), road.id).toBe(true);
    }
    for (const road of streets.filter((r) => r.tier === 'collector' || r.tier === 'local')) {
      for (const p of [road.points[0]!, road.points.at(-1)!]) {
        const connected = streets.some(
          (r) => r.id !== road.id && r.points.some((q) => q.x === p.x && q.y === p.y),
        );
        expect(connected, road.id).toBe(true);
      }
    }
  });

  it('高速只在立交处接入地面主干道，次干道与街坊支路不碰高速', () => {
    for (const street of streets) {
      for (const highway of highways) {
        checkHighway(street, highway, plan.interchanges);
      }
    }
  });

  it('车站和换乘枢纽均有城市道路接驳', () => {
    const paths = streets.map((r) => r.points);
    const stations = plan.landmarks?.filter((l) => NETWORK.stations.has(l.kind)) ?? [];
    expect(stations.length).toBeGreaterThan(0);
    for (const station of stations) {
      const { distanceM } = nearestRoad(station.position, paths, NETWORK.units);
      expect(distanceM, station.name).toBeLessThanOrEqual(NETWORK.stationAccess);
    }
    // 轮渡停靠水面。其余制式逐站检查，防止只有地标接路而线路站点悬空。
    for (const line of plan.transit.filter((t) => t.mode !== 'ferry')) {
      for (const stop of line.stops) {
        const { distanceM } = nearestRoad(stop, paths, NETWORK.units);
        expect(distanceM, line.name).toBeLessThanOrEqual(NETWORK.stationAccess);
      }
    }
  });
});

const TEST = Object.freeze({
  size: 2048,
  height: 2417,
  timeout: 60000,
  sample: 64,
  spanM: 1200,
  preview: 256,
  alpha: 3,
  footer: [13, 23, 36, 255],
  channels: 4,
  margin: 40,
  channelDelta: 12,
  minChanges: 650,
  hash: '81c8586feca1bcf22b244e55dab6d841af2d79aad18f8cbaeae176d49d88eb3a',
  file: 'base.json',
  landmark: {
    x: 511,
    y: 490,
  },
  edge: 1000,
  routes: ['cs1', 'cs2'] as const,
});
const GRID = Object.freeze({
  side: 3,
  samples: Uint16Array.of(0, 4000, 12000, 19000, 31000, 42000, 50000, 60000, 65535),
  waterM: 84,
  minM: 0,
  maxM: 500,
});

/**
 * 使用真实示例路网，叠加手工地标、风景路以及自动合成的设施。
 * @throws 无。示例在测试期间只读。
 */
function fixture(): MapPlan {
  const plan = structuredClone(SAMPLE_PRESETS[0]!.plan);
  plan.landmarks = [{ id: 'city-hall', kind: 'civic', name: '市政中心', position: TEST.landmark }];
  plan.roads.find((r) => r.tier === 'collector')!.scenic = true;
  plan.zones.push({
    id: 'airfield',
    name: '航空门户',
    category: 'airport',
    polygon: [
      { x: 65, y: 805 },
      { x: 325, y: 805 },
      { x: 325, y: 924 },
      { x: 65, y: 924 },
    ],
  });
  return plan;
}

/**
 * 仅截取地图中段，排除题签和底栏，避免把文字变化误当成专项图层差异。
 * @throws PNG 读取或解码失败时抛出错误。
 */
async function mapPixels(path: string): Promise<Uint8ClampedArray> {
  const png = await readFile(path);
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const img = await loadImage(png);
  expect([img.width, img.height]).toEqual([TEST.size, TEST.height]);
  const ctx = createCanvas(img.width, img.height).getContext('2d');
  ctx.drawImage(img, 0, 0);
  expect([...ctx.getImageData(0, img.height - 1, 1, 1).data]).toEqual(TEST.footer);
  const n = TEST.preview;
  const preview = createCanvas(n, n).getContext('2d');
  preview.drawImage(img, 0, 0, img.width, img.width, 0, 0, n, n);
  return preview.getImageData(0, TEST.margin, n, n - TEST.margin * 2).data;
}

/**
 * 按 RGB 最大通道差统计可感知变化像素，忽略编码噪声。
 * @throws 无。两组像素来自同尺寸渲染。
 */
function changed(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 0; i < a.length; i += TEST.channels) {
    const delta = Math.max(
      Math.abs(a[i]! - b[i]!),
      Math.abs(a[i + 1]! - b[i + 1]!),
      Math.abs(a[i + 2]! - b[i + 2]!),
    );
    if (delta > TEST.channelDelta) {
      count++;
    }
  }
  return count;
}

/**
 * 通过真实命令行调用检查专项渲染参数并验证输出实际落盘。
 * @throws 命令行调用或参数校验失败时抛出错误。
 */
async function civicPoster(root: string, out: string): Promise<void> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      resolve('src/cli/bin.mjs'),
      'render',
      TEST.file,
      '--mode',
      'showcase',
      '--sheet',
      'civic',
      '--out',
      out,
    ],
    { cwd: root },
  );
  const reply = JSON.parse(stdout);
  expect(reply.size).toBe(TEST.size);
  expect(reply.bytes).toBeGreaterThan(0);
}

describe('总规展板与游戏描红', () => {
  it('默认制图像素保持原哈希，卫星色带单独着色', () => {
    const options = { side: TEST.sample, spanM: TEST.spanM };
    const original = shade(GRID, options);
    expect(createHash('sha256').update(original).digest('hex')).toBe(TEST.hash);
    expect(shade(GRID, { ...options, palette: 'carto' })).toEqual(original);
    const satellite = shade(GRID, { ...options, palette: 'satellite' });
    expect(changed(original, satellite)).toBeGreaterThan(TEST.minChanges);
  });

  it('可在没有地标集合的旧规划副本上增改删地标', () => {
    const plan = structuredClone(SAMPLE_PRESETS[0]!.plan);
    delete plan.landmarks;
    const target = { group: 'landmarks', id: 'hospital-1' } as const;
    const add = patch.parse({
      ...target,
      action: 'add',
      changes: { name: '医院', kind: 'hospital', position: TEST.landmark },
    });
    const updated = revise(plan, [
      add,
      { ...target, action: 'update', changes: { name: '市立医院' } },
    ]);
    expect(updated.landmarks?.[0]?.name).toBe('市立医院');
    expect(revise(updated, [{ ...target, action: 'remove' }]).landmarks).toEqual([]);
    expect(plan.landmarks).toBeUndefined();
  });

  it(
    '四张实测地形展板均输出完整 PNG，专项用地与路网有实质区别',
    async () => {
      expect(posterDimensions(TEST.size)).toEqual({ width: TEST.size, height: TEST.height });
      expect(posterSheetSchema.options).toEqual([
        'masterplan',
        'traffic',
        'industry',
        'civic',
        'plan',
      ]);
      const root = await mkdtemp(join(tmpdir(), 'smp-poster-'));
      try {
        const project = newProject('cs2', '展板', pngURL(encodeHeight(GRID)), 'height', null);
        project.plan = fixture();
        project.elevation = { minM: GRID.minM, maxM: GRID.maxM };
        project.landscape = { waterM: GRID.waterM };
        await writeFile(join(root, TEST.file), JSON.stringify(project));
        const files = new Files(root);
        const images: Uint8ClampedArray[] = [];
        for (const sheet of posterSheetSchema.options.filter((s) => s !== 'plan')) {
          const out = sheet + '.png';
          if (sheet === 'traffic') {
            await promisify(execFile)(
              process.execPath,
              [
                resolve('src/cli/bin.mjs'),
                'render',
                TEST.file,
                '--mode',
                'showcase',
                '--sheet',
                sheet,
                '--out',
                out,
              ],
              { cwd: root },
            );
          } else if (sheet === 'civic') {
            await civicPoster(root, out);
          } else {
            await files.render({ file: TEST.file, out, size: TEST.size, mode: 'showcase', sheet });
          }
          const pixels = await mapPixels(join(root, out));
          for (const prev of images) {
            expect(changed(prev, pixels)).toBeGreaterThan(TEST.minChanges);
          }
          images.push(pixels);
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    TEST.timeout,
  );

  it(
    '示例回退不修改原始几何，地标与风景路在图上实际可见',
    () => {
      const plan = fixture();
      const before = structuredClone(plan);
      const { width, height } = posterDimensions(TEST.edge);
      const ctx = createCanvas(width, height).getContext('2d');
      const draw = (): Uint8ClampedArray => {
        renderShowcasePoster(ctx as unknown as CanvasRenderingContext2D, plan, { size: width });
        return ctx.getImageData(0, 0, width, width).data;
      };
      const pixels = draw();
      expect(plan).toEqual(before);
      delete plan.landmarks;
      const noLandmark = draw();
      expect(changed(pixels, noLandmark)).toBeGreaterThan(TEST.minChanges);
      delete plan.roads.find((r) => r.scenic)!.scenic;
      expect(changed(noLandmark, draw())).toBeGreaterThan(TEST.minChanges);
    },
    TEST.timeout,
  );

  it(
    '两种游戏保持方形透明 PNG，逐像素等同协议描红并拒绝专项参数',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'smp-ink-'));
      try {
        const files = new Files(root);
        const plan = fixture();
        await writeFile(join(root, TEST.file), JSON.stringify(plan));
        const n = TEST.size;
        const ref = createCanvas(n, n).getContext('2d');
        paintConstruction(
          ref as unknown as CanvasRenderingContext2D,
          plan,
          createDefaultLayers(),
          n,
        );
        const expected = Buffer.from(ref.getImageData(0, 0, n, n).data);
        for (const mode of TEST.routes) {
          const options = { mode, file: TEST.file, out: 'overlay.png', size: n };
          await expect(files.render({ ...options, sheet: 'traffic' })).rejects.toThrow(/showcase/);
          const { path } = await files.render(options);
          const img = await loadImage(await readFile(path));
          expect([img.width, img.height]).toEqual([n, n]);
          const ctx = createCanvas(n, n).getContext('2d');
          ctx.drawImage(img, 0, 0);
          const pixels = ctx.getImageData(0, 0, n, n).data;
          expect(pixels[TEST.alpha]).toBe(0);
          expect(Buffer.from(pixels).equals(expected)).toBe(true);
          await rm(path);
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    TEST.timeout,
  );
});

const DETAIL = Object.freeze({
  kinds: ['fire', 'school', 'culture', 'recycling'] as const,
  colors: ['ea580c', '0d9488', '7c3aed', '15803d'],
  residential: [
    'residential_low',
    'residential_medium',
    'residential_high',
    'mixed_use',
    'commercial',
  ] as const,
  left: 260,
  top: 360,
  step: 146,
  badgeOffset: 8,
  legendLocalRange: 14,
  stationCore: 'ffffff',
  black: '000000',
  roadStart: 100,
  roadEnd: 900,
  glowOffset: 4,
  plazaOffset: 14,
  denseCount: 30,
  denseColumns: 6,
  denseStep: 30,
  roadY: 300,
  roadGap: 60,
  sampleX: 500,
  roadWidth: 24,
  roadTiers: ['highway', 'arterial', 'collector'] as const,
  visible: 105,
  island: [
    { x: 200, y: 260 },
    { x: 760, y: 260 },
    { x: 760, y: 680 },
    { x: 200, y: 680 },
  ],
  greenway: [
    { x: 120, y: 720 },
    { x: 270, y: 590 },
    { x: 460, y: 710 },
    { x: 120, y: 720 },
  ],
  stations: [
    { x: 110, y: 220 },
    { x: 390, y: 420 },
    { x: 390, y: 420 },
    { x: 412, y: 362 },
    { x: 780, y: 275 },
  ],
});

/**
 * 在全黑底图上保留真实绘制，记录地图区的曲线、街坊和卡片，排除图例的局部坐标。
 * @throws 画布分配或绘制失败时抛出错误。
 */
function inspectPoster(
  plan: MapPlan,
  sheet: (typeof posterSheetSchema.options)[number] = 'masterplan',
): {
  pixel: (x: number, y: number) => string;
  curves: [number, number][];
  cards: [number, number, number, number, ...unknown[]][];
  names: string[];
  roofs: number;
  ink: (y: number) => number;
} {
  const { width, height } = posterDimensions(TEST.edge);
  const ctx = createCanvas(width, height).getContext('2d');
  const terrain = createCanvas(1, 1);
  terrain.getContext('2d').fillRect(0, 0, 1, 1);
  const curves = vi.spyOn(ctx, 'lineTo');
  const cards = vi.spyOn(ctx, 'roundRect');
  const labels = vi.spyOn(ctx, 'fillText');
  const roofs = vi.spyOn(ctx, 'rect');
  try {
    renderShowcasePoster(ctx as unknown as CanvasRenderingContext2D, plan, {
      size: width,
      sheet,
      terrainImage: terrain as unknown as CanvasImageSource,
    });
    return {
      pixel: (x: number, y: number): string =>
        Buffer.from(ctx.getImageData(x, y, 1, 1).data.subarray(0, TEST.alpha)).toString('hex'),
      curves: curves.mock.calls.filter(([x, y]) => x > DETAIL.legendLocalRange && y < TEST.edge),
      cards: cards.mock.calls.filter(([, y]) => y > 0 && y < TEST.edge),
      names: labels.mock.calls.filter(([, , y]) => y > 0 && y < TEST.edge).map(([name]) => name),
      roofs: roofs.mock.calls.length,
      ink: (y: number): number => {
        const data = ctx.getImageData(
          DETAIL.sampleX,
          y - DETAIL.roadWidth / 2,
          1,
          DETAIL.roadWidth,
        ).data;
        let total = 0;
        for (let i = 0; i < data.length; i += TEST.channels) {
          if (Math.max(data[i]!, data[i + 1]!, data[i + 2]!) > DETAIL.visible) {
            total++;
          }
        }
        return total;
      },
    };
  } finally {
    curves.mockRestore();
    cards.mockRestore();
    labels.mockRestore();
    roofs.mockRestore();
  }
}

/**
 * 对等面积、等方向地块记录同一图幅下的建筑笔画数，核对用地密度梯度。
 * @throws 渲染失败时抛出错误。
 */
function roofCount(category: ZoneCategory): number {
  const plan = blankPlan('cs2', '密度对照');
  plan.zones = [{ id: 'test', name: '对照区', category, polygon: DETAIL.island }];
  return inspectPoster(plan).roofs;
}

const LANDSCAPE = Object.freeze({
  left: 220,
  top: 280,
  width: 520,
  height: 380,
  track: '#c7664a',
  pond: '#51b8ba',
  tolerance: 24,
  pixels: 100,
});

/**
 * 截取公园内部的实际像素，避开标题、图例与公园外背景。
 * @throws 海报无法绘制时抛出错误。
 */
function parkPixels(name: string): Uint8ClampedArray {
  const plan = blankPlan('cs2', '公园图层');
  plan.zones = [{ id: 'garden', name, category: 'park', polygon: DETAIL.island }];
  const { width, height } = posterDimensions(TEST.edge);
  const ctx = createCanvas(width, height).getContext('2d');
  renderShowcasePoster(ctx as unknown as CanvasRenderingContext2D, plan, {
    size: width,
    sheet: 'masterplan',
    terrainImage: createCanvas(1, 1) as unknown as CanvasImageSource,
  });
  const box = LANDSCAPE;
  return ctx.getImageData(box.left, box.top, box.width, box.height).data;
}

/**
 * 允许透明底色混合与边缘抗锯齿，统计主题设施的实际颜色面积。
 * @throws 无。
 */
function themePixels(data: Uint8ClampedArray, color: string): number {
  const rgb = Buffer.from(color.slice(1), 'hex');
  let count = 0;
  for (let i = 0; i < data.length; i += TEST.channels) {
    if (rgb.every((v, j) => Math.abs(v - data[i + j]!) < LANDSCAPE.tolerance)) {
      count++;
    }
  }
  return count;
}

describe('街坊支路与公园景观', () => {
  it('生成器确定性写入双向接点，孤立片区和生态用地不生路', () => {
    const plan = blankPlan('cs2', '支路试验');
    plan.zones = [
      { id: 'town', name: '城北', category: 'residential_medium', polygon: DETAIL.island },
    ];
    expect(generateLocalStreets(plan).roads).toEqual([]);
    plan.roads = [
      {
        id: 'avenue',
        name: '中轴大道',
        tier: 'arterial',
        points: [
          { x: DETAIL.roadStart, y: DETAIL.sampleX },
          { x: DETAIL.roadEnd, y: DETAIL.sampleX },
        ],
      },
    ];
    const axis = plan.roads[0]!;
    const original = structuredClone(plan);
    const result = generateLocalStreets(plan);
    expect(result.roads.length).toBeGreaterThan(0);
    expect(result.updatedPlan.roads[0]!.points.length).toBeGreaterThan(axis.points.length);
    expect(result).toEqual(generateLocalStreets(plan));
    expect(plan).toEqual(original);
    expect(planSchema.parse(result.updatedPlan)).toEqual(result.updatedPlan);
    plan.zones[0]!.category = 'park';
    expect(generateLocalStreets(plan).roads).toEqual([]);
  });
  it('同一公园重复渲染一致，运动场、湿地栈道与林冠呈现不同景观', () => {
    const sports = parkPixels('运动公园');
    const water = parkPixels('滨江湿地');
    const trees = parkPixels('山林公园');
    expect(Buffer.from(sports).equals(Buffer.from(parkPixels('运动公园')))).toBe(true);
    expect(themePixels(sports, LANDSCAPE.track)).toBeGreaterThan(LANDSCAPE.pixels);
    expect(themePixels(water, LANDSCAPE.pond)).toBeGreaterThan(LANDSCAPE.pixels);
    expect(themePixels(trees, LANDSCAPE.track)).toBe(0);
    expect(changed(trees, parkPixels('草坪公园'))).toBeGreaterThan(TEST.minChanges);
  });
});

describe('展板视觉层级', () => {
  it('四种设施可往返，专项筛选、图标色和核心服务圈与定位一致', () => {
    const plan = blankPlan('cs2', '设施专项');
    plan.landmarks = DETAIL.kinds.map((kind, i) => ({
      id: kind,
      kind,
      name: kind,
      position: { x: DETAIL.left + i * DETAIL.step, y: DETAIL.top },
    }));
    expect(planSchema.parse(plan).landmarks).toEqual(plan.landmarks);
    const all = inspectPoster(plan);
    const civic = inspectPoster(plan, 'civic');
    const industry = inspectPoster(plan, 'industry');
    for (const [
      i,
      {
        position: { x, y },
        kind,
      },
    ] of plan.landmarks.entries()) {
      expect(all.pixel(x + DETAIL.badgeOffset, y)).toBe(DETAIL.colors[i]);
      expect(civic.names.includes(kind)).toBe(kind !== 'recycling');
      expect(industry.names.includes(kind)).toBe(kind === 'recycling');
      const outside = all.pixel(x, y + DETAIL.plazaOffset);
      expect(outside !== DETAIL.black).toBe(kind === 'culture');
    }
  });

  it('密集设施的短距同类点合并，放不下的文字不影响图标和优先级更高的卡片', () => {
    const plan = blankPlan('cs2', '设施密度');
    plan.zones = [
      { id: 'center', name: '中央商圈', category: 'commercial', polygon: DETAIL.island },
    ];
    plan.landmarks = Array.from({ length: DETAIL.denseCount }, (_, i) => ({
      id: 'poi' + i,
      kind: DETAIL.kinds[i % DETAIL.kinds.length]!,
      name: '城市公共设施' + i,
      position: {
        x: DETAIL.left + (i % DETAIL.denseColumns) * DETAIL.denseStep,
        y: DETAIL.top + Math.floor(i / DETAIL.denseColumns) * DETAIL.denseStep,
      },
    }));
    plan.landmarks.push({ ...plan.landmarks[0]!, id: 'duplicate', name: '重复标注' });
    const { cards, names, pixel } = inspectPoster(plan);
    expect(names).not.toContain('重复标注');
    expect(names).toContain('中央商圈');
    expect(names.filter((name) => name.startsWith('城市公共设施')).length).toBeLessThan(
      DETAIL.denseCount,
    );
    for (const [i, item] of plan.landmarks.slice(0, DETAIL.denseCount).entries()) {
      const { x, y } = item.position;
      expect(pixel(x + DETAIL.badgeOffset, y)).toBe(DETAIL.colors[i % DETAIL.kinds.length]);
    }
    for (const [i, [x, y, w, h]] of cards.entries()) {
      const overlap = cards
        .slice(i + 1)
        .some(([u, v, a, b]) => x < u + a && x + w > u && y < v + b && y + h > v);
      expect(overlap).toBe(false);
    }
  });

  it('向心曲线经过每个站点，连续重复站与闭合风景路不产生无效控制柄', () => {
    const plan = blankPlan('cs2', '连续曲线');
    plan.transit = [{ id: 'metro', name: '轨交', mode: 'metro', stops: DETAIL.stations }];
    plan.roads = [
      { id: 'greenway', name: '绿道', tier: 'collector', scenic: true, points: DETAIL.greenway },
    ];
    const { curves, pixel } = inspectPoster(plan, 'traffic');
    expect(curves.flat().every(Number.isFinite)).toBe(true);
    const stops = DETAIL.stations.filter(
      (p, i, list) => i === 0 || list[i - 1]!.x !== p.x || list[i - 1]!.y !== p.y,
    );
    // 展板直接消费第一阶段自适应采样点，不能再次以另一套样条拟合。
    const green = deriveRoadPath(plan.roads[0]!, plan);
    const railway = deriveTransitPath(DETAIL.stations);
    expect(green.length).toBeGreaterThan(DETAIL.greenway.length);
    expect(railway.length).toBeGreaterThan(DETAIL.stations.length);
    const expected = [...green.slice(1), ...railway.slice(1)].map((p) => [p.x, p.y]);
    expect(curves.slice(0, expected.length)).toEqual(expected);
    for (const { x, y } of stops) {
      expect(pixel(x, y)).toBe(DETAIL.stationCore);
      expect(railway.some((p) => p.x === x && p.y === y)).toBe(true);
    }
  });

  it('三类道路的实际亮色宽度逐级递减，高速两侧保留金色光晕', () => {
    const plan = blankPlan('cs2', '道路层级');
    plan.roads = DETAIL.roadTiers.map((tier, i) => {
      const y = DETAIL.roadY + i * DETAIL.roadGap;
      return {
        id: tier,
        name: tier,
        tier,
        points: [
          { x: DETAIL.roadStart, y },
          { x: DETAIL.roadEnd, y },
        ],
      };
    });
    const { ink, pixel } = inspectPoster(plan);
    const widths = plan.roads.map((road) => ink(road.points[0]!.y));
    expect(widths[0]!).toBeGreaterThan(widths[1]!);
    expect(widths[1]!).toBeGreaterThan(widths[2]!);
    expect(pixel(DETAIL.sampleX, DETAIL.roadY + DETAIL.glowOffset)).not.toBe(DETAIL.black);
  });

  it('低、中、高密住宅与商住、商业的街廓依次加密，大学与办公共用园区布局', () => {
    const counts = DETAIL.residential.map(roofCount);
    for (let i = 1; i < counts.length; i++) {
      expect(counts[i]!).toBeGreaterThan(counts[i - 1]!);
    }
    expect(roofCount('office')).toBe(roofCount('university'));
  });
});

const COVERAGE = Object.freeze({
  size: 4096,
  pointCount: 25,
  columns: 5,
  origin: 160,
  interval: 155,
  radius: 8,
  travel: ['bus_station', 'bus_stop', 'taxi_stand', 'metro_station', 'bike_hub'],
  community: ['cemetery', 'post_telecom', 'metro_station', 'bus_station', 'bike_hub'],
  path: [
    { x: 100, y: 300 },
    { x: 420, y: 300 },
    { x: 420, y: 800 },
  ],
  bend: 320,
  gradeCount: 3,
});
describe('交通制式与设施图层', () => {
  it('全部设施的配色、专项筛选与蓝图图层开关联动', () => {
    const plan = blankPlan('cs2', '地标');
    plan.landmarks = landmarkKindSchema.options.map((kind, i) => ({
      id: kind,
      name: kind,
      kind,
      position: {
        x: COVERAGE.origin + (i % COVERAGE.columns) * COVERAGE.interval,
        y: COVERAGE.origin + Math.floor(i / COVERAGE.columns) * COVERAGE.interval,
      },
    }));
    expect(plan.landmarks).toHaveLength(COVERAGE.pointCount);
    const traffic = inspectPoster(plan, 'traffic');
    const civic = inspectPoster(plan, 'civic');
    const industry = inspectPoster(plan, 'industry');
    expect(traffic.names).toEqual(expect.arrayContaining(COVERAGE.travel));
    expect(civic.names).toEqual(expect.arrayContaining(COVERAGE.community));
    expect(industry.names).toContain('sewage');
    expect(traffic.names).not.toContain('cemetery');
    expect(civic.names).not.toContain('taxi_stand');
    const all = inspectPoster(plan);
    const layers = createDefaultLayers();
    const ctx = createCanvas(TEST.edge, TEST.edge).getContext('2d');
    const draw = (): string[] => {
      renderBlueprint(ctx as unknown as CanvasRenderingContext2D, plan, {
        size: TEST.edge,
        layers,
        transparentBackground: false,
        geojsonOverlay: null,
        terrainImage: null,
        includeLegend: false,
        includeAuthorBadge: false,
        selectedItem: null,
        draftPoints: [],
        showControlHandles: false,
      });
      return plan.landmarks!.map(({ position: { x, y } }) =>
        Buffer.from(ctx.getImageData(x, y, 1, 1).data.subarray(0, TEST.alpha)).toString('hex'),
      );
    };
    layers.grid.visible = false;
    layers.zones.opacity = 1;
    layers.notes.opacity = 1;
    const colors = plan.landmarks.map((p) => LANDMARK_COLORS[p.kind].slice(1));
    layers.notes.visible = false;
    expect(draw()).toEqual(colors);
    layers.zones.visible = false;
    expect(new Set(draw()).size).toBe(1);
    layers.notes.visible = true;
    expect(draw()).toEqual(colors);
    for (const {
      kind,
      position: { x, y },
    } of plan.landmarks) {
      expect(all.pixel(x + COVERAGE.radius, y)).toBe(LANDMARK_COLORS[kind].slice(1));
    }
  });
  it('九类线路使用相同曲线穿过原站，4096 描红仅在线路弯曲位置着墨', () => {
    const plan = blankPlan('cs2', '交通');
    const stops = COVERAGE.path;
    const path = deriveTransitPath(stops);
    const bend = path.find((p) => p.x < COVERAGE.bend && p.y < stops[0]!.y - DETAIL.roadWidth)!;
    for (const mode of transitModeSchema.options) {
      plan.transit = [{ id: mode, name: mode, mode, stops }];
      const { curves, pixel } = inspectPoster(plan, 'traffic');
      expect(curves.slice(0, path.length - 1)).toEqual(path.slice(1).map((p) => [p.x, p.y]));
      for (const p of stops) {
        expect(pixel(p.x, p.y)).toBe(DETAIL.stationCore);
      }
    }
    plan.transit[0]!.mode = 'metro';
    const n = COVERAGE.size;
    const ctx = createCanvas(n, n).getContext('2d');
    const layers = createDefaultLayers();
    paintInk(ctx as unknown as CanvasRenderingContext2D, plan, layers, n);
    const alpha = (x: number, y: number): number =>
      ctx.getImageData(Math.round((x * n) / TEST.edge), Math.round((y * n) / TEST.edge), 1, 1).data[
        TEST.alpha
      ]!;
    expect(alpha(bend.x, bend.y)).toBeGreaterThan(0);
    expect(alpha(bend.x, stops[0]!.y)).toBe(0);
    expect(alpha(stops[1]!.x, stops[1]!.y)).toBeGreaterThan(0);
  });
  it.each([
    ['masterplan', ['metro', 'tram', 'train', 'freight_rail', 'ferry']],
    ['industry', ['train', 'freight_rail']],
    ['civic', ['metro', 'tram', 'bus']],
  ] as const)('%s 同步筛选线路与站点', (sheet, visible) => {
    const plan = blankPlan('cs2', '分图');
    const stops = COVERAGE.path;
    const expected = deriveTransitPath(stops)
      .slice(1)
      .map((p) => [p.x, p.y]);
    const blank = inspectPoster(plan, sheet);
    for (const mode of transitModeSchema.options) {
      plan.transit = [{ id: mode, name: mode, mode, stops }];
      const { curves, pixel } = inspectPoster(plan, sheet);
      if (visible.some((item) => item === mode)) {
        expect(curves.slice(0, expected.length)).toEqual(expected);
        const station = pixel(stops[0]!.x, stops[0]!.y);
        if (sheet === 'civic') {
          expect(station).not.toBe(blank.pixel(stops[0]!.x, stops[0]!.y));
          expect(station).not.toBe(DETAIL.stationCore);
        } else {
          expect(station).toBe(DETAIL.stationCore);
        }
      } else {
        expect(curves).toEqual(blank.curves);
        for (const p of stops) {
          expect(pixel(p.x, p.y)).toBe(blank.pixel(p.x, p.y));
        }
      }
    }
  });
  it('隧道、高架与地面道路明显区分，显式风貌调整街廓密度', () => {
    const plan = blankPlan('cs2', '道路竖向');
    const road = {
      id: 'a',
      tier: 'highway' as const,
      name: 'a',
      points: [
        { x: DETAIL.roadStart, y: DETAIL.roadY },
        { x: DETAIL.roadEnd, y: DETAIL.roadY },
      ],
    };
    const signatures = new Set<string>();
    for (const grade of ['ground', 'tunnel', 'elevated'] as const) {
      plan.roads = [{ ...road, grade }];
      const { pixel } = inspectPoster(plan);
      const row = Array.from({ length: DETAIL.roadWidth }, (_, i) =>
        pixel(DETAIL.sampleX, DETAIL.roadY + i - DETAIL.roadWidth / 2),
      );
      signatures.add(row.join('') + pixel(DETAIL.sampleX, DETAIL.roadY));
    }
    expect(signatures.size).toBe(COVERAGE.gradeCount);
    const count = (style: 'grid' | 'campus' | 'organic' | 'waterfront'): number => {
      plan.zones = [
        { id: 'z', name: '园区', category: 'commercial', style, polygon: DETAIL.island },
      ];
      return inspectPoster(plan).roofs;
    };
    const grid = count('grid');
    expect(count('campus')).toBe(roofCount('university'));
    expect(count('waterfront')).toBeLessThan(grid);
    expect(count('organic')).toBeLessThan(grid);
  });
});

it('旧图森林切片共用一张展板标签，显式分区标识允许不同面名', () => {
  const plan = planSchema.parse(
    JSON.parse(readFileSync('tests/planning-geometry.fixture.json', 'utf8')),
  );
  plan.roads = [];
  const prefix = '南峰国家森林公园';
  const names = [prefix + '（2）', prefix + ' (3)', prefix];
  for (const [i, zone] of plan.zones.entries()) {
    delete zone.districtId;
    zone.name = names[i]!;
    zone.category = 'forestry';
  }
  expect(inspectPoster(plan).names.filter((name) => name.startsWith(prefix))).toEqual([prefix]);
  for (const [i, zone] of plan.zones.entries()) {
    zone.districtId = 'park';
    zone.name = prefix + String.fromCharCode('A'.charCodeAt(0) + i);
  }
  expect(inspectPoster(plan).names.filter((name) => name.startsWith(prefix))).toEqual([
    prefix + 'A',
  ]);
});

const DENSE = Object.freeze({
  side: 5,
  left: 50,
  top: 100,
  stepX: 180,
  stepY: 166,
  width: 166,
  height: 151,
  offsetX: 33,
  offsetY: 26,
  names: 15,
  hubs: 6,
  kinds: ['fire', 'school', 'civic'] as const,
});

it('总规只为核心设施标名，普通学校消防留给公服专题，片区只保留单行标题', () => {
  const plan = blankPlan('cs2', '展板层级');
  plan.landmarks = [];
  for (let i = 0; i < DENSE.side ** 2; i++) {
    const x = DENSE.left + (i % DENSE.side) * DENSE.stepX;
    const y = DENSE.top + Math.floor(i / DENSE.side) * DENSE.stepY;
    const right = x + DENSE.width;
    const bottom = y + DENSE.height;
    plan.zones.push({
      id: 'z' + i,
      name: '街区' + i,
      category: 'residential_medium',
      polygon: [
        { x, y },
        { x: right, y },
        { x: right, y: bottom },
        { x, y: bottom },
      ],
    });
    plan.landmarks.push({
      id: 'm' + i,
      name: '设施' + i,
      kind: DENSE.kinds[i % DENSE.kinds.length]!,
      position: { x: x + DENSE.offsetX, y: y + DENSE.offsetY },
    });
  }
  const master = inspectPoster(plan);
  const civic = inspectPoster(plan, 'civic');
  const districts = master.names.filter((n) => n.startsWith('街区'));
  const facilities = master.names.filter((n) => n.startsWith('设施'));
  expect(new Set(districts).size).toBe(DENSE.names);
  expect(districts).toHaveLength(DENSE.names);
  expect(facilities).toHaveLength(DENSE.hubs);
  for (const kind of DENSE.kinds) {
    const labels = plan.landmarks.filter((l) => l.kind === kind).map((l) => l.name);
    if (kind === 'civic') {
      expect(facilities.every((name) => labels.includes(name))).toBe(true);
      continue;
    }
    expect(labels.some((label) => master.names.includes(label))).toBe(false);
    expect(labels.some((label) => civic.names.includes(label))).toBe(true);
  }
});

const PLAN_TEST = Object.freeze({
  large: 4096,
  region: '200,200,800,800',
  detail: 'detail.png',
  full: 'full.png',
  skeleton: 'roads.png',
});

it(
  '建筑总规支持方形高清出图与命令行按区域放大，不改变竖版展板尺寸',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'smp-plan-'));
    try {
      const doc = newProject('cs2', '总规', pngURL(encodeHeight(GRID)), 'height', null);
      doc.plan = fixture();
      doc.elevation = { minM: GRID.minM, maxM: GRID.maxM };
      doc.landscape = { waterM: GRID.waterM };
      await writeFile(join(root, TEST.file), JSON.stringify(doc));
      await new Files(root).render({
        file: TEST.file,
        out: PLAN_TEST.full,
        size: TEST.size,
        mode: 'showcase',
        sheet: 'plan',
      });
      await promisify(execFile)(
        process.execPath,
        [
          resolve('src/cli/bin.mjs'),
          'poster',
          TEST.file,
          '--sheet',
          'plan',
          '--region',
          PLAN_TEST.region,
          '--out',
          PLAN_TEST.detail,
        ],
        { cwd: root },
      );
      await promisify(execFile)(
        process.execPath,
        [
          resolve('src/cli/bin.mjs'),
          'poster',
          TEST.file,
          '--sheet',
          'plan',
          '--roads-only',
          '--region',
          PLAN_TEST.region,
          '--out',
          PLAN_TEST.skeleton,
        ],
        { cwd: root },
      );
      const pixels: Uint8ClampedArray[] = [];
      for (const name of [PLAN_TEST.full, PLAN_TEST.detail, PLAN_TEST.skeleton]) {
        const image = await loadImage(await readFile(join(root, name)));
        expect([image.width, image.height]).toEqual([TEST.size, TEST.size]);
        const ctx = createCanvas(TEST.preview, TEST.preview).getContext('2d');
        ctx.drawImage(image, 0, 0, TEST.preview, TEST.preview);
        pixels.push(ctx.getImageData(0, 0, TEST.preview, TEST.preview).data);
      }
      expect(changed(pixels[0]!, pixels[1]!)).toBeGreaterThan(TEST.minChanges);
      expect(changed(pixels[1]!, pixels[2]!)).toBeGreaterThan(TEST.minChanges);
      expect(posterDimensions(PLAN_TEST.large, 'plan')).toEqual({
        width: PLAN_TEST.large,
        height: PLAN_TEST.large,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  TEST.timeout,
);

const ASSET_PRINT = Object.freeze({
  size: 768,
  center: 500,
  min: 100,
  max: 900,
  km: 2,
  narrowOilWidth: 20,
  textures: Object.freeze({
    agriculture: ['#e9e4be', '#d3d29f', '#ddd3a0', '#c4cca1'],
    forestry: ['#acc59d', '#749878'],
    ore: ['#d9cabc', '#ad9382', '#bca99b'],
    oil: ['#c8cecd', '#839597', '#e8e6dd'],
  }),
  ink: Object.freeze({
    rail_hub: '#ac917d',
    port: '#87999e',
    airport: '#87999e',
    power: '#ac917d',
    water_supply: '#8cb7bb',
    sewage: '#8cb7bb',
    university: '#a49db3',
    park: '#b9d6a5',
  }),
  tunnel: '#a2b1ae',
  portal: '#627376',
  cargo: '#87999e',
});

/**
 * 从成图读取实色像素，兼查设施隐藏后没有名称、地块或轨道残留。
 * @throws 画布绘制失败时透传错误。
 */
function architecturalPixels(
  plan: MapPlan,
  roadsOnly = false,
): {
  colors: Set<string>;
  png: Buffer;
} {
  const size = ASSET_PRINT.size;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  renderShowcasePoster(ctx as unknown as CanvasRenderingContext2D, plan, {
    size,
    sheet: 'plan',
    roadsOnly,
  });
  const data = ctx.getImageData(0, 0, size, size).data;
  const colors = new Set<string>();
  const pixels = new Uint32Array(data.buffer, data.byteOffset, data.length / TEST.channels);
  for (const pixel of new Set(pixels)) {
    const bytes = new Uint8Array(Uint32Array.of(pixel).buffer);
    colors.add('#' + Buffer.from(bytes.subarray(0, TEST.alpha)).toString('hex'));
  }
  return { colors, png: canvas.toBuffer('image/png') };
}

it('农林矿油各有底色和纹理，切换纯道路模式后与空图逐像素一致', () => {
  const plan = blankPlan('cs2', '产业');
  const { km, min, max, center, textures } = ASSET_PRINT;
  plan.mapSizeKm = km;
  const blank = architecturalPixels(plan, true);
  for (const [category, inks] of Object.entries(textures)) {
    plan.zones = [
      {
        id: category,
        name: category,
        category: category as ZoneCategory,
        polygon: [
          { x: min, y: center },
          { x: center, y: min },
          { x: max, y: center },
          { x: center, y: max },
        ],
      },
    ];
    const { colors } = architecturalPixels(plan);
    for (const ink of inks) {
      expect(colors.has(ink), category + ink).toBe(true);
    }
    expect(architecturalPixels(plan, true).png.equals(blank.png)).toBe(true);
    if (category === 'oil') {
      const right = min + ASSET_PRINT.narrowOilWidth;
      plan.zones[0]!.polygon = [
        { x: min, y: min },
        { x: right, y: min },
        { x: right, y: max },
        { x: min, y: max },
      ];
      const narrow = architecturalPixels(plan);
      const [ground, ...equipment] = textures.oil;
      expect(narrow.colors.has(ground!)).toBe(true);
      for (const color of equipment) {
        expect(narrow.colors.has(color)).toBe(false);
      }
    }
  }
});

it('建筑纯图按设施类型及货运锚点出图，纯道路模式逐像素消除非道路要素', () => {
  const plan = blankPlan('cs2', '建筑');
  plan.mapSizeKm = ASSET_PRINT.km;
  const { min, max, center } = ASSET_PRINT;
  const blank = architecturalPixels(plan, true);
  for (const [category, color] of Object.entries(ASSET_PRINT.ink)) {
    plan.zones = [
      {
        id: category,
        name: category,
        category: category as ZoneCategory,
        polygon: [
          { x: min, y: min },
          { x: max, y: min },
          { x: max, y: max },
          { x: min, y: max },
        ],
      },
    ];
    expect(architecturalPixels(plan).colors.has(color), category).toBe(true);
    expect(architecturalPixels(plan, true).png.equals(blank.png)).toBe(true);
    if (category === 'rail_hub') {
      plan.landmarks = [
        {
          id: 'freight',
          name: '货站',
          kind: 'freight_station',
          position: { x: center, y: center },
        },
      ];
      const cargo = architecturalPixels(plan);
      expect(cargo.colors.has(ASSET_PRINT.cargo)).toBe(true);
      expect(cargo.colors.has(color)).toBe(false);
      plan.landmarks = [];
    }
  }
  plan.roads = [
    {
      id: 'tunnel',
      name: '山岭隧道',
      tier: 'arterial',
      grade: 'tunnel',
      points: [
        { x: min, y: center },
        { x: max, y: center },
      ],
    },
  ];
  const skeleton = architecturalPixels(plan, true);
  expect(skeleton.colors.has(ASSET_PRINT.tunnel)).toBe(true);
  expect(skeleton.colors.has(ASSET_PRINT.portal)).toBe(true);
  expect(skeleton.png.equals(blank.png)).toBe(false);
});

const EXPORT_PLAN = Object.freeze({
  first: 1,
  later: 2,
  invalidTerrain: 'data:image/png;base64,AAAA',
  downloadUrl: 'blob:poster-test',
});

/**
 * 使用与网页相同的建筑总图入口生成对照像素，避免依赖不同平台的字体快照。
 * @throws 地形解码或绘图失败时透传错误。
 */
function planPixels(plan: MapPlan, options: PlanOptions): Buffer {
  const { size } = options;
  const ctx = createCanvas(size, size).getContext('2d');
  renderArchitecturalPlan(ctx as unknown as CanvasRenderingContext2D, plan, options);
  return Buffer.from(ctx.getImageData(0, 0, size, size).data);
}

it('建筑总图优先使用已解码地形，无工程或工程 PNG 不可读时仍与原工程逐像素一致', () => {
  const project = heightProject('cs2', true);
  const { plan } = project;
  const relief = buildRelief(project);
  const size = ASSET_PRINT.size;
  const expected = planPixels(plan, {
    size,
    project,
    relief: null,
  });
  const direct = planPixels(plan, {
    size,
    relief,
  });
  expect(direct.equals(expected)).toBe(true);
  expect(planPixels(plan, { size }).equals(expected)).toBe(false);

  // 若展板入口丢失 relief，读取损坏的 PNG 会立即失败。
  const ctx = createCanvas(size, size).getContext('2d');
  renderShowcasePoster(ctx as unknown as CanvasRenderingContext2D, plan, {
    size,
    sheet: 'plan',
    project: {
      ...project,
      terrain: EXPORT_PLAN.invalidTerrain,
    },
    relief,
  });
  expect(Buffer.from(ctx.getImageData(0, 0, size, size).data).equals(expected)).toBe(true);
});

it('网页下载的建筑总图 PNG 与一期预览逐像素一致，保留地形并排除后期道路', async () => {
  const project = heightProject('cs2', true);
  const { plan } = project;
  const size = TEST.size;
  const maxPhase = EXPORT_PLAN.first;
  plan.roads = [
    {
      id: 'later',
      name: '二期高速',
      tier: 'highway',
      phase: EXPORT_PLAN.later,
      points: [
        { x: DETAIL.roadStart, y: DETAIL.roadY },
        { x: DETAIL.roadEnd, y: DETAIL.roadY },
      ],
    },
  ];
  const expected = planPixels(plan, {
    size,
    project,
    maxPhase,
  });
  const full = planPixels(plan, {
    size,
    project,
  });
  expect(expected.equals(full)).toBe(false);

  // 只替代浏览器下载动作，画布、PNG 编码和解码均走真实实现。
  const canvas = createCanvas(size, size);
  const anchor = { click: vi.fn() };
  vi.stubGlobal('document', {
    createElement(tag: string) {
      if (tag === 'canvas') {
        return canvas;
      }
      return anchor;
    },
    body: {
      appendChild: vi.fn(),
      removeChild: vi.fn(),
    },
  });
  const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue(EXPORT_PLAN.downloadUrl);
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    await exportMasterplanPosterPng({
      plan,
      sheet: 'plan',
      maxPhase,
      relief: buildRelief(project),
      terrainImage: null,
      geojsonOverlay: null,
      resolution: size,
    });
    expect(anchor.click).toHaveBeenCalledOnce();
    const blob = url.mock.calls[0]![0];
    if (!(blob instanceof Blob)) {
      throw new Error('下载内容应为 PNG 文件');
    }
    expect(blob.type).toBe('image/png');
    const image = await loadImage(Buffer.from(await blob.arrayBuffer()));
    expect([image.width, image.height]).toEqual([size, size]);
    const ctx = createCanvas(size, size).getContext('2d');
    ctx.drawImage(image, 0, 0);
    expect(Buffer.from(ctx.getImageData(0, 0, size, size).data).equals(expected)).toBe(true);
  } finally {
    vi.useRealTimers();
    url.mockRestore();
    vi.unstubAllGlobals();
  }
});
