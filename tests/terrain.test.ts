import { expect, it } from 'vitest';
import { zipSync, unzipSync, strFromU8, strToU8, zlibSync } from 'fflate';
import { heightProject } from './height-project';
import { projectSchema } from '../src/core/schema';
import { packMap, unpack } from '../src/core/protocol/exchange';
import { nodeIO } from '../src/cli/exchange';
import { newProject } from '../src/core/projects';
import { decodeHeight, encodeHeight } from '../src/core/terrain/height-png';
import { worldGrid, resizeGrid, atUV, fromMetres, type Relief } from '../src/core/terrain/grid';
import { districtStats, landStats, probeAt, routeProfile } from '../src/core/terrain/analysis';
import { measurePlan, diffPlan, changeTrace } from '../src/core/terrain/compare';
import { HeightBrush } from '../src/core/terrain/brush';
import { crc32, pngBytes, pngURL } from '../src/core/protocol/png';
import { buildKit, readKit, type Manifest } from '../src/core/terrain/package';
import { waterOverlay } from '../src/core/terrain/shore';

it('全 65536 级灰度保持原值和顺序，不接受 CRC 错误、残缺或尺寸不符', () => {
  const side = 256,
    samples = Uint16Array.from({ length: side * side }, (_, i) => i);
  const encoded = encodeHeight({ samples, side });
  expect(Array.from(encoded.subarray(24, 26))).toEqual([16, 0]);
  expect(decodeHeight(pngBytes(pngURL(encoded))).samples.every((v, i) => v === i)).toBe(true);
  expect(() => encodeHeight({ samples, side: 255 })).toThrow(/数量/);
  expect(() => decodeHeight(encoded.subarray(0, -6))).toThrow();
  encoded[45] = encoded[45]! ^ 1;
  expect(() => decodeHeight(encoded)).toThrow(/校验/);
});

function smallPng(bytes: Uint8Array, gray = true): Uint8Array {
  // Independently encoded scanlines for all five filter types.
  const side = 5,
    base = encodeHeight({ side, samples: new Uint16Array(side * side) });
  const data = zlibSync(bytes);
  const png = new Uint8Array(57 + data.length);
  png.set(base.subarray(0, 41));
  const view = new DataView(png.buffer);
  png[24] = 8;
  png[25] = gray ? 0 : 6;
  view.setUint32(29, crc32(png.subarray(12, 29)));
  view.setUint32(33, data.length);
  png.set(data, 41);
  view.setUint32(41 + data.length, crc32(png.subarray(37, 41 + data.length)));
  png.set(base.subarray(-12), 45 + data.length);
  return png;
}
it('兼容 8 位灰阶和等灰 RGBA，按 PNG 规范恢复过滤行，拒绝彩色和半透明', () => {
  const data = new Uint8Array([
    0, 10, 20, 30, 40, 50, 1, 10, 10, 10, 10, 10, 2, 0, 0, 0, 0, 0, 3, 5, 5, 5, 5, 5, 4, 0, 0, 0, 0,
    0,
  ]);
  expect(Array.from(decodeHeight(smallPng(data)).samples)).toEqual(
    Array.from({ length: 25 }, (_, i) => (1 + (i % 5)) * 10 * 257),
  );
  const rgba = new Uint8Array(105);
  for (let y = 0; y < 5; y++)
    for (let x = 0; x < 5; x++) rgba.set([127, 127, 127, 255], y * 21 + x * 4 + 1);
  expect(decodeHeight(smallPng(rgba, false)).samples[1]).toBe(127 * 257);
  rgba[4] = 240;
  expect(() => decodeHeight(smallPng(rgba, false))).toThrow(/透明/);
  rgba[4] = 255;
  rgba[1] = 126;
  expect(() => decodeHeight(smallPng(rgba, false))).toThrow(/彩色/);
  data[0] = 5;
  expect(() => decodeHeight(smallPng(data))).toThrow(/过滤器/);
});

it('像素中心采样保持北向、外围图只替换中心，按四乘四块平均且不改原图', () => {
  const source = { side: 2, samples: new Uint16Array([0, 12000, 31000, 48000]) };
  expect(atUV(source, 0.25, 0.75)).toBe(31000);
  expect(atUV(source, 0.5, 0.5)).toBe(22750);
  const playable = resizeGrid(source, 4096);
  const outer = { side: 4096, samples: new Uint16Array(4096 * 4096).fill(60000) };
  playable.samples[0] = 8000;
  const merged = worldGrid(outer, playable);
  const at = (x: number, y: number): number => merged.samples[y * 4096 + x]!;
  expect(at(1536, 1536)).toBe(500);
  expect(at(2559, 1536)).toBe(12000);
  expect(at(1536, 2559)).toBe(31000);
  expect(at(2559, 2559)).toBe(48000);
  for (const y of [1535, 2560]) expect(at(1832, y)).toBe(60000);
  expect(at(1535, 1537)).toBe(60000);
  expect(at(2560, 1537)).toBe(60000);
  expect(outer.samples.every((v) => v === 60000)).toBe(true);
});

