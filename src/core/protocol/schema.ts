import { z } from 'zod';
import { elevationSchema, mapIdSchema, planSchema, projectVectors } from '../schema';
import { surveySchema } from '../survey';
import { frameSchema } from './coordinates';
import { pngSide, pngPrefix } from './png';
import type { MapPlan } from '../../types/planner';

export const bundleLimit = 96 * 1024 * 1024;
export const imageSize = z.union([z.literal(2048), z.literal(4096)]);
export const paintOrder = ['zones', 'arterials', 'highways', 'transit', 'notes'] as const;
export type PaintId = (typeof paintOrder)[number];
export function occupied(plan: MapPlan, id: PaintId): boolean {
  if (id === 'highways')
    return !!plan.interchanges.length || plan.roads.some((r) => r.tier === 'highway');
  if (id === 'arterials') return plan.roads.some((r) => r.tier !== 'highway');
  return plan[id].length > 0;
}

const base = {
  protocol: z.literal('smp-bundle'),
  version: z.literal(1),
  mapId: mapIdSchema,
  frame: frameSchema,
};
const png = z
  .string()
  .max(64 * 1024 * 1024)
  .startsWith(pngPrefix);
const raster = z.strictObject({
  mode: z.enum(['height', 'photo', 'diagram']),
  elevation: elevationSchema.optional(),
  png,
});
const source = z.strictObject({
  ...base,
  kind: z.literal('map-bundle'),
  name: z.string().trim().min(1).max(1024),
  raster: raster.nullable(),
  vectors: projectVectors.nullable(),
  survey: surveySchema.optional(),
});
const sheet = z.strictObject({
  id: z.enum(paintOrder),
  opacity: z.number().positive().max(1),
  png,
});
const target = z.strictObject({
  ...base,
  kind: z.literal('overlay-bundle'),
  size: imageSize,
  plan: planSchema,
  layers: z.array(sheet).min(1).max(paintOrder.length),
});
function validPng(url: string, size?: number): boolean {
  try {
    const side = pngSide(url, size !== undefined);
    return !size || size === side;
  } catch {
    return false;
  }
}
export const mapBundleSchema = source.superRefine((doc, ctx) => {
  const { raster, vectors } = doc;
  if (raster && !validPng(raster.png))
    ctx.addIssue({
      code: 'custom',
      path: ['raster', 'png'],
      message: '需要完整的方形 PNG，边长上限 8192',
    });
  if (raster?.elevation && raster.mode !== 'height')
    ctx.addIssue({ code: 'custom', message: '只有高度图能指定高程范围' });
  const count = vectors
    ? vectors.lines.length + vectors.polygons.length + (vectors.connections?.length ?? 0)
    : 0;
  vectors?.lines.forEach(({ points }, i) => {
    const first = points[0]!;
    if (points.every((p) => p.x === first.x && p.y === first.y))
      ctx.addIssue({
        code: 'custom',
        path: ['vectors', 'lines', i, 'points'],
        message: '矢量线长度为零',
      });
  });
  vectors?.polygons.forEach(({ rings }, i) => {
    rings.forEach((ring, j) => {
      const area = ring.reduce((sum, p, k) => {
        const q = ring[(k + 1) % ring.length]!;
        return sum + p.x * q.y - q.x * p.y;
      }, 0);
      if (Math.abs(area) <= 1e-7)
        ctx.addIssue({
          code: 'custom',
          path: ['vectors', 'polygons', i, 'rings', j],
          message: '矢量面环面积为零',
        });
    });
  });
  if (!raster && !count) ctx.addIssue({ code: 'custom', message: '请先导入地图底图或有效矢量' });
  if (vectors && vectors.featureCount !== count)
    ctx.addIssue({ code: 'custom', message: '矢量计数不一致' });
});
export const overlayBundleSchema = target.superRefine((doc, ctx) => {
  const { plan, frame, layers } = doc;
  if (plan.gameVersion !== frame.game || plan.mapSizeKm !== frame.spanM / 1000) {
    ctx.addIssue({ code: 'custom', message: '蓝图与目标游戏图幅不匹配' });
  }

  let prevOrder = -1;
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    const order = paintOrder.indexOf(layer.id);
    if (order <= prevOrder || !occupied(plan, layer.id)) {
      ctx.addIssue({ code: 'custom', message: '图层缺失、重复、乱序或与蓝图不符' });
      break;
    }
    prevOrder = order;
  }

  layers.forEach((l, i) => {
    if (!validPng(l.png, doc.size)) {
      ctx.addIssue({
        code: 'custom',
        path: ['layers', i, 'png'],
        message: 'PNG 尺寸、校验或透明通道不符合协议',
      });
    }
  });
});
export const bundleSchema = z.discriminatedUnion('kind', [mapBundleSchema, overlayBundleSchema]);
export type MapBundle = z.infer<typeof mapBundleSchema>;
export type OverlayBundle = z.infer<typeof overlayBundleSchema>;
export type Bundle = z.infer<typeof bundleSchema>;
export type Size = z.infer<typeof imageSize>;
export function bundleJsonSchema(): ReturnType<typeof bundleSchema.toJSONSchema> {
  return z.toJSONSchema(bundleSchema);
}
