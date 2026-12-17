// Scan the container before asking a platform decoder to allocate the raster.
export const pngPrefix = 'data:image/png;base64,';
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let b = 0; b < 8; b++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
export function crc32(raw: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < raw.length; i++) crc = crcTable[(crc ^ raw[i]!) & 255]! ^ (crc >>> 8);
  return ~crc >>> 0;
}
export function pngBytes(url: string): Uint8Array<ArrayBuffer> {
  if (!url.startsWith(pngPrefix)) throw new Error('需要内嵌 PNG');
  const encoded = url.slice(pngPrefix.length);
  if (encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded)) throw new Error('PNG 编码无效');
  const raw = atob(encoded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
export function pngURL(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 24576)
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  return pngPrefix + chunks.join('');
}
export function scanPng(
  raw: Uint8Array,
  rgba = false,
  visit?: (type: string, data: Uint8Array) => void,
): number {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const read = (i: number): number => view.getUint32(i);
  if (
    raw.length < 57 ||
    read(0) !== 0x89504e47 ||
    read(4) !== 0x0d0a1a0a ||
    read(8) !== 13 ||
    read(12) !== 0x49484452
  )
    throw new Error('PNG 文件头无效');
  const side = read(16);
  if (!side || side > 8192 || read(20) !== side)
    throw new Error('交换包只接受边长不超过 8192 的方图');
  if (rgba && (raw[24] !== 8 || raw[25] !== 6)) throw new Error('描红图需为 8 位 RGBA');
  let data = false;
  for (let pos = 8; pos + 12 <= raw.length;) {
    const len = read(pos),
      end = pos + 8 + len,
      type = String.fromCharCode(...raw.subarray(pos + 4, pos + 8));
    if (end + 4 > raw.length || (pos > 8 && type === 'IHDR') || type === 'acTL')
      throw new Error('PNG 块无效或含动画');
    if (crc32(raw.subarray(pos + 4, end)) !== read(end)) throw new Error('PNG 校验失败');
    visit?.(type, raw.subarray(pos + 8, end));
    if (type === 'IDAT' && len) data = true;
    if (type === 'IEND' && len === 0 && data && end + 4 === raw.length) return side;
    pos = end + 4;
  }
  throw new Error('PNG 数据不完整');
}

export function pngSide(url: string, rgba: boolean): number {
  return scanPng(pngBytes(url), rgba);
}

export function checkAlpha(pixels: Uint8ClampedArray): void {
  let clear = false,
    ink = false;
  for (let i = 3; i < pixels.length; i += 4) {
    if (!pixels[i]) clear = true;
    else ink = true;
    if (clear && ink) return;
  }
  throw new Error(clear ? '检测到空图层' : '缺少透明背景');
}
