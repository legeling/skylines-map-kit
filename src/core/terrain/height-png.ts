import { zlibSync, unzlibSync } from 'fflate';
import { scanPng, crc32 } from '../protocol/png';
import type { HeightGrid } from './grid';

function join(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of chunks) {
    result.set(c, offset);
    offset += c.length;
  }
  return result;
}
function chunk(type: string, body: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(body.length + 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, body.length);
  bytes.set(new TextEncoder().encode(type), 4);
  bytes.set(body, 8);
  view.setUint32(8 + body.length, crc32(bytes.subarray(4, 8 + body.length)));
  return bytes;
}
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c,
    x = Math.abs(p - a),
    y = Math.abs(p - b),
    z = Math.abs(p - c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}
// A canvas round-trip would silently reduce a 16-bit elevation to 256 distinct values.
export function encodeHeight({ side, samples }: HeightGrid): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(side) || side < 2 || side > 4096 || samples.length !== side * side)
    throw new Error('高度样本数量与图幅不符');
  const header = new Uint8Array(13),
    meta = new DataView(header.buffer);
  meta.setUint32(0, side);
  meta.setUint32(4, side);
  header[8] = 16;
  const buffer = new Uint8Array(side * (1 + 2 * side));
  let k = 0;
  for (let y = 0; y < side; y++) {
    buffer[k++] = 4;
    let left = 0,
      diag = 0;
    for (let x = 0; x < side; x++) {
      const i = y * side + x,
        v = samples[i]!,
        up = y ? samples[i - side]! : 0;
      buffer[k++] = (v >>> 8) - paeth(left >>> 8, up >>> 8, diag >>> 8);
      buffer[k++] = (v & 255) - paeth(left & 255, up & 255, diag & 255);
      left = v;
      diag = up;
    }
  }
  return join([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlibSync(buffer, { level: 4 })),
    chunk('IEND', new Uint8Array()),
  ]);
}
function verifyZlib(raw: Uint8Array, compressed: Uint8Array): void {
  let a = 1,
    b = 0;
  for (let i = 0; i < raw.length;) {
    const end = Math.min(i + 5552, raw.length);
    for (; i < end; i++) {
      a += raw[i]!;
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  const stamp = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength);
  if (compressed.length < 6 || stamp.getUint32(compressed.length - 4) !== b * 65536 + a)
    throw new Error('高度图数据校验失败');
}
export function decodeHeight(bytes: Uint8Array): HeightGrid {
  const chunks: Uint8Array[] = [];
  const side = scanPng(bytes, false, (type, block) => {
    if (type === 'IDAT') chunks.push(block);
    if (type === 'tRNS') throw new Error('高度图不能带透明像素');
  });
  if (side < 2 || side > 4096) throw new Error('可编辑高度图边长为 2 至 4096 像素');
  const depth = bytes[24],
    kind = bytes[25];
  if (
    (depth !== 8 && depth !== 16) ||
    kind === undefined ||
    ![0, 2, 4, 6].includes(kind) ||
    bytes[26] ||
    bytes[27] ||
    bytes[28]
  )
    throw new Error('请用非交错的 8 或 16 位灰度 PNG。普通图片请选俯视底图。');
  const rgb = kind === 2 || kind === 6,
    alpha = kind === 4 || kind === 6;
  const channels = (rgb ? 3 : 1) + (alpha ? 1 : 0);
  const bpp = (channels * depth) / 8,
    stride = side * bpp + 1,
    length = side * stride;
  if (length > 96 * 1024 * 1024) throw new Error('请将此图存为单通道灰度 PNG 再导入');
  const compressed = join(chunks);
  const scan = unzlibSync(compressed, { out: new Uint8Array(length + 1) });
  if (scan.length !== length) throw new Error('高度图行长度不符');
  verifyZlib(scan, compressed);
  const samples = new Uint16Array(side * side);
  const read = (i: number): number =>
    depth === 8 ? scan[i]! * 257 : scan[i]! * 256 + scan[i + 1]!;
  for (let y = 0; y < side; y++) {
    const start = y * stride + 1,
      filter = scan[start - 1]!;
    if (filter > 4) throw new Error('未知 PNG 过滤器');
    if (filter !== 0)
      for (let i = start; i < start + stride - 1; i++) {
        const a = i >= start + bpp ? scan[i - bpp]! : 0,
          b = y ? scan[i - stride]! : 0,
          c = y && i >= start + bpp ? scan[i - stride - bpp]! : 0;
        scan[i] =
          scan[i]! +
          (filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >>> 1 : paeth(a, b, c));
      }
    for (let x = 0; x < side; x++) {
      const i = start + x * bpp,
        v = read(i);
      if (rgb && (read(i + depth / 8) !== v || read(i + depth / 4) !== v))
        throw new Error('有彩色像素。俯视图不能转换为真实高程，请从俯视底图入口导入。');
      if (alpha && read(i + bpp - depth / 8) !== 65535)
        throw new Error('高度图包含透明区域，请使用不透明灰度 PNG');
      samples[y * side + x] = v;
    }
  }
  return { side, samples };
}
