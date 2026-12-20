import { ZSTDDecoder } from 'zstddec';
import { view } from './archive';

const WORLD_CONSTANTS = Object.freeze({
  MIB: 1024 * 1024,
  ZSTD_MAGIC: 0xfd2fb528,
  TOTAL_BUDGET_MIB: 448,
  SYSTEM_BLOCK_LIMIT_MIB: 96,
  ENTITY_BLOCK_LIMIT_MIB: 64,
  TYPES_BLOCK_LIMIT_MIB: 8,
  SYSTEMS_INDEX_LIMIT_MIB: 4,
  GROUPS_BLOCK_LIMIT_MIB: 24,
  MAX_BLOCKS: 65536,
  MAX_NAME_LIST: 4096,
  MAX_TYPE_NAME_BYTES: 4096,
  ZSTD_OVERHEAD_BYTES: 262144,
  MAX_LANES: 48,
  CS2_PLAYABLE_SPAN_M: 14336,
  CS2_PLAYABLE_HALF_M: 7168,
  CS2_TILE_GRID_SIDE: 23,
  TILE_NODE_STRIDE: 16,
  TILE_COUNT_STRIDE: 4,
  MAX_START_TILES: 64,
});

const text = new TextDecoder('utf-8', { fatal: true });

function unsupported(): never {
  throw new Error('无法识别此版本的 CS2 地图数据块。可改用 Carto 或从游戏地图编辑器导出。');
}

function blockStart(v: DataView): number {
  if (v.byteLength < 30) {
    unsupported();
  }

  const end = 4 + v.getUint32(0, true);
  const framed = (p: number): boolean =>
    p + 12 <= v.byteLength && v.getUint32(p + 8, true) === WORLD_CONSTANTS.ZSTD_MAGIC;

  if (framed(end)) {
    return end;
  }

  for (const at of new Set([end, 18])) {
    if (at + 2 > v.byteLength) {
      continue;
    }
    const n = v.getUint16(at, true);
    if (n > WORLD_CONSTANTS.MAX_NAME_LIST) {
      continue;
    }
    let p = at + 2;
    for (let i = 0; i < n && p + 4 <= v.byteLength; i++) {
      p += 4 + v.getUint32(p, true);
    }
    if (framed(p)) {
      return p;
    }
  }

  return unsupported();
}

interface Block {
  bytes: Uint8Array;
  length: number;
}

function indexBlocks(bytes: Uint8Array): Block[] {
  const v = view(bytes);
  const out: Block[] = [];

  for (let at = blockStart(v); at < bytes.length;) {
    if (at + 8 > bytes.length || out.length >= WORLD_CONSTANTS.MAX_BLOCKS) {
      unsupported();
    }

    const length = v.getUint32(at, true);
    const size = v.getUint32(at + 4, true);
    at += 8;

    const hasMismatchZero = (length === 0) !== (size === 0);
    const invalidZstd =
      size > 0 && (size < 4 || v.getUint32(at, true) !== WORLD_CONSTANTS.ZSTD_MAGIC);
    if (at + size > bytes.length || hasMismatchZero || invalidZstd) {
      unsupported();
    }

    out.push({ length, bytes: bytes.subarray(at, at + size) });
    at += size;
  }

  if (out.length < 3) {
    unsupported();
  }

  return out;
}

interface TypeEntry {
  name: string;
  flags: number;
}

function readTypeNames(table: Uint8Array, typed: boolean): TypeEntry[] {
  const v = view(table);
  const out: TypeEntry[] = [];
  const count = v.getUint32(0, true);
  let p = 4;

  for (let i = 0; i < count; i++) {
    let offset = p + 4;
    if (typed) {
      offset = p + 5;
    }
    if (offset + 4 > table.length) {
      unsupported();
    }

    const end = p + 4 + v.getUint32(p, true);
    const size = v.getUint32(offset, true);
    if (
      !size ||
      size > WORLD_CONSTANTS.MAX_TYPE_NAME_BYTES ||
      offset + 4 + size > end ||
      end > table.length
    ) {
      unsupported();
    }

    const name = text.decode(table.subarray(offset + 4, offset + 4 + size)).split(',')[0]!;
    let flags = 0;
    if (typed) {
      flags = table[p + 4]!;
    }
    out.push({ name, flags });
    p = end;
  }

  if (p !== table.length) {
    unsupported();
  }

  return out;
}

