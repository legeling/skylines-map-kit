export type GameVersion = 'cs2' | 'cs1';

export type LayerId =
  'terrain' | 'geojson' | 'grid' | 'zones' | 'highways' | 'arterials' | 'transit' | 'notes';

export type RoadTier = 'highway' | 'arterial' | 'collector';

export type ZoneCategory =
  'residential_low' | 'residential_high' | 'commercial' | 'industrial' | 'office' | 'park';

export type TransitMode = 'metro' | 'train' | 'tram' | 'ferry';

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
  id: string;
  name: string;
  tier: RoadTier;
  points: Point2D[];
  lanes?: number;
  note?: string;
}

export interface InterchangeNode {
  id: string;
  name: string;
  position: Point2D;
  kind: 'cloverleaf' | 'trumpet' | 'stack' | 'roundabout' | 'diamond';
  note?: string;
}

export interface ZoneFeature {
  id: string;
  name: string;
  category: ZoneCategory;
  polygon: Point2D[];
  note?: string;
}

export interface TransitFeature {
  id: string;
  name: string;
  mode: TransitMode;
  stops: Point2D[];
  note?: string;
}

export interface NotePin {
  id: string;
  title: string;
  detail: string;
  position: Point2D;
  severity: 'info' | 'tip' | 'warning';
}

export interface MapPlan {
  schemaVersion: '1.0';
  title: string;
  summary: string;
  gameVersion: GameVersion;
  mapSizeKm: number;
  roads: RoadFeature[];
  interchanges: InterchangeNode[];
  zones: ZoneFeature[];
  transit: TransitFeature[];
  notes: NotePin[];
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

export interface RenderOptions {
  size: number;

  layers: Record<LayerId, LayerConfig>;
  terrainImage: HTMLImageElement | HTMLCanvasElement | null;
  geojsonOverlay: GeoJsonOverlay | null;
  surveyImage?: HTMLCanvasElement;
  transparentBackground: boolean;
  includeLegend: boolean;
  includeAuthorBadge: boolean;
  selectedItem: SelectedItemRef;
  draftPoints: Point2D[];
  showControlHandles: boolean;
  editor?: { screenSize: number; labels: boolean; daylight: boolean };
}
export type Mode = 'city' | 'edit' | 'preview';
export type Drawer = 'ai' | 'agent' | 'inspect' | 'export' | 'layers' | '';
