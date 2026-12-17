import { zipSync, unzipSync, strFromU8, strToU8, type Zippable } from 'fflate';
import { z } from 'zod';
import { decodeHeight, encodeHeight } from './height-png';
import { resizeGrid, worldGrid, heightSide, extrema, type HeightGrid } from './grid';
import { projectSchema, type Project } from '../schema';
import { pngBytes, crc32, scanPng } from '../protocol/png';
import { SPAN_M } from '../protocol/coordinates';
import { paintOrder, occupied } from '../protocol/schema';
import type { GameVersion } from '../../types/planner';

export type OutputType = 'kit' | 'height' | 'world';
export const kitLimit = 160 * 1024 * 1024;
export const editorPath: Record<GameVersion, string> = {
  cs2: String.raw`%USERPROFILE%\AppData\LocalLow\Colossal Order\Cities Skylines II\Heightmaps`,
  cs1: String.raw`%LOCALAPPDATA%\Colossal Order\Cities_Skylines\Addons\MapEditor\Heightmaps`,
};
const fileSchema = z.strictObject({
  bytes: z.number().int().positive(),
  crc32: z.string().regex(/^[0-9a-f]{8}$/),
});
const manifestSchema = z.strictObject({
  format: z.literal('smp-map-kit'),
  version: z.literal(1),
  title: z.string(),
  game: z.enum(['cs1', 'cs2']),
  spanM: z.number().positive(),
  side: z.number().int().positive(),
  bitDepth: z.literal(16),
  heightScaleM: z.number().positive().nullable(),
  waterLevelM: z.number().nullable(),
  axis: z.literal('east-south'),
  files: z.record(z.string(), fileSchema),
});
export type Manifest = z.infer<typeof manifestSchema>;
export type ExportResult = { bytes: Uint8Array<ArrayBuffer>; manifest: Manifest };
const stamp = (b: Uint8Array): z.infer<typeof fileSchema> => ({
  bytes: b.length,
  crc32: crc32(b).toString(16).padStart(8, '0'),
});
export function hasVisiblePlan(p: Project): boolean {
  return paintOrder.some(
    (id) => p.layers[id].visible && p.layers[id].opacity > 0 && occupied(p.plan, id),
  );
}
export function vertical(p: Project): Pick<Manifest, 'heightScaleM' | 'waterLevelM'> {
  const e = p.elevation,
    w = p.landscape?.waterM;
  return {
    heightScaleM: e ? e.maxM - e.minM : null,
    waterLevelM: e && w !== undefined ? w - e.minM : null,
  };
}
function readme(p: Project, manifest: Manifest): string {
  const { title, side, game, waterLevelM, heightScaleM, files } = manifest;
  const src = p.landscape?.source;
  return [
    title + '   /   ' + game.toUpperCase() + '   /   凌小添丶 · 天际线规划器',
    '',
    '在本站继续修改',
    '直接把整个 ZIP 拖入「导入地图」，也可以导入其中的 project.json。工程带原始高程、可编辑规划和已嵌入的模型。',
    '',
    '在游戏中复建',
    '1. 解压，将 heightmap.png' +
      (files['worldmap.png'] ? ' 和 worldmap.png' : '') +
      ' 复制到 ' +
      editorPath[game] +
      ' 目录。',
    '2. 打开地图编辑器，在地形工具里导入 heightmap.png。' +
      side +
      ' × ' +
      side +
      '，单通道 16 位灰度，北向上，左上为西北角。',
    ...(files['worldmap.png']
      ? [
          '3. 可选。在外围世界地图栏导入 worldmap.png。中心 1024 × 1024 已与可建区对齐。不要将它用作可建区。',
        ]
      : []),
    heightScaleM === null
      ? '原始高度未提供米制范围。保留原图灰阶，沿用制图者的垂直比例。'
      : '本图编码高度跨度 ' +
        heightScaleM +
        ' m，黑色为 0。' +
        (waterLevelM === null
          ? '请按地形设置水源。'
          : '建议从相对高度 ' + Number(waterLevelM.toFixed(2)) + ' m 试调水位，检查岸线。'),
    '手工设置河流、海洋或湖泊水源，等待水流稳定。检查地势、外部连接、初始地块与资源后保存。高度图只塑造地表，不会自动铺路、分区或生成可玩的存档。',
    files['overlay.png']
      ? 'overlay.png 是 4096 × 4096 透明施工参考，使用 ' +
        (game === 'cs2' ? 'ImageOverlay' : 'OverLayer') +
        ' 加载并校准。仅含导出时可见的非空规划层。'
      : '本次没有可见的施工图层，已省略透明叠图。',
    '',
    ...(src
      ? [
          '地形来源 NASA JPL, SRTMGL1.003 (2000), https://doi.org/10.5067/MEaSUREs/SRTM/SRTMGL1.003',
          '图幅中心 ' +
            src.lat +
            '°, ' +
            src.lon +
            '°。以公开雷达高程为基础做采样与平滑。水域按高程近似提取，水底为游戏设计深度。' +
            (p.landscape?.modified ? '本工程已调整地形。' : ''),
          '道路和分区为玩家规划方案，不代表现实设施或游戏官方地图。',
        ]
      : []),
    ...(game === 'cs2'
      ? ['编辑器说明 https://colossalorder.fi/news/development-diary-map-editor/']
      : []),
    'manifest.json 记录各文件的大小和 CRC-32，便于发现下载损坏。它不证明文件发布者的身份。',
  ].join('\r\n');
}