export interface Table {
  count: number;
  fields: ReadonlyMap<string, number>;
  read: () => Map<string, Uint8Array>;
}

export interface StartTileCoord {
  col: number;
  row: number;
}

export interface World {
  system: (name: string) => Uint8Array | undefined;
  tables: Table[];
  mapTileCount: number;
  startTiles?: StartTileCoord[];
}

function isRelevantTable(layout: ReadonlyMap<string, number>): boolean {
  if (layout.has('Game.Net.Edge') && layout.has('Game.Net.Curve')) {
    return true;
  }
  if (layout.has('Game.Net.OutsideConnection') && layout.has('Game.Net.Node')) {
    return true;
  }
  if (layout.has('Game.Objects.OutsideConnection') && layout.has('Game.Objects.Transform')) {
    return true;
  }
  return false;
}

/**
 * 解析 CS2 MapData / SaveGameData 的 Zstd 分块流，按需解压系统状态与目标实体表。
 *
 * @throws 当分块头损坏、超出解压预算或 Zstd 解码失败时抛出错误
 */
export async function readWorld(data: Uint8Array): Promise<World> {
  const blocks = indexBlocks(data);
  const decoder = new ZSTDDecoder();
  await decoder.init();
  let budget = WORLD_CONSTANTS.TOTAL_BUDGET_MIB * WORLD_CONSTANTS.MIB;

  function readBlock(id: number, limitMiB: number): Uint8Array {
    const block = blocks[id];
    const limitBytes = limitMiB * WORLD_CONSTANTS.MIB;
    if (
      !block ||
      block.length > limitBytes ||
      block.bytes.length > limitBytes + WORLD_CONSTANTS.ZSTD_OVERHEAD_BYTES ||
      budget - block.length < 0
    ) {
      unsupported();
    }
    budget -= block.length;
    if (!block.length) {
      return new Uint8Array();
    }

    const decoded = decoder.decode(block.bytes, block.length);
    if (decoded.length !== block.length) {
      unsupported();
    }
    return decoded;
  }

  const types = readTypeNames(readBlock(0, WORLD_CONSTANTS.TYPES_BLOCK_LIMIT_MIB), true);
  const systems = readTypeNames(readBlock(1, WORLD_CONSTANTS.SYSTEMS_INDEX_LIMIT_MIB), false);
  const groups = view(readBlock(2, WORLD_CONSTANTS.GROUPS_BLOCK_LIMIT_MIB));
  if (groups.byteLength < 4) {
    unsupported();
  }

  const groupCount = groups.getUint32(0, true);
  if (blocks.length !== 3 + groupCount + systems.length) {
    unsupported();
  }

  const tables: Table[] = [];
  let mapTileCount = 0;
  let entityOffset = 0;
  let mapTileGroup: {
    blockIndex: number;
    entityOffset: number;
    count: number;
    fields: ReadonlyMap<string, number>;
  } | null = null;
  let at = 4;

  for (let i = 0; i < groupCount; i++) {
    if (at + 12 > groups.byteLength) {
      unsupported();
    }

    const entityCount = groups.getUint32(at + 4, true);
    const fieldCount = groups.getUint32(at + 8, true);
    at += 12;

    if (fieldCount > types.length || at + 4 * fieldCount > groups.byteLength) {
      unsupported();
    }

    const layout = new Map<string, number>();
    for (let j = 0; j < fieldCount; j++, at += 4) {
      const entry = types[groups.getUint32(at, true)];
      if (!entry) {
        unsupported();
      }
      layout.set(entry.name, entry.flags);
    }

    const groupEntityOffset = entityOffset;
    entityOffset += entityCount;

    if (entityCount > 0 && layout.has('Game.Areas.MapTile')) {
      mapTileCount += entityCount;
      if (layout.has('Game.Areas.Node')) {
        mapTileGroup = {
          blockIndex: 3 + i,
          entityOffset: groupEntityOffset,
          count: entityCount,
          fields: layout,
        };
      }
    }

    if (!entityCount || !isRelevantTable(layout)) {
      continue;
    }

    const blockIndex = 3 + i;
    tables.push({
      count: entityCount,
      fields: layout,
      read: () =>
        decodeGroupSegments(readBlock(blockIndex, WORLD_CONSTANTS.ENTITY_BLOCK_LIMIT_MIB), layout),
    });
  }

  if (at !== groups.byteLength) {
    unsupported();
  }

  const readSystem = (name: string): Uint8Array | undefined => {
    const id = systems.findIndex((t) => t.name === name);
    if (id < 0) {
      return undefined;
    }
    return readBlock(3 + groupCount + id, WORLD_CONSTANTS.SYSTEM_BLOCK_LIMIT_MIB);
  };

  const startTiles = extractStartTiles(readSystem, mapTileGroup, readBlock);

  return {
    tables,
    mapTileCount,
    startTiles,
    system: readSystem,
  };
}

