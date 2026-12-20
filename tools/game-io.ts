import { mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { extractNativeRoads } from '../src/core/planning';
import { mapIdSchema, validatePlan } from '../src/core/schema';
import type { GameVersion, MapPlan, RoadFeature } from '../src/types/planner';
import type { Files } from './files';
import { planningProject } from './review';

const INBOX = Object.freeze({
  modFolder: 'SkylinesMapPlanner',
  modsDataDir: 'ModsData',
  inboxDir: 'inbox',
  extension: '.smp.json',
  defaultMapId: 'shared',
  defaultSlug: 'city-plan',
  maxSlugLength: 64,
  jsonIndent: 2,
});

const pathSchema = z.string().min(1);

export const nativeRoadsInputSchema = z.strictObject({
  file: pathSchema,
  out: pathSchema.optional(),
});

export const sendToGameInputSchema = z.strictObject({
  file: pathSchema,
  dir: pathSchema.optional(),
  mapId: mapIdSchema.optional(),
  name: pathSchema.optional(),
});

export interface NativeRoadsSummary {
  path?: string;
  counts: {
    highways: number;
    interchanges: number;
    railways: number;
  };
  highways: RoadFeature[];
  interchanges: ReturnType<typeof extractNativeRoads>['interchanges'];
  railways: ReturnType<typeof extractNativeRoads>['railways'];
}

export interface SendToGameResult {
  path: string;
  mapId: string;
  gameVersion: GameVersion;
  title: string;
  bytes: number;
}

/**
 * 列出不同系统下天际线一代与二代的用户数据根目录候选路径。
 * @throws 无，不存在的目录由调用方检测跳过。
 */
function gameDataRoots(gameVersion: GameVersion): string[] {
  const home = homedir();
  const support = join(home, 'Library', 'Application Support');
  const bases = [
    join(home, 'AppData', 'LocalLow'),
    process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'),
    support,
    join(home, '.local', 'share'),
  ];
  let gameDir = 'Cities Skylines II';
  if (gameVersion === 'cs1') {
    gameDir = 'Cities_Skylines';
  }
  return bases.map((base) => join(base, 'Colossal Order', gameDir));
}

/**
 * 检测本机已存在的游戏用户目录，并返回伴侣 Mod 收件箱路径。
 * @throws 未找到已安装的游戏目录时抛出提示错误。
 */
async function detectGameInboxRoot(gameVersion: GameVersion): Promise<string> {
  for (const candidate of gameDataRoots(gameVersion)) {
    const info = await stat(candidate).catch(() => null);
    if (info && info.isDirectory()) {
      return join(candidate, INBOX.modsDataDir, INBOX.modFolder, INBOX.inboxDir);
    }
  }
  throw new Error('未找到本机游戏目录，请先运行一次游戏或通过 --dir 指定伴侣 Mod 收件箱目录');
}

/**
 * 将标题或名称规范为跨平台安全的文件名（不含扩展名）。
 * @throws 无。
 */
function safeSlug(raw: string): string {
  const normalized = raw
    .trim()
    .replace(/[/\\:*?"<>|\s]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, INBOX.maxSlugLength);
  if (!normalized) {
    return INBOX.defaultSlug;
  }
  return normalized;
}

/**
 * 校验并解析目标写入目录；若启用了沙箱根目录，则校验最近已存在祖先目录不越界。
 * @throws 目标目录越出沙箱工作区或不可访问时抛出错误。
 */
async function resolveTargetDir(target: string, root?: string): Promise<string> {
  let base = process.cwd();
  if (root) {
    base = await realpath(root);
  }
  const absolute = resolve(base, target);
  if (root) {
    // 沿父目录向上找到最近已存在节点，防止通过符号链接绕过工作区限制。
    let probe = absolute;
    let resolvedAncestor: string | null = null;
    while (!resolvedAncestor) {
      resolvedAncestor = await realpath(probe).catch(() => null);
      if (!resolvedAncestor) {
        const parent = resolve(probe, '..');
        if (parent === probe) {
          throw new Error('路径超出工作目录');
        }
        probe = parent;
      }
    }
    const relAncestor = relative(base, resolvedAncestor);
    if (relAncestor === '..' || relAncestor.startsWith('..' + sep) || isAbsolute(relAncestor)) {
      throw new Error('路径超出工作目录');
    }
    const relTarget = relative(base, absolute);
    if (relTarget === '..' || relTarget.startsWith('..' + sep) || isAbsolute(relTarget)) {
      throw new Error('路径超出工作目录');
    }
  }
  return absolute;
}

/**
 * 从工程提取游戏原版高速中心线、原版立交锚点与铁路线；提供 out 时写出预填原生高速的新工程。
 * @throws 输入工程无效、路径越界或输出文件已存在时抛出错误。
 */
export async function saveNativeRoads(
  files: Files,
  args: z.infer<typeof nativeRoadsInputSchema>,
): Promise<NativeRoadsSummary> {
  const { file, out } = nativeRoadsInputSchema.parse(args);
  const project = await planningProject(files, file);
  const native = extractNativeRoads(project);
  const summary: NativeRoadsSummary = {
    counts: {
      highways: native.highways.length,
      interchanges: native.interchanges.length,
      railways: native.railways.length,
    },
    highways: native.highways,
    interchanges: native.interchanges,
    railways: native.railways,
  };

  if (out) {
    const extractedIds = new Set(native.highways.map((road) => road.id));
    const preservedRoads = project.plan.roads.filter((road) => !extractedIds.has(road.id));
    const updatedPlan: MapPlan = validatePlan({
      ...project.plan,
      roads: [...native.highways, ...preservedRoads],
    });
    summary.path = await files.save(out, {
      ...project,
      plan: updatedPlan,
    });
  }

  return summary;
}

/**
 * 校验规划并将轻量 `*.smp.json` 写入伴侣 Mod 收件箱目录（按 mapId 分目录存放，不覆盖已有文件）。
 * @throws 规划无效、目录越界、未检测到本机游戏目录或目标文件已存在时抛出错误。
 */
export async function sendPlanToGame(
  files: Files,
  args: z.infer<typeof sendToGameInputSchema>,
  root?: string,
): Promise<SendToGameResult> {
  const { file, dir, mapId: explicitMapId, name } = sendToGameInputSchema.parse(args);
  const doc = await files.document(file);
  const plan = validatePlan(doc.plan);

  let mapId: string = INBOX.defaultMapId;
  if (explicitMapId) {
    mapId = explicitMapId;
  } else if (doc.project?.mapId) {
    mapId = doc.project.mapId;
  }

  let inboxRoot: string;
  if (dir) {
    inboxRoot = await resolveTargetDir(dir, root);
  } else if (root) {
    throw new Error('受限工作区模式下请通过 dir 指定工作区内的伴侣 Mod 收件箱目录');
  } else {
    inboxRoot = await detectGameInboxRoot(plan.gameVersion);
  }

  const mapFolder = join(inboxRoot, mapId);
  await mkdir(mapFolder, { recursive: true });

  let rawName = plan.title;
  if (name) {
    rawName = name;
  }
  const filename = safeSlug(rawName) + INBOX.extension;
  const outputPath = join(mapFolder, filename);
  const payload = JSON.stringify(plan, null, INBOX.jsonIndent);

  await writeFile(outputPath, payload, {
    flag: 'wx',
  });

  return {
    path: outputPath,
    mapId,
    gameVersion: plan.gameVersion,
    title: plan.title,
    bytes: Buffer.byteLength(payload, 'utf8'),
  };
}
