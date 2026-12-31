import { browserIO } from './protocol/browser';
import { drawInk } from './protocol/draw-ink';
import { pngBytes } from './protocol/png';
import { type Project } from './schema';
import type { Relief } from './terrain/grid';
import { renderBlueprint, fullLayers } from './renderer';
import { paintCalibration } from './construction';
import { posterDimensions, renderShowcasePoster, type PosterSheet } from './poster-renderer';
import type { SampleKind } from './surfaces';
import type { GeoJsonOverlay, LayerConfig, LayerId, MapPlan, Phase } from '../types/planner';

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function slugifyTitle(title: string): string {
  const cleaned = title
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  return cleaned || 'skylines-plan';
}

function exportCanvasToPng(canvas: HTMLCanvasElement, filename: string): Promise<void> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('PNG 编码失败，请尝试降低导出分辨率'));
        return;
      }
      triggerDownload(blob, filename);
      resolve();
    }, 'image/png');
  });
}

/** 游戏内叠图模组：二代 Image Overlay，初代 Image Overlay Renewal（兼容旧版 OverLayer 的 overlay.png）。 */
export type OverlayTarget = 'cs2_image_overlay' | 'cs1_image_overlay';

const OVERLAY_GAME = Object.freeze<Record<OverlayTarget, 'cs2' | 'cs1'>>({
  cs2_image_overlay: 'cs2',
  cs1_image_overlay: 'cs1',
});

/**
 * 导出游戏内施工描红：真实路幅、真实匝道与固定设施真实外框的透明 PNG，只含勾选的图层。
 * @throws 没有可见要素或 PNG 编码失败时抛出错误。
 */
export async function exportOverlayPng(params: {
  plan: MapPlan;
  layers: Record<LayerId, LayerConfig>;
  resolution: 2048 | 4096;
  target: OverlayTarget;
}): Promise<string> {
  const png = pngBytes(drawInk(browserIO, params.plan, params.layers, params.resolution));
  const game = OVERLAY_GAME[params.target];
  const filename = `${slugifyTitle(params.plan.title)}-${game}-construction-${params.resolution}.png`;
  triggerDownload(new Blob([png], { type: 'image/png' }), filename);
  return filename;
}

/**
 * 导出对位校准图：四角与中心十字、正北箭头、1 km 比例尺、购地区块网格和存档原生道路。
 * @throws 浏览器不支持 Canvas 或 PNG 编码失败时抛出错误。
 */
export async function exportCalibrationPng(params: {
  plan: MapPlan;
  anchors: GeoJsonOverlay | null;
  resolution: 2048 | 4096;
}): Promise<string> {
  const size = params.resolution;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('浏览器不支持 Canvas 2D 导出');
  }
  paintCalibration(ctx, params.plan, size, params.anchors);
  const game = params.plan.gameVersion;
  const filename = `${slugifyTitle(params.plan.title)}-${game}-calibration-${size}.png`;
  await exportCanvasToPng(canvas, filename);
  return filename;
}

/**
 * 按预览所选分期导出展板 PNG，建筑总规可直接复用网页已解码的地形。
 * @throws 浏览器不支持 Canvas 或 PNG 编码失败时抛出错误。
 */
export async function exportMasterplanPosterPng(params: {
  plan: MapPlan;
  sheet: PosterSheet;
  project?: Project;
  relief?: Relief | null;
  maxPhase?: Phase;
  region?: import('./planning/analyze').Region;
  terrainImage: CanvasImageSource | null;
  terrainKind?: SampleKind;
  photo?: boolean;
  geojsonOverlay: GeoJsonOverlay | null;
  resolution: 2048 | 4096;
}): Promise<string> {
  const { width, height } = posterDimensions(params.resolution, params.sheet);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('浏览器不支持 Canvas 2D 导出');
  }
  renderShowcasePoster(ctx, params.plan, {
    size: params.resolution,
    sheet: params.sheet,
    region: params.region,
    project: params.project,
    relief: params.relief,
    maxPhase: params.maxPhase,
    terrainImage: params.terrainImage,
    terrainKind: params.terrainKind,
    photo: params.photo,
    geojsonOverlay: params.geojsonOverlay,
  });
  const filename = `${slugifyTitle(params.plan.title)}-${params.sheet}-${params.resolution}.png`;
  await exportCanvasToPng(canvas, filename);
  return filename;
}

/**
 * Exports a showcase blueprint PNG with terrain, grid, title card and optional author credit.
 */
export async function exportShowcasePng(params: {
  plan: MapPlan;
  layers: Record<LayerId, LayerConfig>;
  terrainImage: HTMLImageElement | HTMLCanvasElement | null;
  geojsonOverlay: GeoJsonOverlay | null;
  includeAuthorBadge: boolean;
  resolution: 2048 | 4096;
}): Promise<string> {
  const size = params.resolution;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('浏览器不支持 Canvas 2D 导出');
  }

  renderBlueprint(ctx, params.plan, {
    size,
    layers: fullLayers(params.layers),
    terrainImage: params.terrainImage,
    geojsonOverlay: params.geojsonOverlay,
    transparentBackground: false,
    includeLegend: true,
    includeAuthorBadge: params.includeAuthorBadge,
    selectedItem: null,
    draftPoints: [],
    showControlHandles: false,
  });

  const filename = `${slugifyTitle(params.plan.title)}-blueprint.png`;
  await exportCanvasToPng(canvas, filename);
  return filename;
}

/**
 * 下载完整工程备份（含底图、地形与调查数据），体积可能达到数 MB，用于本机迁移与恢复。
 * @throws 无。
 */
export function exportPlanJson(project: Project): string {
  const { plan } = project;
  const filename = `${slugifyTitle(plan.title)}-project.json`;
  const blob = new Blob([JSON.stringify(project)], {
    type: 'application/json;charset=utf-8',
  });
  triggerDownload(blob, filename);
  return filename;
}

/**
 * 下载轻量规划 JSON：只含矢量规划，不含底图和地形，适合分享。
 * 对方需先打开同一张地图（官方地图按 officialMapId 自动匹配），再导入这份规划。
 * @throws 无。
 */
export function exportLightPlan(plan: MapPlan): string {
  const filename = `${slugifyTitle(plan.title)}-plan.json`;
  const blob = new Blob([JSON.stringify(plan)], {
    type: 'application/json;charset=utf-8',
  });
  triggerDownload(blob, filename);
  return filename;
}
