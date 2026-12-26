import type { GameVersion, LandmarkKind, MapPlan, Point2D, ZoneCategory } from '../types/planner';
import { pointInPolygon } from './geometry-edit';
import { zoneFrame } from './plan-geometry';
import { GAME_GRID, metresPerUnit } from './scale';

/** 原版固定占地设施。cells 为游戏 8 m 小格数（宽 × 进深）。 */
export interface AssetFootprint {
  id: string;
  label: string;
  cells: readonly [number, number];
  /** 分区内有这种设施锚点时优先选用本资产，例如货运站锚点选货运火车站。 */
  landmark?: LandmarkKind;
}

/**
 * 首批原版固定资产的基础占地，不含进场道路、附属升级、通航空间与站场咽喉。
 * 数据来自社区资产目录与玩家量尺的交叉核对，尚未逐项在实机复测；
 * 同一分区按数组顺序优先选用第一个能完整放下的资产。
 */
export const ASSET_FOOTPRINTS = Object.freeze<
  Record<GameVersion, Partial<Record<ZoneCategory, readonly AssetFootprint[]>>>
>({
  cs2: {
    airport: [
      { id: 'international_airport', label: '国际机场', cells: [170, 158] },
      { id: 'regional_airport', label: '支线机场', cells: [142, 47] },
    ],
    port: [
      { id: 'cargo_harbor', label: '货运港', cells: [56, 33] },
      { id: 'passenger_harbor', label: '客运港', cells: [38, 11] },
    ],
    rail_hub: [
      { id: 'train_station', label: '客运火车站', cells: [25, 14] },
      { id: 'cargo_train', label: '货运火车站', cells: [38, 17], landmark: 'freight_station' },
    ],
    university: [{ id: 'university', label: '大学', cells: [40, 28] }],
    power: [{ id: 'coal_power', label: '燃煤电厂', cells: [50, 40] }],
    water_supply: [{ id: 'water_pump', label: '抽水站', cells: [4, 6] }],
    sewage: [{ id: 'sewage_plant', label: '污水处理厂', cells: [12, 10] }],
  },
  cs1: {
    airport: [
      { id: 'international_airport', label: '国际机场', cells: [64, 64] },
      { id: 'airport', label: '机场', cells: [64, 22] },
    ],
    port: [{ id: 'cargo_harbor', label: '货运港', cells: [15, 8] }],
    rail_hub: [
      { id: 'train_station', label: '客运火车站', cells: [16, 3] },
      { id: 'cargo_train', label: '货运火车站', cells: [16, 6], landmark: 'freight_station' },
    ],
    university: [{ id: 'university', label: '大学', cells: [14, 8] }],
    power: [{ id: 'coal_power', label: '燃煤电厂', cells: [6, 5] }],
    water_supply: [{ id: 'water_pump', label: '抽水站', cells: [3, 5] }],
    sewage: [{ id: 'sewage_plant', label: '污水处理厂', cells: [8, 9] }],
  },
});

const PLACEMENT = Object.freeze({
  slideSteps: [0, -0.5, 0.5, -1, 1],
  quarterTurn: Math.PI / 2,
  edgeSamples: 2,
});

/** 资产在分区里的放置结果，坐标均为规划单位。 */
export interface AssetPlacement {
  zoneId: string;
  asset: AssetFootprint;
  center: Point2D;
  angle: number;
  /** 规划单位下的宽度与进深。 */
  width: number;
  depth: number;
  corners: Point2D[];
  fits: boolean;
  /** 放不下时短边或长边的最大缺口（米），能放下时为 0。 */
  shortfallM: number;
}

/**
 * 以资产中心、朝向和尺寸求矩形四角（顺时针）。
 * @throws 无。
 */
function rectangle(center: Point2D, angle: number, width: number, depth: number): Point2D[] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const corners: Point2D[] = [];
  for (const [u, v] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ] as const) {
    const x = (u * width) / 2;
    const y = (v * depth) / 2;
    corners.push({ x: center.x + x * cos - y * sin, y: center.y + x * sin + y * cos });
  }
  return corners;
}

/**
 * 四角和各边中点都落在分区内才算放得下，凹形分区的缺口也能被边中点发现。
 * @throws 无。
 */
