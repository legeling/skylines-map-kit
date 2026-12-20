import { open, opendir, realpath, type FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import {
  maxGameBytes,
  readArchiveMetadataOnly,
  type GameArchiveMetadata,
} from '../src/core/cok/archive';
import { mapBundleSchema } from '../src/core/protocol/schema';

const scan = Object.freeze({
  window: 16 * 1024,
  extensions: ['.cok', '.crp', '.json'],
  mapMarker: /MapMetaData/i,
  saveMarker: /SaveGameMetaData|SaveMetaData/i,
  crpName:
    /(?:MapMetaData|SaveGameMetaData|SaveMetaData)[\p{Cc}\s:="]+(?:m_Name[\p{Cc}\s:="]+)?([^\p{Cc}"{}\ufffd]{1,128})/iu,
});
const bundleHead = z.object(mapBundleSchema.shape).pick({
  protocol: true,
  version: true,
  mapId: true,
  kind: true,
  name: true,
  frame: true,
});
export interface DiscoveredMap extends Pick<
  GameArchiveMetadata,
  'theme' | 'buildableAreaPct' | 'connections' | 'resources'
> {
  path: string;
  filename: string;
  game: 'cs1' | 'cs2';
  format: 'cok' | 'crp' | 'map-bundle';
  kind: 'map' | 'save';
  name: string;
  bytes: number;
}

/**
 * 枚举常见 Steam 安装目录和用户地图、存档目录，不遍历整个用户目录。
 * @throws 无，不存在的目录在扫描时跳过。
 */
function localDirs(): string[] {
  const home = homedir();
  const support = join(home, 'Library', 'Application Support');
  const steam = [
    join(support, 'Steam'),
    join(home, '.local/share/Steam'),
    join(home, '.steam/steam'),
    join(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Steam'),
  ];
  const users = [
    support,
    join(home, '.local/share'),
    process.env.LOCALAPPDATA ?? join(home, 'AppData/Local'),
    join(home, 'AppData/LocalLow'),
  ];
  return [
    ...steam.flatMap((dir) => [
      join(dir, 'steamapps/common/Cities_Skylines/Files/Maps'),
      join(dir, 'steamapps/common/Cities_Skylines/Cities.app/Contents/Resources/Files/Maps'),
      join(dir, 'steamapps/common/Cities Skylines II/Cities2_Data/StreamingAssets/Maps'),
      join(dir, 'steamapps/workshop/content/255710'),
    ]),
    ...users.flatMap((dir) => [
      join(dir, 'Colossal Order/Cities_Skylines/Maps'),
      join(dir, 'Colossal Order/Cities_Skylines/Saves'),
      join(dir, 'Colossal Order/Cities Skylines II/Maps'),
      join(dir, 'Colossal Order/Cities Skylines II/Saves'),
    ]),
  ];
}

/**
 * 限量读取文件头或尾部，绝不反序列化 CRP 世界对象。
 * @throws 文件读取失败时抛出 I/O 错误。
 */
async function windowText(file: FileHandle, offset: number): Promise<string> {
  const buffer = Buffer.alloc(scan.window);
  const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
  return buffer.toString('utf8', 0, bytesRead);
}

/**
 * 只解析本项目导出的头部字段，跳过可能含数十 MiB 数据的栅格和矢量。
 * @throws 非法 JSON 由单文件扫描处理。
 */
function readBundleHead(text: string): z.infer<typeof bundleHead> | null {
  const end = text.search(/,\s*"(?:raster|vectors|survey)"\s*:/);
  let raw = text;
  if (end >= 0) {
    raw = text.slice(0, end) + '}';
  }
  const parsed = bundleHead.safeParse(JSON.parse(raw));
  return parsed.data ?? null;
}

/**
 * 读取单文件元数据。COK 使用现有 ZIP 目录和 CRC 校验器，只解压元数据条目。
 * @throws 文件损坏或无法读取时抛出错误，由扫描方隔离。
 */
async function inspect(path: string): Promise<DiscoveredMap | null> {
  const filename = basename(path);
  const extension = extname(filename);
  const stem = basename(filename, extension);
  const file = await open(path, 'r');
  try {
    const { size: bytes } = await file.stat();
    const base = {
      path,
      filename,
      bytes,
    };
    if (extension.toLowerCase() === '.cok') {
      if (bytes > maxGameBytes) {
        return null;
      }
      const { kind, metadata } = readArchiveMetadataOnly(await file.readFile());
      return {
        ...base,
        game: 'cs2',
        format: 'cok',
        kind,
        name: metadata?.displayName ?? metadata?.cityName ?? metadata?.mapName ?? stem,
        theme: metadata?.theme,
        buildableAreaPct: metadata?.buildableAreaPct,
        connections: metadata?.connections,
        resources: metadata?.resources,
      };
    }
    const head = await windowText(file, 0);
    if (extension.toLowerCase() === '.json') {
      const bundle = readBundleHead(head);
      if (!bundle) {
        return null;
      }
      return {
        ...base,
        game: bundle.frame.game,
        format: 'map-bundle',
        kind: 'map',
        name: bundle.name,
      };
    }

    let text = head;
    if (bytes > scan.window) {
      text += '\n' + (await windowText(file, Math.max(scan.window, bytes - scan.window)));
    }
    let kind: DiscoveredMap['kind'] = 'map';
    if (scan.saveMarker.test(text)) {
      kind = 'save';
    } else if (!scan.mapMarker.test(text)) {
      return null;
    }
    const name = scan.crpName.exec(text)?.[1]?.trim();
    return {
      ...base,
      game: 'cs1',
      format: 'crp',
      kind,
      name: name || stem,
    };
  } finally {
    await file.close();
  }
}

/**
 * 扫描显式目录或本机默认目录，逐文件处理且不跟随目录中的符号链接。
 * 提供工作根时默认仅查工作区，显式路径按真实路径校验。
 * @throws 显式目录越出工作区时拒绝访问。
 */
export async function discoverMaps(dirs?: string[], root?: string): Promise<DiscoveredMap[]> {
  let base: string | undefined;
  let targets = dirs ?? localDirs();
  if (root) {
    base = await realpath(root);
    targets = dirs ?? ['.'];
  }

  const pending = new Set<string>();
  for (const target of targets) {
    const dir = await realpath(resolve(base ?? '.', target)).catch(() => null);
    if (!dir) {
      continue;
    }
    if (base) {
      const rel = relative(base, dir);
      if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) {
        throw new Error('路径超出工作目录');
      }
    }
    pending.add(dir);
  }

  const maps: DiscoveredMap[] = [];
  for (const dir of pending) {
    const handle = await opendir(dir).catch(() => null);
    if (!handle) {
      continue;
    }
    for await (const entry of handle) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        pending.add(path);
        continue;
      }
      if (!entry.isFile() || !scan.extensions.includes(extname(entry.name).toLowerCase())) {
        continue;
      }
      // 单个损坏或正在写入的存档不影响其他候选。
      const map = await inspect(path).catch(() => null);
      if (map) {
        maps.push(map);
      }
    }
  }
  return maps.sort((a, b) => a.path.localeCompare(b.path));
}
