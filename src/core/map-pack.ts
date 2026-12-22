import { z } from 'zod';
import { newProject } from './projects';
import { GAME_GRID } from './scale';
import {
  elevationSchema,
  mapIdSchema,
  projectSchema,
  projectVectors,
  type Project,
} from './schema';
import { resourceSurveySchema, tileSurveySchema, windSurveySchema } from './survey';

const PACK = Object.freeze({
  percent: 100,
  digest: /^[0-9a-f]{64}$/,
});

const label = z.string().trim().min(1);
const localized = z.strictObject({
  en: label,
  zh: label,
});
const count = z.int().nonnegative();
const digest = z.string().regex(PACK.digest);
const catalogSchema = z.strictObject({
  id: mapIdSchema,
  officialKey: mapIdSchema,
  game: z.enum(['cs2', 'cs1']),
  kind: z.enum(['official', 'community']),
  names: localized,
  pack: localized,
  terrainTags: z.array(label).readonly(),
  buildablePercent: z.number().min(0).max(PACK.percent).optional(),
  spanM: z.number().positive(),
  elevation: elevationSchema.safeExtend({
    waterM: z.number().optional(),
    sourceSide: z.int().positive(),
    heightSide: z.int().positive(),
  }),
  fingerprint: digest,
  terrainFingerprint: digest,
  roadsCount: count,
  railCount: count,
  connectionsCount: count,
  startTiles: tileSurveySchema.shape.startTiles,
  totalTiles: tileSurveySchema.shape.total.optional(),
  assets: z.strictObject({
    thumb: label,
    relief: label,
    height: label,
    meta: label,
    hash: label,
  }),
});

/** 每张地图的完整元数据。矢量保留交通分类、桥隧标高和外部连接。 */
export const realMapMetaSchema = catalogSchema.extend({
  geojson: projectVectors,
  wind: windSurveySchema.optional(),
  resources: resourceSurveySchema.optional(),
});
export type RealMapMeta = z.infer<typeof realMapMetaSchema>;

/** 目录只携带检索字段和资产引用，bytes 是四个文件的字节总数。 */
export const realMapManifestEntrySchema = catalogSchema.extend({
  bytes: count,
});
export type RealMapManifestEntry = z.infer<typeof realMapManifestEntrySchema>;

export const realMapManifestSchema = z
  .strictObject({
    maps: z.array(realMapManifestEntrySchema),
    totalBytes: count,
  })
  .refine(({ maps }) => new Set(maps.map((map) => map.id)).size === maps.length, '地图 ID 重复')
  .refine(
    ({ maps, totalBytes }) => maps.reduce((sum, map) => sum + map.bytes, 0) === totalBytes,
    '目录总字节数与地图包不符',
  );
export type RealMapManifest = z.infer<typeof realMapManifestSchema>;

/**
 * 组装带原版矢量的工程。现有 Project 只允许一张栅格，默认显示建筑底图；
 * 选择 height 时使用真实高度 PNG 和与其配套的勘测数据。
 * @throws 元数据、所选图像或工程不符合契约时抛出校验错误。
 */
export function assembleRealMapProject(
  meta: RealMapMeta,
  reliefDataUrl: string,
  heightPngDataUrl: string,
  locale: 'zh' | 'en' = 'zh',
  mode: 'photo' | 'height' = 'photo',
): Project {
  const map = realMapMetaSchema.parse(meta);
  const { minM, maxM, waterM } = map.elevation;
  let terrain = reliefDataUrl;
  if (mode === 'height') {
    terrain = heightPngDataUrl;
  }
  const project = newProject(map.game, map.names[locale], terrain, mode, map.geojson, map.id);
  project.plan.officialMapId = map.id;
  project.plan.mapSizeKm = map.spanM / GAME_GRID.metresPerKm;
  project.elevation = {
    minM,
    maxM,
  };

  if (mode === 'height') {
    const gridSide = GAME_GRID.tileGrid[map.game];
    project.landscape = {
      waterM,
      survey: {
        seaLevelM: waterM,
        wind: map.wind,
        resources: map.resources,
        tiles: {
          gridSide,
          total: map.totalTiles ?? gridSide ** 2,
          startTiles: map.startTiles,
        },
      },
    };
  }
  return projectSchema.parse(project);
}
