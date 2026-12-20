import { inflateSync } from 'fflate';
import { crc32 } from '../protocol/png';

const ZIP_CONSTANTS = Object.freeze({
  MAX_GAME_BYTES: 384 * 1024 * 1024,
  MAX_METADATA_BYTES: 1024 * 1024,
  MIN_ZIP_BYTES: 22,
  MAX_COMMENT_SCAN: 65535,
  MAX_ENTRIES: 4096,
  EOCD_SIGNATURE: 0x06054b50,
  CENTRAL_DIR_SIGNATURE: 0x02014b50,
  LOCAL_HEADER_SIGNATURE: 0x04034b50,
  METHOD_STORE: 0,
  METHOD_DEFLATE: 8,
  MAX_NAME_LENGTH: 72,
});

export const maxGameBytes = ZIP_CONSTANTS.MAX_GAME_BYTES;
const text = new TextDecoder('utf-8', { fatal: true });

function invalid(): never {
  throw new Error('CS2 地图或存档的容器不完整，或使用了不支持的格式。请选游戏生成的 .cok 文件。');
}

/**
 * 创建基于 Uint8Array 视图范围的 DataView。
 */
export function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * CS2 官方地图或存档元数据摘要。
 */
export interface GameArchiveMetadata {
  displayName?: string;
  mapName?: string;
  cityName?: string;
  theme?: string;
  buildableAreaPct?: number;
  connections?: {
    road?: boolean;
    train?: boolean;
    air?: boolean;
    ship?: boolean;
    electricity?: boolean;
    water?: boolean;
  };
  resources?: {
    fertile?: number;
    forest?: number;
    oil?: number;
    ore?: number;
    fish?: number;
  };
}

export interface GameArchive {
  content: Uint8Array;
  kind: 'map' | 'save';
  name: string;
  metadata?: GameArchiveMetadata;
}

function stripUtf8Bom(raw: string): string {
  if (raw.charCodeAt(0) === 0xfeff) {
    return raw.slice(1);
  }
  return raw;
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  if (typeof value === 'boolean') {
    return value;
  }
  return undefined;
}

function parseMetadataJson(rawBytes: Uint8Array): GameArchiveMetadata | undefined {
  const cleaned = stripUtf8Bom(text.decode(rawBytes)).trim();
  if (!cleaned) {
    return undefined;
  }

  const parsed: unknown = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== 'object') {
    return undefined;
  }

  const record = parsed as Record<string, unknown>;
  const meta: GameArchiveMetadata = {};

  if (typeof record.displayName === 'string' && record.displayName.trim()) {
    meta.displayName = record.displayName.trim().slice(0, ZIP_CONSTANTS.MAX_NAME_LENGTH);
  }
  if (typeof record.mapName === 'string' && record.mapName.trim()) {
    meta.mapName = record.mapName.trim().slice(0, ZIP_CONSTANTS.MAX_NAME_LENGTH);
  }
  if (typeof record.cityName === 'string' && record.cityName.trim()) {
    meta.cityName = record.cityName.trim().slice(0, ZIP_CONSTANTS.MAX_NAME_LENGTH);
  }
  if (typeof record.theme === 'string' && record.theme.trim()) {
    meta.theme = record.theme.trim();
  }

  const buildableLand = readOptionalNumber(record, 'buildableLand');
  const totalArea = readOptionalNumber(record, 'area');
  if (buildableLand !== undefined && totalArea !== undefined && totalArea > 0) {
    meta.buildableAreaPct = Math.round((buildableLand / totalArea) * 1000) / 10;
  }

  if (record.connections && typeof record.connections === 'object') {
    const conn = record.connections as Record<string, unknown>;
    meta.connections = {
      road: readOptionalBoolean(conn, 'road'),
      train: readOptionalBoolean(conn, 'train'),
      air: readOptionalBoolean(conn, 'air'),
      ship: readOptionalBoolean(conn, 'ship'),
      electricity: readOptionalBoolean(conn, 'electricity'),
      water: readOptionalBoolean(conn, 'water'),
    };
  }

  if (record.resources && typeof record.resources === 'object') {
    const res = record.resources as Record<string, unknown>;
    meta.resources = {
      fertile: readOptionalNumber(res, 'fertile'),
      forest: readOptionalNumber(res, 'forest'),
      oil: readOptionalNumber(res, 'oil'),
      ore: readOptionalNumber(res, 'ore'),
      fish: readOptionalNumber(res, 'fish'),
    };
  }

  return meta;
}

