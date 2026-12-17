import { cartoFrameSchema } from './carto/reference';
import { categorySchema, librarySchema } from './model-spec';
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
export const planSchema = z
  .strictObject({
    schemaVersion: z.literal('1.0'),
    title: label,
    summary: label,
    gameVersion: z.enum(['cs1', 'cs2']),
    mapSizeKm: z.number().min(0.1).max(1000),
    roads: z.array(
      z.strictObject({
        ...feature,
        tier: z.enum(['highway', 'arterial', 'collector']),
        lanes: z.number().int().positive().optional(),
        points: line,
      }),
    ),
    interchanges: z.array(
      z.strictObject({
        ...feature,
        kind: z.enum(['cloverleaf', 'trumpet', 'stack', 'roundabout', 'diamond']),
        position: point,
      }),
    ),
    zones: z.array(
      z.strictObject({
        ...feature,
        category: categorySchema,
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
        mode: z.enum(['metro', 'train', 'tram', 'ferry']),
        stops: line,
      }),
    ),
    notes: z.array(
      z.strictObject({
        id: label,
        title: label,
        detail: label,
        position: point,
        severity: z.enum(['info', 'tip', 'warning']),
      }),
    ),
  })
  .superRefine((plan, ctx) => {
    const ids = new Set<string>();
    for (const group of groups)
      plan[group].forEach(({ id }, i) => {
        if (ids.has(id))
          ctx.addIssue({ code: 'custom', message: '要素 ID 重复', path: [group, i, 'id'] });
        ids.add(id);
      });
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
// Carto's transport and building attributes are project metadata. V1 stays geometry-only.
const projectVectors = overlay.extend({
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
export const blueprintIds = ['zones', 'highways', 'arterials', 'transit', 'notes'] as const;
const layerIds = ['terrain', 'geojson', 'grid', ...blueprintIds] as const;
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
  waterSurface: z
    .strictObject({
      side: z.number().int().min(2).max(256),
      levels: z.array(z.number().nullable()).max(256 * 256),
    })
    .refine(({ side, levels }) => levels.length === side * side, '水面高程样本数量与图幅不符')
    .optional(),
  waterM: z.number().optional(),
  derivedPolygons: z.number().int().nonnegative().optional(),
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
export const projectSchema = z
  .strictObject({
    landscape: landscapeSchema.optional(),
    mapId: mapIdSchema.optional(),
    projectName: z.string().trim().min(1).max(80).optional(),
    elevation: elevationSchema.optional(),
    projectVersion: z.literal(1),
    models: librarySchema.optional(),
    terrainMode: z.enum([...terrainKinds, 'diagram', 'photo', 'height']).optional(),
    plan: planSchema,
    layers: z.record(
      z.enum(layerIds),
      z.strictObject({ visible: z.boolean(), opacity: z.number().min(0).max(1) }),
    ),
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
      ((!meta.carto && !meta.cok) ||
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
