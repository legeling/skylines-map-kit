import type { GameMap } from '../atlas/official';
import type { GeoJsonOverlay, Point2D } from '../../types/planner';
import { newProject } from '../../core/projects';
import type { Project } from '../../core/schema';
import sheets from './sheets.json';

// Each series is x,y pairs in thousandths of the observed square. A polygon is
// an outer ring followed by islands. See docs/usage.md for coverage and sources.
interface Sheet {
  buildable: number;
  water: number[][][];
  streams: number[][];
  ridges: number[][][];
  corridors: number[][];
  start?: number[];
}
const catalog: Readonly<Record<string, Sheet>> = sheets;
export function sheetFor(map: GameMap): Sheet {
  const sheet = catalog[map.id];
  if (!sheet) throw new Error('暂缺 ' + map.name + ' 的参考底图');
  return sheet;
}
export function sheetCaption(map: GameMap): string {
  return map.game === 'cs1' ? '中央 5 × 5 格参考图' : '全幅参考图';
}
export function sheetId(map: GameMap): string {
  return 'sheet-' + map.id;
}
export function coverage(map: GameMap): { offset: number; scale: number } {
  // The classic reference has 5 tiles across, while OverLayer covers 9.
  return map.game === 'cs1' ? { offset: 2000 / 9, scale: 5 / 9 } : { offset: 0, scale: 1 };
}
// A bounded corner cut removes pixel stair-steps but keeps map edges and
// narrows in place. The maximum displacement is smaller than one menu pixel.
export function coast(flat: number[]): number[] {
  const path: number[] = [];
  for (let i = 0; i < flat.length; i += 2) {
    const x = flat[i]!,
      y = flat[i + 1]!;
    if (x === 0 || y === 0 || x === 1000 || y === 1000) {
      path.push(x, y);
      continue;
    }
    for (const j of [(i + flat.length - 2) % flat.length, (i + 2) % flat.length]) {
      const dx = flat[j]! - x,
        dy = flat[j + 1]! - y;
      const fraction = Math.min(0.22, 3 / Math.max(1, Math.hypot(dx, dy)));
      path.push(x + dx * fraction, y + dy * fraction);
    }
  }
  return path;
}
export function vectorsFor(map: GameMap): GeoJsonOverlay {
  const sheet = sheetFor(map);
  const { offset, scale } = coverage(map);
  const project = (flat: number[]): Point2D[] => {
    const points: Point2D[] = [];
    for (let i = 0; i < flat.length; i += 2)
      points.push({ x: offset + flat[i]! * scale, y: offset + flat[i + 1]! * scale });
    return points;
  };
  const lines: GeoJsonOverlay['lines'] = [];
  for (const path of sheet.streams)
    lines.push({ kind: 'water', width: 6 * scale, points: project(path) });
  for (const path of sheet.corridors)
    lines.push({ kind: 'road', transport: 'road', width: 3.5 * scale, points: project(path) });
  return {
    sourceName: map.name + ' · ' + sheetCaption(map) + '（近似）',
    featureCount: sheet.water.length + lines.length,
    polygons: sheet.water.map((rings) => ({
      kind: 'water',
      rings: rings.map((ring) => project(coast(ring))),
    })),
    lines,
  };
}
export function sheetProject(map: GameMap, paper: string): Project {
  const name = map.name + ' · ' + sheetCaption(map);
  const doc = newProject(map.game, name, paper, 'diagram', vectorsFor(map), sheetId(map));
  doc.plan.title = map.label + ' · ' + map.name;
  doc.plan.summary = [
    map.feature,
    map.tip,
    '公开选图资料整理的近似底图，无实测高程。游戏描红前需核对位置。',
  ].join('');
  doc.layers.terrain = { visible: true, opacity: 1 };
  doc.layers.geojson = { visible: true, opacity: 1 };
  doc.layers.grid.opacity = 0.48;
  return doc;
}
