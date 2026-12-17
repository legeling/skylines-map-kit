import { twinRivers } from '../content/plans/twinRivers';
import { harbor } from '../content/plans/harbor';
import { freight } from '../content/plans/freight';
import { lake } from '../content/plans/lake';
import type { SampleKind } from './surfaces';
import type { LayerConfig, LayerId, MapPlan } from '../types/planner';

export interface SamplePreset {
  id: string;
  label: string;
  badge: string;
  terrainKind: SampleKind;
  terrainSummary: string;
  windDirection: string;
  plan: MapPlan;
}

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

export const SAMPLE_PRESETS: readonly SamplePreset[] = [twinRivers, harbor, freight, lake];

export { buildSampleTerrainCanvas } from './terrain-generator';
