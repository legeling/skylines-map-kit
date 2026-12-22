/**
 * pnpm exec tsx tools/extract-cs2-maps.ts --input Maps --out packs [--names names.json]
 * 命名表按文件名、内部名或官方键索引，例如
 * {"Plains.cok":{"en":"Sweeping Plains","zh":"无垠平原","pack":{"en":"Base Game","zh":"基础游戏"}}}
 * 新地图需给出双语 pack，可指定 officialKey 和 terrainTags，已知地图自动补齐包名和标签。
 * --out 指向新目录或空目录，所有地图校验成功后一次性发布。
 */
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createCanvas, ImageData, type SKRSContext2D } from '@napi-rs/canvas';
import { unzipSync } from 'fflate';
import { z } from 'zod';
import { basePack } from '../src/content/game-maps/entries';
import { sequel } from '../src/content/game-maps/sequel';
import { maxGameBytes, readArchive, type GameArchive } from '../src/core/cok/archive';
import { network } from '../src/core/cok/network';
import { gameDepth, gameResources, gameWind, topography } from '../src/core/cok/terrain';
import { readWorld } from '../src/core/cok/world';
import {
  computeMapFingerprint,
  computeTerrainFingerprint,
  sha256Hex,
} from '../src/core/map-fingerprint';
import {
  realMapManifestEntrySchema,
  realMapManifestSchema,
  realMapMetaSchema,
  type RealMapManifestEntry,
  type RealMapMeta,
} from '../src/core/map-pack';
import { SPAN_M } from '../src/core/protocol/coordinates';
import { GAME_GRID } from '../src/core/scale';
import { decodeWaterMask } from '../src/core/survey';
import type { HeightGrid, Relief } from '../src/core/terrain/grid';
import { encodeHeight } from '../src/core/terrain/height-png';
import { shade } from '../src/core/terrain/shading';
import type { GeoJsonOverlay } from '../src/types/planner';

const OUTPUT = Object.freeze({
  prefix: 'cs2-',
  temporary: '.extract-',
  manifest: 'manifest.json',
  meta: 'meta.json',
  height: 'height.png',
  relief: 'relief.webp',
  thumb: 'thumb.webp',
  heightSide: 512,
  reliefSide: 2048,
  thumbSide: 512,
  reliefQuality: 90,
  thumbQuality: 88,
  road: '#53677F',
  rail: '#77879C',
  start: '#5B93CC',
  roadWidth: 1.4,
  railWidth: 1,
  startWidth: 1.2,
  startAlpha: 0.78,
  railDash: [3, 2],
  baseEn: 'Base Game',
});

const aliases = Object.freeze<Record<string, string>>({
  plains: 'sweeping-plains',
  delta: 'river-delta',
  fjords: 'windy-fjords',
  highlands: 'great-highlands',
  coast: 'twin-mountain',
  'river-valley': 'waterway-pass',
  archipelago: 'archipelago-haven',
});

const packLabels = new Map([
  ['Bridges & Ports', '桥梁与港口'],
  ['San Francisco Set', '旧金山套装'],
  ['Landmark Buildings', '地标建筑'],
]);

const fields = realMapMetaSchema.shape;
const nameSchema = fields.names.extend({
  pack: fields.pack.optional(),
  terrainTags: fields.terrainTags.optional(),
  officialKey: fields.officialKey.optional(),
});
type Names = Map<string, z.infer<typeof nameSchema>>;
type Identification = Pick<RealMapMeta, 'names' | 'officialKey' | 'pack' | 'terrainTags'>;

/**
 * 文件名、地图键和游戏里的英文名使用相同索引，中文显示名保留原文。
 * @throws 无。
 */