function locateCentralDirectory(bytes: Uint8Array): {
  v: DataView;
  start: number;
  end: number;
  entryCount: number;
} {
  if (bytes.length > ZIP_CONSTANTS.MAX_GAME_BYTES || bytes.length < ZIP_CONSTANTS.MIN_ZIP_BYTES) {
    invalid();
  }

  const v = view(bytes);
  let end = bytes.length - ZIP_CONSTANTS.MIN_ZIP_BYTES;
  const min = Math.max(0, end - ZIP_CONSTANTS.MAX_COMMENT_SCAN);
  while (
    end >= min &&
    (v.getUint32(end, true) !== ZIP_CONSTANTS.EOCD_SIGNATURE ||
      end + ZIP_CONSTANTS.MIN_ZIP_BYTES + v.getUint16(end + 20, true) !== bytes.length)
  ) {
    end--;
  }

  if (end < min || v.getUint32(end + 4, true) !== 0) {
    invalid();
  }

  const entryCount = v.getUint16(end + 10, true);
  const start = v.getUint32(end + 16, true);
  if (
    !entryCount ||
    entryCount > ZIP_CONSTANTS.MAX_ENTRIES ||
    entryCount !== v.getUint16(end + 8, true) ||
    start + v.getUint32(end + 12, true) !== end
  ) {
    invalid();
  }

  return { v, start, end, entryCount };
}

function extractEntryBytes(
  bytes: Uint8Array,
  v: DataView,
  at: number,
  start: number,
  filename: string,
  maxRaw: number,
): Uint8Array {
  const off = v.getUint32(at + 42, true);
  const method = v.getUint16(at + 10, true);
  if (
    off + 30 > start ||
    v.getUint32(off, true) !== ZIP_CONSTANTS.LOCAL_HEADER_SIGNATURE ||
    v.getUint16(off + 8, true) !== method ||
    (v.getUint16(at + 8, true) & 1) !== 0 ||
    (v.getUint16(off + 6, true) & 1) !== 0
  ) {
    invalid();
  }

  const dataOffset = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true);
  const raw = v.getUint32(at + 24, true);
  const size = v.getUint32(at + 20, true);
  if (
    !size ||
    dataOffset + size > start ||
    !raw ||
    raw > maxRaw ||
    (method !== ZIP_CONSTANTS.METHOD_STORE && method !== ZIP_CONSTANTS.METHOD_DEFLATE) ||
    (method === ZIP_CONSTANTS.METHOD_STORE && size !== raw)
  ) {
    invalid();
  }

  const localName = text.decode(bytes.subarray(off + 30, off + 30 + v.getUint16(off + 26, true)));
  if (localName !== filename) {
    invalid();
  }

  const part = bytes.subarray(dataOffset, dataOffset + size);
  let decoded: Uint8Array;
  if (method === ZIP_CONSTANTS.METHOD_STORE) {
    decoded = part;
  } else {
    decoded = inflateSync(part, { out: new Uint8Array(raw) });
  }

  if (decoded.length !== raw || crc32(decoded) !== v.getUint32(at + 16, true)) {
    throw new Error('CS2 地图或存档校验失败，文件可能尚未写完。');
  }

  return decoded;
}

/**
 * 仅读取 .cok 容器内的地图/存档元数据（不解压世界数据，用于快速目录浏览）。
 *
 * @throws 当 ZIP 容器损坏或超过大小限制时抛出错误
 */
