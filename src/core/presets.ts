import { twinRivers } from '../content/plans/twinRivers';
import { harbor } from '../content/plans/harbor';
import { freight } from '../content/plans/freight';
import { lake } from '../content/plans/lake';
import { blueprintIds as sheetIds, EXTRA_LAYER_DEFAULT } from './schema';
import type {
  FacilityGroup,
  LandmarkKind,
  ViewLevel,
  LayerConfig,
  LayerId,
} from '../types/planner';

import type { SamplePreset } from './preset-index';
export type { SamplePreset } from './preset-index';

export const blueprintIds = Object.freeze([...sheetIds, 'underground', 'facilities'] as const);
export const VIEW_LEVELS = Object.freeze(['all', 'underground', 'ground', 'elevated'] as const);
export const FACILITY_GROUPS = Object.freeze(['transport', 'civic', 'utility'] as const);
export const FACILITY_KIND = Object.freeze<Record<LandmarkKind, FacilityGroup>>({
  bus_station: 'transport',
  bus_stop: 'transport',
  taxi_stand: 'transport',
  metro_station: 'transport',
  bike_hub: 'transport',
  airport: 'transport',
  train_station: 'transport',
  freight_station: 'transport',
  port: 'transport',
  transit_hub: 'transport',
  park_ride: 'transport',
  civic: 'civic',
  hospital: 'civic',
  police: 'civic',
  fire: 'civic',
  university: 'civic',
  school: 'civic',
  culture: 'civic',
  cemetery: 'civic',
  post_telecom: 'civic',
  park_eco: 'civic',
  power: 'utility',
  water: 'utility',
  sewage: 'utility',
  recycling: 'utility',
});
export const MAJOR_HUBS = Object.freeze(
  new Set<LandmarkKind>([
    'airport',
    'train_station',
    'port',
    'transit_hub',
    'metro_station',
    'bus_station',
    'hospital',
    'civic',
    'power',
  ]),
);
const CONTEXT_ALPHA = Object.freeze({
  underground: 0.24,
  ground: 0.22,
  elevated: 0.28,
});

/**
 * 按当前视角返回要素亮度权重，未指定视角时保持全层。
 * @throws 无。
 */
export function levelAlpha(
  level: ViewLevel | undefined,
  target: Exclude<ViewLevel, 'all'>,
): number {
  if (!level || level === 'all' || level === target) {
    return 1;
  }
  return CONTEXT_ALPHA[level];
}

/**
 * 创建独立图层配置，避免工程间共用可变状态。
 * @throws 无。
 */
export function createDefaultLayers(): Record<LayerId, LayerConfig> {
  return {
    terrain: {
      id: 'terrain',
      label: '地形底图',
      description: '游戏俯视图 / 高度图 / 示例地形',
      visible: true,
      opacity: 0.92,
      color: '#64748b',
    },
    geojson: {
      id: 'geojson',
      label: 'Carto 矢量层',
      description: 'CS2 Carto / QGIS 导出的 GeoJSON',
      visible: true,
      opacity: 0.78,
      color: '#38bdf8',
    },
    grid: {
      id: 'grid',
      label: '地图标尺网格',
      description: 'CS2 14.336km / CS1 17.28km 比例辅助线',
      visible: true,
      opacity: 0.35,
      color: '#93c5fd',
    },
    zones: {
      id: 'zones',
      label: '功能分区',
      description: '住宅、商业、工业、办公与滨水公园',
      visible: true,
      opacity: 0.52,
      color: '#22c55e',
    },
    highways: {
      id: 'highways',
      label: '高速与立交',
      description: '高速骨架、对外通道与立交枢纽',
      visible: true,
      opacity: 1,
      color: '#f97316',
    },
    arterials: {
      id: 'arterials',
      label: '主次干道',
      description: '城市主干道、次干道与跨江桥通道',
      visible: true,
      opacity: 0.96,
      color: '#facc15',
    },
    transit: {
      id: 'transit',
      label: '轨交与货运',
      description: '地铁、城轨、有轨电车与轮渡干线',
      visible: true,
      opacity: 0.95,
      color: '#ff81c2',
    },
    underground: {
      id: 'underground',
      label: '地下隧道与地铁',
      description: '地下道路、地铁与地下站井',
      ...EXTRA_LAYER_DEFAULT,
      color: '#06b6d4',
    },
    facilities: {
      id: 'facilities',
      label: '基础设施与站场',
      description: '交通站场、市政公服与水电环保',
      ...EXTRA_LAYER_DEFAULT,
      color: '#f43f5e',
    },
    notes: {
      id: 'notes',
      label: '防堵车批注',
      description: '关键立交、污染避让与施工顺序提示',
      visible: true,
      opacity: 1,
      color: '#fb7185',
    },
  };
}

/**
 * 直接调用绘图入口时兼容尚未经过工程解析的旧图层对象，不修改传入值。
 * @throws 无。
 */
export function completeLayers(layers: Record<LayerId, LayerConfig>): Record<LayerId, LayerConfig> {
  if (layers.underground && layers.facilities) {
    return layers;
  }
  const defaults = createDefaultLayers();
  return {
    ...layers,
    underground: layers.underground ?? defaults.underground,
    facilities: layers.facilities ?? defaults.facilities,
  };
}

export const SAMPLE_PRESETS: readonly SamplePreset[] = [twinRivers, harbor, freight, lake];

export { buildSampleTerrainCanvas } from './terrain-generator';
