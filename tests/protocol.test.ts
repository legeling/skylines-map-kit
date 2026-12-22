import { projectSchema, EXTRA_LAYER_DEFAULT } from '../src/core/schema';
import { createDefaultLayers } from '../src/core/presets';
import { paintInk } from '../src/core/protocol/draw-ink';
import { renderBlueprint, requireInk } from '../src/core/renderer';
import { createCanvas } from '@napi-rs/canvas';
import { describe, it, expect } from 'vitest';
import { frame, pixelCenter, toPlan, toWorld } from '../src/core/protocol/coordinates';
import { bundleJsonSchema, bundleSchema } from '../src/core/protocol/schema';
import {
  decodeBundle,
  encodeBundle,
  packMap,
  packOverlay,
  unpack,
} from '../src/core/protocol/exchange';
import { newProject } from '../src/core/projects';
import { nodeIO, template } from '../src/cli/exchange';
import { readFileSync } from 'node:fs';

describe('smp-bundle v1', () => {
  it.each(['cs2', 'cs1'] as const)('原点、米制范围、像素中心和逆变换 %s', (game) => {
    const half = game === 'cs2' ? 7168 : 8640;
    expect(frame(game).spanM).toBe(half * 2);
    expect(toWorld(game, { x: 0, y: 0 })).toEqual({ eastM: -half, northM: half });
    expect(toWorld(game, { x: 1000, y: 1000 })).toEqual({ eastM: half, northM: -half });
    expect(toWorld(game, { x: 500, y: 500 })).toEqual({ eastM: 0, northM: 0 });
    expect(pixelCenter(game, 0, 4095, 4096).eastM).toBe(-half + half / 4096);
    for (let i = 0; i <= 100; i++) {
      const point = { x: i * 10, y: i * 2.35 };
      const back = toPlan(game, toWorld(game, point));
      expect(back.x).toBeCloseTo(point.x, 10);
      expect(back.y).toBeCloseTo(point.y, 10);
    }
    expect(() => toPlan(game, { eastM: half + 1, northM: 0 })).toThrow();
    expect(() => toWorld(game, { x: Number.NaN, y: 0 })).toThrow();
    expect(() => pixelCenter(game, 2048, 0, 2048)).toThrow();
  });
  it('开放 JSON Schema 与实现同步', () => {
    expect(JSON.parse(readFileSync('src/protocol/smp-bundle-v1.schema.json', 'utf8'))).toEqual(
      JSON.parse(JSON.stringify(bundleJsonSchema())),
    );
  });
  it('地图包只传底图和已知矢量，水系和外部连接往返', async () => {
    const p = template('twin-rivers-cs2');
    p.geojson = {
      sourceName: '货运',
      featureCount: 1,
      lines: [],
      polygons: [],
      connections: [{ name: '东站', id: 'east', kind: 'rail', position: { x: 1000, y: 50 } }],
    };
    const map = await packMap(p, nodeIO);
    expect(map).not.toHaveProperty('plan');
    const loaded = unpack(await decodeBundle(JSON.parse(encodeBundle(map)), nodeIO));
    expect(loaded.plan.roads).toHaveLength(0);
    expect(loaded.geojson?.featureCount).toBe(3);
    expect(loaded.geojson?.connections).toEqual(p.geojson.connections);
    expect(loaded.terrain).toBe(p.terrain);
    expect(await packMap(loaded, nodeIO)).toEqual(map);
    expect(() => bundleSchema.parse({ ...map, version: 2 })).toThrow();
    expect(() => bundleSchema.parse({ ...map, frame: { ...map.frame, spanM: 17280 } })).toThrow();
    expect(() => bundleSchema.parse({ ...map, vectors: null, raster: null })).toThrow();
    expect(() => bundleSchema.parse({ ...map, notInSchema: true })).toThrow();
    await expect(
      packMap({ ...p, terrainMode: 'height', terrain: createCanvas(2, 3).toDataURL() }, nodeIO),
    ).rejects.toThrow();
  });
  it('地图包拒绝坍缩的矢量线、无效面和错误统计，不阻止纯外部连接地图', async () => {
    const a = { x: 10, y: 20 },
      b = { x: 11, y: 21 },
      c = { x: 12, y: 22 };
    const v = { featureCount: 1, sourceName: '河道', lines: [], polygons: [] };
    const p = newProject('cs2', '采集图', null, 'photo', null);
    await expect(
      packMap({ ...p, geojson: { ...v, lines: [{ kind: 'water', points: [a, a] }] } }, nodeIO),
    ).rejects.toThrow(/长度/);
    await expect(
      packMap(
        { ...p, geojson: { ...v, polygons: [{ kind: 'land', rings: [[a, b, c]] }] } },
        nodeIO,
      ),
    ).rejects.toThrow(/面积/);
    await expect(
      packMap(
        { ...p, geojson: { ...v, featureCount: 2, lines: [{ kind: 'water', points: [a, b] }] } },
        nodeIO,
      ),
    ).rejects.toThrow(/计数/);
    const exit = { id: 'rail', name: '西站', kind: 'rail' as const, position: a };
    const result = await packMap({ ...p, geojson: { ...v, connections: [exit] } }, nodeIO);
    expect(unpack(result).geojson?.connections).toEqual([exit]);
  });
  it('高程元数据与 PNG 原始字节无损，矢量独立可用', async () => {
    const canvas = createCanvas(20, 20);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#888888';
    ctx.fillRect(1, 1, 12, 12);
    const p = newProject('cs1', '谷地', canvas.toDataURL(), 'height', null);
    p.elevation = { minM: -40, maxM: 180 };
    expect(unpack(await packMap(p, nodeIO))).toEqual(p);
    const v = newProject('cs2', '河岸', null, 'photo', {
      featureCount: 1,
      sourceName: '河岸',
      lines: [
        {
          kind: 'water',
          points: [
            { x: 0, y: 300 },
            { x: 1000, y: 350 },
          ],
        },
      ],
      polygons: [],
    });
    expect(unpack(await packMap(v, nodeIO))).toEqual(v);
    await expect(packMap({ ...p, terrainMode: 'photo' }, nodeIO)).rejects.toThrow();
  });
  it('保留完整规划且仅渲染选中层透明 PNG，拒绝乱序、重复、空层、错版、尺寸不符和损坏数据', async () => {
    const p = template('harbor-peninsula');
    p.layers.zones.visible = false;
    p.layers.transit.opacity = 0;
    const b = packOverlay(p, 2048, nodeIO);
    expect(b.plan.zones.length).toBe(p.plan.zones.length);
    expect(b.plan.transit.length).toBe(p.plan.transit.length);
    expect(b.layers.map((l) => l.id)).toEqual(['arterials', 'highways', 'notes']);
    const valid = await decodeBundle(JSON.parse(encodeBundle(b)), nodeIO);
    const restored = unpack(valid, p);
    expect(restored.terrain).toEqual(p.terrain);
    expect(restored.plan.zones.length).toBe(p.plan.zones.length);
    expect(restored.layers.zones.visible).toBe(false);
    expect(restored.layers.highways.visible).toBe(true);
    expect(() => unpack(valid, { ...p, mapId: 'other' })).toThrow(/地图 ID/);
    expect(() => packOverlay(p, 2048, nodeIO, ['notes', 'notes'])).toThrow();
    expect(() =>
      packOverlay({ ...p, plan: { ...p.plan, mapSizeKm: 17.28 } }, 2048, nodeIO),
    ).toThrow();
    for (const edit of [
      { size: 4096 },
      { layers: b.layers.slice().reverse() },
      { layers: [b.layers[0], b.layers[0], b.layers[2]] },
      { plan: { ...b.plan, notes: [] } },
    ]) {
      expect(bundleSchema.safeParse({ ...b, ...edit }).success).toBe(false);
    }
    const sheet = b.layers[0]!;
    const broken = sheet.png.slice(0, 200) + 'AAAA' + sheet.png.slice(204);
    const replace = (png: string): Promise<unknown> =>
      decodeBundle({ ...b, layers: [{ ...sheet, png }, ...b.layers.slice(1)] }, nodeIO);
    await expect(replace(broken)).rejects.toThrow();
    const blank = createCanvas(2048, 2048);
    await expect(replace(blank.toDataURL())).rejects.toThrow();
    blank.getContext('2d').fillRect(0, 0, 2048, 2048);
    await expect(replace(blank.toDataURL())).rejects.toThrow();
  }, 30000);
});

