import { z } from 'zod';

const SURVEY_CONSTANTS = Object.freeze({
  MIN_MASK_SIDE: 2,
  MAX_MASK_SIDE: 4096,
  MAX_MASK_BASE64_LENGTH: 4 * 1024 * 1024,
  MIN_SURFACE_SIDE: 2,
  MAX_SURFACE_SIDE: 256,
  MIN_WIND_SIDE: 2,
  MAX_WIND_SIDE: 64,
  MIN_RESOURCE_SIDE: 2,
  MAX_RESOURCE_SIDE: 256,
  MAX_RESOURCE_BASE64_LENGTH: 256 * 1024,
  BITS_PER_BYTE: 8,
  WIND_CALM_THRESHOLD: 0.02,
  COMPASS_SECTORS: 8,
  DEGREES_PER_CIRCLE: 360,
});

const COMPASS_LABELS = Object.freeze([
  '东',
  '东北',
  '北',
  '西北',
  '西',
  '西南',
  '南',
  '东南',
] as const);

const BASE64_PATTERN = /^[A-Za-z0-9+/]+=*$/;

/**
 * 河湖多级水面高程预览网格 Schema（如 256x256）。
 */
export const waterSurfaceSchema = z
  .strictObject({
    side: z
      .number()
      .int()
      .min(SURVEY_CONSTANTS.MIN_SURFACE_SIDE)
      .max(SURVEY_CONSTANTS.MAX_SURFACE_SIDE),
    levels: z
      .array(z.number().nullable())
      .max(SURVEY_CONSTANTS.MAX_SURFACE_SIDE * SURVEY_CONSTANTS.MAX_SURFACE_SIDE),
  })
  .refine(({ side, levels }) => levels.length === side * side, '水面高程样本数量与图幅不符');

/**
 * 原始高精度 1-bit 水域掩膜 Schema（行主序、西北为起点，与高度图同坐标方向）。
 */
export const waterMaskSchema = z
  .strictObject({
    side: z.number().int().min(SURVEY_CONSTANTS.MIN_MASK_SIDE).max(SURVEY_CONSTANTS.MAX_MASK_SIDE),
    bits: z.string().min(1).max(SURVEY_CONSTANTS.MAX_MASK_BASE64_LENGTH).regex(BASE64_PATTERN),
  })
  .refine(({ side, bits }) => {
    const expectedBytes = Math.ceil((side * side) / SURVEY_CONSTANTS.BITS_PER_BYTE);
    const decodedBytes = estimateBase64Bytes(bits);
    return decodedBytes === expectedBytes;
  }, '水域掩膜位图长度与尺寸不符');

/**
 * 地图风场摘要与低分辨率风向矢量网格 Schema（+X 为东、+Z 为北）。
 */
export const windSurveySchema = z
  .strictObject({
    side: z.number().int().min(SURVEY_CONSTANTS.MIN_WIND_SIDE).max(SURVEY_CONSTANTS.MAX_WIND_SIDE),
    meanX: z.number(),
    meanZ: z.number(),
    prevailingFrom: z.string().trim().min(1).max(32),
    prevailingTo: z.string().trim().min(1).max(32),
    samples: z
      .array(z.number())
      .max(SURVEY_CONSTANTS.MAX_WIND_SIDE * SURVEY_CONSTANTS.MAX_WIND_SIDE * 2),
  })
  .refine(({ side, samples }) => samples.length === side * side * 2, '风场样本数量与尺寸不符');

/**
 * 地图自然资源分布栅格（每格 0..255 量化强度）与可选总量摘要 Schema。
 */
