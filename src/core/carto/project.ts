import proj4 from 'proj4';
import type { CartoFrame } from './reference';
import { SPAN_M } from '../protocol/coordinates';
import type { Point2D } from '../../types/planner';

// GeoJSON positions are longitude/latitude. Some desktop exports already use the raster's UTM metres.
export function toCartoGrid(frame: CartoFrame) {
  const { epsg, left, top } = frame;
  const north = epsg >= 32601 && epsg <= 32660;
  if (!north && (epsg < 32701 || epsg > 32760))
    throw new Error('需要 WGS84 / UTM 投影，请在 Carto 检查投影设置');
  const project = proj4(
    'EPSG:4326',
    '+proj=utm +zone=' +
      (epsg % 100) +
      (north ? '' : ' +south') +
      ' +datum=WGS84 +units=m +no_defs',
  );
  const scale = 1000 / SPAN_M.cs2;
  return ([x, y]: [number, number]): Point2D => {
    const [east, northing] =
      Math.abs(x) <= 180 && Math.abs(y) <= 90 ? project.forward<[number, number]>([x, y]) : [x, y];
    if (!Number.isFinite(east) || !Number.isFinite(northing))
      throw new Error('矢量坐标无法转换，请检查 Carto 的投影');
    return { x: (east - left) * scale, y: (top - northing) * scale };
  };
}