const INK_TEST = Object.freeze({
  size: 2048,
  side: 1000,
  start: { x: 200, y: 500 },
  end: { x: 800, y: 500 },
  center: { x: 500, y: 500 },
  facility: { x: 200, y: 300 },
  alpha: 3,
  band: 8,
  opacity: 0.52,
});

it('旧工程八层自动补全且保留原配置，拒绝缺失旧键和非法新图层', () => {
  const project = newProject('cs2', '八层工程', null, 'photo', null);
  const layers = { ...project.layers };
  Reflect.deleteProperty(layers, 'underground');
  Reflect.deleteProperty(layers, 'facilities');
  layers.transit.opacity = INK_TEST.opacity;
  const old = { ...project, layers };
  const parsed = projectSchema.parse(old);
  expect(parsed.layers.underground).toEqual(EXTRA_LAYER_DEFAULT);
  expect(parsed.layers.facilities).toEqual(EXTRA_LAYER_DEFAULT);
  expect(parsed.layers.transit.opacity).toBe(INK_TEST.opacity);
  expect(layers).not.toHaveProperty('facilities');
  expect(
    projectSchema.safeParse({
      ...old,
      layers: { ...layers, facilities: { visible: true, opacity: -1 } },
    }).success,
  ).toBe(false);
  Reflect.deleteProperty(layers, 'zones');
  expect(projectSchema.safeParse(old).success).toBe(false);
});

