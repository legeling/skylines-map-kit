import { describe, expect, it } from 'vitest';
import {
  computeMapFingerprint,
  computeTerrainFingerprint,
  deriveContentMapId,
  sha256Hex,
} from '@/core/map-fingerprint';
import { assembleRealMapProject, realMapManifestSchema, realMapMetaSchema } from '@/core/map-pack';
import { buildRelief } from '@/core/planning/analyze';
import { SPAN_M } from '@/core/protocol/coordinates';
import { pngURL } from '@/core/protocol/png';
import { mapIdSchema, projectSchema } from '@/core/schema';
import { encodeHeight } from '@/core/terrain/height-png';
import { shade } from '@/core/terrain/shading';
import type { GeoJsonOverlay } from '@/types/planner';

const TEST = Object.freeze({
  side: 2,
  spanM: SPAN_M.cs2,
  sourceSide: 4096,
  reliefSide: 2048,
  slopeHeightM: 320,
  minorM: 10,
  majorM: 50,
  maxSample: 65535,
  renderSide: 64,
  channels: 4,
  white: [250, 251, 253, 255],
  shore: [120, 157, 196, 255],
  million: 1_000_000,
  bytes: 1024,
  id: 'cs2-sweeping-plains',
  key: 'sweeping-plains',
  photo: 'data:image/webp;base64,AAAA',
  mapPrefix: 'map-',
  totalTiles: 529,
});

const grid = {
  side: TEST.side,
  samples: Uint16Array.of(0, 1, 256, 65535),
};
const elevation = {
  minM: -10,
  maxM: 210,
};
const terrain = {
  game: 'cs2',
  spanM: TEST.spanM,
  grid,
  elevation,
} as const;
const geojson: GeoJsonOverlay = {
  sourceName: '测试',
  featureCount: 4,
  polygons: [],
  lines: [
    {
      kind: 'road',
      transport: 'road',
      structure: 'elevated',
      points: [
        { x: 0, y: 30, deckM: 12 },
        { x: 50, y: 20, deckM: 15 },
      ],
    },
    {
      kind: 'road',
      transport: 'rail',
      structure: 'tunnel',
      points: [
        { x: 50, y: 20 },
        { x: 70, y: 0 },
      ],
    },
  ],
  connections: [
    {
      id: 'a',
      name: '东',
      kind: 'road',
      position: { x: 0, y: 30 },
    },
    {
      id: 'b',
      name: '北',
      kind: 'rail',
      position: { x: 70, y: 0 },
    },
  ],
};
const content = {
  terrainFingerprint: computeTerrainFingerprint(terrain),
  waterMask: Uint8Array.of(1, 0, 1, 0),
  geojson,
  startTiles: [
    { col: 2, row: 2 },
    { col: 1, row: 2 },
  ],
};
const fingerprint = computeMapFingerprint(content);
const entry = {
  id: TEST.id,
  officialKey: TEST.key,
  game: terrain.game,
  kind: 'official',
  names: {
    en: 'Sweeping Plains',
    zh: '无垠平原',
  },
  pack: {
    en: 'Base Game',
    zh: '基础游戏',
  },
  terrainTags: ['平原'],
  spanM: TEST.spanM,
  elevation: {
    ...elevation,
    waterM: 0,
    sourceSide: TEST.sourceSide,
    heightSide: TEST.side,
  },
  fingerprint,
  terrainFingerprint: content.terrainFingerprint,
  roadsCount: 1,
  railCount: 1,
  connectionsCount: 2,
  startTiles: content.startTiles,
  totalTiles: TEST.totalTiles,
  assets: {
    thumb: 'thumb.webp',
    relief: 'relief.webp',
    height: 'height.png',
    meta: 'meta.json',
    hash: fingerprint,
  },
} as const;

