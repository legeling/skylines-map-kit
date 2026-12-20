import type { GeoJsonOverlay, MapPlan, Point2D, RenderOptions } from '../types/planner';

function px(val: number, scale: number): number {
  return val * scale;
}

export function drawGrid(
  ctx: CanvasRenderingContext2D,
  size: number,
  gameVersion: MapPlan['gameVersion'],
  opacity: number,
  daylight = true,
): void {
  const divisions = gameVersion === 'cs2' ? 23 : 9;
  const step = size / divisions;
  let lineColor = 'rgba(148, 197, 255, 0.34)';
  let borderColor = 'rgba(56, 189, 248, 0.62)';
  if (daylight) {
    lineColor = 'rgba(71, 85, 105, 0.16)';
    borderColor = 'rgba(71, 85, 105, 0.32)';
  }
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = Math.max(1, size / 1200);

  for (let i = 1; i < divisions; i += 1) {
    const pos = i * step;
    ctx.beginPath();
    ctx.moveTo(pos, 0);
    ctx.lineTo(pos, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, pos);
    ctx.lineTo(size, pos);
    ctx.stroke();
  }

  ctx.strokeStyle = borderColor;
  ctx.lineWidth = Math.max(2, size / 500);
  ctx.strokeRect(1, 1, size - 2, size - 2);
  ctx.restore();
}

export function drawGeoJsonOverlay(
  ctx: CanvasRenderingContext2D,
  overlay: GeoJsonOverlay,
  scale: number,
  opacity: number,
  light = false,
): void {
  ctx.save();
  ctx.globalAlpha = opacity;

  const dense = overlay.featureCount >= 500;
  for (const poly of overlay.polygons) {
    ctx.beginPath();
    for (const ring of poly.rings) {
      ring.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(px(pt.x, scale), px(pt.y, scale));
        else ctx.lineTo(px(pt.x, scale), px(pt.y, scale));
      });
      ctx.closePath();
    }
    ctx.fillStyle =
      poly.kind === 'water'
        ? light
          ? 'rgba(67,171,197,0.78)'
          : 'rgba(14, 165, 233, 0.34)'
        : poly.kind === 'zone'
          ? light
            ? 'rgba(255,255,255,.8)'
            : 'rgba(148, 163, 184, 0.24)'
          : 'rgba(100, 116, 139, 0.16)';
    ctx.fill('evenodd');
    ctx.strokeStyle =
      poly.kind === 'water'
        ? 'rgba(56, 189, 248, 0.8)'
        : light
          ? 'rgba(68,96,113,.67)'
          : 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = (dense ? 0.29 : 1.2) * scale;
    ctx.stroke();
  }

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const line of overlay.lines) {
    ctx.beginPath();
    line.points.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(px(pt.x, scale), px(pt.y, scale));
      else ctx.lineTo(px(pt.x, scale), px(pt.y, scale));
    });
    const tunnel = line.structure === 'tunnel';
    const navigation = line.transport === 'navigation';
    if (tunnel || navigation) ctx.setLineDash([2.1 * scale, 1.85 * scale]);
    ctx.strokeStyle = navigation
      ? light
        ? 'rgba(16,112,158,.53)'
        : 'rgba(137,199,241,.68)'
      : tunnel
        ? light
          ? 'rgba(60,83,104,.34)'
          : 'rgba(159,181,208,.38)'
        : line.transport === 'rail'
          ? light
            ? 'rgba(137,102,83,.83)'
            : 'rgba(235,196,151,.75)'
          : line.transport === 'path'
            ? light
              ? 'rgba(79,118,106,.67)'
              : 'rgba(159,207,191,.63)'
            : line.transport === 'air'
              ? light
                ? 'rgba(110,132,146,.83)'
                : 'rgba(184,198,224,.63)'
              : line.kind === 'water'
                ? 'rgba(56, 189, 248, 0.85)'
                : line.kind === 'boundary'
                  ? light
                    ? 'rgba(46,123,166,0.64)'
                    : 'rgba(248, 250, 252, 0.55)'
                  : light
                    ? 'rgba(42,72,91,.86)'
                    : 'rgba(203, 213, 225, 0.65)';
    const width = line.width ?? (line.kind === 'water' ? 2.2 : dense ? 0.63 : 1.4);
    ctx.lineWidth = (navigation ? 0.52 : tunnel ? Math.min(0.66, width) : width) * scale;
    ctx.stroke();
    if (tunnel || navigation) ctx.setLineDash([]);
  }
  for (const entry of overlay.connections ?? []) {
    const x = entry.position.x * scale,
      y = entry.position.y * scale;
    ctx.beginPath();
    ctx.arc(x, y, 9 * scale, 0, Math.PI * 2);
    ctx.fillStyle = '#0e756e';
    ctx.fill();
    ctx.lineWidth = 2.6 * scale;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.font = '600 ' + 14 * scale + 'px sans-serif';
    ctx.fillStyle = '#affff0';
    ctx.textAlign = x > 500 * scale ? 'right' : 'left';
    ctx.fillText(
      entry.name,
      x + (x > 500 * scale ? -14 : 14) * scale,
      Math.max(15 * scale, Math.min(995 * scale, y + 5 * scale)),
      220 * scale,
    );
  }
  ctx.restore();
}

