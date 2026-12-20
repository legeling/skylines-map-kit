import type { GameVersion, MapPlan, RoadFeature } from '../types/planner';

/**
 * 两代游戏共用 8 米划区小格，单侧最大划区进深与购地区块网格不同。
 * 图幅本身由 `SPAN_M` 定义，这里只记录施工换算需要的游戏网格常量。
 */
export const GAME_GRID = Object.freeze({
  cellM: 8,
  zoneDepthCells: Object.freeze<Record<GameVersion, number>>({
    cs2: 6,
    cs1: 4,
  }),
  tileGrid: Object.freeze<Record<GameVersion, number>>({
    cs2: 23,
    cs1: 9,
  }),
  unitsPerMap: 1000,
  metresPerKm: 1000,
});

/**
 * 道路真实路幅（米）。普通道路每条车道 4 米并含两侧 4 米人行道：
 * 2 车道 16 m、4 车道 24 m、6 车道 32 m。高速每个单向车行道为 4 + 4n 米。
 * 双向高速按两条单向车行道并行计算：屏障岛 .cok 存档里原版高速两条车行道中心线实测相距约 20 m，
 * 即 16 m 车行道之间留 4 m，6 车道双向合计 16 + 4 + 16 = 36 m。
 */
export const ROAD_WIDTH_M = Object.freeze({
  laneM: 4,
  streetEdgeM: 8,
  carriagewayEdgeM: 4,
  medianM: 4,
  directions: 2,
  standardLanes: Object.freeze<Record<RoadFeature['tier'], number>>({
    highway: 6,
    arterial: 4,
    collector: 2,
    local: 2,
  }),
});

/**
 * 一个规划单位对应的米数。标准工程坐标为 0–1000，图幅为 mapSizeKm 公里，
 * 因此二代 1p = 14.336 m，初代 1p = 17.28 m。
 * @throws 无。
 */
export function metresPerUnit(plan: Pick<MapPlan, 'mapSizeKm'>): number {
  return (plan.mapSizeKm * GAME_GRID.metresPerKm) / GAME_GRID.unitsPerMap;
}

/**
 * 米换算为规划单位。
 * @throws 无。
 */
export function toUnits(metres: number, plan: Pick<MapPlan, 'mapSizeKm'>): number {
  return metres / metresPerUnit(plan);
}

/**
 * 规划单位换算为米。
 * @throws 无。
 */
export function toMetres(units: number, plan: Pick<MapPlan, 'mapSizeKm'>): number {
  return units * metresPerUnit(plan);
}

/**
 * 按道路等级、车道数和单双向返回游戏里的真实路幅（米），供立交接口、施工描红与尺寸复核共用。
 * 展板和蓝图的笔宽另有放大，不能用这里的数值去画海报。
 * @throws 无。
 */
export function physicalRoadWidthM(road: Pick<RoadFeature, 'tier' | 'lanes' | 'oneway'>): number {
  const lanes = road.lanes ?? ROAD_WIDTH_M.standardLanes[road.tier];
  if (road.tier !== 'highway') {
    return ROAD_WIDTH_M.streetEdgeM + ROAD_WIDTH_M.laneM * lanes;
  }

  if (road.oneway) {
    return ROAD_WIDTH_M.carriagewayEdgeM + ROAD_WIDTH_M.laneM * lanes;
  }

  // 双向高速按两条单向车行道加中央分隔带计算，奇数车道向上取整到每侧。
  const perDirection = Math.ceil(lanes / ROAD_WIDTH_M.directions);
  const carriageway = ROAD_WIDTH_M.carriagewayEdgeM + ROAD_WIDTH_M.laneM * perDirection;
  return carriageway * ROAD_WIDTH_M.directions + ROAD_WIDTH_M.medianM;
}

/**
 * 换算成规划单位的真实路幅。
 * @throws 无。
 */
export function physicalRoadWidth(
  road: Pick<RoadFeature, 'tier' | 'lanes' | 'oneway'>,
  plan: Pick<MapPlan, 'mapSizeKm'>,
): number {
  return toUnits(physicalRoadWidthM(road), plan);
}
