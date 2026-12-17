import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { assemble, readSurvey } from '../src/content/atlas/atlas';
import { officialMaps } from '../src/content/atlas/official';
import { sheetCaption } from '../src/content/game-maps/sheets';
import { locations, type Location } from '../src/content/atlas/locations';
import { SAMPLE_PRESETS } from '../src/core/presets';
import { type Manifest, buildKit, kitLimit, readKit } from '../src/core/terrain/package';
import { kitOverlay } from '../src/core/terrain/ink';
import type { RasterIO } from '../src/core/protocol/exchange';
import type { Files } from './files';
import type { Project } from '../src/core/schema';

interface CatalogItem {
  id: string;
  label: string;
  title: string;
  game: Project['plan']['gameVersion'];
  heightmap: boolean;
  source?: string;
  tag?: string;
  world?: boolean;
}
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
    ...locations.map((p) => ({
      id: p.id,
      label: p.city,
      title: p.city + ' · ' + p.subtitle,
      game: p.game,
      tag: p.tag,
      heightmap: true,
      source: 'SRTMGL1.003',
      world: p.game === 'cs2',
    })),
  ];
}
export function loadAtlas(place: Location, empty = false): Project {
  const get = (file: string): Buffer =>
    readFileSync(new URL('../public/maps/' + place.id + '/' + file, import.meta.url));
  const survey = readSurvey(place, JSON.parse(get('survey.json').toString()));
  return assemble(
    place,
    survey,
    get('height.png'),
    place.game === 'cs2' ? get('world.png') : undefined,
    empty ? 'terrain' : 'full',
  );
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
