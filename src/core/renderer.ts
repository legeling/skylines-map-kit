import { roadWidth } from './route-labels';
import { drawLabels, drawBlocks } from './cartography';
import {
  drawControlHandles,
  drawGeoJsonOverlay,
  drawGrid,
  drawShowcaseOverlay,
} from './renderer-overlays';
import type {
  InterchangeNode,
  MapPlan,
  NotePin,
  RenderOptions,
  RoadFeature,
  TransitFeature,
  ZoneCategory,
  ZoneFeature,
} from '../types/planner';

export const ZONE_STYLE: Record<ZoneCategory, { fill: string; stroke: string; label: string }> = {
  residential_low: { fill: '#4ade80', stroke: '#86efac', label: '低密住宅' },
  residential_high: { fill: '#16a34a', stroke: '#4ade80', label: '高密住宅' },
  commercial: { fill: '#38bdf8', stroke: '#7dd3fc', label: '商业核心' },
  industrial: { fill: '#f59e0b', stroke: '#fcd34d', label: '工业货运' },
  office: { fill: '#57cfe8', stroke: '#a5e4fc', label: '办公科教' },
  park: { fill: '#2dd4bf', stroke: '#99f6e4', label: '公园绿地' },
};

const TRANSIT_COLOR: Record<TransitFeature['mode'], string> = {
  metro: '#ff81c2',
  train: '#f43f5e',
  tram: '#22d3ee',
  ferry: '#38bdf8',
};

function px(val: number, scale: number): number {
  return val * scale;
}

function drawZones(
  ctx: CanvasRenderingContext2D,
  zones: ZoneFeature[],
  scale: number,
  opacity: number,
  selectedId: string | null,
  detail: boolean,
): void {
  ctx.save();
  for (const zone of zones) {
    if (zone.polygon.length < 3) continue;
    const style = ZONE_STYLE[zone.category];
    const isSelected = selectedId === zone.id;

    ctx.beginPath();
    zone.polygon.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(px(pt.x, scale), px(pt.y, scale));
      else ctx.lineTo(px(pt.x, scale), px(pt.y, scale));
    });
    ctx.closePath();

    ctx.globalAlpha = Math.min(0.85, opacity * (isSelected ? 1.25 : 0.72));
    ctx.fillStyle = style.fill;
    ctx.fill();

    ctx.globalAlpha = Math.min(1, opacity * 1.55);
    ctx.strokeStyle = isSelected ? '#ffffff' : style.stroke;
    ctx.lineWidth = (isSelected ? 3.5 : 2) * scale;
    ctx.setLineDash([8 * scale, 5 * scale]);
    ctx.stroke();
    ctx.setLineDash([]);
    if (detail) {
      ctx.save();
      ctx.clip();
      ctx.scale(scale, scale);
      drawBlocks(ctx, zone, style.stroke, opacity);
      ctx.restore();
    }
  }
  ctx.restore();
}

function drawRoadGroup(
  ctx: CanvasRenderingContext2D,
  roads: RoadFeature[],
  scale: number,
  opacity: number,
  selectedId: string | null,
  detail: boolean,
  daylight = false,
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = opacity;

  for (const road of roads) {
    if (road.points.length < 2) continue;
    const isSelected = selectedId === road.id;
    const baseWidth = roadWidth(road);
    const strokeColor = daylight
      ? road.tier === 'highway'
        ? '#ec8543'
        : road.tier === 'arterial'
          ? '#fffdf1'
          : '#e5f3fb'
      : road.tier === 'highway'
        ? '#ff913c'
        : road.tier === 'arterial'
          ? '#facc15'
          : '#38bdf8';

    ctx.beginPath();
    road.points.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(px(pt.x, scale), px(pt.y, scale));
      else ctx.lineTo(px(pt.x, scale), px(pt.y, scale));
    });

    ctx.strokeStyle = isSelected
      ? daylight
        ? '#1878e7'
        : '#ffffff'
      : daylight
        ? '#254055ae'
        : 'rgba(15, 23, 42, 0.9)';
    ctx.lineWidth = (baseWidth + (isSelected ? 6 : 4)) * scale;
    ctx.stroke();

    if (detail && !daylight) {
      ctx.shadowColor = strokeColor;
      ctx.shadowBlur = 11 * scale;
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = baseWidth * scale;
    ctx.stroke();

    ctx.shadowBlur = 0;
    if (road.tier !== 'collector' && (!daylight || road.tier === 'highway')) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.lineWidth = 1.4 * scale;
      ctx.setLineDash([7 * scale, 7 * scale]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  ctx.restore();
}

function drawInterchanges(
  ctx: CanvasRenderingContext2D,
  interchanges: InterchangeNode[],
  scale: number,
  opacity: number,
  selectedId: string | null,
): void {
  ctx.save();
  ctx.globalAlpha = opacity;
  for (const node of interchanges) {
    const x = px(node.position.x, scale);
    const y = px(node.position.y, scale);
    const isSelected = selectedId === node.id;
    const radius = (isSelected ? 15 : 12) * scale;

    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fill();
    ctx.strokeStyle = isSelected ? '#ffffff' : '#ff913c';
    ctx.lineWidth = 3 * scale;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x, y, radius * 0.45, 0, Math.PI * 2);
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 1.8 * scale;
    ctx.stroke();
  }
  ctx.restore();
}

