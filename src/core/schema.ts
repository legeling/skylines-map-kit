import { validPath } from './plan-geometry';
import { cartoFrameSchema } from './carto/reference';
import { categorySchema, librarySchema } from './model-spec';
import { surveySchema, waterSurfaceSchema } from './survey';
import { z } from 'zod';
import type { MapPlan } from '../types/planner';

const label = z.string().trim().min(1).max(1024);
const coord = z.number().min(0).max(1000);
const point = z.strictObject({ x: coord, y: coord });
const feature = { id: label, name: label, note: z.string().max(8192).optional() };
const line = z
  .array(point)
  .min(2)
  .refine((p) => p.some((q) => q.x !== p[0]?.x || q.y !== p[0]?.y), '线路长度为零');
export const groups = ['roads', 'interchanges', 'zones', 'transit', 'notes'] as const;
export const roadCurveSchema = z.enum(['fillet', 'spline']);
export const gradeSchema = z.enum(['ground', 'elevated', 'tunnel']);
export const zoneStyleSchema = z.enum(['grid', 'organic', 'waterfront', 'campus']);
export const phaseSchema = z.literal([1, 2, 3, 4]);
const target = z.number().int().nonnegative().optional();
export const interchangeKindSchema = z.enum([
  'cloverleaf',
  'trumpet',
  'stack',
  'roundabout',
  'diamond',
  'turbine',
  'parclo',
  'y_stack',
]);
export const interchangeSizeSchema = z.enum(['compact', 'standard', 'loose']);
export const transitModeSchema = z.enum([
  'bus',
  'metro',
  'train',
  'freight_rail',
  'tram',
  'ferry',
  'monorail',
  'cable_car',
  'bike_route',
]);
export const landmarkKindSchema = z.enum([
  'civic',
  'hospital',
  'police',
  'train_station',
  'freight_station',
  'airport',
  'port',
  'transit_hub',
  'park_ride',
  'power',
  'water',
  'university',
  'park_eco',
  'fire',
  'school',
  'culture',
  'recycling',
  'bus_station',
  'bus_stop',
  'taxi_stand',
  'metro_station',
  'bike_hub',
  'cemetery',
  'post_telecom',
  'sewage',
]);
export const planSchema = z
  .strictObject({
    schemaVersion: z.literal('1.0'),
    title: label,
    summary: label,
    gameVersion: z.enum(['cs1', 'cs2']),
    mapSizeKm: z.number().min(0.1).max(1000),
    officialMapId: label.optional(),
    roads: z.array(
      z.strictObject({
        ...feature,
        phase: phaseSchema.optional(),
        tier: z.enum(['highway', 'arterial', 'collector', 'local']),
        lanes: z.number().int().positive().optional(),
        curve: roadCurveSchema.optional(),
        grade: gradeSchema.optional(),
        oneway: z.boolean().optional(),
        busLane: z.boolean().optional(),
        bikeLane: z.boolean().optional(),
        pedestrian: z.boolean().optional(),
        scenic: z.boolean().optional(),
        points: line,
      }),
    ),
    interchanges: z.array(
      z.strictObject({
        ...feature,
        phase: phaseSchema.optional(),
        kind: interchangeKindSchema,
        size: interchangeSizeSchema.optional(),
        position: point,
      }),
    ),
    zones: z.array(
      z.strictObject({
        ...feature,
        districtId: label.optional(),
        category: categorySchema,
        style: zoneStyleSchema.optional(),
        phase: phaseSchema.optional(),
        targetPopulation: target,
        targetJobs: target,
        polygon: z
          .array(point)
          .min(3)
          .refine(
            (p) =>
              Math.abs(
                p.reduce((sum, a, i) => {
                  const b = p[(i + 1) % p.length]!;
                  return sum + a.x * b.y - a.y * b.x;
                }, 0),
              ) > 1e-7,
            '分区面积为零',
          ),
      }),
    ),
    transit: z.array(
      z.strictObject({
        ...feature,
        mode: transitModeSchema,
        grade: gradeSchema.optional(),
        phase: phaseSchema.optional(),
        stops: line,
      }),
    ),
    notes: z.array(
      z.strictObject({
        id: label,
        title: label,
        detail: label,
        position: point,
        phase: phaseSchema.optional(),
        severity: z.enum(['info', 'tip', 'warning']),
      }),
    ),
    landmarks: z
      .array(
        z.strictObject({
          ...feature,
          subtitle: z.string().trim().min(1).max(1024).optional(),
          kind: landmarkKindSchema,
          cluster: label.optional(),
          phase: phaseSchema.optional(),
          position: point,
        }),
      )
      .optional(),
  })
  .superRefine((plan, ctx) => {
    const ids = new Set<string>();
    for (const group of groups) {
      plan[group].forEach(({ id }, i) => {
        if (ids.has(id)) {
          ctx.addIssue({
            code: 'custom',
            message: '要素 ID 重复',
            path: [group, i, 'id'],
          });
        }
        ids.add(id);
      });
    }
    if (plan.landmarks) {
      plan.landmarks.forEach(({ id }, i) => {
        if (ids.has(id)) {
          ctx.addIssue({
            code: 'custom',
            message: '要素 ID 重复',
            path: ['landmarks', i, 'id'],
          });
        }
        ids.add(id);
      });
    }
  });
