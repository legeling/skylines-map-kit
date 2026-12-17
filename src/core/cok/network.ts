import { clipLine } from '../carto/clip';
import { simplifyRoad } from '../carto/vectors';
import { SPAN_M } from '../protocol/coordinates';
import type { GeoJsonLine, OutsideConnection, SurveyPoint } from '../../types/planner';
import { view } from './archive';
import { columns, type Table } from './world';

const curve = 'Game.Net.Curve';
const elevation = 'Game.Net.Elevation';
const scale = 1000 / SPAN_M.cs2;

function path(view: DataView, offset: number): SurveyPoint[] {
  const values = Array.from({ length: 12 }, (_, i) => view.getFloat32(offset + 4 * i, true));
  if (!values.every((v) => Number.isFinite(v) && Math.abs(v) < 100000))
    throw new Error('游戏路网含有无效坐标');
  let length = 0;
  for (let i = 3; i < 12; i += 3)
    length += Math.hypot(values[i]! - values[i - 3]!, values[i + 2]! - values[i - 1]!);
  const steps = Math.min(128, Math.max(2, Math.ceil(length / 16)));
  const points: SurveyPoint[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps,
      u = 1 - t;
    const sample = (axis: number): number =>
      u * u * u * values[axis]! +
      3 * t * u * u * values[axis + 3]! +
      3 * t * t * u * values[axis + 6]! +
      t * t * t * values[axis + 9]!;
    points.push({ x: 500 + sample(0) * scale, y: 500 - sample(2) * scale, deckM: sample(1) });
  }
  return simplifyRoad(points);
}

function structure(elev: DataView | undefined, k: number): GeoJsonLine['structure'] {
  if (!elev) return;
  const a = elev.getFloat32(k * 8, true),
    b = elev.getFloat32(k * 8 + 4, true);
  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error('道路相对地面高度无效');
  if (Math.min(a, b) < -3) return 'tunnel';
  if (Math.max(a, b) > 3) return 'elevated';
}
export function network(tables: Table[]): {
  lines: GeoJsonLine[];
  connections: OutsideConnection[];
} {
  const lines: GeoJsonLine[] = [],
    connections: OutsideConnection[] = [];
  let total = 0;
  for (const table of tables) {
    const fields = table.fields;
    if (fields.has('Game.Net.Marker') || fields.has('Game.Common.Deleted')) continue;
    const road = fields.has('Game.Net.Road');
    if (!road && !fields.has('Game.Net.TrainTrack')) continue;
    if ((total += table.count) > 100000) throw new Error('路网太大，建议仅用 Carto 导出需要的线路');
    const segments = table.read();
    const data = segments.get(curve);
    if (!data || data.length !== table.count * 48)
      throw new Error('当前版本的道路曲线格式尚不支持');
    const coords = view(fields.get(curve)! & 32 ? columns(data, 12) : data);
    const levels = segments.get(elevation);
    const elev =
      levels && levels.length === 8 * table.count && !(fields.get(elevation)! & 32)
        ? view(levels)
        : undefined;
    const transport = road ? 'road' : 'rail';
    for (let i = 0; i < table.count; i++) {
      for (const points of clipLine(path(coords, i * 48))) {
        if (points.length < 2) continue;
        lines.push({ kind: 'road', transport, structure: structure(elev, i), points });
        for (const { x, y } of [points[0]!, points[points.length - 1]!]) {
          // A boundary intersection is observable. It does not imply a working
          // traffic connection in the simulation.
          if (Math.min(x, y, 1000 - x, 1000 - y) > 0.001) continue;
          if (
            connections.some(
              (c) => c.kind === transport && Math.hypot(c.position.x - x, c.position.y - y) < 0.05,
            )
          )
            continue;
          if (connections.length >= 512) throw new Error('超出工程支持的图边交点数量');
          const no = connections.length + 1;
          connections.push({
            id: 'rim-' + no,
            name: (road ? '公路' : '铁路') + '过图界 ' + no,
            kind: transport,
            position: { x, y },
          });
        }
      }
    }
  }
  return { lines, connections };
}