function within(corners: Point2D[], polygon: Point2D[]): boolean {
  for (const [i, a] of corners.entries()) {
    const b = corners[(i + 1) % corners.length]!;
    for (let k = 0; k < PLACEMENT.edgeSamples; k++) {
      const t = k / PLACEMENT.edgeSamples;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (!pointInPolygon(p, polygon)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * 在分区主轴框内滑动寻找能完整放下资产的位置，长边优先顺着分区最长边。
 * @throws 无。
 */
function seat(
  polygon: Point2D[],
  width: number,
  depth: number,
): { center: Point2D; angle: number } | undefined {
  const frame = zoneFrame(polygon);
  for (const turn of [0, PLACEMENT.quarterTurn]) {
    const angle = frame.angle + turn;
    let spanU = frame.width;
    let spanV = frame.depth;
    if (turn) {
      spanU = frame.depth;
      spanV = frame.width;
    }
    const slackU = (spanU - width) / 2;
    const slackV = (spanV - depth) / 2;
    if (slackU < 0 || slackV < 0) {
      continue;
    }
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    for (const su of PLACEMENT.slideSteps) {
      for (const sv of PLACEMENT.slideSteps) {
        const u = su * slackU;
        const v = sv * slackV;
        const center = { x: frame.x + u * cos - v * sin, y: frame.y + u * sin + v * cos };
        if (within(rectangle(center, angle, width, depth), polygon)) {
          return { center, angle };
        }
      }
    }
  }
  return undefined;
}

/**
 * 分区内若有指定类型的设施锚点，只保留对应资产；否则排除所有带锚点要求的资产。
 * @throws 无。
 */
function candidates(
  options: readonly AssetFootprint[],
  landmarks: MapPlan['landmarks'],
  polygon: Point2D[],
): readonly AssetFootprint[] {
  const inside = new Set(
    (landmarks ?? []).filter((l) => pointInPolygon(l.position, polygon)).map((l) => l.kind),
  );
  const anchored = options.filter((o) => o.landmark && inside.has(o.landmark));
  if (anchored.length) {
    return anchored;
  }
  return options.filter((o) => !o.landmark);
}

/**
 * 为固定设施分区挑选并放置原版资产，按候选顺序选第一个能完整放下的。
 * 都放不下时返回最后一个（最小）候选的真实尺寸与缺口，绝不压缩资产尺寸。
 * 没有固定资产的分区类别返回 undefined。
 * @throws 无。
 */
export function placeAsset(
  plan: Pick<MapPlan, 'mapSizeKm' | 'gameVersion' | 'landmarks'>,
  zone: { id: string; category: ZoneCategory; polygon: Point2D[] },
  preferredAngle?: number,
): AssetPlacement | undefined {
  const listed = ASSET_FOOTPRINTS[plan.gameVersion][zone.category];
  if (!listed?.length) {
    return undefined;
  }
  const options = candidates(listed, plan.landmarks, zone.polygon);
  const unit = metresPerUnit(plan);
  const frame = zoneFrame(zone.polygon);
  for (const asset of options) {
    const width = (asset.cells[0] * GAME_GRID.cellM) / unit;
    const depth = (asset.cells[1] * GAME_GRID.cellM) / unit;
    const spot = seat(zone.polygon, width, depth);
    if (spot) {
      // 仅在原占地中心能按真实尺寸旋转时顺应邻近铁路或岸线。
      if (
        preferredAngle !== undefined &&
        within(rectangle(spot.center, preferredAngle, width, depth), zone.polygon)
      ) {
        spot.angle = preferredAngle;
      }
      return {
        zoneId: zone.id,
        asset,
        ...spot,
        width,
        depth,
        corners: rectangle(spot.center, spot.angle, width, depth),
        fits: true,
        shortfallM: 0,
      };
    }
  }

  // 最小候选也放不下：按分区中心与主轴示出真实尺寸，并报告长短边缺口。
  const asset = options[options.length - 1]!;
  const width = (asset.cells[0] * GAME_GRID.cellM) / unit;
  const depth = (asset.cells[1] * GAME_GRID.cellM) / unit;
  const long = Math.max(width, depth);
  const short = Math.min(width, depth);
  const frameLong = Math.max(frame.width, frame.depth);
  const frameShort = Math.min(frame.width, frame.depth);
  const shortfall = Math.max(long - frameLong, short - frameShort, 0) * unit;
  const center = { x: frame.x, y: frame.y };
  return {
    zoneId: zone.id,
    asset,
    center,
    angle: frame.angle,
    width,
    depth,
    corners: rectangle(center, frame.angle, width, depth),
    fits: false,
    shortfallM: shortfall,
  };
}