it('地下层与设施可独立描红，透视只改变画布权重，分类过滤不改动规划', () => {
  const { plan } = newProject('cs2', '立体图层', null, 'photo', null);
  const { start, end, facility, center, size, side, alpha, band } = INK_TEST;
  plan.transit = [
    {
      id: 'subway',
      name: '地铁',
      mode: 'metro',
      stops: [start, end],
    },
  ];
  plan.landmarks = [
    {
      id: 'clinic',
      kind: 'hospital',
      name: '医院',
      position: facility,
    },
  ];
  const original = JSON.stringify(plan);
  const layers = createDefaultLayers();
  for (const layer of Object.values(layers)) {
    layer.visible = false;
  }
  const ctx = createCanvas(size, size).getContext('2d') as unknown as CanvasRenderingContext2D;
  const ink = (p: typeof facility | typeof center): number => {
    const x = Math.round((p.x * size) / side);
    const y = Math.round((p.y * size) / side);
    const data = ctx.getImageData(x - band, y - band, band * 2, band * 2).data;
    return Math.max(...data.filter((_, i) => i % 4 === alpha));
  };
  expect(() => requireInk(plan, layers)).toThrow();
  layers.underground.visible = true;
  requireInk(plan, layers);
  paintInk(ctx, plan, layers, size);
  expect(ink(center)).toBeGreaterThan(0);
  expect(ink(facility)).toBe(0);
  layers.underground.visible = false;
  layers.facilities.visible = true;
  requireInk(plan, layers);
  paintInk(ctx, plan, layers, size);
  expect(ink(center)).toBe(0);
  expect(ink(facility)).toBeGreaterThan(0);
  const options = {
    layers,
    size,
    transparentBackground: false,
    terrainImage: null,
    geojsonOverlay: null,
    includeLegend: false,
    includeAuthorBadge: false,
    selectedItem: null,
    draftPoints: [],
    showControlHandles: false,
    viewLevel: 'underground' as const,
    facilityGroups: { transport: true, civic: false, utility: true },
  };
  renderBlueprint(ctx, plan, options);
  const pixel = (): number[] => Array.from(ctx.getImageData(size / 2, size / 2, 1, 1).data);
  const background = pixel();
  expect(
    Array.from(ctx.getImageData((facility.x * size) / side, (facility.y * size) / side, 1, 1).data),
  ).toEqual(background);
  layers.underground.visible = true;
  renderBlueprint(ctx, plan, options);
  expect(pixel()).not.toEqual(background);
  expect(JSON.stringify(plan)).toBe(original);
});

it('v1 仅含地铁或公路隧道的旧图纸仍能导出，保留原始竖向与控制点', () => {
  const project = newProject('cs2', '地下通道', null, 'photo', null);
  const points = [INK_TEST.start, INK_TEST.end];
  project.plan.transit = [
    {
      id: 'subway',
      name: '地铁',
      mode: 'metro',
      stops: points,
    },
  ];
  project.plan.roads = [
    {
      id: 'tunnel',
      name: '隧道',
      grade: 'tunnel',
      tier: 'arterial',
      points,
    },
  ];
  const before = structuredClone(project);
  const bundle = packOverlay(project, INK_TEST.size, nodeIO);
  expect(bundle.layers.map((item) => item.id)).toEqual(['arterials', 'transit']);
  expect(bundle.plan).toEqual(before.plan);
  expect(project).toEqual(before);
});