describe('地图内容指纹', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    ],
  ])('通过 SHA-256 标准向量 %s', (message, digest) => {
    expect(sha256Hex(new TextEncoder().encode(message))).toBe(digest);
  });

  it('通过百万个 a 的标准向量，支持带偏移量的字节视图', () => {
    const bytes = new Uint8Array(TEST.million + 1);
    bytes.fill('a'.charCodeAt(0), 1);
    expect(sha256Hex(bytes.subarray(1))).toBe(
      'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
    );
  });

  it('忽略文件名和亚厘米误差，使用完整小端高程和游戏标尺', () => {
    const renamed = {
      ...terrain,
      name: '另一张地图',
      filename: 'copy.cok',
      elevation: {
        minM: -10.001,
        maxM: 210.002,
      },
    };
    const hash = content.terrainFingerprint;
    expect(computeTerrainFingerprint(renamed)).toBe(hash);
    const header = new TextEncoder().encode('["cs2",14336,2,-1000,21000]');
    expect(sha256Hex(Uint8Array.of(...header, 0, 0, 1, 0, 0, 1, 255, 255))).toBe(hash);
    const changed = structuredClone(terrain);
    changed.grid.samples[1] = 2;
    expect(computeTerrainFingerprint(changed)).not.toBe(hash);
    expect(computeTerrainFingerprint({ ...terrain, game: 'cs1' })).not.toBe(hash);
    expect(computeTerrainFingerprint({ ...terrain, spanM: SPAN_M.cs1 })).not.toBe(hash);
    expect(mapIdSchema.parse(deriveContentMapId(hash))).toBe(TEST.mapPrefix + hash);
  });

  it('规范线序、外接顺序和地块顺序，忽略显示标签与水域字节编码', () => {
    const reordered = structuredClone(content);
    reordered.geojson.lines.reverse();
    reordered.geojson.connections!.reverse();
    reordered.geojson.connections![0]!.name = '改名';
    reordered.geojson.sourceName = '副本';
    reordered.startTiles.reverse();
    reordered.waterMask[0] = 255;
    reordered.geojson.lines[0]!.points[0]!.x += 0.0001;
    expect(computeMapFingerprint(reordered)).toBe(fingerprint);
  });

  it('同地形修改桥面、线路、外接、起始区或水域会改变地图指纹', () => {
    const changed = structuredClone(content);
    const line = changed.geojson.lines[0]!;
    line.points[0]!.deckM = 13;
    expect(computeMapFingerprint(changed)).not.toBe(fingerprint);
    line.points[0]!.deckM = 12;
    line.points[0]!.x = 10;
    expect(computeMapFingerprint(changed)).not.toBe(fingerprint);
    expect(
      computeMapFingerprint({ ...content, geojson: { ...geojson, connections: [] } }),
    ).not.toBe(fingerprint);
    expect(computeMapFingerprint({ ...content, startTiles: [] })).not.toBe(fingerprint);
    const empty = computeMapFingerprint({ ...content, waterMask: new Uint8Array() });
    expect(empty).not.toBe(fingerprint);
    expect(computeMapFingerprint({ ...content, waterMask: undefined })).not.toBe(empty);
  });
});