function readGrid(doc: Project): HeightGrid {
  if (doc.terrainMode !== 'height' || !doc.terrain)
    throw new Error('需要真实高度图或自定义地形，俯视图与教学示意图不能导出高度');
  const grid = decodeHeight(pngBytes(doc.terrain));
  const { min, max } = extrema(grid);
  if (min === max) throw new Error('高度图全为同一灰度，请检查是否选错文件');
  return grid;
}
function verified(grid: HeightGrid): Uint8Array<ArrayBuffer> {
  const bytes = encodeHeight(grid);
  const check = decodeHeight(bytes);
  if (check.side !== grid.side || !check.samples.every((v, i) => v === grid.samples[i]))
    throw new Error('导出回读发现高度损失，已取消下载');
  return bytes;
}
export function buildKit(
  input: Project,
  kind: OutputType = 'kit',
  overlay?: Uint8Array,
): ExportResult {
  const p = projectSchema.parse(input);
  const game = p.plan.gameVersion,
    side = heightSide[game];
  if (p.plan.mapSizeKm * 1000 !== SPAN_M[game]) throw new Error('请先将工程图幅校准到目标游戏');
  if (p.landscape?.source && p.landscape.source.game !== game)
    throw new Error('切换游戏会改变地形的水平尺度，请切回这张自定义地形原本的游戏版本');
  const region = game === 'cs2' ? p.landscape?.world : undefined;
  if (kind === 'world' && !region) throw new Error('没有对应的外围世界图');
  const grid = resizeGrid(readGrid(p), side);
  const manifest: Manifest = {
    format: 'smp-map-kit',
    version: 1,
    title: p.projectName ?? p.plan.title,
    game,
    spanM: SPAN_M[game],
    side,
    bitDepth: 16,
    axis: 'east-south',
    ...vertical(p),
    files: {},
  };
  const files: Zippable = {};
  function add(name: string, data: Uint8Array, level: 0 | 4 = 0): void {
    manifest.files[name] = stamp(data);
    files[name] = [data, { level }];
  }
  if (kind !== 'world') {
    const height = verified(grid);
    add('heightmap.png', height);
    if (kind === 'height') return { bytes: height, manifest };
  }
  if (region) {
    const outer = decodeHeight(pngBytes(region));
    if (outer.side < 4) throw new Error('外围图尺寸过小');
    const world = verified(worldGrid(outer, grid));
    add('worldmap.png', world);
    if (kind === 'world') return { bytes: world, manifest };
  }
  if (hasVisiblePlan(p) !== !!overlay) throw new Error('当前可见蓝图与导出图层不符');
  if (overlay) {
    if (scanPng(overlay, true) !== 4096) throw new Error('地图包需要 4096 描红图');
    add('overlay.png', overlay);
  }
  const project = strToU8(JSON.stringify(p));
  if (project.byteLength > 96 * 1024 * 1024) throw new Error('工程超过 96 MiB，请精简模型或图片');
  add('project.json', project, 4);
  add('README.txt', strToU8(readme(p, manifest)), 4);
  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  const bytes = zipSync(files, { level: 0 });
  openArchive(bytes);
  return { bytes, manifest };
}

