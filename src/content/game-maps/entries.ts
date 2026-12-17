export const landscapes = ['河流', '海岸', '岛屿', '湖泊', '山地', '平原'] as const;
export type Landscape = (typeof landscapes)[number];
export const basePack = '基础游戏';
// These are identifiers and editorial notes, deliberately independent of any terrain provider.
export interface MapEntry {
  name: string;
  label: string;
  terrain: readonly Landscape[];
  pack: string;
  feature: string;
  tip: string;
}
export function entry(
  name: string,
  label: string,
  terrain: readonly Landscape[],
  feature: string,
  tip: string,
  pack = basePack,
): MapEntry {
  return { name, label, terrain, feature, tip, pack };
}
