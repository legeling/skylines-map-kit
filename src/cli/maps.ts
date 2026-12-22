import { z } from 'zod';
import { officialMaps } from '../content/atlas/official';
import { sheetCaption } from '../content/game-maps/sheets';
import { SAMPLE_PRESETS } from '../core/presets';
import { type Manifest, buildKit, kitLimit, readKit } from '../core/terrain/package';
import { kitOverlay } from '../core/terrain/ink';
import type { RasterIO } from '../core/protocol/exchange';
import type { Files } from './files';
import type { Project } from '../core/schema';

interface CatalogItem {
  id: string;
  label: string;
  title: string;
  game: Project['plan']['gameVersion'];
  heightmap: boolean;
  source?: string;
  tag?: string;
}
/**
 * 列出教学案例和官方地图参考图，均不附带游戏实测高程。
 * @throws 无。
 */
export function catalog(): CatalogItem[] {
  return [
    ...SAMPLE_PRESETS.map(({ id, label, plan }) => ({
      id,
      label,
      title: plan.title,
      game: plan.gameVersion,
      heightmap: false,
    })),
    ...officialMaps.map((m) => ({
      id: m.id,
      label: m.label,
      title: m.name + ' · ' + sheetCaption(m),
      game: m.game,
      tag: m.pack,
      heightmap: false,
      source: '游戏选图参考 · 未校准',
    })),
  ];
}
export const mapOptions = z.strictObject({
  file: z.string().min(1),
  out: z.string().min(1),
  mode: z.enum(['kit', 'height', 'world', 'restore']).default('kit'),
});
export async function mapAction(
  files: Files,
  io: RasterIO,
  opts: z.input<typeof mapOptions>,
): Promise<{ path: string; bytes?: number; manifest: Manifest }> {
  const { file, out, mode } = mapOptions.parse(opts);
  if (mode === 'restore') {
    const { doc, manifest } = readKit(await files.read(file, ['.zip'], kitLimit));
    return { path: await files.save(out, doc), manifest };
  }
  const { project } = await files.document(file);
  if (!project) throw new Error('需要带地形的工程 JSON');
  const { bytes, manifest } = buildKit(
    project,
    mode,
    mode === 'kit' ? kitOverlay(project, io) : undefined,
  );
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const path = mode === 'kit' ? await files.saveKit(out, buffer) : await files.save(out, buffer);
  return { path, bytes: bytes.length, manifest };
}
