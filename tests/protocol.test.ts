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
import { nodeIO, template } from '../tools/exchange';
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
    expect(JSON.parse(readFileSync('public/protocol/smp-bundle-v1.schema.json', 'utf8'))).toEqual(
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
  it('仅打包选中要素及真 RGBA，拒绝乱序、空图、错版、尺寸不符和损坏数据', async () => {
    const p = template('harbor-peninsula');
    p.layers.zones.visible = false;
    p.layers.transit.opacity = 0;
    const b = packOverlay(p, 2048, nodeIO);
    expect(b.plan.zones).toHaveLength(0);
    expect(b.plan.transit).toHaveLength(0);
    expect(b.layers.map((l) => l.id)).toEqual(['arterials', 'highways', 'notes']);
    const valid = await decodeBundle(JSON.parse(encodeBundle(b)), nodeIO);
    expect(unpack(valid, p).terrain).toEqual(p.terrain);
    expect(() => unpack(valid, { ...p, mapId: 'other' })).toThrow(/地图 ID/);
    expect(() => packOverlay(p, 2048, nodeIO, ['notes', 'notes'])).toThrow();
    expect(() =>
      packOverlay({ ...p, plan: { ...p.plan, mapSizeKm: 17.28 } }, 2048, nodeIO),
    ).toThrow();
    for (const edit of [
      { size: 4096 },
      { layers: b.layers.slice().reverse() },
      { layers: b.layers.slice(1) },
      { layers: [b.layers[0], b.layers[0], b.layers[2]] },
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
