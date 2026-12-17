import { coast, coverage, sheetFor } from './sheets';
import type { GameMap } from '../atlas/official';

type Pen = CanvasRenderingContext2D;
function trace(ctx: Pen, path: number[], closed = false): void {
  ctx.moveTo(path[0]!, path[1]!);
  for (let k = 2; k < path.length; k += 2) ctx.lineTo(path[k]!, path[k + 1]!);
  if (closed) ctx.closePath();
}
function rules(ctx: Pen, divisions: number, tint: string, thickness: number): void {
  ctx.strokeStyle = tint;
  ctx.lineWidth = thickness;
  ctx.beginPath();
  for (let k = 1; k < divisions; k++) {
    const pos = (1000 * k) / divisions;
    ctx.moveTo(pos, 0);
    ctx.lineTo(pos, 1000);
    ctx.moveTo(0, pos);
    ctx.lineTo(1000, pos);
  }
  ctx.stroke();
}
function blankMargin(ctx: Pen): void {
  ctx.fillStyle = '#e6ecef';
  ctx.fillRect(0, 0, 1000, 1000);
  ctx.strokeStyle = '#d7e0e7';
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  for (let x = -1000; x < 1000; x += 13) {
    ctx.moveTo(x, 1000);
    ctx.lineTo(x + 1000, 0);
  }
  ctx.stroke();
}
function land(ctx: Pen, map: GameMap): void {
  const sheet = sheetFor(map);
  const surface = ctx.createLinearGradient(0, 20, 1000, 1050);
  const dry = map.name === 'Red Rock Ridges' || map.name === 'Ember Valley';
  surface.addColorStop(0, dry ? '#f7ebd5' : '#ecf1df');
  surface.addColorStop(1, dry ? '#e9c68b' : '#d7e8d7');
  ctx.fillStyle = surface;
  ctx.fillRect(0, 0, 1000, 1000);
  // Broad relief indications only. No invented elevation contours or height samples.
  for (const ridge of sheet.ridges) {
    ctx.beginPath();
    for (const ring of ridge) trace(ctx, ring, true);
    for (const [width, alpha] of [
      [42, 0.09],
      [21, 0.15],
      [8, 0.18],
    ] as const) {
      ctx.lineWidth = width;
      ctx.strokeStyle = 'rgba(87,136,112,' + alpha + ')';
      ctx.stroke();
    }
    ctx.fillStyle = '#a9cdb3';
    ctx.fill('evenodd');
    ctx.save();
    ctx.clip('evenodd');
    ctx.beginPath();
    for (let x = -1000; x < 1000; x += 8) {
      ctx.moveTo(x, 1000);
      ctx.lineTo(x + 1000, 0);
    }
    ctx.strokeStyle = '#fbffff4d';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }
}
function water(ctx: Pen, map: GameMap): void {
  const sheet = sheetFor(map);
  const sea = ctx.createLinearGradient(0, 0, 450, 1050);
  sea.addColorStop(0, '#81d1df');
  sea.addColorStop(1, '#3899bc');
  for (const poly of sheet.water) {
    ctx.beginPath();
    for (const ring of poly) trace(ctx, coast(ring), true);
    ctx.lineWidth = 7;
    ctx.strokeStyle = '#fbfff1';
    ctx.stroke();
    ctx.fillStyle = sea;
    ctx.fill('evenodd');
    ctx.save();
    ctx.clip('evenodd');
    for (const [width, alpha] of [
      [60, 0.13],
      [31, 0.18],
      [11, 0.32],
    ] as const) {
      ctx.strokeStyle = 'rgba(191,249,244,' + alpha + ')';
      ctx.lineWidth = width;
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.beginPath();
  for (const stream of sheet.streams) trace(ctx, stream);
  ctx.strokeStyle = sea;
  ctx.lineWidth = 6;
  ctx.stroke();
}
function links(ctx: Pen, map: GameMap): void {
  const sheet = sheetFor(map);
  ctx.beginPath();
  for (const path of sheet.corridors) trace(ctx, path);
  for (const [tone, width] of [
    ['#36636150', 13],
    ['#fffcf6', 10],
    ['#ba7944', 5.3],
  ] as const) {
    ctx.strokeStyle = tone;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  if (sheet.start) {
    const [x, y] = sheet.start;
    ctx.fillStyle = '#fffde834';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 6;
    ctx.fillRect(x! - 100, y! - 100, 200, 200);
    ctx.strokeRect(x! - 100, y! - 100, 200, 200);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#19836e';
    ctx.setLineDash([14, 9]);
    ctx.strokeRect(x! - 100, y! - 100, 200, 200);
    ctx.setLineDash([]);
  }
}
// Cards show only the observed square. In the studio the sheet sits in the
// original full game frame, and water/transport are separate toggleable vectors.
export function paintSheet(ctx: Pen, map: GameMap, side: number, preview: boolean): void {
  ctx.save();
  ctx.scale(side / 1000, side / 1000);
  ctx.lineJoin = ctx.lineCap = 'round';
  if (!preview && map.game === 'cs1') {
    blankMargin(ctx);
    const { offset, scale } = coverage(map);
    ctx.translate(offset, offset);
    ctx.scale(scale, scale);
    ctx.beginPath();
    ctx.rect(0, 0, 1000, 1000);
    ctx.clip();
  }
  land(ctx, map);
  if (preview) {
    water(ctx, map);
    rules(ctx, map.game === 'cs1' ? 25 : 23, '#3a637119', 1.6);
    rules(ctx, map.game === 'cs1' ? 5 : 23, '#ffffff58', map.game === 'cs1' ? 3 : 1.3);
    links(ctx, map);
  } else if (map.game === 'cs1') {
    const start = sheetFor(map).start;
    if (start) {
      ctx.save();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = '#2b8775';
      ctx.setLineDash([10, 7]);
      ctx.strokeRect(start[0]! - 100, start[1]! - 100, 200, 200);
      ctx.restore();
    }
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#5c897d';
    ctx.strokeRect(0, 0, 1000, 1000);
  }
  ctx.restore();
}
