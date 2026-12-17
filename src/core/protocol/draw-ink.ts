import type { MapPlan, RenderOptions } from '../../types/planner';
import { renderBlueprint, requireInk } from '../renderer';
import type { RasterIO } from './exchange';
import { checkAlpha } from './png';
import type { Size } from './schema';

// A preview can be empty while the user switches layers. Only export requires visible ink.
export function paintInk(
  context: CanvasRenderingContext2D,
  plan: MapPlan,
  layers: RenderOptions['layers'],
  size: Size,
): void {
  renderBlueprint(context, plan, {
    size,
    layers,
    terrainImage: null,
    geojsonOverlay: null,
    transparentBackground: true,
    includeLegend: false,
    includeAuthorBadge: false,
    selectedItem: null,
    draftPoints: [],
    showControlHandles: false,
  });
}

// Standalone PNGs, the map kit and per-layer exchange all use the same canvas
// settings and encoder. Mixing GPU/CPU canvases gives different edge coverage.
export function drawInk(
  io: RasterIO,
  plan: MapPlan,
  layers: RenderOptions['layers'],
  size: Size,
): string {
  requireInk(plan, layers);
  const surface = io.create(size);
  try {
    paintInk(surface.context, plan, layers, size);
    checkAlpha(surface.context.getImageData(0, 0, size, size).data);
    return surface.png();
  } finally {
    surface.release();
  }
}