export function readArchiveMetadataOnly(bytes: Uint8Array): {
  kind: 'map' | 'save';
  metadata?: GameArchiveMetadata;
} {
  const { v, start, end, entryCount } = locateCentralDirectory(bytes);
  let pos = start;
  let kind: 'map' | 'save' = 'map';
  let metadata: GameArchiveMetadata | undefined;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > end || v.getUint32(pos, true) !== ZIP_CONSTANTS.CENTRAL_DIR_SIGNATURE) {
      invalid();
    }

    const filenameLength = v.getUint16(pos + 28, true);
    const at = pos;
    pos += 46 + filenameLength + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    if (pos > end) {
      invalid();
    }

    const filename = text.decode(bytes.subarray(at + 46, at + 46 + filenameLength));
    if (/\.SaveGameData$/i.test(filename)) {
      kind = 'save';
      continue;
    }

    if (!/\.(MapMetadata|SaveGameMetadata)$/i.test(filename)) {
      continue;
    }

    if (/\.SaveGameMetadata$/i.test(filename)) {
      kind = 'save';
    }

    const decoded = extractEntryBytes(
      bytes,
      v,
      at,
      start,
      filename,
      ZIP_CONSTANTS.MAX_METADATA_BYTES,
    );
    metadata = parseMetadataJson(decoded);
  }

  return { kind, metadata };
}

/**
 * 读取 CS2 .cok 容器内的世界数据与元数据。
 * 仅提取 MapData / SaveGameData 及对应 Metadata，不写入磁盘，不加载贴图或任意附带文件。
 *
 * @throws 当容器损坏、CRC 校验失败或缺少有效世界数据时抛出错误
 */
export function readArchive(bytes: Uint8Array): GameArchive {
  const { v, start, end, entryCount } = locateCentralDirectory(bytes);
  let pos = start;
  let content: Uint8Array | undefined;
  let kind: GameArchive['kind'] = 'map';
  let name = '';
  let metadata: GameArchiveMetadata | undefined;
  let hasMeta = false;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > end || v.getUint32(pos, true) !== ZIP_CONSTANTS.CENTRAL_DIR_SIGNATURE) {
      invalid();
    }

    const filenameLength = v.getUint16(pos + 28, true);
    const at = pos;
    pos += 46 + filenameLength + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    if (pos > end) {
      invalid();
    }

    const filename = text.decode(bytes.subarray(at + 46, at + 46 + filenameLength));
    if (!/\.(MapData|SaveGameData|MapMetadata|SaveGameMetadata)$/i.test(filename)) {
      continue;
    }

    const isMetadata = /\.(MapMetadata|SaveGameMetadata)$/i.test(filename);
    if (isMetadata && hasMeta) {
      invalid();
    }
    if (!isMetadata && content) {
      invalid();
    }

    let maxRaw = ZIP_CONSTANTS.MAX_GAME_BYTES;
    if (isMetadata) {
      maxRaw = ZIP_CONSTANTS.MAX_METADATA_BYTES;
    }

    const decoded = extractEntryBytes(bytes, v, at, start, filename, maxRaw);
    if (isMetadata) {
      hasMeta = true;
      metadata = parseMetadataJson(decoded);
      if (metadata?.displayName) {
        name = metadata.displayName;
      } else if (metadata?.cityName) {
        name = metadata.cityName;
      }
    } else {
      content = decoded;
      if (/\.SaveGameData$/i.test(filename)) {
        kind = 'save';
      } else {
        kind = 'map';
      }
    }
  }

  if (!content || pos !== end) {
    invalid();
  }

  let resolvedName = name;
  if (!resolvedName) {
    if (kind === 'save') {
      resolvedName = 'CS2 存档';
    } else {
      resolvedName = 'CS2 地图';
    }
  }

  return { content, kind, name: resolvedName, metadata };
}