function drawTransit(
  ctx: CanvasRenderingContext2D,
  lines: TransitFeature[],
  scale: number,
  opacity: number,
  selectedId: string | null,
): void {
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const line of lines) {
    if (line.stops.length < 2) continue;
    const color = TRANSIT_COLOR[line.mode];
    const isSelected = selectedId === line.id;

    ctx.beginPath();
    line.stops.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(px(pt.x, scale), px(pt.y, scale));
      else ctx.lineTo(px(pt.x, scale), px(pt.y, scale));
    });
    ctx.strokeStyle = isSelected ? '#ffffff' : color;
    ctx.lineWidth = (isSelected ? 6 : 4.2) * scale;
    ctx.setLineDash(line.mode === 'ferry' ? [10 * scale, 8 * scale] : [14 * scale, 6 * scale]);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const stop of line.stops) {
      ctx.beginPath();
      ctx.arc(px(stop.x, scale), px(stop.y, scale), 6.5 * scale, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.6 * scale;
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawNotes(
  ctx: CanvasRenderingContext2D,
  notes: NotePin[],
  scale: number,
  opacity: number,
  selectedId: string | null,
): void {
  ctx.save();
  ctx.globalAlpha = opacity;
  notes.forEach((note, idx) => {
    const x = px(note.position.x, scale);
    const y = px(note.position.y, scale);
    const isSelected = selectedId === note.id;
    const bg =
      note.severity === 'warning' ? '#f43f5e' : note.severity === 'tip' ? '#10b981' : '#38bdf8';

    ctx.beginPath();
    ctx.arc(x, y, (isSelected ? 14 : 11) * scale, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = (isSelected ? 3 : 2) * scale;
    ctx.stroke();

    ctx.font = `700 ${Math.max(10, Math.round(12 * scale))}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(idx + 1), x, y + 0.5 * scale);
  });
  ctx.restore();
}

/**
 * Renders the layered map blueprint onto a Canvas 2D context.
 * Supports both interactive studio rendering and transparent CS2 ImageOverlay PNG export.
 */
export function renderBlueprint(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  options: RenderOptions,
): void {
  const { size, layers, terrainImage, geojsonOverlay, transparentBackground } = options;
  if (transparentBackground) options = { ...options, selectedItem: null };
  const scale = size / 1000;

  ctx.clearRect(0, 0, size, size);

  if (!transparentBackground) {
    ctx.fillStyle = '#0b1526';
    ctx.fillRect(0, 0, size, size);

    if (layers.terrain.visible && terrainImage) {
      ctx.save();
      ctx.globalAlpha = layers.terrain.opacity;
      ctx.drawImage(terrainImage, 0, 0, size, size);
      ctx.restore();
    }
  }

  if (!transparentBackground && layers.geojson.visible && geojsonOverlay) {
    if (options.surveyImage) ctx.drawImage(options.surveyImage, 0, 0, size, size);
    else
      drawGeoJsonOverlay(
        ctx,
        geojsonOverlay,
        scale,
        layers.geojson.opacity,
        !!(terrainImage && layers.terrain.visible),
      );
  }

  if (layers.grid.visible && !transparentBackground) {
    drawGrid(ctx, size, plan.gameVersion, layers.grid.opacity);
  }

  if (layers.zones.visible) {
    const selId = options.selectedItem?.kind === 'zone' ? options.selectedItem.id : null;
    drawZones(ctx, plan.zones, scale, layers.zones.opacity, selId, !transparentBackground);
  }

  if (layers.arterials.visible) {
    const selId = options.selectedItem?.kind === 'road' ? options.selectedItem.id : null;
    const surfaceRoads = plan.roads.filter((r) => r.tier !== 'highway');
    drawRoadGroup(
      ctx,
      surfaceRoads,
      scale,
      layers.arterials.opacity,
      selId,
      !transparentBackground,
      options.editor?.daylight,
    );
  }

  if (layers.highways.visible) {
    const selRoad = options.selectedItem?.kind === 'road' ? options.selectedItem.id : null;
    const selIc = options.selectedItem?.kind === 'interchange' ? options.selectedItem.id : null;
    const highways = plan.roads.filter((r) => r.tier === 'highway');
    drawRoadGroup(
      ctx,
      highways,
      scale,
      layers.highways.opacity,
      selRoad,
      !transparentBackground,
      options.editor?.daylight,
    );
    drawInterchanges(ctx, plan.interchanges, scale, layers.highways.opacity, selIc);
  }

  if (layers.transit.visible) {
    const selId = options.selectedItem?.kind === 'transit' ? options.selectedItem.id : null;
    drawTransit(ctx, plan.transit, scale, layers.transit.opacity, selId);
  }

  if (layers.notes.visible) {
    const selId = options.selectedItem?.kind === 'note' ? options.selectedItem.id : null;
    drawNotes(ctx, plan.notes, scale, layers.notes.opacity, selId);
  }

  drawLabels(ctx, plan, options);
  if (!transparentBackground && options.showControlHandles) {
    drawControlHandles(ctx, plan, options.selectedItem, options.draftPoints, scale);
  }

  if (!transparentBackground && (options.includeLegend || options.includeAuthorBadge)) {
    drawShowcaseOverlay(ctx, plan, size, options.includeLegend, options.includeAuthorBadge);
  }
}

export function fullLayers(layers: RenderOptions['layers']): RenderOptions['layers'] {
  const copy = { ...layers };
  for (const layer of Object.values(copy)) copy[layer.id] = { ...layer, visible: true };
  return copy;
}
export function requireInk(plan: MapPlan, layers: RenderOptions['layers']): void {
  const enabled = (id: keyof typeof layers): boolean =>
    layers[id].visible && layers[id].opacity > 0;
  if (!(
    plan.roads.some((r) => enabled(r.tier === 'highway' ? 'highways' : 'arterials')) ||
    (enabled('highways') && plan.interchanges.length) ||
    (enabled('zones') && plan.zones.length) ||
    (enabled('transit') && plan.transit.length) ||
    (enabled('notes') && plan.notes.length)
  ))
    throw new Error('没有可见的蓝图要素，请勾选至少一个有内容的图层');
}
