import type { GameVersion, GeoJsonOverlay, SurveyPoint } from '../types/planner';
import type { HeightGrid } from './terrain/grid';

const FORMAT = Object.freeze({
  idPrefix: 'map-',
  digest: /^[0-9a-f]{64}$/,
  centimetresPerMetre: 100,
  unitsPerCoordinate: 1000,
  byteBits: 8,
  wordBits: 32,
  wordBytes: Uint32Array.BYTES_PER_ELEMENT,
  blockBytes: 64,
  lengthBytes: 8,
  blockWords: 16,
  hexRadix: 16,
  hexWord: 8,
});

// FIPS 180-4 §4.2.2、§5.3.3 的轮常数与初始状态。
const K = Object.freeze([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const INITIAL = Object.freeze([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const rotate = (word: number, bits: number): number =>
  (word >>> bits) | (word << (FORMAT.wordBits - bits));

/**
 * 同步计算 SHA-256，直接读取完整数据块，仅为末尾填充分配额外空间。
 * @throws 缓冲区分配失败时抛出错误。
 */
export function sha256Hex(bytes: Uint8Array): string {
  const { blockBytes, lengthBytes, blockWords, wordBytes } = FORMAT;
  const remainder = bytes.length % blockBytes;
  const end = bytes.length - remainder;
  const tail = new Uint8Array(Math.ceil((remainder + 1 + lengthBytes) / blockBytes) * blockBytes);
  tail.set(bytes.subarray(end));
  tail[remainder] = 0x80;
  const last = new DataView(tail.buffer);
  last.setBigUint64(tail.length - lengthBytes, BigInt(bytes.length * FORMAT.byteBits));

  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const state = Uint32Array.from(INITIAL);
  const w = new Uint32Array(K.length);
  for (let offset = 0; offset < end + tail.length; offset += blockBytes) {
    let view = data;
    let start = offset;
    if (offset >= end) {
      view = last;
      start -= end;
    }
    for (let i = 0; i < blockWords; i++) {
      w[i] = view.getUint32(start + i * wordBytes);
    }
    for (let i = blockWords; i < w.length; i++) {
      const x = w[i - 15]!;
      const y = w[i - 2]!;
      const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
      const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
      w[i] = w[i - blockWords]! + s0 + w[i - 7]! + s1;
    }

    let a = state[0]!,
      b = state[1]!,
      c = state[2]!,
      d = state[3]!;
    let e = state[4]!,
      f = state[5]!,
      g = state[6]!,
      h = state[7]!;
    for (let i = 0; i < K.length; i++) {
      const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const t1 = h + sum1 + ((e & f) ^ (~e & g)) + K[i]! + w[i]!;
      const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const t2 = sum0 + ((a & b) ^ (a & c) ^ (b & c));
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    state[0] = state[0]! + a;
    state[1] = state[1]! + b;
    state[2] = state[2]! + c;
    state[3] = state[3]! + d;
    state[4] = state[4]! + e;
    state[5] = state[5]! + f;
    state[6] = state[6]! + g;
    state[7] = state[7]! + h;
  }
  return Array.from(state, (word) =>
    word.toString(FORMAT.hexRadix).padStart(FORMAT.hexWord, '0'),
  ).join('');
}

const encoder = new TextEncoder();

/**
 * 依次写入固定顺序的 UTF-8 JSON 标尺与全部小端高程样本，忽略显示名称和来源信息。
 * @throws 格网尺寸、图幅或高程标尺无效时抛出 RangeError。
 */
export function computeTerrainFingerprint(input: {
  game: GameVersion;
  spanM: number;
  grid: HeightGrid;
  elevation: { minM: number; maxM: number };
}): string {
  const { game, spanM, grid, elevation } = input;
  const { side, samples } = grid;
  const { minM, maxM } = elevation;
  if (
    !Number.isSafeInteger(side) ||
    side < 1 ||
    samples.length !== side * side ||
    ![spanM, minM, maxM].every(Number.isFinite) ||
    spanM <= 0 ||
    minM >= maxM
  ) {
    throw new RangeError('地形尺寸或标尺无效');
  }

  const header = encoder.encode(
    JSON.stringify([
      game,
      spanM,
      side,
      Math.round(minM * FORMAT.centimetresPerMetre),
      Math.round(maxM * FORMAT.centimetresPerMetre),
    ]),
  );
  const bytes = new Uint8Array(header.length + samples.byteLength);
  bytes.set(header);
  const heights = new DataView(bytes.buffer, header.length);
  for (let i = 0; i < samples.length; i++) {
    heights.setUint16(i * Uint16Array.BYTES_PER_ELEMENT, samples[i]!, true);
  }
  return sha256Hex(bytes);
}

/**
 * 平面坐标取千分之一规划单位，桥隧标高取厘米，保留缺失标高与零标高的区别。
 * @throws 无。
 */
function pointKey({ x, y, deckM }: SurveyPoint): (number | null)[] {
  let deck = null;
  if (deckM !== undefined) {
    deck = Math.round(deckM * FORMAT.centimetresPerMetre);
  }
  return [
    Math.round(x * FORMAT.unitsPerCoordinate),
    Math.round(y * FORMAT.unitsPerCoordinate),
    deck,
  ];
}

/**
 * 仅按内容排序，保留线内点序。掩膜按每格一字节规范到 0/1，缺失用 null 标记。
 * @throws 地形指纹格式无效时抛出错误。
 */
export function computeMapFingerprint(input: {
  terrainFingerprint: string;
  waterMask?: Uint8Array;
  geojson?: GeoJsonOverlay;
  startTiles?: { col: number; row: number }[];
}): string {
  const { terrainFingerprint, waterMask, geojson, startTiles } = input;
  if (!FORMAT.digest.test(terrainFingerprint)) {
    throw new Error('地形指纹格式无效');
  }
  let mask = null;
  if (waterMask !== undefined) {
    mask = sha256Hex(Uint8Array.from(waterMask, (value) => Number(value !== 0)));
  }
  const lines = (geojson?.lines ?? [])
    .map((line) =>
      JSON.stringify([line.kind, line.transport, line.structure, line.points.map(pointKey)]),
    )
    .sort();
  const connections = (geojson?.connections ?? [])
    .map(({ kind, position }) => JSON.stringify([kind, pointKey(position)]))
    .sort();
  const tiles = (startTiles ?? []).map(({ row, col }) => [row, col]).sort();
  return sha256Hex(
    encoder.encode(JSON.stringify([terrainFingerprint, mask, lines, connections, tiles])),
  );
}

/**
 * 生成符合 mapIdSchema 的内容 ID，保留完整摘要。
 * @throws 输入不是小写 SHA-256 时抛出错误。
 */
export function deriveContentMapId(fingerprint: string): string {
  if (!FORMAT.digest.test(fingerprint)) {
    throw new Error('地图指纹格式无效');
  }
  return FORMAT.idPrefix + fingerprint;
}
