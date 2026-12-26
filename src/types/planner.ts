import type { z } from 'zod';
import type {
  gradeSchema,
  interchangeKindSchema,
  interchangeSizeSchema,
  landmarkKindSchema,
  phaseSchema,
  roadCurveSchema,
  transitModeSchema,
  zoneStyleSchema,
} from '../core/schema';
import type { categorySchema } from '../core/model-spec';
export type GameVersion = 'cs2' | 'cs1';

export type LayerId =
  | 'terrain'
  | 'geojson'
  | 'grid'
  | 'zones'
  | 'highways'
  | 'arterials'
  | 'transit'
  | 'underground'
  | 'facilities'
  | 'notes';

export type ViewLevel = 'all' | 'underground' | 'ground' | 'elevated';
export type FacilityGroup = 'transport' | 'civic' | 'utility';
export interface ViewFilters {
  viewLevel?: ViewLevel;
  facilityGroups?: Readonly<Record<FacilityGroup, boolean>>;
}

export type RoadTier = 'highway' | 'arterial' | 'collector' | 'local';

export type ZoneCategory = (typeof categorySchema.options)[number];

export type TransitMode = (typeof transitModeSchema.options)[number];
export type Grade = (typeof gradeSchema.options)[number];
export type Phase = z.infer<typeof phaseSchema>;

export type LandmarkKind = (typeof landmarkKindSchema.options)[number];

export type PlanningStyle = 'balanced' | 'transit_first' | 'grid_metro' | 'scenic_clusters';

export type ToolMode =
  | 'select'
  | 'draw_highway'
  | 'draw_arterial'
  | 'draw_collector'
  | 'draw_transit'
  | 'add_interchange'
  | 'draw_zone'
  | 'add_note';

export interface Point2D {
  /** Normalized horizontal coordinate on a 0..1000 blueprint canvas. */
  x: number;
  /** Normalized vertical coordinate on a 0..1000 blueprint canvas. */
  y: number;
}

export interface RoadFeature {
  phase?: Phase;
  id: string;
  name: string;
  tier: RoadTier;
  points: Point2D[];
  lanes?: number;
  /** 默认倒圆，风景路未指定时使用向心样条。 */
  curve?: (typeof roadCurveSchema.options)[number];
  grade?: Grade;
  /** 单行方向沿控制点排列顺序。 */
  oneway?: boolean;
  busLane?: boolean;
  bikeLane?: boolean;
  pedestrian?: boolean;
  scenic?: boolean;
  note?: string;
}

export interface InterchangeNode {
  phase?: Phase;
  id: string;
  name: string;
  position: Point2D;
  kind: (typeof interchangeKindSchema.options)[number];
  /** 立交米制尺寸档位，缺省为标准档。 */
  size?: (typeof interchangeSizeSchema.options)[number];
  note?: string;
}

export interface ZoneFeature {
  id: string;
  /** 同一逻辑分区的多个无孔面共用此标识。 */
  districtId?: string;
  name: string;
  category: ZoneCategory;
  style?: (typeof zoneStyleSchema.options)[number];
  phase?: Phase;
  targetPopulation?: number;
  targetJobs?: number;
  polygon: Point2D[];
  note?: string;
}

export interface TransitFeature {
  id: string;
  name: string;
  mode: TransitMode;
  grade?: Grade;
  phase?: Phase;
  stops: Point2D[];
  note?: string;
}

export interface NotePin {
  phase?: Phase;
  id: string;
  title: string;
  detail: string;
  position: Point2D;
  severity: 'info' | 'tip' | 'warning';
}

export interface LandmarkFeature {
  id: string;
  name: string;
  subtitle?: string;
  kind: LandmarkKind;
  cluster?: string;
  phase?: Phase;
  position: Point2D;
  note?: string;
}

export interface MapPlan {
  schemaVersion: '1.0';
  title: string;
  summary: string;
  gameVersion: GameVersion;
  mapSizeKm: number;
  officialMapId?: string;
  roads: RoadFeature[];
  interchanges: InterchangeNode[];
  zones: ZoneFeature[];
  transit: TransitFeature[];
  notes: NotePin[];
  landmarks?: LandmarkFeature[];
}

export interface LayerConfig {
  id: LayerId;
  label: string;
  description: string;
  visible: boolean;
  opacity: number;
  color: string;
}

export interface OutsideConnection {
  id: string;
  name: string;
  kind: 'road' | 'rail' | 'ship' | 'air';
  position: Point2D;
}

export interface SurveyPoint extends Point2D {
  // Carto's third coordinate, in metres, only for georeferenced elevated sections.
  deckM?: number;
}

export interface GeoJsonLine {
  transport?: 'road' | 'path' | 'rail' | 'navigation' | 'air';
  structure?: 'elevated' | 'tunnel';
  width?: number;
  points: SurveyPoint[];
  kind: 'road' | 'water' | 'boundary';
}

export interface GeoJsonPolygon {
  building?: 'low' | 'mid' | 'high' | 'industry';
  rings: Point2D[][];
  kind: 'water' | 'land' | 'zone';
}

export interface GeoJsonOverlay {
  connections?: OutsideConnection[];
  sourceName: string;
  lines: GeoJsonLine[];
  polygons: GeoJsonPolygon[];
  featureCount: number;
}

export interface PromptOptions {
  gameVersion: GameVersion;
  style: PlanningStyle;
  terrainSummary: string;
  windDirection: string;
  extraConstraints: string;
  officialMapId?: string;
  officialMapName?: string;
}

export interface AiProviderConfig {
  providerLabel: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  sendImage: boolean;
}

export type SelectedItemRef =
  | { kind: 'road'; id: string }
  | { kind: 'interchange'; id: string }
  | { kind: 'zone'; id: string }
  | { kind: 'transit'; id: string }
  | { kind: 'note'; id: string }
  | null;

export interface RenderOptions extends ViewFilters {
  maxPhase?: Phase;
  size: number;

  layers: Record<LayerId, LayerConfig>;
  terrainImage: HTMLImageElement | HTMLCanvasElement | null;
  geojsonOverlay: GeoJsonOverlay | null;
  surveyImage?: HTMLCanvasElement;
  surveyOverlayImage?: CanvasImageSource;
  transparentBackground: boolean;
  includeLegend: boolean;
  includeAuthorBadge: boolean;
  selectedItem: SelectedItemRef;
  draftPoints: Point2D[];
  showControlHandles: boolean;
  editor?: { screenSize: number; labels: boolean; daylight: boolean };
}
export type Mode = 'city' | 'edit' | 'preview' | 'poster';
export type Drawer = 'ai' | 'agent' | 'inspect' | 'export' | 'layers' | '';
