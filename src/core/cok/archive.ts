import { inflateSync } from 'fflate';
import { crc32 } from '../protocol/png';

export const maxGameBytes = 384 * 1024 * 1024;
const text = new TextDecoder('utf-8', { fatal: true });

function invalid(): never {
  throw new Error('CS2 地图或存档的容器不完整，或使用了不支持的格式。请选游戏生成的 .cok 文件。');
}
export function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
export interface GameArchive {
  content: Uint8Array;
  kind: 'map' | 'save';
  name: string;
}
// Read only the game data and map description. Do not load textures, player settings,
// city metadata or arbitrary companion files. No archive entry is written to disk.
export function readArchive(bytes: Uint8Array): GameArchive {
  if (bytes.length > maxGameBytes || bytes.length < 22) invalid();
  const v = view(bytes);
  let end = bytes.length - 22;
  const min = Math.max(0, end - 65535);
  while (
    end >= min &&
    (v.getUint32(end, true) !== 0x06054b50 ||
      end + 22 + v.getUint16(end + 20, true) !== bytes.length)
  )
    end--;
  if (end < min || v.getUint32(end + 4, true) !== 0) invalid();
  const n = v.getUint16(end + 10, true);
  const start = v.getUint32(end + 16, true);
  if (
    !n ||
    n > 4096 ||
    n !== v.getUint16(end + 8, true) ||
    start + v.getUint32(end + 12, true) !== end
  )
    invalid();
  let pos = start;
  let content: Uint8Array | undefined;
  let kind: GameArchive['kind'] = 'map',
    name = '';
  let meta = false;
  for (let i = 0; i < n; i++) {
    if (pos + 46 > end || v.getUint32(pos, true) !== 0x02014b50) invalid();
    const filenameLength = v.getUint16(pos + 28, true);
    const at = pos;
    pos += 46 + filenameLength + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    if (pos > end) invalid();
    const filename = text.decode(bytes.subarray(at + 46, at + 46 + filenameLength));
    if (!/\.(MapData|SaveGameData|MapMetadata)$/i.test(filename)) continue;
    const metadata = /\.MapMetadata$/i.test(filename);
    if (metadata ? meta : content) invalid();
    const off = v.getUint32(at + 42, true),
      method = v.getUint16(at + 10, true);
    if (
      off + 30 > start ||
      v.getUint32(off, true) !== 0x04034b50 ||
      v.getUint16(off + 8, true) !== method ||
      v.getUint16(at + 8, true) & 1 ||
      v.getUint16(off + 6, true) & 1
    )
      invalid();
    const data = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true);
    const raw = v.getUint32(at + 24, true),
      size = v.getUint32(at + 20, true);
    if (
      !size ||
      data + size > start ||
      !raw ||
      raw > (metadata ? 1024 * 1024 : maxGameBytes) ||
      (method !== 0 && method !== 8) ||
      (method === 0 && size !== raw)
    )
      invalid();
    if (text.decode(bytes.subarray(off + 30, off + 30 + v.getUint16(off + 26, true))) !== filename)
      invalid();
    const part = bytes.subarray(data, data + size);
    const decoded = method === 0 ? part : inflateSync(part, { out: new Uint8Array(raw) });
    if (decoded.length !== raw || crc32(decoded) !== v.getUint32(at + 16, true))
      throw new Error('CS2 地图或存档校验失败，文件可能尚未写完。');
    if (metadata) {
      meta = true;
      const info: unknown = JSON.parse(text.decode(decoded));
      if (
        info &&
        typeof info === 'object' &&
        'displayName' in info &&
        typeof info.displayName === 'string'
      )
        name = info.displayName.trim().slice(0, 72);
    } else {
      content = decoded;
      kind = /\.SaveGameData$/i.test(filename) ? 'save' : 'map';
    }
  }
  if (!content || pos !== end) invalid();
  return { content, kind, name: kind === 'save' ? 'CS2 存档' : name || 'CS2 地图' };
}
