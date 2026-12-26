import { readFile, writeFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { decodeHeight } from '../core/terrain/height-png';
import { shade } from '../core/terrain/shading';
import { localRange } from '../core/terrain/grid';
import { z } from 'zod';
import { createDefaultLayers } from '../core/presets';
import { requireInk } from '../core/renderer';
import { paintCalibration, paintConstruction } from '../core/construction';
import { posterDimensions, posterSheetSchema, renderShowcasePoster } from '../core/poster-renderer';
import { decodeWaterMask } from '../core/survey';
import { isSample } from '../core/surfaces';
import { readDocument, validatePlan, groups, blueprintIds } from '../core/schema';
import { parseGeoJsonOverlay } from '../core/geojson-parser';
import type { MapPlan, GeoJsonOverlay } from '../types/planner';

export const mode = z.enum(['cs2', 'cs1', 'showcase', 'calibration']);
export const size = z.union([z.literal(2048), z.literal(4096)]);
export const selection = z.array(z.enum(blueprintIds)).min(1);
export const patch = z.strictObject({
  group: z.enum([...groups, 'landmarks']),
  id: z.string().min(1),
  changes: z.record(z.string(), z.unknown()).optional(),
  action: z.enum(['add', 'update', 'remove']),
});
/**
 * 在规划副本上应用要素补丁，首次添加地标时补齐可选集合。
 * @throws 要素缺失、重复、变更无效或完整规划校验失败时抛出错误。
 */
export function revise(plan: MapPlan, ops: z.infer<typeof patch>[]): MapPlan {
  const copy = structuredClone(plan);
  for (const { action, id, changes, group } of ops) {
    if (group === 'landmarks') {
      copy.landmarks ??= [];
    }
    const rows = copy[group]!,
      index = rows.findIndex((f) => f.id === id);
    if ((action === 'add') === (index !== -1)) {
      throw new Error('要素 ID 不存在或新增时重复: ' + id);
    }
    if (action === 'remove') {
      if (changes) {
        throw new Error('删除时不能附带 changes');
      }
      rows.splice(index, 1);
      continue;
    }
    if (!changes || 'id' in changes || !Object.keys(changes).length) {
      throw new Error('changes 必须有内容且不能包含 id');
    }
    let target = index;
    if (target < 0) {
      target = rows.length;
    }
    Object.assign(rows, { [target]: { ...rows[index], ...changes, id } });
  }
  return validatePlan(copy);
}

const POSTER = Object.freeze({
  metresPerKm: 1000,
  terrainSide: 2048,
});

/**
 * 将高度图和原始水域掩膜转为一张卫星色带底图，外部图片按原样交给海报合成。
 * @throws 高度图或图片解码失败时抛出错误。
 */
async function background(
  project: ReturnType<typeof readDocument>['project'],
  size: number,
  image?: Buffer,
): Promise<CanvasImageSource | null> {
  const { createCanvas, loadImage, ImageData } = await import('@napi-rs/canvas');
  if (image) {
    return (await loadImage(image)) as unknown as CanvasImageSource;
  }
  if (!project?.terrain || isSample(project.terrainMode)) {
    return null;
  }
  const bytes = Buffer.from(project.terrain.split(',')[1]!, 'base64');
  if (project.terrainMode !== 'height') {
    return (await loadImage(bytes)) as unknown as CanvasImageSource;
  }
  const mask = project.landscape?.survey?.waterMask;
  const relief = {
    ...decodeHeight(bytes),
    ...(project.elevation ?? localRange(project.plan.gameVersion)),
    waterM: project.landscape?.waterM,
    waterMask: mask && decodeWaterMask(mask),
  };
  const n = Math.min(size, POSTER.terrainSide);
  const drawing = createCanvas(n, n);
  const rgba = shade(relief, {
    side: n,
    spanM: project.plan.mapSizeKm * POSTER.metresPerKm,
    palette: 'satellite',
  });
  drawing.getContext('2d').putImageData(new ImageData(rgba, n, n), 0, 0);
  return drawing as unknown as CanvasImageSource;
}

export class Files {
  constructor(private root?: string) {}
  private async check(path: string): Promise<string> {
    const target = await realpath(resolve(this.root ?? '.', path));
    if (this.root) {
      const rel = relative(await realpath(this.root), target);
      if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
        throw new Error('路径超出工作目录');
    }
    return target;
  }
  async read(
    path: string,
    allowed = ['.json', '.geojson'],
    limit = 96 * 1024 * 1024,
  ): Promise<Buffer> {
    const target = await this.check(path);
    const meta = await stat(target);
    if (!allowed.includes(extname(target).toLowerCase()) || !meta.isFile() || meta.size > limit)
      throw new Error('请检查文件格式与大小（上限 ' + limit / (1024 * 1024) + ' MiB）');
    return readFile(target);
  }
  async save(path: string, value: unknown): Promise<string> {
    return this.write(path, Buffer.isBuffer(value) ? value : JSON.stringify(value));
  }
  async write(path: string, value: string | Buffer): Promise<string> {
    if (extname(path).toLowerCase() !== (Buffer.isBuffer(value) ? '.png' : '.json'))
      throw new Error('输出文件扩展名不匹配');
    return this.writeNew(path, value);
  }
  async saveKit(path: string, value: Buffer): Promise<string> {
    if (extname(path).toLowerCase() !== '.zip') throw new Error('地图包输出请用 .zip');
    return this.writeNew(path, value);
  }
  private async writeNew(path: string, value: string | Buffer): Promise<string> {
    const target = resolve(await this.check(dirname(path)), basename(path));
    await writeFile(target, value, {
      flag: 'wx',
    });
    return target;
  }
  async document(path: string): Promise<ReturnType<typeof readDocument>> {
    if (extname(path).toLowerCase() === '.cok') {
      const { maxGameBytes } = await import('../core/cok/archive');
      const { readGameMap } = await import('../core/cok/project');
      const project = await readGameMap(
        await this.read(path, ['.cok'], maxGameBytes),
        basename(path),
      );
      return { plan: project.plan, project };
    }
    return readDocument(JSON.parse((await this.read(path, ['.json'])).toString()));
  }
  async geo(path: string): Promise<GeoJsonOverlay> {
    return parseGeoJsonOverlay((await this.read(path)).toString(), basename(path));
  }
  async image(path: string): Promise<Buffer> {
    return this.read(path, ['.png', '.jpg', '.jpeg', '.webp']);
  }
  async preview(path: string): Promise<{ width: number; height: number; data: string }> {
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const img = await loadImage(await this.image(path));
    const ratio = Math.min(1, 1280 / Math.max(img.width, img.height));
    const canvas = createCanvas(
      Math.max(1, Math.round(img.width * ratio)),
      Math.max(1, Math.round(img.height * ratio)),
    );
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return {
      width: img.width,
      height: img.height,
      data: canvas.toDataURL('image/jpeg', 0.82).split(',')[1]!,
    };
  }
  /**
   * 展示图使用独立竖版画布，游戏描红只经过协议共用的透明绘制路径。
   * @throws 参数冲突、源文件无效、没有可见墨迹或文件写入失败时抛出错误。
   */
  async render(options: {
    file: string;
    out: string;
    mode: z.infer<typeof mode>;
    size: z.infer<typeof size>;
    layers?: z.infer<typeof selection>;
    roadsOnly?: boolean;
    sheet?: z.infer<typeof posterSheetSchema>;
    region?: import('../core/planning/analyze').Region;
    image?: string;
    geo?: string;
  }): Promise<{ path: string; bytes: number; size: number }> {
    const { createCanvas } = await import('@napi-rs/canvas');
    const { file, out, size, mode, layers: ids, image, geo, sheet } = options;
    const showcase = mode === 'showcase';
    const calibration = mode === 'calibration';
    if (mode === 'cs1' && basename(out) !== 'overlay.png') {
      throw new Error('CS1 文件名必须为 overlay.png');
    }
    if (showcase && ids) {
      throw new Error('展示总图包括所有图层，不能单选');
    }
    if (calibration && ids) {
      throw new Error('校准图包含完整对位标记，不能单选图层');
    }
    if (options.roadsOnly && sheet !== 'plan') {
      throw new Error('--roads-only 仅适用于建筑总规图');
    }
    if (options.region && sheet !== 'plan') {
      throw new Error('--region 仅适用于建筑总规图');
    }
    if (!showcase && sheet !== undefined) {
      throw new Error('sheet 仅适用于 showcase 模式');
    }
    const { project, plan } = await this.document(file);
    let height: number = size;
    if (showcase) {
      height = posterDimensions(size, sheet).height;
    }
    const canvas = createCanvas(size, height);
    const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
    if (calibration) {
      let anchors: GeoJsonOverlay | null = project?.geojson ?? null;
      if (geo) {
        anchors = await this.geo(geo);
      }
      paintCalibration(ctx, plan, size, anchors);
    } else if (showcase) {
      let bytes: Buffer | undefined;
      if (image) {
        bytes = await this.image(image);
      }
      let geojsonOverlay = project?.geojson;
      if (geo) {
        geojsonOverlay = await this.geo(geo);
      } else if (
        geojsonOverlay &&
        !image &&
        (project?.landscape?.survey?.waterMask || project?.landscape?.waterM !== undefined)
      ) {
        geojsonOverlay = {
          ...geojsonOverlay,
          polygons: geojsonOverlay.polygons.filter((p) => p.kind !== 'water'),
        };
      }
      const kind = project?.terrainMode;
      let terrainKind;
      if (isSample(kind)) {
        terrainKind = kind;
      }
      let terrainImage;
      if (sheet !== 'plan') {
        terrainImage = await background(project, size, bytes);
      }
      renderShowcasePoster(ctx, plan, {
        size,
        sheet,
        terrainImage,
        project: project ?? undefined,
        region: options.region,
        roadsOnly: options.roadsOnly,
        terrainKind,
        photo: !!image || kind === 'photo',
        geojsonOverlay,
      });
    } else {
      const layers = createDefaultLayers();
      for (const layer of Object.values(layers)) {
        Object.assign(layer, project?.layers[layer.id]);
      }
      if (ids) {
        for (const id of blueprintIds) {
          layers[id].visible = ids.includes(id);
        }
      }
      requireInk(plan, layers);
      paintConstruction(ctx, plan, layers, size);
    }
    const png = await canvas.encode('png');
    return { path: await this.save(out, png), bytes: png.length, size };
  }
}