/**
 * 按实体字段表顺序拆分单个 Archetype 数据块内的列字节段。
 * @throws 数据块长度不足或末尾存在未消费字节时抛出错误。
 */
function decodeGroupSegments(
  colBytes: Uint8Array,
  layout: ReadonlyMap<string, number>,
): Map<string, Uint8Array> {
  const colView = view(colBytes);
  const segments = new Map<string, Uint8Array>();
  let p = 0;

  for (const [name, flags] of layout) {
    if ((flags & 1) !== 0 && (flags & 16) === 0) {
      continue;
    }
    if (p + 4 > colBytes.length) {
      unsupported();
    }
    const size = colView.getUint32(p, true);
    p += 4;
    if (p + size > colBytes.length) {
      unsupported();
    }
    segments.set(name, colBytes.subarray(p, p + size));
    p += size;
  }

  if (p !== colBytes.length) {
    unsupported();
  }
  return segments;
}

/**
 * 从 Game.Areas.MapTileSystem 与 MapTile 的 Node 几何中解析开局起始格的 (col, row) 网格坐标。
 * @throws 无，缺少系统块或结构不匹配时保守返回空数组。
 */
function extractStartTiles(
  readSystem: (name: string) => Uint8Array | undefined,
  tileGroup: {
    blockIndex: number;
    entityOffset: number;
    count: number;
    fields: ReadonlyMap<string, number>;
  } | null,
  readBlock: (id: number, limitMiB: number) => Uint8Array,
): StartTileCoord[] {
  if (!tileGroup) {
    return [];
  }
  const sysBytes = readSystem('Game.Areas.MapTileSystem');
  if (!sysBytes || sysBytes.length < 8) {
    return [];
  }
  const sysView = view(sysBytes);
  const startCount = sysView.getUint32(4, true);
  if (
    startCount === 0 ||
    startCount > WORLD_CONSTANTS.MAX_START_TILES ||
    8 + startCount * 4 > sysBytes.length
  ) {
    return [];
  }

  const startIds: number[] = [];
  for (let i = 0; i < startCount; i++) {
    startIds.push(sysView.getUint32(8 + i * 4, true));
  }

  const colBytes = readBlock(tileGroup.blockIndex, WORLD_CONSTANTS.ENTITY_BLOCK_LIMIT_MIB);
  const segments = decodeGroupSegments(colBytes, tileGroup.fields);
  const nodeSeg = segments.get('Game.Areas.Node');
  if (!nodeSeg || nodeSeg.length < tileGroup.count * WORLD_CONSTANTS.TILE_COUNT_STRIDE) {
    return [];
  }

  const countBytesLen = tileGroup.count * WORLD_CONSTANTS.TILE_COUNT_STRIDE;
  const countsBytes = columns(
    nodeSeg.subarray(0, countBytesLen),
    WORLD_CONSTANTS.TILE_COUNT_STRIDE,
  );
  const countView = view(countsBytes);
  const offsets: number[] = [];
  let totalNodes = 0;
  for (let e = 0; e < tileGroup.count; e++) {
    offsets.push(totalNodes);
    totalNodes += countView.getUint32(e * WORLD_CONSTANTS.TILE_COUNT_STRIDE, true);
  }

  const nodePayload = nodeSeg.subarray(countBytesLen);
  if (nodePayload.length !== totalNodes * WORLD_CONSTANTS.TILE_NODE_STRIDE) {
    return [];
  }
  const nodeBytes = columns(nodePayload, WORLD_CONSTANTS.TILE_NODE_STRIDE);
  const nodeView = view(nodeBytes);

  const result: StartTileCoord[] = [];
  const seen = new Set<string>();
  const gridSide = WORLD_CONSTANTS.CS2_TILE_GRID_SIDE;

  for (const entityId of startIds) {
    const idx = entityId - tileGroup.entityOffset;
    if (idx < 0 || idx >= tileGroup.count) {
      continue;
    }
    const startNode = offsets[idx]!;
    const cnt = countView.getUint32(idx * WORLD_CONSTANTS.TILE_COUNT_STRIDE, true);
    if (cnt === 0) {
      continue;
    }
    let sumX = 0;
    let sumZ = 0;
    for (let k = 0; k < cnt; k++) {
      const off = (startNode + k) * WORLD_CONSTANTS.TILE_NODE_STRIDE;
      sumX += nodeView.getFloat32(off, true);
      sumZ += nodeView.getFloat32(off + 8, true);
    }
    const meanX = sumX / cnt;
    const meanZ = sumZ / cnt;
    const col = Math.max(
      0,
      Math.min(
        gridSide - 1,
        Math.floor(
          ((meanX + WORLD_CONSTANTS.CS2_PLAYABLE_HALF_M) / WORLD_CONSTANTS.CS2_PLAYABLE_SPAN_M) *
            gridSide,
        ),
      ),
    );
    const row = Math.max(
      0,
      Math.min(
        gridSide - 1,
        Math.floor(
          ((WORLD_CONSTANTS.CS2_PLAYABLE_HALF_M - meanZ) / WORLD_CONSTANTS.CS2_PLAYABLE_SPAN_M) *
            gridSide,
        ),
      ),
    );
    const key = `${col},${row}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push({
        col,
        row,
      });
    }
  }

  result.sort((a, b) => a.row - b.row || a.col - b.col);
  return result;
}

/**
 * 逆向解码 CS2 字节平面差分编码（要求总长度能被 lanes 整除）。
 *
 * @throws 当 lanes 越界或长度不能被 lanes 整除时抛出错误
 */
export function columns(bytes: Uint8Array, lanes: number): Uint8Array<ArrayBuffer> {
  if (
    !Number.isInteger(lanes) ||
    lanes < 1 ||
    lanes > WORLD_CONSTANTS.MAX_LANES ||
    bytes.length % lanes !== 0
  ) {
    unsupported();
  }

  const out = new Uint8Array(bytes.length);
  let pos = 0;
  let value = 0;

  for (let i = 0; i < lanes; i++) {
    for (let j = i; j < out.length; j += lanes) {
      value = (value + bytes[pos++]!) & 255;
      out[j] = value;
    }
  }

  return out;
}

/**
 * 逆向解码带尾部未编码余数字节的字节平面差分流（如 CS2 v1.6.0f1 NaturalResourceSystem 的 12-lane 编码）。
 *
 * @throws 当 lanes 越界时抛出错误
 */
export function columnsWithRemainder(bytes: Uint8Array, lanes: number): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(lanes) || lanes < 1 || lanes > WORLD_CONSTANTS.MAX_LANES) {
    unsupported();
  }

  const remainder = bytes.length % lanes;
  if (remainder === 0) {
    return columns(bytes, lanes);
  }

  const alignedLength = bytes.length - remainder;
  const decodedHead = columns(bytes.subarray(0, alignedLength), lanes);
  const out = new Uint8Array(bytes.length);
  out.set(decodedHead, 0);
  out.set(bytes.subarray(alignedLength), alignedLength);
  return out;
}
