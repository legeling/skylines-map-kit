import { z } from 'zod';
import {
  generateDistricts,
  generateDistrictsSchema,
  generateLocalStreets,
  type DistrictResult,
} from '../core/planning';
import { validatePlan } from '../core/schema';
import type { Files } from './files';
import { planningProject } from './review';

const pathSchema = z.string().min(1);

export const promptSpec = z.strictObject({
  gameVersion: z.enum(['cs2', 'cs1']).default('cs2'),
  style: z
    .enum(['balanced', 'transit_first', 'grid_metro', 'scenic_clusters'])
    .default('balanced'),
  terrainSummary: z.string().default(''),
  windDirection: z.string().default('未知'),
  extraConstraints: z.string().default(''),
});

const streetInput = z.strictObject({
  file: pathSchema,
  out: pathSchema,
  minimumLength: z.number().positive().optional(),
  replaceExisting: z.boolean().optional(),
});

const generationInput = generateDistrictsSchema
  .partial({ seeds: true })
  .extend({
    file: pathSchema,
    out: pathSchema,
    seedsFile: pathSchema.optional(),
  })
  .refine(
    (value) => Boolean(value.seeds) !== Boolean(value.seedsFile),
    '请提供 seeds 或 seedsFile，二选一',
  );

/**
 * 为工程生成真实街坊支路。仅替换校验后的规划，完整保留测绘数据与底图。
 * @throws 输入参数、工程或路网无效、目标已存在或文件越界时抛出错误。
 */
export async function saveStreets(
  files: Files,
  args: z.infer<typeof streetInput>,
): Promise<{
  path: string;
  stats: ReturnType<typeof generateLocalStreets>['stats'];
}> {
  const { file, out, ...options } = streetInput.parse(args);
  const project = await planningProject(files, file);
  const { updatedPlan, stats } = generateLocalStreets(project, options);
  const output = await files.save(out, {
    ...project,
    plan: validatePlan(updatedPlan),
  });
  return {
    path: output,
    stats,
  };
}

/**
 * 为工程生成共边功能分区。种子文件可为数组或含 seeds 的完整选项对象。
 * 显式参数优先于文件选项，保留全部工程元数据，只更新校验后的方案。
 * @throws 种子来源冲突、文件越界、生成失败或目标文件已存在时抛出错误。
 */
export async function saveDistricts(
  files: Files,
  input: z.infer<typeof generationInput>,
): Promise<{ path: string; stats: DistrictResult['stats'] }> {
  const { file, out, seedsFile, seeds, ...overrides } = generationInput.parse(input);
  let config: unknown = { seeds };
  if (seedsFile) {
    const payload: unknown = JSON.parse((await files.read(seedsFile, ['.json'])).toString());
    config = payload;
    if (Array.isArray(payload)) {
      config = { seeds: payload };
    }
  }
  const options = generateDistrictsSchema.parse(config);
  const project = await planningProject(files, file);
  const developmentAreas =
    overrides.developmentAreas ?? options.developmentAreas ?? project.developmentAreas;
  const { updatedPlan, stats } = generateDistricts(project, {
    ...options,
    ...overrides,
  });
  const output = await files.save(out, {
    ...project,
    developmentAreas,
    plan: updatedPlan,
  });
  return {
    path: output,
    stats,
  };
}
