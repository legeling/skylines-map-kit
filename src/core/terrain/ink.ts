import { createDefaultLayers } from '../preset-index';
import { drawInk } from '../protocol/draw-ink';
import type { Project } from '../schema';
import type { RasterIO } from '../protocol/exchange';
import { pngBytes } from '../protocol/png';
import { hasVisiblePlan } from './package';

export function kitOverlay(p: Project, io: RasterIO): Uint8Array<ArrayBuffer> | undefined {
  if (!hasVisiblePlan(p)) return;
  const layers = createDefaultLayers();
  for (const layer of Object.values(layers)) Object.assign(layer, p.layers[layer.id]);
  return pngBytes(drawInk(io, p.plan, layers, 4096));
}