describe('建筑制图', () => {
  it('原始高程与水域掩膜在 2048 底图上保留主次等高线和单像素岸线', () => {
    const { sourceSide, reliefSide: side, slopeHeightM } = TEST;
    const samples = new Uint16Array(sourceSide ** 2);
    const cells = new Uint8Array(side ** 2);
    const bank = side / 2;
    // 均匀坡面让等高线恰好落在两个像素中心之间，检验亚像素覆盖。
    for (let x = 0; x < sourceSide; x++) {
      samples[x] = Math.round(((x + 0.5) * TEST.maxSample) / sourceSide);
    }
    const row = samples.subarray(0, sourceSide);
    for (let y = 1; y < sourceSide; y++) samples.set(row, y * sourceSide);
    for (let y = 0; y < side; y++) cells.fill(1, y * side + bank, (y + 1) * side);

    const pixels = shade(
      {
        side: sourceSide,
        samples,
        minM: 0,
        maxM: slopeHeightM,
        waterM: 0,
        waterMask: { side, cells },
      },
      { side, spanM: TEST.spanM, palette: 'architectural', contours: true },
    );
    const pixel = (x: number): number[] => [
      ...pixels.subarray(x * TEST.channels, (x + 1) * TEST.channels),
    ];
    expect(pixel(bank - 1)).not.toEqual(TEST.shore);
    expect(pixel(bank)).toEqual(TEST.shore);
    expect(pixel(bank + 1)).not.toEqual(TEST.shore);

    const contrast = (heightM: number): number => {
      const x = (side * heightM) / slopeHeightM;
      const red = (column: number): number => pixels[column * TEST.channels]!;
      return Math.min(red(x - 2) - red(x - 1), red(x + 1) - red(x));
    };
    const minor = contrast(TEST.minorM);
    expect(minor).toBeGreaterThan(0);
    expect(contrast(TEST.majorM)).toBeGreaterThan(minor);
    let greenPixels = 0;
    for (let i = 0; i < pixels.length; i += TEST.channels) {
      if (pixels[i + 1]! > pixels[i + 2]!) greenPixels++;
    }
    expect(greenPixels).toBe(0);
  });

  it('低于海面的干地保持纯白，高于海面的实测水域保留岸线', () => {
    const samples = new Uint16Array(TEST.side ** 2);
    const waterMask = {
      side: TEST.side,
      cells: Uint8Array.of(0, 1, 0, 1),
    };
    const opts = {
      side: TEST.side,
      spanM: TEST.spanM,
      palette: 'architectural',
    } as const;
    const relief = {
      ...grid,
      ...elevation,
      samples,
      waterMask,
      waterM: 0,
    };
    const low = shade(relief, opts);
    expect([...low.slice(0, TEST.channels)]).toEqual(TEST.white);
    samples.fill(65535);
    const high = shade(relief, opts);
    expect([...high.slice(TEST.channels, TEST.channels * 2)]).toEqual(TEST.shore);
  });

  it('水陆、山体和等高线中均无绿色像素，平地无噪点', () => {
    const side = TEST.renderSide;
    const samples = Uint16Array.from({ length: side ** 2 }, (_, i) =>
      Math.round((65535 * i) / side ** 2),
    );
    const relief = {
      ...elevation,
      side,
      samples,
      waterM: 20,
    };
    const opts = {
      side,
      spanM: TEST.spanM,
      palette: 'architectural',
    } as const;
    const pixels = shade(relief, opts);
    expect(pixels).not.toEqual(shade(relief, { ...opts, contours: false }));
    for (let i = 0; i < pixels.length; i += TEST.channels) {
      expect(pixels[i]).toBeLessThanOrEqual(pixels[i + 1]!);
      expect(pixels[i + 1]).toBeLessThanOrEqual(pixels[i + 2]!);
    }
    samples.fill(0);
    const flat = shade({ ...relief, waterM: undefined }, opts);
    expect(flat.every((value, i) => value === TEST.white[i % TEST.channels])).toBe(true);
  });
});

describe('标准地图包', () => {
  it('底图与高度图工程均通过标准校验，保留双语标题、标尺和独立矢量', () => {
    const meta = realMapMetaSchema.parse({
      ...entry,
      geojson,
      wind: {
        side: TEST.side,
        meanX: 1,
        meanZ: 0,
        prevailingFrom: '西',
        prevailingTo: '东',
        samples: [1, 0, 1, 0, 1, 0, 1, 0],
      },
      resources: {
        side: TEST.side,
        oil: 'AQIDBA==',
      },
    });
    const height = pngURL(encodeHeight(grid));
    const photo = projectSchema.parse(assembleRealMapProject(meta, TEST.photo, height));
    expect(photo).toMatchObject({
      terrain: TEST.photo,
      terrainMode: 'photo',
      mapId: TEST.id,
      elevation,
      geojson,
      plan: {
        title: entry.names.zh,
        officialMapId: TEST.id,
        gameVersion: terrain.game,
        mapSizeKm: 14.336,
      },
    });
    const model = projectSchema.parse(
      assembleRealMapProject(meta, TEST.photo, height, 'en', 'height'),
    );
    expect(model.plan.title).toBe(entry.names.en);
    expect(buildRelief(model)).toMatchObject({
      ...grid,
      ...elevation,
      waterM: entry.elevation.waterM,
    });
    expect(model.landscape?.survey).toMatchObject({
      wind: meta.wind,
      resources: meta.resources,
      tiles: {
        startTiles: meta.startTiles,
        total: meta.totalTiles,
      },
    });
  });

  it('要求双语名称和完整矢量，目录总字节数必须一致', () => {
    const meta = {
      ...entry,
      geojson,
    };
    expect(realMapMetaSchema.parse(meta).geojson).toEqual(geojson);
    expect(realMapMetaSchema.safeParse({ ...meta, names: { en: entry.names.en } }).success).toBe(
      false,
    );
    const maps = [{ ...entry, bytes: TEST.bytes }];
    expect(realMapManifestSchema.parse({ maps, totalBytes: TEST.bytes }).maps).toEqual(maps);
    expect(realMapManifestSchema.safeParse({ maps, totalBytes: 0 }).success).toBe(false);
  });
});
