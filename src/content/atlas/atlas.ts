import { z } from 'zod';
import { blankPlan, newProject } from '../../core/projects';
import {
  projectSchema,
  planSchema,
  overlay,
  elevationSchema,
  type Project,
} from '../../core/schema';
import { pngURL, scanPng, crc32 } from '../../core/protocol/png';
import { SPAN_M } from '../../core/protocol/coordinates';
import type { Location } from './locations';

export const surveySchema = z.strictObject({
  id: z.string(),
  plan: planSchema,
  elevation: elevationSchema,
  waterM: z.number(),
  vectors: overlay,
  stats: z.strictObject({
    highest: z.number(),
    waterPct: z.number().min(0).max(100),
    gentlePct: z.number().min(0).max(100),
  }),
  sources: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
  files: z.record(z.string(), z.string().regex(/^[0-9a-f]{8}$/)),
});
export type Survey = z.output<typeof surveySchema>;
export type StartStyle = 'full' | 'roads' | 'terrain';
export function withStyle(p: Project, how: StartStyle): Project {
  if (how === 'full') return p;
  const name = p.plan.title + (how === 'terrain' ? ' · 纯地形' : ' · 交通骨架');
  const plan =
    how === 'terrain'
      ? blankPlan(p.plan.gameVersion, name)
      : { ...p.plan, title: name, zones: [], notes: [] };
  return { ...p, plan, projectName: name };
}
export function readSurvey(place: Location, input: unknown): Survey {
  const survey = surveySchema.parse(input);
  if (
    survey.id !== place.id ||
    survey.plan.gameVersion !== place.game ||
    survey.plan.mapSizeKm * 1000 !== SPAN_M[place.game] ||
    survey.waterM !== place.water
  )
    throw new Error('地图与目录中的图幅或水位不符，请刷新页面');
  return survey;
}

export function assemble(
  place: Location,
  survey: Survey,
  terrain: Uint8Array,
  world?: Uint8Array,
  how: StartStyle = 'full',
): Project {
  const { game, id, lat, lon, city, subtitle } = place;
  if ((game === 'cs2') !== Boolean(world)) throw new Error('外围图与地图版本不符');
  function verified(file: string, bytes: Uint8Array): string {
    const side = scanPng(bytes);
    if (
      side !== (file === 'world.png' ? 1024 : game === 'cs2' ? 512 : 720) ||
      bytes[24] !== 16 ||
      bytes[25] !== 0 ||
      crc32(bytes).toString(16).padStart(8, '0') !== survey.files[file]
    )
      throw new Error('地图资源与目录不匹配，请刷新或重新下载');
    return pngURL(bytes);
  }
  const doc = newProject(
    game,
    city + ' · ' + subtitle + '（SRTM 地形）',
    verified('height.png', terrain),
    'height',
    survey.vectors,
    'srtm-' + id,
  );
  doc.projectName = survey.plan.title;
  doc.elevation = survey.elevation;
  doc.landscape = {
    source: { id, lat, lon, game, dataset: 'SRTMGL1.003' },
    waterM: survey.waterM,
    world: world ? verified('world.png', world) : undefined,
  };
  doc.layers.terrain.opacity = 1;
  doc.layers.geojson.opacity = 0.78;
  doc.layers.grid.opacity = 0.26;
  doc.plan = survey.plan;
  return projectSchema.parse(withStyle(doc, how));
}
export const asset = (place: Location, file: string): string => './maps/' + place.id + '/' + file;
async function get(place: Location, file: string): Promise<Response> {
  const res = await fetch(asset(place, file));
  if (!res.ok) throw new Error('未能读取 ' + place.city + ' 地图文件，请检查本地站点是否完整');
  return res;
}
export async function loadSurvey(place: Location): Promise<Survey> {
  return readSurvey(place, await (await get(place, 'survey.json')).json());
}
export async function atlasProject(
  place: Location,
  how: StartStyle = 'full',
  current?: Survey,
): Promise<Project> {
  const load = async (file: string): Promise<Uint8Array<ArrayBuffer>> =>
    new Uint8Array(await (await get(place, file)).arrayBuffer());
  const [meta, inner, outer] = await Promise.all([
    current?.id === place.id ? current : loadSurvey(place),
    load('height.png'),
    place.game === 'cs2' ? load('world.png') : undefined,
  ]);
  return assemble(place, meta, inner, outer, how);
}