function ramp(): Relief {
  const side = 129;
  return {
    side,
    samples: Uint16Array.from({ length: side * side }, (_, i) => 1000 + (i % side) * 10),
    minM: -1000,
    maxM: 64535,
    waterM: 640,
  };
}
it('通过有解析解的线性地形检查水域、坡度、面积、过水距离与折线长度', () => {
  const g = ramp(),
    span = 12900;
  expect(probeAt(g, span, 0.5, 0.5)).toMatchObject({ height: 640, kind: 'water' });
  expect(probeAt(g, span, 0.75, 0.5).grade).toBeCloseTo(0.1, 6);
  const rgba = new Uint8ClampedArray(g.samples.length * 4);
  expect(landStats(g, span, rgba).waterPct).toBeCloseTo(50.4, 1);
  expect(rgba[3]).toBe(0);
  expect(rgba[rgba.length - 1]).toBeGreaterThan(0);
  const corners = [
    { x: 0, y: 0 },
    { x: 1000, y: 0 },
    { x: 1000, y: 1000 },
    { x: 0, y: 1000 },
  ];
  const area = districtStats(g, corners, span);
  expect(area?.areaKm2).toBeCloseTo(12.9 ** 2, 6);
  expect(area?.waterPct).toBe(50);
  const line = routeProfile(g, [corners[0]!, ...corners.slice(0, 3)], span);
  expect(line?.lengthM).toBe(span * 2);
  expect(line?.overWaterM).toBeCloseTo(span / 2, 4);
  expect(line?.maxM).toBe(1280);
  expect(routeProfile(g, [corners[0]!, corners[0]!], span)).toBeNull();
});
it('笔刷跨块、边缘、连续插值、撤销重做与原始 16 位样本隔离', () => {
  const src = ramp(),
    brush = new HeightBrush(src, 1290);
  const pen = { mode: 'lower' as const, radiusM: 40, strengthM: 75 };
  brush.begin(0.5, 0.5, pen);
  for (let i = 0; i < 6; i++) brush.to(0.5, 0.5);
  expect(brush.finish()).toBe(true);
  expect(atUV(brush.grid, 0.5, 0.5)).toBe(1565);
  expect(atUV(src, 0.5, 0.5)).toBe(1640);
  brush.begin(0, 0.5, pen);
  brush.to(1, 0.5);
  brush.finish();
  const used = brush.grid.samples.slice();
  for (let i = 0; i < src.side; i++) {
    const k = 64 * src.side + i;
    expect(used[k]!).toBeLessThan(src.samples[k]!);
  }
  brush.undo();
  brush.undo();
  expect(brush.changed).toBe(false);
  expect(brush.grid.samples.every((v, i) => v === src.samples[i])).toBe(true);
  brush.redo();
  brush.redo();
  expect(brush.grid.samples.every((v, i) => v === used[i])).toBe(true);
  brush.undo();
  brush.begin(1, 1, { ...pen, mode: 'raise' });
  brush.finish();
  expect(brush.canRedo).toBe(false);
  expect(brush.grid.samples.at(-1)).toBeGreaterThan(src.samples.at(-1)!);
  brush.begin(0.5, 0.5, { ...pen, mode: 'level' });
  brush.to(96.5 / 129, 0.5);
  brush.finish();
  expect(atUV(brush.grid, 96.5 / 129, 0.5)).toBe(1565);
  brush.begin(0.5, 0.5, { ...pen, mode: 'smooth' });
  brush.finish();
  expect(brush.grid.samples.every(Number.isFinite)).toBe(true);
});
it('地形校准不能跨游戏套用，交换包保留原始 16 位高程及水岸', async () => {
  const project = heightProject();
  const invalidGame = structuredClone(project);
  invalidGame.plan.gameVersion = 'cs1';
  expect(() => projectSchema.parse(invalidGame)).toThrow(/游戏版本/);
  const invalidWater = structuredClone(project);
  invalidWater.landscape!.waterM = project.elevation!.maxM;
  expect(() => projectSchema.parse(invalidWater)).toThrow();

  const bundle = await packMap(project, nodeIO);
  expect(bundle.raster?.mode).toBe('height');
  expect(bundle.raster?.png).toBe(project.terrain);
  const restored = unpack(bundle);
  expect(restored.elevation).toEqual(project.elevation);
  expect(restored.geojson).toEqual(project.geojson);
  expect(restored.landscape?.derivedPolygons).toBe(project.landscape!.derivedPolygons);
});

