import type { GameMap } from '../atlas/official';

const SHEET_BUILDABLE = Object.freeze({
  'cs1-black-woods': 69,
  'cs1-cliffside-bay': 53,
  'cs1-diamond-coast': 69,
  'cs1-foggy-hills': 74,
  'cs1-grand-river': 84,
  'cs1-green-plains': 74,
  'cs1-islands': 60,
  'cs1-lagoon-shore': 56,
  'cs1-riverrun': 76,
  'cs1-sandy-beach': 63,
  'cs1-shady-strands': 57,
  'cs1-two-rivers': 78,
  'cs2-archipelago-haven': 16,
  'cs2-barrier-island': 41,
  'cs2-corral-riches': 76,
  'cs2-great-highlands': 41,
  'cs2-lakeland': 49,
  'cs2-mountain-village': 21,
  'cs2-river-delta': 42,
  'cs2-sunshine-peninsula': 60,
  'cs2-sweeping-plains': 31,
  'cs2-twin-mountain': 39,
  'cs2-waterway-pass': 53,
  'cs2-windy-fjords': 21,
  'cs2-tampere': 66,
  'cs2-san-francisco': 42,
  'cs2-driftwood-reach': 49,
  'cs2-lakeside-harbour': 26,
  'cs2-ribbon-isles': 45,
  'cs2-sanctuary-bay': 43,
  'cs2-verdant-vale': 63,
  'cs2-emerald-estuary': 54,
  'cs2-faint-mist-lake': 33,
  'cs2-jade-cliffs': 29,
  'cs2-lazuli-strait': 14,
  'cs2-red-rock-ridges': 62,
  'cs2-ember-valley': 67,
});

/**
 * 读取官方地图的轻量可建面积索引，不载入完整岸线和地形数据。
 * @throws 未登记地图时返回零，调用方可继续展示基础地图信息。
 */
export function sheetBuildable(map: GameMap): number {
  return SHEET_BUILDABLE[map.id as keyof typeof SHEET_BUILDABLE] ?? 0;
}

/**
 * 返回官方地图参考图的本地化无关标题。
 * @throws 无。
 */
export function sheetCaption(map: GameMap): string {
  if (map.game === 'cs1') {
    return '中央 5 × 5 格参考图';
  }
  return '全幅参考图';
}

/**
 * 为官方地图生成稳定的参考图工程标识。
 * @throws 无。
 */
export function sheetId(map: GameMap): string {
  return 'sheet-' + map.id;
}

/**
 * 计算两代游戏参考图在完整图幅中的偏移和缩放。
 * @throws 无。
 */
export function coverage(map: GameMap): { offset: number; scale: number } {
  if (map.game === 'cs1') {
    return { offset: 2000 / 9, scale: 5 / 9 };
  }
  return { offset: 0, scale: 1 };
}