export const resourceSurveySchema = z
  .strictObject({
    side: z
      .number()
      .int()
      .min(SURVEY_CONSTANTS.MIN_RESOURCE_SIDE)
      .max(SURVEY_CONSTANTS.MAX_RESOURCE_SIDE),
    fertile: z
      .string()
      .min(1)
      .max(SURVEY_CONSTANTS.MAX_RESOURCE_BASE64_LENGTH)
      .regex(BASE64_PATTERN)
      .optional(),
    ore: z
      .string()
      .min(1)
      .max(SURVEY_CONSTANTS.MAX_RESOURCE_BASE64_LENGTH)
      .regex(BASE64_PATTERN)
      .optional(),
    oil: z
      .string()
      .min(1)
      .max(SURVEY_CONSTANTS.MAX_RESOURCE_BASE64_LENGTH)
      .regex(BASE64_PATTERN)
      .optional(),
    fish: z
      .string()
      .min(1)
      .max(SURVEY_CONSTANTS.MAX_RESOURCE_BASE64_LENGTH)
      .regex(BASE64_PATTERN)
      .optional(),
    totals: z
      .strictObject({
        fertile: z.number().nonnegative().optional(),
        forest: z.number().nonnegative().optional(),
        oil: z.number().nonnegative().optional(),
        ore: z.number().nonnegative().optional(),
        fish: z.number().nonnegative().optional(),
      })
      .optional(),
  })
  .superRefine((res, ctx) => {
    const expectedBytes = res.side * res.side;
    const channels = ['fertile', 'ore', 'oil', 'fish'] as const;

    for (const channel of channels) {
      const encoded = res[channel];
      if (!encoded) {
        continue;
      }
      if (estimateBase64Bytes(encoded) !== expectedBytes) {
        ctx.addIssue({
          code: 'custom',
          path: [channel],
          message: '自然资源栅格长度与尺寸不符',
        });
      }
    }
  });

/**
 * 地图可建地块格网信息 Schema（例如 CS2 23x23 = 529 格，CS1 9x9 = 81 格）。
 */
export const tileSurveySchema = z.strictObject({
  gridSide: z.number().int().min(1).max(64),
  total: z.number().int().positive().max(4096),
  vanillaLimit: z.number().int().positive().max(4096).optional(),
  startTiles: z
    .array(
      z.strictObject({
        col: z.number().int().nonnegative().max(63),
        row: z.number().int().nonnegative().max(63),
      }),
    )
    .max(64)
    .optional(),
  startRegion: z
    .strictObject({
      minX: z.number().min(0).max(1000),
      minY: z.number().min(0).max(1000),
      maxX: z.number().min(0).max(1000),
      maxY: z.number().min(0).max(1000),
    })
    .optional(),
});

/**
 * 地图勘测数据来源与通道可用性 Schema。
 */
export const surveySourceSchema = z.strictObject({
  method: z.enum(['cok-offline', 'cs2-mod', 'cs1-mod', 'carto', 'manual']),
  gameVersionLabel: z.string().trim().min(1).max(64).optional(),
  theme: z.string().trim().min(1).max(64).optional(),
  buildableAreaPct: z.number().min(0).max(100).optional(),
  available: z.strictObject({
    elevation: z.boolean(),
    waterMask: z.boolean(),
    wind: z.boolean(),
    resources: z.boolean(),
    connections: z.boolean(),
  }),
});

/**
 * 完整地图勘测数据 Schema，由 map-bundle 与 project.json 共享。
 */
export const surveySchema = z.strictObject({
  waterMask: waterMaskSchema.optional(),
  seaLevelM: z.number().optional(),
  waterSurface: waterSurfaceSchema.optional(),
  wind: windSurveySchema.optional(),
  resources: resourceSurveySchema.optional(),
  tiles: tileSurveySchema.optional(),
  source: surveySourceSchema.optional(),
});

export type WaterMaskSurvey = z.infer<typeof waterMaskSchema>;
export type WindSurvey = z.infer<typeof windSurveySchema>;
export type ResourceSurvey = z.infer<typeof resourceSurveySchema>;
export type TileSurvey = z.infer<typeof tileSurveySchema>;
export type SurveySource = z.infer<typeof surveySourceSchema>;
export type MapSurvey = z.infer<typeof surveySchema>;

