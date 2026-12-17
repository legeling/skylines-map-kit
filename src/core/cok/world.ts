import { ZSTDDecoder } from 'zstddec';
import { view } from './archive';

const text = new TextDecoder('utf-8', { fatal: true });
const mib = 1024 * 1024;
const zstd = 0xfd2fb528;

function unsupported(): never {
  throw new Error('无法识别此版本的 CS2 地图数据块。可改用 Carto 或从游戏地图编辑器导出。');
}
function blockStart(v: DataView): number {
  if (v.byteLength < 30) unsupported();
  // The older editor format ends at the length-prefixed header. Later files
  // can insert a list of length-prefixed names before the first frame.
  const end = 4 + v.getUint32(0, true);
  const framed = (p: number): boolean =>
    p + 12 <= v.byteLength && v.getUint32(p + 8, true) === zstd;
  if (framed(end)) return end;
  for (const at of new Set([end, 18])) {
    if (at + 2 > v.byteLength) continue;
    const n = v.getUint16(at, true);
    if (n > 4096) continue;
    let p = at + 2;
    for (let i = 0; i < n && p + 4 <= v.byteLength; i++) p += 4 + v.getUint32(p, true);
    if (framed(p)) return p;
  }
  return unsupported();
}
interface Block {
  bytes: Uint8Array;
  length: number;
}
function index(bytes: Uint8Array): Block[] {
  const v = view(bytes),
    out: Block[] = [];
  for (let at = blockStart(v); at < bytes.length;) {
    if (at + 8 > bytes.length || out.length >= 65536) unsupported();
    const length = v.getUint32(at, true),
      size = v.getUint32(at + 4, true);
    at += 8;
    if (
      at + size > bytes.length ||
      !length !== !size ||
      (size && (size < 4 || v.getUint32(at, true) !== zstd))
    )
      unsupported();
    out.push({ length, bytes: bytes.subarray(at, at + size) });
    at += size;
  }
  if (out.length < 3) unsupported();
  return out;
}

interface Type {
  name: string;
  flags: number;
}
function names(table: Uint8Array, typed: boolean): Type[] {
  const v = view(table),
    out: Type[] = [];
  const count = v.getUint32(0, true);
  let p = 4;
  for (let i = 0; i < count; i++) {
    const offset = p + (typed ? 5 : 4);
    if (offset + 4 > table.length) unsupported();
    const end = p + 4 + v.getUint32(p, true),
      size = v.getUint32(offset, true);
    if (!size || size > 4096 || offset + 4 + size > end || end > table.length) unsupported();
    const name = text.decode(table.subarray(offset + 4, offset + 4 + size)).split(',')[0]!;
    out.push({ name, flags: typed ? table[p + 4]! : 0 });
    p = end;
  }
  if (p !== table.length) unsupported();
  return out;
}

export interface Table {
  count: number;
  fields: ReadonlyMap<string, number>;
  read: () => Map<string, Uint8Array>;
}

export interface World {
  system: (name: string) => Uint8Array | undefined;
  tables: Table[];
}

// The stream stores three indexes followed by entity columns and system data.
// Ignore unrelated components rather than decompressing the entire simulation.
export async function readWorld(data: Uint8Array): Promise<World> {
  const blocks = index(data);
  const decoder = new ZSTDDecoder();
  await decoder.init();
  let budget = 384 * mib;
  function read(id: number, limit: number): Uint8Array {
    const block = blocks[id];
    if (
      !block ||
      block.length > limit * mib ||
      block.bytes.length > limit * mib + 262144 ||
      (budget -= block.length) < 0
    )
      unsupported();
    if (!block.length) return new Uint8Array();
    const bytes = decoder.decode(block.bytes, block.length);
    if (bytes.length !== block.length) unsupported();
    return bytes;
  }
  const types = names(read(0, 8), true),
    systems = names(read(1, 4), false);
  const groups = view(read(2, 24));
  if (groups.byteLength < 4) unsupported();
  const count = groups.getUint32(0, true);
  if (blocks.length !== 3 + count + systems.length) unsupported();
  const tables: Table[] = [];
  let at = 4;
  for (let i = 0; i < count; i++) {
    if (at + 12 > groups.byteLength) unsupported();
    const n = groups.getUint32(at + 4, true),
      fields = groups.getUint32(at + 8, true);
    at += 12;
    if (fields > types.length || at + 4 * fields > groups.byteLength) unsupported();
    const layout = new Map<string, number>();
    for (let j = 0; j < fields; j++, at += 4) {
      const t = types[groups.getUint32(at, true)];
      if (!t) unsupported();
      layout.set(t.name, t.flags);
    }
    if (!n || !layout.has('Game.Net.Edge') || !layout.has('Game.Net.Curve')) continue;
    tables.push({
      count: n,
      fields: layout,
      read: () => {
        const columns = read(3 + i, 64),
          v = view(columns),
          segments = new Map<string, Uint8Array>();
        let p = 0;
        for (const [name, flags] of layout) {
          if (flags & 1 && !(flags & 16)) continue;
          if (p + 4 > columns.length) unsupported();
          const size = v.getUint32(p, true);
          p += 4;
          if (p + size > columns.length) unsupported();
          segments.set(name, columns.subarray(p, p + size));
          p += size;
        }
        if (p !== columns.length) unsupported();
        return segments;
      },
    });
  }
  if (at !== groups.byteLength) unsupported();
  return {
    tables,
    system: (name: string): Uint8Array | undefined => {
      const id = systems.findIndex((t) => t.name === name);
      return id < 0 ? undefined : read(3 + count + id, 68);
    },
  };
}

// Reverse byte-wise delta coding across all byte planes, then interleave.
export function columns(bytes: Uint8Array, lanes: number): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(lanes) || lanes < 1 || lanes > 48 || bytes.length % lanes) unsupported();
  const out = new Uint8Array(bytes.length);
  let pos = 0,
    value = 0;
  for (let i = 0; i < lanes; i++)
    for (let j = i; j < out.length; j += lanes) out[j] = value = (value + bytes[pos++]!) & 255;
  return out;
}