const limits: Record<string, number> = {
  'manifest.json': 32 * 1024,
  'README.txt': 128 * 1024,
  'project.json': 96 * 1024 * 1024,
  'heightmap.png': 42 * 1024 * 1024,
  'worldmap.png': 42 * 1024 * 1024,
  'overlay.png': 68 * 1024 * 1024,
};
type Archive = { doc: Project; manifest: Manifest };
function openArchive(bytes: Uint8Array, compare = false): Archive {
  if (bytes.byteLength > kitLimit) throw new Error('地图 ZIP 不能超过 160 MiB');
  const names = new Set<string>();
  let sum = 0;
  const files = unzipSync(bytes, {
    filter: ({ name, size, originalSize, compression }) => {
      sum += originalSize;
      if (
        !Object.prototype.hasOwnProperty.call(limits, name) ||
        names.has(name) ||
        !originalSize ||
        originalSize > limits[name]! ||
        sum > kitLimit ||
        (compression === 0 && size !== originalSize) ||
        (compression !== 0 && compression !== 8)
      )
        throw new Error('不是本站地图 ZIP，或包含重复、过大的文件');
      names.add(name);
      return true;
    },
  });
  function need(name: string): Uint8Array {
    if (!names.has(name) || !files[name]) throw new Error('地图 ZIP 缺少 ' + name);
    return files[name]!;
  }
  const manifest = manifestSchema.parse(JSON.parse(strFromU8(need('manifest.json'))));
  if (
    names.size !== Object.keys(manifest.files).length + 1 ||
    Object.prototype.hasOwnProperty.call(manifest.files, 'manifest.json') ||
    [...names].some(
      (name) =>
        name !== 'manifest.json' && !Object.prototype.hasOwnProperty.call(manifest.files, name),
    )
  )
    throw new Error('地图包清单与文件数量不符');
  for (const [name, meta] of Object.entries(manifest.files)) {
    const actual = stamp(need(name));
    if (meta.bytes !== actual.bytes || meta.crc32 !== actual.crc32)
      throw new Error('文件损坏，请重新导出 ' + name);
  }
  const doc = projectSchema.parse(JSON.parse(strFromU8(need('project.json'))));
  const game = doc.plan.gameVersion;
  if (
    manifest.title !== (doc.projectName ?? doc.plan.title) ||
    manifest.game !== game ||
    manifest.side !== heightSide[game] ||
    manifest.spanM !== SPAN_M[game] ||
    manifest.spanM !== doc.plan.mapSizeKm * 1000 ||
    doc.terrainMode !== 'height' ||
    !doc.terrain ||
    manifest.heightScaleM !== vertical(doc).heightScaleM ||
    manifest.waterLevelM !== vertical(doc).waterLevelM ||
    hasVisiblePlan(doc) !== names.has('overlay.png') ||
    (game === 'cs2' && !!doc.landscape?.world) !== names.has('worldmap.png')
  )
    throw new Error('地图包内容与工程不匹配');
  need('README.txt');
  for (const name of ['heightmap.png', ...(names.has('worldmap.png') ? ['worldmap.png'] : [])]) {
    const data = need(name);
    if (scanPng(data) !== manifest.side || data[24] !== 16 || data[25] !== 0)
      throw new Error('游戏高度图格式有误');
  }
  if (names.has('overlay.png') && scanPng(need('overlay.png'), true) !== 4096)
    throw new Error('描红图尺寸有误');
  if (compare) {
    // On import compare the supplied editor rasters with the actual editable source.
    // During creation verified() already checked each pixel before ZIP checksums.
    const inner = resizeGrid(readGrid(doc), manifest.side);
    const equals = (file: string, expected: HeightGrid): void => {
      const actual = decodeHeight(need(file));
      if (!actual.samples.every((value, i) => value === expected.samples[i]))
        throw new Error(file + ' 高程与工程数据不一致');
    };
    equals('heightmap.png', inner);
    if (doc.landscape?.world)
      equals('worldmap.png', worldGrid(decodeHeight(pngBytes(doc.landscape.world)), inner));
  }
  return { doc, manifest };
}

export function readKit(bytes: Uint8Array): Archive {
  return openArchive(bytes, true);
}