it('重算水面时保留外部 Carto 数据，反复重算不叠加旧岸线', () => {
  const p = heightProject();
  const g = { ...decodeHeight(pngBytes(p.terrain!)), ...p.elevation!, waterM: p.landscape!.waterM };
  const carto = {
    sourceName: 'carto.geojson',
    featureCount: 1,
    polygons: [],
    lines: [
      {
        kind: 'road' as const,
        points: [
          { x: 5, y: 4 },
          { x: 50, y: 14 },
        ],
      },
    ],
  };
  const first = waterOverlay(g, carto, 0);
  expect(first.polygons.length).toBeGreaterThan(0);
  expect(first.lines).toEqual(carto.lines);
  const n = first.polygons.length;
  const again = waterOverlay(g, first, n);
  expect(again).toEqual(first);
  expect(fromMetres(g, g.waterM!)).toBeGreaterThan(0);
});
it('无地形或无起伏不能冒充高度图，CS1 无外围图', () => {
  expect(() => buildKit(newProject('cs2', '无地形', null, 'photo', null), 'height')).toThrow(
    /高度图/,
  );
  const uniform = pngURL(encodeHeight({ side: 32, samples: new Uint16Array(1024) }));
  expect(() => buildKit(newProject('cs1', '纯色', uniform, 'height', null), 'height')).toThrow(
    /灰度/,
  );
  expect(() => buildKit(heightProject('cs1'), 'world')).toThrow(/外围/);
  expect(() => buildKit(heightProject('cs1'))).toThrow(/可见蓝图/);
});
it('ZIP 导回时独立验证工程、文件清单和地表样本，即便换图后重算 CRC 也会被拒绝', () => {
  const project = heightProject('cs1', true);
  const output = buildKit(project);
  expect(readKit(output.bytes).doc).toEqual(project);
  const files = unzipSync(output.bytes);
  const zip = (): Uint8Array => zipSync(files, { level: 0 });
  expect(() => readKit(zipSync({ ...files, 'unlisted.txt': strToU8('unexpected') }))).toThrow();
  const changed = decodeHeight(files['heightmap.png']!);
  changed.samples[35] = changed.samples[35]! ^ 1;
  const altered = encodeHeight(changed);
  files['heightmap.png'] = altered;
  expect(() => readKit(zip())).toThrow(/文件损坏/);
  const meta: Manifest = JSON.parse(strFromU8(files['manifest.json']!));
  meta.files['heightmap.png'] = {
    bytes: altered.length,
    crc32: crc32(altered).toString(16).padStart(8, '0'),
  };
  files['manifest.json'] = strToU8(JSON.stringify(meta));
  expect(() => readKit(zip())).toThrow(/高程与工程/);
});

it('同图方案按稳定编号计算变化，局部移动只标两侧路段，可辨识站点与新增道路', () => {
  const a = heightProject().plan;
  const b = structuredClone(a);
  const r = b.roads[0]!;
  r.points[3]!.y -= 30;
  expect(diffPlan(a, b)).toEqual({ added: 0, removed: 0, changed: 1 });
  expect(changeTrace(a, b).before).toEqual([
    a.roads[0]!.points.slice(2, 4),
    a.roads[0]!.points.slice(3, 5),
  ]);
  expect(changeTrace(a, b).after).toEqual([r.points.slice(2, 4), r.points.slice(3, 5)]);
  b.zones[0]!.name += ' · 新';
  b.interchanges[0]!.position.y += 2;
  b.transit[0]!.stops[0]!.y -= 1;
  b.notes.pop();
  b.roads.push({ ...r, id: 'r-new' });
  expect(diffPlan(a, b)).toEqual({ added: 1, removed: 1, changed: 4 });
  expect(
    changeTrace(a, b).after.some(
      (line) => line.length === 1 && line[0] === b.interchanges[0]!.position,
    ),
  ).toBe(true);
  expect(() => diffPlan(a, { ...b, mapSizeKm: b.mapSizeKm * 2 })).toThrow(/图幅/);
  expect(() => diffPlan(a, { ...b, gameVersion: 'cs1' })).toThrow(/游戏/);
});

it('同一高程场下精确测量过水和陆上陡段，未校准底图不呈现虚假的零值', () => {
  const plan = heightProject().plan;
  const path = [
    { x: 0, y: 400 },
    { x: 1000, y: 400 },
  ];
  const layout = {
    ...plan,
    roads: [{ ...plan.roads[0]!, points: path }],
    zones: [{ ...plan.zones[0]!, polygon: [...path, { x: 1000, y: 500 }, { x: 0, y: 500 }] }],
    transit: [{ ...plan.transit[0]!, stops: path }],
  };
  const unknown = measurePlan(layout);
  expect(unknown.crossingKm).toBeUndefined();
  expect(unknown.steepKm).toBeUndefined();
  expect(unknown.zonesKm2).toBeCloseTo(0.1 * plan.mapSizeKm ** 2, 5);
  expect(unknown.lengthKm).toBeCloseTo(plan.mapSizeKm, 6);
  expect(unknown.transitKm).toBeCloseTo(plan.mapSizeKm, 6);
  const g = ramp();
  const a = measurePlan(layout, g);
  expect(a.crossingKm).toBeCloseTo(plan.mapSizeKm / 2, 6);
  expect(a.steepKm).toBe(0);
  const b = measurePlan(layout, { ...g, maxM: g.maxM * 2 + 1000, waterM: 2280 });
  expect(b.crossingKm).toBeCloseTo(plan.mapSizeKm / 2, 6);
  expect(b.steepKm!).toBeGreaterThan(plan.mapSizeKm * 0.45);
  expect(measurePlan(layout, { ...g, waterM: undefined }).crossingKm).toBeUndefined();
});
