import { readFile, writeFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { decodeHeight } from '../src/core/terrain/height-png';
import { shade } from '../src/core/terrain/shading';
import { localRange } from '../src/core/terrain/grid';
import { createCanvas, loadImage, ImageData } from '@napi-rs/canvas';
import { z } from 'zod';
import { createDefaultLayers } from '../src/core/presets';
import { renderBlueprint, fullLayers, requireInk } from '../src/core/renderer';
import { readDocument, validatePlan, groups, blueprintIds } from '../src/core/schema';
import { parseGeoJsonOverlay } from '../src/core/geojson-parser';
import type { MapPlan, GeoJsonOverlay } from '../src/types/planner';

export const mode = z.enum(['cs2', 'cs1', 'showcase']);
export const size = z.union([z.literal(2048), z.literal(4096)]);
export const selection = z.array(z.enum(blueprintIds)).min(1);
export const patch = z.strictObject({
  group: z.enum(groups),
  id: z.string().min(1),
  changes: z.record(z.string(), z.unknown()).optional(),
  action: z.enum(['add', 'update', 'remove']),
});
export function revise(plan: MapPlan, ops: z.infer<typeof patch>[]): MapPlan {
  const copy = structuredClone(plan);
  for (const { action, id, changes, group } of ops) {
    const rows = copy[group],
      index = rows.findIndex((f) => f.id === id);
    if ((action === 'add') === (index !== -1)) throw new Error('要素 ID 不存在或新增时重复: ' + id);
    if (action === 'remove') {
      if (changes) throw new Error('删除时不能附带 changes');
      rows.splice(index, 1);
      continue;
    }
    if (!changes || 'id' in changes || !Object.keys(changes).length)
      throw new Error('changes 必须有内容且不能包含 id');
    const row = { ...rows[index], ...changes, id };
    Object.assign(rows, { [index < 0 ? rows.length : index]: row });
  }
  return validatePlan(copy);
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
      const { maxGameBytes } = await import('../src/core/cok/archive');
      const { readGameMap } = await import('../src/core/cok/project');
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
  async render(options: {
    file: string;
    out: string;
    mode: z.infer<typeof mode>;
    size: z.infer<typeof size>;
    layers?: z.infer<typeof selection>;
    image?: string;
    geo?: string;
  }): Promise<{ path: string; bytes: number; size: number }> {
    const { file, out, size, mode, layers: ids, image, geo } = options;
    if (mode === 'cs1' && basename(out) !== 'overlay.png')
      throw new Error('CS1 文件名必须为 overlay.png');
    const { project, plan } = await this.document(file);
    const layers = createDefaultLayers();
    const showcase = mode === 'showcase';
    if (showcase && ids) throw new Error('展示总图包括所有图层，不能单选');
    for (const layer of Object.values(layers)) Object.assign(layer, project?.layers[layer.id]);
    if (ids) for (const id of blueprintIds) layers[id].visible = ids.includes(id);
    if (!showcase) requireInk(plan, layers);
    const bytes =
      showcase &&
      (image
        ? await this.image(image)
        : project?.terrain
          ? Buffer.from(project.terrain.split(',')[1]!, 'base64')
          : null);
    const terrain = await (async () => {
      if (!bytes) return null;
      if (!image && project?.terrainMode === 'height' && (project.elevation || project.landscape)) {
        const relief = {
          ...decodeHeight(bytes),
          ...(project.elevation ?? localRange(project.plan.gameVersion)),
          waterM: project.landscape?.waterM,
        };
        const n = Math.min(size, 2048);
        const drawing = createCanvas(n, n);
        drawing
          .getContext('2d')
          .putImageData(
            new ImageData(shade(relief, { side: n, spanM: plan.mapSizeKm * 1000 }), n, n),
            0,
            0,
          );
        return drawing;
      }
      return loadImage(bytes);
    })();
    const canvas = createCanvas(size, size);
    // Skia implements the Canvas 2D drawing subset used by the shared renderer.
    renderBlueprint(canvas.getContext('2d') as unknown as CanvasRenderingContext2D, plan, {
      size,
      layers: showcase ? fullLayers(layers) : layers,
      terrainImage: terrain as unknown as HTMLImageElement | null,
      geojsonOverlay: showcase ? (geo ? await this.geo(geo) : (project?.geojson ?? null)) : null,
      transparentBackground: !showcase,
      includeLegend: showcase,
      includeAuthorBadge: showcase,
      selectedItem: null,
      draftPoints: [],
      showControlHandles: false,
    });
    const png = await canvas.encode('png');
    return { path: await this.save(out, png), bytes: png.length, size };
  }
}