function estimateBase64Bytes(encoded: string): number {
  const len = encoded.length;
  if (len === 0 || len % 4 !== 0) {
    return -1;
  }

  let padding = 0;
  if (encoded.endsWith('==')) {
    padding = 2;
  } else if (encoded.endsWith('=')) {
    padding = 1;
  }

  return (len / 4) * 3 - padding;
}

/**
 * 将字节数组编码为标准 Base64 字符串（使用标准 btoa，同时兼容浏览器与 Node 22）。
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    chunks.push(String.fromCharCode(...chunk));
  }
  return btoa(chunks.join(''));
}

/**
 * 将标准 Base64 字符串解码为 Uint8Array（使用标准 atob，同时兼容浏览器与 Node 22）。
 */
export function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * 将布尔/0-1 水域格网打包为紧凑的 1-bit 水域掩膜（2048x2048 仅约 0.5 MiB）。
 *
 * @throws 当样本数量不等于 side * side 时抛出错误
 */
export function encodeWaterMask(side: number, wetCells: Uint8Array): WaterMaskSurvey {
  const total = side * side;
  if (
    !Number.isInteger(side) ||
    side < SURVEY_CONSTANTS.MIN_MASK_SIDE ||
    wetCells.length !== total
  ) {
    throw new Error('水域掩膜尺寸与样本数不匹配');
  }

  const packed = new Uint8Array(Math.ceil(total / SURVEY_CONSTANTS.BITS_PER_BYTE));
  for (let i = 0; i < total; i++) {
    if (wetCells[i] !== 0) {
      const byteIndex = i >> 3;
      const bitIndex = i & 7;
      packed[byteIndex] = packed[byteIndex]! | (1 << bitIndex);
    }
  }

  return {
    side,
    bits: bytesToBase64(packed),
  };
}

/**
 * 将 1-bit 水域掩膜解包为 0/1 Uint8Array，可直接供地形分析 Relief.waterMask 使用。
 *
 * @throws 当掩膜数据长度不完整时抛出错误
 */
export function decodeWaterMask(mask: WaterMaskSurvey): { side: number; cells: Uint8Array } {
  const total = mask.side * mask.side;
  const packed = base64ToBytes(mask.bits);
  const expectedBytes = Math.ceil(total / SURVEY_CONSTANTS.BITS_PER_BYTE);

  if (packed.length !== expectedBytes) {
    throw new Error('水域掩膜位图长度无效');
  }

  const cells = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const byteValue = packed[i >> 3]!;
    if ((byteValue & (1 << (i & 7))) !== 0) {
      cells[i] = 1;
    }
  }

  return {
    side: mask.side,
    cells,
  };
}

/**
 * 根据东向分量 (+X) 与北向分量 (+Z) 计算主导风向（来向与去向中文描述）。
 */
export function describeWindDirection(
  meanX: number,
  meanZ: number,
): { prevailingFrom: string; prevailingTo: string } {
  const speed = Math.hypot(meanX, meanZ);
  if (speed < SURVEY_CONSTANTS.WIND_CALM_THRESHOLD) {
    return {
      prevailingFrom: '微风/无明显主导风',
      prevailingTo: '无明显主导方向',
    };
  }

  const toAngleDeg =
    ((Math.atan2(meanZ, meanX) * 180) / Math.PI + SURVEY_CONSTANTS.DEGREES_PER_CIRCLE) %
    SURVEY_CONSTANTS.DEGREES_PER_CIRCLE;
  const sectorStep = SURVEY_CONSTANTS.DEGREES_PER_CIRCLE / SURVEY_CONSTANTS.COMPASS_SECTORS;
  const toIndex = Math.round(toAngleDeg / sectorStep) % SURVEY_CONSTANTS.COMPASS_SECTORS;
  const fromIndex =
    (toIndex + SURVEY_CONSTANTS.COMPASS_SECTORS / 2) % SURVEY_CONSTANTS.COMPASS_SECTORS;

  return {
    prevailingFrom: COMPASS_LABELS[fromIndex]! + '风',
    prevailingTo: '吹向' + COMPASS_LABELS[toIndex]!,
  };
}