export function drawControlHandles(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  selectedItem: RenderOptions['selectedItem'],
  draftPoints: Point2D[],
  scale: number,
): void {
  ctx.save();

  if (draftPoints.length > 0) {
    ctx.beginPath();
    draftPoints.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(px(pt.x, scale), px(pt.y, scale));
      else ctx.lineTo(px(pt.x, scale), px(pt.y, scale));
    });
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 3 * scale;
    ctx.setLineDash([6 * scale, 4 * scale]);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const pt of draftPoints) {
      ctx.beginPath();
      ctx.arc(px(pt.x, scale), px(pt.y, scale), 5.5 * scale, 0, Math.PI * 2);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2 * scale;
      ctx.stroke();
    }
  }

  if (!selectedItem) {
    ctx.restore();
    return;
  }

  let points: Point2D[] = [];
  if (selectedItem.kind === 'road') {
    points = plan.roads.find((r) => r.id === selectedItem.id)?.points ?? [];
  } else if (selectedItem.kind === 'zone') {
    points = plan.zones.find((z) => z.id === selectedItem.id)?.polygon ?? [];
  } else if (selectedItem.kind === 'transit') {
    points = plan.transit.find((t) => t.id === selectedItem.id)?.stops ?? [];
  } else if (selectedItem.kind === 'interchange') {
    const ic = plan.interchanges.find((i) => i.id === selectedItem.id);
    if (ic) points = [ic.position];
  } else if (selectedItem.kind === 'note') {
    const note = plan.notes.find((n) => n.id === selectedItem.id);
    if (note) points = [note.position];
  }

  for (const pt of points) {
    ctx.beginPath();
    ctx.arc(px(pt.x, scale), px(pt.y, scale), 6.5 * scale, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill('evenodd');
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 2.5 * scale;
    ctx.stroke();
  }
  ctx.restore();
}

export function drawShowcaseOverlay(
  ctx: CanvasRenderingContext2D,
  plan: MapPlan,
  size: number,
  includeLegend: boolean,
  includeAuthorBadge: boolean,
  daylight = true,
): void {
  const s = size / 1000;
  let cardFill = 'rgba(10, 18, 32, 0.86)';
  let cardBorder = 'rgba(56, 189, 248, 0.55)';
  let titleColor = '#f8fafc';
  let subtitleColor = '#94a3b8';
  let badgeColor = '#7dd3fc';
  if (daylight) {
    cardFill = 'rgba(255, 255, 255, 0.92)';
    cardBorder = 'rgba(148, 163, 184, 0.38)';
    titleColor = '#0f172a';
    subtitleColor = '#475569';
    badgeColor = '#2563eb';
  }
  ctx.save();
  if (includeLegend) {
    ctx.fillStyle = cardFill;
    ctx.beginPath();
    ctx.roundRect(20 * s, 20 * s, 450 * s, 72 * s, 12 * s);
    ctx.fill();
    ctx.strokeStyle = cardBorder;
    ctx.lineWidth = 1.5 * s;
    ctx.stroke();

    ctx.fillStyle = titleColor;
    ctx.font = `700 ${Math.round(20 * s)}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(plan.title, 34 * s, 32 * s);

    ctx.fillStyle = subtitleColor;
    ctx.font = `500 ${Math.round(12 * s)}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    const gameLabel = plan.gameVersion === 'cs2' ? 'Cities: Skylines II' : 'Cities: Skylines';
    ctx.fillText(`${gameLabel} · 图幅 ${plan.mapSizeKm} km × ${plan.mapSizeKm} km`, 34 * s, 64 * s);
  }

  if (includeAuthorBadge) {
    const badgeText = 'Skylines Map Planner (开源) · 小黑盒 @凌小添丶';
    ctx.font = `600 ${Math.round(13 * s)}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    const w = ctx.measureText(badgeText).width + 24 * s;
    ctx.fillStyle = cardFill;
    ctx.beginPath();
    ctx.roundRect(size - w - 20 * s, size - 48 * s, w, 30 * s, 8 * s);
    ctx.fill();
    ctx.strokeStyle = cardBorder;
    ctx.lineWidth = 1 * s;
    ctx.stroke();
    ctx.fillStyle = badgeColor;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeText, size - 32 * s, size - 33 * s);
  }
  ctx.restore();
}
