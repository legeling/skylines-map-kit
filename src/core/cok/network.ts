import { clipLine } from '../carto/clip';
import { simplifyRoad } from '../carto/vectors';
import { SPAN_M } from '../protocol/coordinates';
import type { GeoJsonLine, OutsideConnection, SurveyPoint } from '../../types/planner';
import { view } from './archive';
import { columns, type Table } from './world';

const NETWORK_CONSTANTS = Object.freeze({
  CURVE_COMPONENT: 'Game.Net.Curve',
  ELEVATION_COMPONENT: 'Game.Net.Elevation',
  NODE_COMPONENT: 'Game.Net.Node',
  CURVE_STRIDE_BYTES: 48,
  ELEVATION_STRIDE_BYTES: 8,
  NODE_STRIDE_BYTES: 28,
  CURVE_DELTA_LANES: 12,
  NODE_DELTA_LANES: 7,
  DELTA_FLAG_BIT: 32,
  MAX_ABS_COORD_M: 100000,
  MAX_CURVE_STEPS: 128,
  MIN_CURVE_STEPS: 2,
  STEP_LENGTH_M: 16,
  TUNNEL_THRESHOLD_M: -3,
  ELEVATED_THRESHOLD_M: 3,
  MAX_SEGMENTS: 100000,
  RIM_EPSILON: 0.001,
  DEDUP_DISTANCE: 0.5,
  MAX_CONNECTIONS: 512,
  SCALE: 1000 / SPAN_M.cs2,
  DEFAULT_ROAD_WIDTH: 1.4,
  DEFAULT_RAIL_WIDTH: 0.8,
  DEFAULT_WATERWAY_WIDTH: 3.5,
});

function sampleCurvePath(buf: DataView, offset: number): SurveyPoint[] {
  const values: number[] = [];
  for (let i = 0; i < 12; i++) {
    const val = buf.getFloat32(offset + 4 * i, true);
    if (!Number.isFinite(val) || Math.abs(val) >= NETWORK_CONSTANTS.MAX_ABS_COORD_M) {
      throw new Error('游戏路网含有无效坐标');
    }
    values.push(val);
  }

  let length = 0;
  for (let i = 3; i < 12; i += 3) {
    length += Math.hypot(values[i]! - values[i - 3]!, values[i + 2]! - values[i - 1]!);
  }

  const steps = Math.min(
    NETWORK_CONSTANTS.MAX_CURVE_STEPS,
    Math.max(
      NETWORK_CONSTANTS.MIN_CURVE_STEPS,
      Math.ceil(length / NETWORK_CONSTANTS.STEP_LENGTH_M),
    ),
  );
  const points: SurveyPoint[] = [];

  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const u = 1 - t;
    const evalAxis = (axis: number): number =>
      u * u * u * values[axis]! +
      3 * t * u * u * values[axis + 3]! +
      3 * t * t * u * values[axis + 6]! +
      t * t * t * values[axis + 9]!;
    points.push({
      x: 500 + evalAxis(0) * NETWORK_CONSTANTS.SCALE,
      y: 500 - evalAxis(2) * NETWORK_CONSTANTS.SCALE,
      deckM: Math.round(evalAxis(1) * 10) / 10,
    });
  }

  return simplifyRoad(points);
}

function classifyStructure(elev: DataView | undefined, index: number): GeoJsonLine['structure'] {
  if (!elev) {
    return undefined;
  }

  const a = elev.getFloat32(index * NETWORK_CONSTANTS.ELEVATION_STRIDE_BYTES, true);
  const b = elev.getFloat32(index * NETWORK_CONSTANTS.ELEVATION_STRIDE_BYTES + 4, true);
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    throw new Error('道路相对地面高度无效');
  }

  if (Math.min(a, b) < NETWORK_CONSTANTS.TUNNEL_THRESHOLD_M) {
    return 'tunnel';
  }
  if (Math.max(a, b) > NETWORK_CONSTANTS.ELEVATED_THRESHOLD_M) {
    return 'elevated';
  }
  return undefined;
}

function connectionKindLabel(kind: OutsideConnection['kind']): string {
  if (kind === 'road') {
    return '公路外部连接';
  }
  if (kind === 'rail') {
    return '铁路外部连接';
  }
  if (kind === 'ship') {
    return '航道外部连接';
  }
  return '航空外部连接';
}

function addUniqueConnection(
  connections: OutsideConnection[],
  kind: OutsideConnection['kind'],
  x: number,
  y: number,
  prefix: string,
): void {
  const clampedX = Math.max(0, Math.min(1000, Math.round(x * 100) / 100));
  const clampedY = Math.max(0, Math.min(1000, Math.round(y * 100) / 100));

  for (const existing of connections) {
    if (
      existing.kind === kind &&
      Math.hypot(existing.position.x - clampedX, existing.position.y - clampedY) <
        NETWORK_CONSTANTS.DEDUP_DISTANCE
    ) {
      return;
    }
  }

  if (connections.length >= NETWORK_CONSTANTS.MAX_CONNECTIONS) {
    throw new Error('超出工程支持的外部连接数量上限');
  }

  const index = connections.length + 1;
  connections.push({
    id: prefix + '-' + index,
    name: connectionKindLabel(kind) + ' ' + index,
    kind,
    position: { x: clampedX, y: clampedY },
  });
}

