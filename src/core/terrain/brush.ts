import { atUV, clamp, type Relief } from './grid';
export type Operation = 'raise' | 'lower' | 'level' | 'smooth';
export interface Brush {
  mode: Operation;
  radiusM: number;
  strengthM: number;
}
type Snapshot = Map<number, Uint16Array>;
const tile = 64;
const historyBudget = 24 * 1024 * 1024;
export class HeightBrush {
  readonly grid: Relief;
  readonly spanM: number;
  private readonly columns: number;
  private readonly past: Snapshot[] = [];
  private readonly future: Snapshot[] = [];
  private active?: {
    tiles: Snapshot;
    falloff: Map<number, Uint8Array>;
    tool: Brush;
    level: number;
    lastX: number;
    lastY: number;
  };
  private revision = 0;
  constructor(grid: Relief, spanM: number) {
    if (
      !Number.isFinite(spanM) ||
      spanM <= 0 ||
      grid.maxM <= grid.minM ||
      grid.samples.length !== grid.side ** 2
    )
      throw new Error('地形图幅或高程范围无效');
    this.grid = { ...grid, samples: grid.samples.slice() };
    this.spanM = spanM;
    this.columns = Math.ceil(grid.side / tile);
  }
  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  get changed(): boolean {
    return this.revision > 0;
  }
  get drawing(): boolean {
    return !!this.active;
  }
  private key(x: number, y: number): number {
    return Math.floor(y / tile) * this.columns + Math.floor(x / tile);
  }
  // Only touched 64 × 64 blocks are copied. A short stroke on a 4096² input needn't clone 32 MiB per move.
  private exchange(key: number, apply?: Uint16Array): Uint16Array {
    const startX = (key % this.columns) * tile,
      startY = Math.floor(key / this.columns) * tile;
    const { side, samples } = this.grid,
      n = Math.min(tile, side - startX);
    const pixels = new Uint16Array(tile * tile);
    for (let y = 0; y < tile && startY + y < side; y++) {
      const index = (startY + y) * side + startX;
      pixels.set(samples.subarray(index, index + n), y * tile);
      if (apply) samples.set(apply.subarray(y * tile, y * tile + n), index);
    }
    return pixels;
  }
  private transfer(from: Snapshot[], to: Snapshot[], sign: number): void {
    if (this.active) return;
    const action = from.pop();
    if (!action) return;
    for (const [key, prior] of action) action.set(key, this.exchange(key, prior));
    to.push(action);
    this.revision += sign;
  }
  undo(): void {
    this.transfer(this.past, this.future, -1);
  }
  redo(): void {
    this.transfer(this.future, this.past, 1);
  }
  begin(u: number, v: number, tool: Brush): void {
    if (
      this.drawing ||
      !Number.isFinite(u + v + tool.radiusM + tool.strengthM) ||
      tool.radiusM <= 0 ||
      tool.strengthM <= 0
    )
      return;
    this.active = {
      tiles: new Map(),
      falloff: new Map(),
      level: atUV(this.grid, u, v),
      tool: { ...tool },
      lastX: u,
      lastY: v,
    };
    this.stamp(u, v);
  }
  to(u: number, v: number): void {
    const a = this.active;
    if (!a || !Number.isFinite(u + v)) return;
    const x = a.lastX,
      y = a.lastY;
    const radius = Math.max(1 / this.grid.side, a.tool.radiusM / this.spanM);
    const steps = Math.max(1, Math.ceil(Math.hypot(u - x, v - y) / (radius * 0.35)));
    for (let i = 1; i <= steps; i++)
      this.stamp(x + ((u - x) * i) / steps, y + ((v - y) * i) / steps);
    a.lastX = u;
    a.lastY = v;
  }
  finish(): boolean {
    const a = this.active;
    this.active = undefined;
    if (!a || !a.tiles.size) return false;
    this.past.push(a.tiles);
    this.future.length = 0;
    this.revision++;
    let blocks = this.past.reduce((n, stroke) => n + stroke.size, 0);
    while (
      this.past.length > 1 &&
      (this.past.length > 40 || blocks * tile * tile * 2 > historyBudget)
    )
      blocks -= this.past.shift()!.size;
    return true;
  }
  private stamp(u: number, v: number): void {
    const { tiles, falloff, level, tool } = this.active!;
    const { side, samples, minM, maxM } = this.grid;
    const cx = u * side - 0.5,
      cy = v * side - 0.5,
      radius = Math.max(1, (tool.radiusM / this.spanM) * side);
    const delta = (65535 * tool.strengthM) / (maxM - minM);
    const initial = (x: number, y: number): number => {
      const i = clamp(x, side - 1),
        j = clamp(y, side - 1);
      return tiles.get(this.key(i, j))?.[(j % tile) * tile + (i % tile)] ?? samples[j * side + i]!;
    };
    for (let y = Math.max(0, Math.ceil(cy - radius)); y <= Math.min(side - 1, cy + radius); y++) {
      for (let x = Math.max(0, Math.ceil(cx - radius)); x <= Math.min(side - 1, cx + radius); x++) {
        const d = ((x - cx) ** 2 + (y - cy) ** 2) / radius ** 2;
        if (d >= 1) continue;
        // One gesture applies the strongest falloff once, independent of pointer event frequency.
        const weight = Math.round(255 * (1 - d) ** 2),
          key = this.key(x, y),
          j = (y % tile) * tile + (x % tile);
        if (weight <= (falloff.get(key)?.[j] ?? 0)) continue;
        const prev = initial(x, y);
        let target = prev + (tool.mode === 'lower' ? -delta : delta);
        if (tool.mode === 'level') target = level;
        if (tool.mode === 'smooth') {
          const off = Math.max(1, Math.round(radius * 0.2));
          let sum = 0;
          for (let dx = -1; dx <= 1; dx++)
            for (let dy = -1; dy <= 1; dy++) sum += initial(x + dx * off, y + dy * off);
          target = sum / 9;
        }
        const next = Math.round(clamp(prev + ((target - prev) * weight) / 255, 65535));
        if (next === prev) continue;
        if (!tiles.has(key)) {
          tiles.set(key, this.exchange(key));
          falloff.set(key, new Uint8Array(tile * tile));
        }
        falloff.get(key)![j] = weight;
        samples[y * side + x] = next;
      }
    }
  }
}
