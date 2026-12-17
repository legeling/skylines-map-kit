import { gameMap } from '../src/content/atlas/official';
import { sheetProject } from '../src/content/game-maps/sheets';
import { paintSheet } from '../src/content/game-maps/paint';
import { loadAtlas } from './maps';
import { locationFor } from '../src/content/atlas/locations';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { z } from 'zod';
import { Files, selection, size } from './files';
import { connectionsSchema, mapIdSchema, type Project } from '../src/core/schema';
import { newProject, presetProject } from '../src/core/projects';
import { SAMPLE_PRESETS } from '../src/core/presets';
import { paintTerrain } from '../src/core/terrain-generator';
import { bundleLimit, type Bundle, paintOrder } from '../src/core/protocol/schema';
import { pngPrefix, checkAlpha } from '../src/core/protocol/png';
import {
  decodeBundle,
  packMap,
  packOverlay,
  encodeBundle,
  inspectBundle,
  unpack,
  type RasterIO,
} from '../src/core/protocol/exchange';

export const nodeIO: RasterIO = {
  create(side) {
    const canvas = createCanvas(side, side);
    return {
      context: canvas.getContext('2d') as unknown as CanvasRenderingContext2D,
      png: () => canvas.toDataURL('image/png'),
      release: () => {
        canvas.width = canvas.height = 1;
      },
    };
  },
  async read(url, size) {
    const image = await loadImage(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
    if (
      !image.width ||
      image.width !== image.height ||
      image.width > 8192 ||
      (size && size !== image.width)
    )
      throw new Error('地图需要边长不超过 8192 的方形图片');
    if (!size && url.startsWith(pngPrefix)) return url;
    const canvas = createCanvas(image.width, image.width);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    if (size) checkAlpha(ctx.getImageData(0, 0, size, size).data);
    return size ? url : canvas.toDataURL('image/png');
  },
};
export function template(id: string, empty = false): Project {
  const entry = gameMap(id);
  if (entry) {
    const paper = createCanvas(1152, 1152);
    paintSheet(
      paper.getContext('2d') as unknown as CanvasRenderingContext2D,
      entry,
      paper.width,
      false,
    );
    return sheetProject(entry, paper.toDataURL('image/png'));
  }
  const place = locationFor(id);
  if (place) return loadAtlas(place, empty);
  const preset = SAMPLE_PRESETS.find((p) => p.id === id);
  if (!preset) throw new Error('找不到模板，请执行 smp catalog');
  const canvas = createCanvas(1000, 1000);
  paintTerrain(
    canvas.getContext('2d') as unknown as CanvasRenderingContext2D,
    preset.terrainKind,
    1000,
  );
  return presetProject(preset, canvas.toDataURL('image/png'), empty);
}
const path = z.string().min(1);
export const packOptions = z.strictObject({
  file: path,
  out: path,
  kind: z.enum(['map', 'overlay']),
  mapId: mapIdSchema.optional(),
  size: size.optional(),
  layers: selection.optional(),
  connections: path.optional(),
});
export const unpackOptions = z.strictObject({
  file: path,
  out: path.optional(),
  base: path.optional(),
  layer: z.enum(paintOrder).optional(),
});

export async function pack(
  files: Files,
  opts: z.output<typeof packOptions>,
): Promise<Record<string, unknown>> {
  const { project, plan } = await files.document(opts.file);
  if (opts.kind === 'map' && (!project || opts.layers || opts.size))
    throw new Error('地图包需要完整工程，不能指定图层或分辨率');
  if (opts.kind === 'overlay' && opts.connections) throw new Error('只有地图包可添加外部连接');
  const id = opts.mapId ?? project?.mapId;
  if (!id) throw new Error('需要地图 ID，请提供 --map-id 或新版工程');
  const doc = project
    ? { ...project, mapId: id }
    : { ...newProject(plan.gameVersion, plan.title, null, 'photo', null, id), plan };
  if (opts.connections) {
    const connections = connectionsSchema.parse(
      JSON.parse((await files.read(opts.connections, ['.json'])).toString()),
    );
    const geo = doc.geojson ?? { sourceName: '外部连接', featureCount: 0, lines: [], polygons: [] };
    doc.geojson = {
      ...geo,
      connections,
      featureCount: connections.length + geo.lines.length + geo.polygons.length,
    };
  }
  const bundle =
    opts.kind === 'map'
      ? await packMap(doc, nodeIO)
      : packOverlay(doc, opts.size ?? 2048, nodeIO, opts.layers);
  const file = await files.write(opts.out, encodeBundle(bundle));
  return { ...inspectBundle(bundle), path: file };
}

export async function readBundle(files: Files, file: string): Promise<Bundle> {
  return decodeBundle(
    JSON.parse((await files.read(file, ['.json'], bundleLimit)).toString()),
    nodeIO,
  );
}
export async function extract(
  files: Files,
  opts: z.output<typeof unpackOptions>,
): Promise<Record<string, unknown>> {
  const doc = await readBundle(files, opts.file);
  const summary = inspectBundle(doc);
  if (!opts.out) {
    if (opts.layer || opts.base) throw new Error('请指定新输出文件');
    return { ...summary, valid: true };
  }
  if (opts.layer) {
    if (doc.kind !== 'overlay-bundle' || opts.base) throw new Error('仅支持从蓝图包中单独提取 PNG');
    const sheet = doc.layers.find((l) => l.id === opts.layer);
    if (!sheet) throw new Error('包中没有这张图层');
    return {
      ...summary,
      path: await files.save(opts.out, Buffer.from(sheet.png.slice(pngPrefix.length), 'base64')),
    };
  }
  const base = opts.base ? (await files.document(opts.base)).project : undefined;
  if (opts.base && !base) throw new Error('底图必须是完整工程');
  return { ...summary, path: await files.save(opts.out, unpack(doc, base)) };
}