function classifyNetworkTable(fields: ReadonlyMap<string, number>): {
  transport: 'road' | 'rail' | 'navigation';
  connectionKind: OutsideConnection['kind'];
  defaultWidth: number;
} | null {
  if (fields.has('Game.Net.Road')) {
    return {
      transport: 'road',
      connectionKind: 'road',
      defaultWidth: NETWORK_CONSTANTS.DEFAULT_ROAD_WIDTH,
    };
  }
  if (fields.has('Game.Net.TrainTrack')) {
    return {
      transport: 'rail',
      connectionKind: 'rail',
      defaultWidth: NETWORK_CONSTANTS.DEFAULT_RAIL_WIDTH,
    };
  }
  if (fields.has('Game.Net.Waterway')) {
    return {
      transport: 'navigation',
      connectionKind: 'ship',
      defaultWidth: NETWORK_CONSTANTS.DEFAULT_WATERWAY_WIDTH,
    };
  }
  return null;
}

/**
 * 从 CS2 ECS 表中提取既有道路、铁路、航道曲线及真实外部连接点。
 *
 * @throws 当曲线数据格式异常或超上限时抛出错误
 */
export function network(tables: Table[]): {
  lines: GeoJsonLine[];
  connections: OutsideConnection[];
} {
  const lines: GeoJsonLine[] = [];
  const connections: OutsideConnection[] = [];
  let totalSegments = 0;

  for (const table of tables) {
    const fields = table.fields;
    if (fields.has('Game.Net.Marker') || fields.has('Game.Common.Deleted')) {
      continue;
    }

    // 仅处理带完整曲线的边表（公路、铁路、航道），外部连接由真实曲线过图界交点精准确定。
    if (!fields.has('Game.Net.Edge') || !fields.has(NETWORK_CONSTANTS.CURVE_COMPONENT)) {
      continue;
    }

    const classified = classifyNetworkTable(fields);
    if (!classified) {
      continue;
    }

    totalSegments += table.count;
    if (totalSegments > NETWORK_CONSTANTS.MAX_SEGMENTS) {
      throw new Error('路网太大，建议仅用 Carto 导出需要的线路');
    }

    const segments = table.read();
    const curveData = segments.get(NETWORK_CONSTANTS.CURVE_COMPONENT);
    if (!curveData || curveData.length !== table.count * NETWORK_CONSTANTS.CURVE_STRIDE_BYTES) {
      throw new Error('当前版本的道路曲线格式尚不支持');
    }

    const curveFlags = fields.get(NETWORK_CONSTANTS.CURVE_COMPONENT)!;
    let decodedCurve: Uint8Array;
    if ((curveFlags & NETWORK_CONSTANTS.DELTA_FLAG_BIT) !== 0) {
      decodedCurve = columns(curveData, NETWORK_CONSTANTS.CURVE_DELTA_LANES);
    } else {
      decodedCurve = curveData;
    }
    const coords = view(decodedCurve);

    const elevData = segments.get(NETWORK_CONSTANTS.ELEVATION_COMPONENT);
    const elevFlags = fields.get(NETWORK_CONSTANTS.ELEVATION_COMPONENT);
    let elevView: DataView | undefined;
    if (
      elevData &&
      elevData.length === NETWORK_CONSTANTS.ELEVATION_STRIDE_BYTES * table.count &&
      elevFlags !== undefined &&
      (elevFlags & NETWORK_CONSTANTS.DELTA_FLAG_BIT) === 0
    ) {
      elevView = view(elevData);
    }

    for (let i = 0; i < table.count; i++) {
      const structure = classifyStructure(elevView, i);
      const clipped = clipLine(sampleCurvePath(coords, i * NETWORK_CONSTANTS.CURVE_STRIDE_BYTES));

      for (const points of clipped) {
        if (points.length < 2) {
          continue;
        }

        let lineKind: GeoJsonLine['kind'] = 'road';
        if (classified.transport === 'navigation') {
          lineKind = 'water';
        }

        const line: GeoJsonLine = {
          kind: lineKind,
          transport: classified.transport,
          structure,
          points,
        };
        if (structure === 'elevated') {
          line.width = classified.defaultWidth;
        }
        lines.push(line);

        const endpoints = [points[0]!, points[points.length - 1]!];
        for (const endpoint of endpoints) {
          const distToRim = Math.min(endpoint.x, endpoint.y, 1000 - endpoint.x, 1000 - endpoint.y);
          if (distToRim > NETWORK_CONSTANTS.RIM_EPSILON) {
            continue;
          }
          addUniqueConnection(
            connections,
            classified.connectionKind,
            endpoint.x,
            endpoint.y,
            'rim',
          );
        }
      }
    }
  }

  return { lines, connections };
}