export const connectionSchema = z.strictObject({
  id: label,
  name: label,
  kind: z.enum(['road', 'rail', 'ship', 'air']),
  position: point,
});
export const connectionsSchema = z
  .array(connectionSchema)
  .max(512)
  .refine((list) => new Set(list.map((c) => c.id)).size === list.length, '外部连接 ID 重复');
export const overlay = z.strictObject({
  connections: connectionsSchema.optional(),
  sourceName: label,
  featureCount: z.number().int().nonnegative(),
  lines: z.array(
    z.strictObject({
      kind: z.enum(['road', 'water', 'boundary']),
      points: z.array(point).min(2),
      width: z.number().positive().max(1000).optional(),
    }),
  ),
  polygons: z.array(
    z.strictObject({
      kind: z.enum(['water', 'land', 'zone']),
      rings: z.array(z.array(point).min(3)).min(1),
    }),
  ),
});
// 完整测绘矢量定义，由 project.json 与 map-bundle 共用，避免交换时丢失交通分类、高架标高与建筑属性。
export const projectVectors = overlay.extend({
  lines: z.array(
    overlay.shape.lines.element.extend({
      transport: z.enum(['road', 'path', 'rail', 'navigation', 'air']).optional(),
      structure: z.enum(['elevated', 'tunnel']).optional(),
      points: z.array(point.extend({ deckM: z.number().min(-10000).max(10000).optional() })).min(2),
    }),
  ),
  polygons: z.array(
    overlay.shape.polygons.element.extend({
      building: z.enum(['low', 'mid', 'high', 'industry']).optional(),
    }),
  ),
});
// v1 分层交换仍只接受五种图纸。工作台的独立显示层由 presets 扩展。
export const blueprintIds = ['zones', 'highways', 'arterials', 'transit', 'notes'] as const;
const layerState = z.strictObject({
  visible: z.boolean(),
  opacity: z.number().min(0).max(1),
});
export const EXTRA_LAYER_DEFAULT = Object.freeze({
  visible: true,
  opacity: 1,
});
// 仅为旧工程不存在的两个键补默认值。原有八个键和未知键仍严格校验。
const projectLayers = z.strictObject({
  terrain: layerState,
  geojson: layerState,
  grid: layerState,
  zones: layerState,
  highways: layerState,
  arterials: layerState,
  transit: layerState,
  underground: layerState.default(() => ({ ...EXTRA_LAYER_DEFAULT })),
  facilities: layerState.default(() => ({ ...EXTRA_LAYER_DEFAULT })),
  notes: layerState,
});
export const mapIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/);
export const elevationSchema = z
  .strictObject({ minM: z.number(), maxM: z.number() })
  .refine(({ minM, maxM }) => minM < maxM, '高程范围无效');
