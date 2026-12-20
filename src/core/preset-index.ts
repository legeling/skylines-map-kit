import type { SampleKind } from './surfaces';
import type {
  FacilityGroup,
  LandmarkKind,
  ViewLevel,
  LayerConfig,
  LayerId,
  MapPlan,
  PlanningStyle,
} from '../types/planner';

export interface SamplePreset {
  id: string;
  label: string;
  badge: string;
  terrainKind: SampleKind;
  terrainSummary: string;
  windDirection: string;
  plan: MapPlan;
}

export interface SamplePresetMeta {
  id: string;
  label: string;
  badge: string;
  terrainKind: SampleKind;
  terrainSummary: string;
  windDirection: string;
  title: string;
  summary: string;
  gameVersion: 'cs1' | 'cs2';
  mapSizeKm: number;
  roads: number;
  zones: number;
  transit: number;
  style: PlanningStyle;
  author: string;
  coverUrl: string;
}

const PRESET_MODULES = Object.freeze({
  'twin-rivers-cs2': () => import('../content/plans/twinRivers'),
  'harbor-peninsula': () => import('../content/plans/harbor'),
  'freight-ring': () => import('../content/plans/freight'),
  'lakeside-cs1': () => import('../content/plans/lake'),
});

export const SAMPLE_PRESET_META: readonly SamplePresetMeta[] = Object.freeze([
  Object.freeze({
    id: 'twin-rivers-cs2',
    label: '双江交汇平原（内置示例 · CS2）',
    badge: '内置示例',
    terrainKind: 'twin_rivers',
    terrainSummary:
      '北侧为东西向山麓缓坡，两条河流在中部交汇后向西南入海；中部冲积平原适合核心城区，东南角靠近下风向与高速干线适合独立工业与货运港区。',
    windDirection: '西北风（向东南吹）',
    title: '双江交汇大都会',
    summary: '江北站与大学城共用北环中轴互通，东港货车经东翼高速独立进出。',
    gameVersion: 'cs2',
    mapSizeKm: 14.336,
    roads: 440,
    zones: 17,
    transit: 8,
    style: 'balanced',
    author: '凌小添丶',
    coverUrl: './cases/twin-rivers-cs2.webp',
  }),
  Object.freeze({
    id: 'harbor-peninsula',
    label: '半岛深水港湾（内置示例 · CS2）',
    badge: '内置示例',
    terrainKind: 'harbor_peninsula',
    terrainSummary:
      '西北部为内陆高地与主干高速走廊，中部伸入海湾形成半岛核心区，东南部深水良港适合航运与物流集散。',
    windDirection: '西风（向东吹）',
    title: '半岛深水港城',
    summary: '货车经疏港环岛进码头，海湾大桥接通老城和东湾，电车沿半岛中轴南行。',
    gameVersion: 'cs2',
    mapSizeKm: 14.336,
    roads: 370,
    zones: 16,
    transit: 6,
    style: 'transit_first',
    author: '凌小添丶',
    coverUrl: './cases/harbor-peninsula.webp',
  }),
  Object.freeze({
    id: 'freight-ring',
    label: '环城货运走廊（内置示例 · CS2）',
    badge: '客货分流',
    terrainKind: 'freight_plain',
    terrainSummary:
      '北岸平原有两条对外交通廊道。南岸东段临近铁路和下风口，西侧小支流不设大型枢纽。中部河面较窄，适合做两座功能不同的桥。',
    windDirection: '西北风（向东南吹）',
    title: '环城多式联运枢纽',
    summary: '科创大道接北环，商务轴跨东环直达机场。货车从东南立交进出铁路港。',
    gameVersion: 'cs2',
    mapSizeKm: 14.336,
    roads: 440,
    zones: 19,
    transit: 6,
    style: 'grid_metro',
    author: '凌小添丶',
    coverUrl: './cases/freight-ring.webp',
  }),
  Object.freeze({
    id: 'lakeside-cs1',
    label: '环湖双城（内置示例 · CS1）',
    badge: '滨水规划',
    terrainKind: 'lake_basin',
    terrainSummary:
      '中部湖泊串起两段河道。南岸可沿缓坡发展居住与就业，北岸东侧有对外铁路走廊，桥梁应尽量落在东西两侧的河道窄口。初代污染控制以地面、水流与噪声为准。',
    windDirection: '西南风（向东北吹）',
    title: '环湖山水双城',
    summary:
      '北岸商圈与西湾大学隔湖相望。单轨沿湖岸串联校区与东堤住区，西汊地铁分担跨湖通勤，缆车从西湾站直达山顶公园。',
    gameVersion: 'cs1',
    mapSizeKm: 17.28,
    roads: 441,
    zones: 16,
    transit: 7,
    style: 'scenic_clusters',
    author: '凌小添丶',
    coverUrl: './cases/lakeside-cs1.webp',
  }),
]);

const META_BY_ID = new Map(SAMPLE_PRESET_META.map((preset) => [preset.id, preset]));
const META_BY_TERRAIN = new Map(SAMPLE_PRESET_META.map((preset) => [preset.terrainKind, preset]));

/**
 * 按稳定标识返回示例城市的轻量元数据。
 * @throws 标识未登记时抛出错误。
 */
export function presetMeta(idOrTerrain: string): SamplePresetMeta {
  const byId = META_BY_ID.get(idOrTerrain);
  if (byId) {
    return byId;
  }
  const byTerrain = META_BY_TERRAIN.get(idOrTerrain as SampleKind);
  if (byTerrain) {
    return byTerrain;
  }
  throw new Error('未登记的示例城市 ' + idOrTerrain);
}

/**
 * 按需载入一座示例城市的完整规划数据，页面首屏只保留元数据。
 * @throws 规划分片缺失或导出名异常时抛出错误。
 */
export async function loadPreset(idOrTerrain: string): Promise<SamplePreset> {
  const meta = presetMeta(idOrTerrain);
  const load = PRESET_MODULES[meta.id as keyof typeof PRESET_MODULES];
  if (!load) {
    throw new Error('示例城市分片未登记 ' + meta.id);
  }
  const module = await load();
  const preset = Object.values(module).find((value) => {
    if (!value || typeof value !== 'object') {
      return false;
    }
    return 'id' in value && value.id === meta.id;
  }) as SamplePreset | undefined;
  if (!preset) {
    throw new Error('示例城市分片导出无效 ' + meta.id);
  }
  return preset;
}

export const blueprintIds = Object.freeze([
  'zones',
  'highways',
  'arterials',
  'transit',
  'notes',
  'underground',
  'facilities',
] as const);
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
const EXTRA_LAYER_DEFAULT = Object.freeze({
  visible: true,
  opacity: 0.86,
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
