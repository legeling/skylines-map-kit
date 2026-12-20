import { z } from 'zod';

export const categorySchema = z.enum([
  'residential_low',
  'residential_medium',
  'residential_high',
  'mixed_use',
  'commercial',
  'office',
  'industrial',
  'agriculture',
  'forestry',
  'ore',
  'oil',
  'airport',
  'port',
  'rail_hub',
  'university',
  'power',
  'water_supply',
  'sewage',
  'park',
]);
export const modelOptions = z.strictObject({
  category: categorySchema,
  zoneId: z.string().trim().min(1).max(1024).optional(),
  placement: z.enum(['landmark', 'all']).default('landmark'),
  finish: z.enum(['original', 'white']).default('original'),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
});
export const modelLimit = 8 * 1024 * 1024;
export const libraryLimit = 24 * 1024 * 1024;
export const modelRecord = modelOptions.extend({
  name: z.string().trim().min(1).max(255),
  glb: z
    .string()
    .min(28)
    .max(Math.ceil(modelLimit / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+=*$/),
});
export type ModelRecord = z.output<typeof modelRecord>;
export type ModelOptions = z.input<typeof modelOptions>;
export function modelKey(rule: ModelOptions): string {
  return rule.zoneId ? rule.category + '/' + rule.zoneId : rule.category;
}
export const librarySchema = z
  .array(modelRecord)
  .max(24)
  .refine(
    (entries) => new Set(entries.map(modelKey)).size === entries.length,
    '同一目标只能绑定一个模型',
  )
  .refine(
    (entries) => entries.reduce((n, e) => n + e.glb.length, 0) <= (libraryLimit * 4) / 3 + 64,
    '模型合计不能超过 24 MiB',
  );