export const terrainKinds = [
  'twin_rivers',
  'harbor_peninsula',
  'freight_plain',
  'lake_basin',
] as const;
const landscapeSchema = z.strictObject({
  carto: cartoFrameSchema.optional(),
  cok: z.strictObject({ kind: z.enum(['map', 'save']) }).optional(),
  waterSurface: waterSurfaceSchema.optional(),
  waterM: z.number().optional(),
  derivedPolygons: z.number().int().nonnegative().optional(),
  survey: surveySchema.optional(),
  source: z
    .strictObject({
      dataset: z.literal('SRTMGL1.003'),
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      id: mapIdSchema,
      game: z.enum(['cs1', 'cs2']),
    })
    .optional(),
  world: z
    .string()
    .startsWith('data:image/png;base64,')
    .max(46 * 1024 * 1024)
    .optional(),
  modified: z.boolean().optional(),
});
export const developmentAreasSchema = z
  .array(
    z.strictObject({
      id: label,
      name: label,
      polygon: planSchema.shape.zones.element.shape.polygon.refine(
        (points) => validPath(points, true),
        '开发边界须为简单多边形',
      ),
    }),
  )
  .refine((areas) => new Set(areas.map((a) => a.id)).size === areas.length, '开发范围 ID 重复');

export const projectSchema = z
  .strictObject({
    developmentAreas: developmentAreasSchema.optional(),
    landscape: landscapeSchema.optional(),
    mapId: mapIdSchema.optional(),
    projectName: z.string().trim().min(1).max(80).optional(),
    elevation: elevationSchema.optional(),
    projectVersion: z.literal(1),
    models: librarySchema.optional(),
    terrainMode: z.enum([...terrainKinds, 'diagram', 'photo', 'height']).optional(),
    plan: planSchema,
    layers: projectLayers,
    terrain: z
      .string()
      .max(64 * 1024 * 1024)
      .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/)
      .nullable(),
    terrainLabel: label,
    geojson: projectVectors.nullable(),
  })
  .superRefine((doc, ctx) => {
    const meta = doc.landscape;
    if (!meta) return;
    if (
      doc.terrainMode !== 'height' ||
      !doc.terrain?.startsWith('data:image/png;base64,') ||
      !doc.elevation
    )
      ctx.addIssue({
        code: 'custom',
        path: ['landscape'],
        message: '地形参数需要带高程范围的 PNG 高度图',
      });
    if (
      (meta.source && meta.source.game !== doc.plan.gameVersion) ||
      ((meta.world || meta.carto || meta.cok) && doc.plan.gameVersion !== 'cs2')
    )
      ctx.addIssue({
        code: 'custom',
        path: ['landscape'],
        message: '地形来源或外围图与游戏版本不符',
      });
    if (
      meta.waterSurface &&
      ((!meta.carto && !meta.cok && !meta.survey) ||
        !meta.derivedPolygons ||
        meta.waterM !== undefined ||
        !doc.geojson ||
        meta.derivedPolygons > doc.geojson.polygons.length ||
        doc.geojson.polygons.slice(-meta.derivedPolygons).some((poly) => poly.kind !== 'water'))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['landscape', 'waterSurface'],
        message: '水面高程需要同一图幅的 Carto 或游戏水域轮廓',
      });
    if (
      meta.waterM !== undefined &&
      doc.elevation &&
      (meta.waterM <= doc.elevation.minM || meta.waterM >= doc.elevation.maxM)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['landscape', 'waterM'],
        message: '水位须在编码高程范围内',
      });
  });
export type Project = z.infer<typeof projectSchema>;
export class PlanValidationError extends Error {}
export function extractJsonPayload(raw: string): string {
  const text = raw.trim();
  if (!text) throw new PlanValidationError('请先输入规划 JSON');
  if ((text.startsWith('{') && text.endsWith('}')) || text.startsWith('[')) return text;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1]!.trim();
  const start = text.indexOf('{'),
    end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new PlanValidationError('找不到完整的 JSON 对象');
  return text.slice(start, end + 1);
}
export function validatePlan(input: unknown): MapPlan {
  const result = planSchema.safeParse(input);
  if (!result.success)
    throw new PlanValidationError(
      result.error.issues
        .slice(0, 4)
        .map((i) => i.path.join('.') + ' ' + i.message)
        .join(' · '),
    );
  return result.data;
}
export function parseMapPlanJson(raw: string): MapPlan {
  try {
    return validatePlan(JSON.parse(extractJsonPayload(raw)));
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new PlanValidationError('JSON 语法错误，请检查截断、引号与逗号');
    throw error;
  }
}
export function readDocument(input: unknown): { plan: MapPlan; project?: Project } {
  if (input && typeof input === 'object' && 'projectVersion' in input) {
    const project = projectSchema.parse(input);
    return { plan: project.plan, project };
  }
  return { plan: validatePlan(input) };
}