function keyOf(value: string): string {
  const key = value
    .trim()
    .toLowerCase()
    .replace(/\.cok$/, '')
    .replace(/^cs2-/, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  if (Object.hasOwn(aliases, key)) {
    return aliases[key]!;
  }
  return key;
}

/**
 * readArchive 已校验容器、元数据大小及 CRC，但其摘要未暴露 name。
 * 单独用现有 ZIP 库读取该字段，不再解压世界数据。
 * @throws 元数据 JSON 无效时抛出错误。
 */
function internalName(bytes: Uint8Array): string | undefined {
  const files = unzipSync(bytes, {
    filter: (entry) => /\.MapMetadata$/i.test(entry.name),
  });
  const metadata = Object.values(files)[0];
  if (!metadata) {
    return undefined;
  }
  const raw = new TextDecoder().decode(metadata).trim();
  if (!raw) {
    return undefined;
  }
  const data: unknown = JSON.parse(raw);
  if (data && typeof data === 'object' && 'name' in data && typeof data.name === 'string') {
    return data.name;
  }
}

/**
 * 从命名表、游戏内名和文件名交叉识别，拒绝用未知文件名编造官方译名。
 * @throws 命名来源互相冲突，或缺少双语名称及包名时抛出错误。
 */
function identify(
  file: string,
  archive: GameArchive,
  bytes: Uint8Array,
  names: Names,
): Identification {
  const candidates = [
    basename(file),
    archive.metadata?.displayName,
    archive.metadata?.mapName,
    internalName(bytes),
  ]
    .filter((name): name is string => Boolean(name))
    .map(keyOf);
  const supplied = candidates.map((key) => names.get(key)).find((value) => value !== undefined);
  if (supplied) {
    candidates.push(keyOf(supplied.en), keyOf(supplied.zh));
  }
  const matches = sequel.filter(
    (entry) => candidates.includes(keyOf(entry.name)) || candidates.includes(keyOf(entry.label)),
  );
  if (matches.length > 1) {
    throw new Error('文件名、MapMetadata 或命名表指向不同官方地图');
  }
  const known = matches[0];
  if (!known && !supplied) {
    throw new Error('缺少官方双语名称，请在 --names 中提供该地图');
  }
  let pack = supplied?.pack;
  if (!pack && known) {
    let en = known.pack;
    if (en === basePack) {
      en = OUTPUT.baseEn;
    }
    pack = {
      en,
      zh: packLabels.get(known.pack) ?? known.pack,
    };
  }
  if (!pack) {
    throw new Error('请在 --names 中提供所属包的中英文名');
  }
  const en = supplied?.en ?? known!.name;
  return {
    officialKey: supplied?.officialKey ?? keyOf(known?.name ?? en),
    names: {
      en,
      zh: supplied?.zh ?? known!.label,
    },
    pack,
    terrainTags: supplied?.terrainTags ?? known?.terrain ?? [],
  };
}

/**
 * 按完整源像素块求均值，最后仅舍入一次，保留 16 位标尺和行方向。
 * @throws 源图无法整倍降采样时抛出错误。
 */
function averageHeight(grid: HeightGrid): HeightGrid {
  const side = OUTPUT.heightSide;
  const stride = grid.side / side;
  if (!Number.isInteger(stride) || stride < 1) {
    throw new Error('高度图尺寸不支持整倍降采样');
  }
  const samples = new Uint16Array(side * side);
  for (let row = 0; row < side; row++) {
    for (let col = 0; col < side; col++) {
      let sum = 0;
      for (let y = 0; y < stride; y++) {
        const offset = (row * stride + y) * grid.side + col * stride;
        for (let x = 0; x < stride; x++) {
          sum += grid.samples[offset + x]!;
        }
      }
      samples[row * side + col] = Math.round(sum / (stride * stride));
    }
  }
  return {
    side,
    samples,
  };
}

/**
 * 缩略图保留原版交通线位，仅绘制起始地块的外轮廓。
 * @throws 画布操作失败时抛出错误。
 */
function drawNetwork(
  ctx: SKRSContext2D,
  geojson: GeoJsonOverlay,
  tiles: RealMapMeta['startTiles'],
): void {
  const scale = OUTPUT.thumbSide / GAME_GRID.unitsPerMap;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = OUTPUT.road;
  ctx.lineWidth = OUTPUT.roadWidth;
  for (const transport of ['road', 'rail']) {
    if (transport === 'rail') {
      ctx.strokeStyle = OUTPUT.rail;
      ctx.lineWidth = OUTPUT.railWidth;
      ctx.setLineDash(OUTPUT.railDash);
    }
    ctx.beginPath();
    for (const line of geojson.lines) {
      if (line.transport !== transport) {
        continue;
      }
      const first = line.points[0]!;
      ctx.moveTo(first.x * scale, first.y * scale);
      for (let i = 1; i < line.points.length; i++) {
        const point = line.points[i]!;
        ctx.lineTo(point.x * scale, point.y * scale);
      }
    }
    ctx.stroke();
  }

  ctx.setLineDash([]);
  ctx.strokeStyle = OUTPUT.start;
  ctx.lineWidth = OUTPUT.startWidth;
  ctx.globalAlpha = OUTPUT.startAlpha;
  const step = OUTPUT.thumbSide / GAME_GRID.tileGrid.cs2;
  const region = new Set(tiles?.map(({ col, row }) => [col, row].join()));
  ctx.beginPath();
  for (const { col, row } of tiles ?? []) {
    const x = col * step;
    const y = row * step;
    for (const sign of [-1, 1]) {
      const edge = ((sign + 1) * step) / 2;
      if (!region.has([col + sign, row].join())) {
        ctx.moveTo(x + edge, y);
        ctx.lineTo(x + edge, y + step);
      }
      if (!region.has([col, row + sign].join())) {
        ctx.moveTo(x, y + edge);
        ctx.lineTo(x + step, y + edge);
      }
    }
  }
  ctx.stroke();
}

/**
 * 两种尺寸分别从原始地形采样，仅目录缩略图叠加交通和开局区。
 * @throws 画布创建或 WebP 编码失败时抛出错误。
 */
function render(grid: Relief, geojson?: GeoJsonOverlay, tiles?: RealMapMeta['startTiles']): Buffer {
  let side: number = OUTPUT.reliefSide;
  let quality: number = OUTPUT.reliefQuality;
  if (geojson) {
    side = OUTPUT.thumbSide;
    quality = OUTPUT.thumbQuality;
  }
  const canvas = createCanvas(side, side);
  const ctx = canvas.getContext('2d');
  const pixels = shade(grid, {
    spanM: SPAN_M.cs2,
    side,
    palette: 'architectural',
    contours: true,
  });
  ctx.putImageData(new ImageData(pixels, side, side), 0, 0);
  if (geojson) {
    drawNetwork(ctx, geojson, tiles);
  }
  return canvas.encodeSync('webp', quality);
}

/**
 * 单张地图按原始网格计算双指纹，再分别生成高程和两种显示资产。
 * @throws 游戏数据损坏、重复 ID、元数据不符合契约或文件写入失败时抛出错误。
 */
async function extract(file: string, root: string, names: Names): Promise<RealMapManifestEntry> {
  if ((await stat(file)).size > maxGameBytes) {
    throw new Error('地图文件超过游戏解析器支持的大小');
  }
  const bytes = await readFile(file);
  const archive = readArchive(bytes);
  if (archive.kind !== 'map') {
    throw new Error('输入是存档，不能作为官方地图发布');
  }
  const identity = identify(file, archive, bytes, names);
  const id = fields.id.parse(OUTPUT.prefix + identity.officialKey);
  const dir = join(root, id);
  await mkdir(dir);

  const world = await readWorld(archive.content);
  const { inner, elevation } = topography(world);
  const water = gameDepth(world);
  let waterMask: Relief['waterMask'];
  if (water) {
    waterMask = decodeWaterMask(water.waterMask);
  }
  const { lines, connections } = network(world.tables);
  const geojson: GeoJsonOverlay = {
    sourceName: identity.names.en,
    lines,
    connections,
    polygons: [],
    featureCount: lines.length + connections.length,
  };
  const spanM = SPAN_M.cs2;
  const terrainFingerprint = computeTerrainFingerprint({
    game: 'cs2',
    spanM,
    grid: inner,
    elevation,
  });
  const fingerprint = computeMapFingerprint({
    terrainFingerprint,
    waterMask: waterMask?.cells,
    geojson,
    startTiles: world.startTiles,
  });

  const grid: Relief = {
    ...inner,
    ...elevation,
    waterM: water?.seaLevelM,
    waterMask,
  };
  const height = encodeHeight(averageHeight(inner));
  const relief = render(grid);
  const thumb = render(grid, geojson, world.startTiles);
  const hash = sha256Hex(Buffer.concat([height, relief, thumb]));
  const catalog = {
    ...identity,
    id,
    game: 'cs2',
    kind: 'official',
    spanM,
    buildablePercent: archive.metadata?.buildableAreaPct,
    elevation: {
      ...elevation,
      waterM: grid.waterM,
      sourceSide: inner.side,
      heightSide: OUTPUT.heightSide,
    },
    fingerprint,
    terrainFingerprint,
    roadsCount: lines.filter((line) => line.transport === 'road').length,
    railCount: lines.filter((line) => line.transport === 'rail').length,
    connectionsCount: connections.length,
    startTiles: world.startTiles,
    totalTiles: world.mapTileCount || GAME_GRID.tileGrid.cs2 ** 2,
    assets: {
      height: id + '/' + OUTPUT.height,
      relief: id + '/' + OUTPUT.relief,
      thumb: id + '/' + OUTPUT.thumb,
      meta: id + '/' + OUTPUT.meta,
      hash,
    },
  };
  const meta = realMapMetaSchema.parse({
    ...catalog,
    geojson,
    wind: gameWind(world),
    resources: gameResources(world, archive.metadata?.resources),
  });
  const json = Buffer.from(JSON.stringify(meta));
  await writeFile(join(dir, OUTPUT.height), height);
  await writeFile(join(dir, OUTPUT.relief), relief);
  await writeFile(join(dir, OUTPUT.thumb), thumb);
  await writeFile(join(dir, OUTPUT.meta), json);
  return realMapManifestEntrySchema.parse({
    ...catalog,
    bytes: height.length + relief.length + thumb.length + json.length,
  });
}

/**
 * 先在同一文件系统内完成整批解析与校验，最后发布目录，避免半成品覆盖已有地图包。
 * @throws 参数、命名表、地图或输出目录无效时抛出错误。
 */
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      input: { type: 'string' },
      out: { type: 'string' },
      names: { type: 'string' },
    },
  });
  if (!values.input || !values.out) {
    throw new Error(
      '用法：pnpm exec tsx tools/extract-cs2-maps.ts --input Maps --out packs [--names names.json]',
    );
  }
  const names: Names = new Map();
  if (values.names) {
    const table = z
      .record(z.string(), nameSchema)
      .parse(JSON.parse((await readFile(values.names, 'utf8')).trim()));
    for (const [key, entry] of Object.entries(table)) {
      const normalized = keyOf(key);
      if (names.has(normalized)) {
        throw new Error('重复的地图命名键：' + normalized);
      }
      names.set(normalized, entry);
    }
  }
  const files = (await readdir(values.input, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && /\.cok$/i.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  if (!files.length) {
    throw new Error('输入目录没有 .cok 地图');
  }

  const out = resolve(values.out);
  await mkdir(dirname(out), { recursive: true });
  const stage = await mkdtemp(join(dirname(out), OUTPUT.temporary));
  try {
    const maps: RealMapManifestEntry[] = [];
    for (const file of files) {
      try {
        maps.push(await extract(file, stage, names));
      } catch (error) {
        throw new Error(basename(file) + ' 提取失败：' + String(error), { cause: error });
      }
    }
    maps.sort(
      (a, b) =>
        Number(b.pack.en === OUTPUT.baseEn) - Number(a.pack.en === OUTPUT.baseEn) ||
        a.pack.en.localeCompare(b.pack.en, 'en') ||
        a.names.en.localeCompare(b.names.en, 'en') ||
        a.id.localeCompare(b.id, 'en'),
    );
    const manifest = realMapManifestSchema.parse({
      maps,
      totalBytes: maps.reduce((sum, map) => sum + map.bytes, 0),
    });
    await writeFile(join(stage, OUTPUT.manifest), JSON.stringify(manifest));
    await rename(stage, out);
    console.log('已提取 %d 张地图，共 %d 字节', maps.length, manifest.totalBytes);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(String(error));
  process.exitCode = 1;
});
