import { contours } from 'd3-contour';
import type { Point2D } from '../../types/planner';
import { simplifyRoad } from '../carto/vectors';
import { projectPoint, pointInPolygon } from '../geometry-edit';
import { units } from './analyze';
import { streetFaces, streetGraph, distance, mix, xy, type Line } from './street-graph';
import { HILL, slopeAt, turningSpace } from './terrain-streets';
import {
  STREET,
  bridgeRows,
  services,
  intrudes,
  inside,
  clearPath,
  stationing,
  move,
  cubic,
  type Candidate,
  type Site,
  type Terrain,
} from './street-skeleton';
import { intersection, polygonInfo } from './probe';

const FORM = Object.freeze({
  cellM: 16,
  maxSide: 1152,
  halo: 4,
  smoothingM: 52,
  smoothToleranceM: 6,
  midpoint: 0.5,
  rimInsetM: 40,
  rimLengthM: 270,
  coastReuseM: 85,
  coastReachM: 252,
  continuousShare: 0.82,
  coastOverlapShare: 0.34,
  coastDepthM: 124,
  doubleFanSpanFactor: 2,
  fanRatio: 0.42,
  coastStepM: 24,
  maxSkew: Math.sin(Math.PI / 9),
  axisVote: Math.PI / 18,
  campusInset: 0.27,
  campusM: 104,
  campusScales: [1, 0.82, 0.62, 0.42],
  gardenM: 110,
  terraceM: 36,
  minRunM: 260,
  hillWaveM: 55,
  hillPeriodM: 235,
  hillSweep: 0.26,
  contourFollow: 0.85,
  // 两排街各容许一格横向修正，避免相邻街同时向外偏移，掏空住宅背面。
  maxDriftM: 16,
  turnHandle: 0.66,
  linkPitchM: 310,
  linkSkew: 0.32,
  startM: 100,
  spurLengthM: 132,
  spurTurn: 1.15,
  minBasinM2: 65000,
  bendM: 18,
  skewOffsets: [0, 0.15, -0.15, 0.3, -0.3],
  endBufferM: 72,
  tailRadiusM: 64,
  capSpacingM: 84,
  maxTails: 3,
  minBands: 2,
  edgeRows: 3,
  falloff: 0.78,
  maxBandLinkM: 166,
  linkHandle: 0.35,
  linkOffset: 0.23,
  organicWaveM: 23,
  tailSites: [0.26, 0.7, 0.42, 0.86, 0.12],
});
interface Frame {
  origin: Point2D;
  angle: number;
}

/**
 * 对陆地像元做正反向八邻域距离变换。以实测水域为零线。
 * 外扩工作区可让跨区的岸线延续，避免在分区边界人为封口。
 * @throws 分区退化时由轮廓测量抛出错误。
 */
function offsets(
  box: Site['bounds'],
  km: number,
  wet: Terrain['wet'],
): {
  depth: (p: Point2D) => number;
  rings: (meters: number) => Point2D[][];
} {
  const cell = Math.max(FORM.cellM / km, units.side / FORM.maxSide);
  const pad = FORM.halo * cell + FORM.coastReachM / km;
  const x0 = box.minX - pad;
  const y0 = box.minY - pad;
  const width = Math.ceil((box.maxX + pad - x0) / cell);
  const height = Math.ceil((box.maxY + pad - y0) / cell);
  const values = new Array<number>(width * height);
  const at = (x: number, y: number): Point2D => ({ x: x0 + x * cell, y: y0 + y * cell });
  const far = width + height;
  for (let i = 0; i < values.length; i++) {
    const p = at((i % width) + FORM.midpoint, Math.floor(i / width) + FORM.midpoint);
    values[i] = far;
    if (wet(p)) {
      values[i] = 0;
    }
  }
  for (const dir of [1, -1]) {
    let start = 0;
    if (dir < 0) {
      start = values.length - 1;
    }
    for (let i = start; i >= 0 && i < values.length; i += dir) {
      const col = i % width;
      const prev = i - dir * width;
      let d = Math.min(values[i]!, 1 + (values[prev] ?? far));
      if (col - dir >= 0 && col - dir < width) {
        d = Math.min(d, values[i - dir]! + 1, (values[prev - dir] ?? far) + Math.SQRT2);
      }
      if (col + dir >= 0 && col + dir < width) {
        d = Math.min(d, (values[prev + dir] ?? far) + Math.SQRT2);
      }
      values[i] = d;
    }
  }
  const depth = (p: Point2D): number => {
    const x = Math.floor((p.x - x0) / cell);
    const y = Math.floor((p.y - y0) / cell);
    return (values[y * width + x] ?? far) * cell;
  };
  const rings = (meters: number): Point2D[][] => {
    const shape = contours()
      .size([width, height])
      .contour(values, meters / (cell * km) + FORM.midpoint);
    const result: Point2D[][] = [];
    for (const ring of shape.coordinates.flat()) {
      const raw = ring.slice(0, -1).map(([x, y]) => at(x!, y!));
      const radius = Math.max(1, Math.round(FORM.smoothingM / km / cell));
      const smooth = raw.map((p, i) => {
        let x = p.x;
        let y = p.y;
        for (let j = 1; j <= radius; j++) {
          const a = raw[(i + j) % raw.length]!;
          const b = raw[(i + raw.length - (j % raw.length)) % raw.length]!;
          x += a.x + b.x;
          y += a.y + b.y;
        }
        return { x: x / (2 * radius + 1), y: y / (2 * radius + 1) };
      });
      smooth.push(smooth[0]!);
      const line = simplifyRoad(smooth, FORM.smoothToleranceM / km);
      if (line.length > 3) {
        result.push(line);
      }
    }
    return result;
  };
  return { depth, rings };
}

/** 以穿区干道的累计长度确定正交轴，不让小折角把相邻片区旋转到不同方向。
 * @throws 无。
 */
function frame(site: Site): Frame {
  const votes = new Map<number, { len: number; origin: Point2D; angle: number; span: number }>();
  for (const host of site.hosts) {
    let points = host.points;
    if (host.tier === 'arterial' && points.length > 2) {
      points = [points[0]!, points.at(-1)!];
    }
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!,
        b = points[i]!,
        len = distance(a, b);
      const mid = projectPoint(site.bounds.center, a, b);
      if (!inside(site, mid) && !inside(site, a) && !inside(site, b)) {
        continue;
      }
      let angle = Math.atan2(b.y - a.y, b.x - a.x);
      angle -= Math.round(angle / Math.PI) * Math.PI;
      if (site.tracks.length || site.style === 'waterfront') {
        angle -= Math.round(angle / STREET.quarter) * STREET.quarter;
      }
      if (Math.abs(angle) < STREET.angleTolerance) {
        angle = 0;
      }
      const key = Math.round(angle / FORM.axisVote);
      const vote = votes.get(key) ?? { len: 0, origin: xy(a), angle, span: 0 };
      vote.len += len;
      if (len > vote.span) {
        vote.span = len;
        vote.origin = xy(a);
        vote.angle = angle;
      }
      votes.set(key, vote);
    }
  }
  return (
    [...votes.values()].sort((a, b) => b.len - a.len)[0] ?? { origin: site.bounds.center, angle: 0 }
  );
}

/** 在街区坐标系内枚举街道。每隔若干完整街坊落一条次干道，保持地块相位一致。
 * @throws 无。
 */
function straight(site: Site, axis: Frame): Candidate[] {
  const result: Candidate[] = [];
  for (const [i, pitch] of site.pitch.entries()) {
    const angle = axis.angle + i * STREET.quarter;
    const cross = angle + STREET.quarter;
    const u = Math.cos(cross),
      v = Math.sin(cross);
    const radius = Math.hypot(
      site.bounds.maxX - site.bounds.minX,
      site.bounds.maxY - site.bounds.minY,
    );
    const center = {
      x: (site.bounds.maxX + site.bounds.minX) / 2,
      y: (site.bounds.maxY + site.bounds.minY) / 2,
    };
    // 锚定最长的同向主线。让两侧半街距相等，避免网格恰好压在主线路幅上。
    let anchor = axis.origin;
    let longest = 0;
    for (const host of site.hosts) {
      const first = host.points[0]!,
        last = host.points.at(-1)!;
      const span = distance(first, last);
      const skew = Math.abs((last.x - first.x) * u + (last.y - first.y) * v);
      if (span > longest && skew < span * STREET.angleTolerance) {
        anchor = projectPoint(center, first, last);
        longest = span;
      }
    }
    const phase =
      (anchor.x - center.x) * u + (anchor.y - center.y) * v + (pitch * STREET.half) / site.km;
    const n = Math.max(2, Math.round(STREET.collectorM / pitch));
    const start = Math.ceil(((-radius / 2 - phase) * site.km) / pitch);
    const end = Math.floor(((radius / 2 - phase) * site.km) / pitch);
    for (let j = start; j <= end; j++) {
      const mid = move(center, cross, phase + (j * pitch) / site.km);
      const a = move(mid, angle, -radius),
        b = move(mid, angle, radius);
      let role: Candidate['role'] = 'row';
      if (i) {
        role = 'column';
      }
      result.push({ points: [a, b], major: j % n === 0, role, curve: 'fillet' });
    }
  }
  return result;
}

/** 只对开发边界、陡坡和实测水域内缩。高速和铁路由各自的服务街处理。
 * @throws 无。
 */
function rims(site: Site, axis: Frame): Candidate[] {
  const result: Candidate[] = [];
  const { km } = site;
  const { height, wet } = site.data;
  const field = offsets(
    site.bounds,
    km,
    (p) =>
      (!site.waterfront && wet(p)) ||
      (!!height && slopeAt(p, km, height) >= HILL.steep) ||
      (!!site.areas && !site.areas.some((area) => pointInPolygon(p, area.polygon))),
  );
  for (const line of field.rings(FORM.rimInsetM)) {
    const path = stationing(line);
    const step = FORM.coastStepM / km;
    let run: Line = [];
    const finish = (): void => {
      if (run.length * FORM.coastStepM > FORM.rimLengthM) {
        result.push({
          points: simplifyRoad(run, FORM.smoothToleranceM / km),
          role: 'rim',
          major: true,
          curve: 'spline',
        });
      }
      run = [];
    };
    for (let s = 0; s < path.length; s += step) {
      const p = path.at(s);
      const a = path.at(s - FORM.startM / km),
        b = path.at(s + FORM.startM / km);
      const angle = Math.atan2(b.y - a.y, b.x - a.x) - axis.angle;
      if (!inside(site, p) || Math.abs(Math.sin(2 * angle)) < FORM.maxSkew) {
        finish();
        continue;
      }
      run.push(p);
    }
    finish();
  }
  return result;
}

/**
 * 判断候选岸线是否与已选岸线属于同一片岸段。
 * @throws 无。
 */
function sharesCoastBand(candidate: Line, selected: Line, reachUnits: number): boolean {
  if (candidate.length === 0 || selected.length === 0) {
    return false;
  }
  let nearCount = 0;
  for (const point of candidate) {
    const close = selected.some((other) => distance(point, other) < reachUnits);
    if (close) {
      nearCount++;
    }
  }
  return nearCount / candidate.length >= FORM.coastOverlapShare;
}

/** 岸线采用陆侧距离场。支持同一连通组内多条独立岸线分别成弯，并将横向支路靠岸部分转向岸线法向，保留内陆直段。
 * @throws 无。
 */
function waterfront(site: Site, grid: Candidate[]): Candidate[] {
  const { km } = site;
  const field = offsets(site.bounds, km, site.data.wet);
  const choices: { line: Line; length: number }[] = [];
  for (let gap = site.coastM; gap < FORM.coastReachM; gap += FORM.coastStepM) {
    for (const ring of field.rings(gap)) {
      let run: Line = [];
      const along = stationing(ring);
      const count = Math.ceil((along.length * km) / FORM.coastStepM);
      for (let i = 0; i <= count; i++) {
        const p = along.at((i * along.length) / count);
        if (inside(site, p) && field.depth(p) * km < FORM.coastReachM + FORM.coastStepM) {
          run.push(p);
        } else {
          if (run.length > 1) {
            choices.push({ line: run, length: stationing(run).length });
          }
          run = [];
        }
      }
      if (run.length > 1) {
        choices.push({ line: run, length: stationing(run).length });
      }
    }
  }
  if (!choices.length) {
    return grid;
  }
  const coasts: Candidate[] = [];
  const reachUnits = FORM.coastReachM / km;
  let remaining = choices;
  let pickedAny = false;
  while (remaining.length > 0) {
    let longest = 0;
    for (const item of remaining) {
      if (item.length > longest) {
        longest = item.length;
      }
    }
    if (pickedAny && longest * km < FORM.rimLengthM) {
      break;
    }
    const picked = remaining.find((item) => item.length >= FORM.continuousShare * longest);
    if (!picked) {
      break;
    }
    pickedAny = true;
    remaining = remaining.filter((item) => !sharesCoastBand(item.line, picked.line, reachUnits));
    const reuse = site.hosts.some((host) =>
      host.points.slice(1).some((b, i) => {
        const a = host.points[i]!;
        return picked.line.every((p) => distance(p, projectPoint(p, a, b)) * km < FORM.coastReuseM);
      }),
    );
    if (reuse) {
      continue;
    }
    coasts.push({
      points: simplifyRoad(picked.line, FORM.smoothToleranceM / km),
      role: 'coast',
      major: true,
      curve: 'spline',
    });
  }
  if (!coasts.length) {
    return grid;
  }
  for (const road of grid) {
    const [a, b] = road.points;
    const cuts: { at: number; point: Point2D; inner: Point2D; end: Point2D; sign: number }[] = [];
    for (const coast of coasts) {
      for (let i = 1; i < coast.points.length; i++) {
        const c = coast.points[i - 1]!,
          d = coast.points[i]!;
        const t = intersection(a!, b!, c, d);
        if (t === null) {
          continue;
        }
        let angle = Math.atan2(d.y - c.y, d.x - c.x) + STREET.quarter;
        const axis = Math.atan2(b!.y - a!.y, b!.x - a!.x);
        const cosine = Math.cos(axis - angle);
        if (Math.abs(cosine) < STREET.parallelCos - FORM.fanRatio) {
          continue;
        }
        const p = mix(a!, b!, t),
          depth = FORM.coastDepthM / km;
        let sign = 1;
        if (field.depth(move(p, axis, depth)) < field.depth(move(p, axis, -depth))) {
          sign = -1;
        }
        if (cosine * sign < 0) {
          angle += Math.PI;
        }
        const end = move(p, axis, sign * depth);
        const mid = move(p, angle, depth * FORM.fanRatio);
        cuts.push({ at: t, point: p, inner: mid, end, sign });
      }
    }
    if (cuts.length) {
      const first = cuts.sort((l, r) => l.at - r.at)[0]!,
        last = cuts.at(-1)!;
      const bothSides = first.sign > 0 && last.sign < 0;
      const spanM = distance(first.point, last.point) * km;
      if (bothSides && spanM <= FORM.doubleFanSpanFactor * FORM.coastDepthM) {
        continue;
      }
      const prefix = [a!],
        suffix = [b!];
      if (first.sign > 0) {
        prefix.splice(0, 1, first.point, first.inner, first.end);
      }
      if (last.sign < 0) {
        suffix.splice(0, 1, last.end, last.inner, last.point);
      }
      road.points = prefix.concat(suffix);
    }
  }
  // 被滨水大道替代的同向首排不能再插进扇区形成狭长地块。
  const rows = grid.filter((r) => {
    if (r.points.length !== 2) {
      return true;
    }
    return !coasts.some((coast) =>
      coast.points.every(
        (p) => distance(p, projectPoint(p, r.points[0]!, r.points[1]!)) * km < STREET.parallelM,
      ),
    );
  });
  return [...coasts, ...rows];
}

/** 院区优先使用连续服务环，大小受水域、地形和原规划面共同限制。
 * @throws 无。
 */
function campus(site: Site, axis: Frame): Candidate[] {
  const { bounds, km } = site;
  const x = (bounds.maxX - bounds.minX) / 2,
    y = (bounds.maxY - bounds.minY) / 2;
  const margin = Math.min(FORM.campusM / km, Math.min(x, y) * FORM.campusInset);
  for (const factor of FORM.campusScales) {
    const at = (u: number, v: number): Point2D =>
      move(
        move(bounds.center, axis.angle, u * (x - margin) * factor),
        axis.angle + STREET.quarter,
        v * (y - margin) * factor,
      );
    const line = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1), at(-1, -1)];
    if (clearPath(site, line)) {
      return [{ points: line, major: true, curve: 'fillet', role: 'campus' }];
    }
  }
  return straight(site, axis);
}

interface Band {
  line: Line;
  start: number;
  end: number;
  index: number;
}

/** 真实坡向与可建范围共同决定街道走向。台地使用周围山体的长轴，不套矩形网。
 * @throws 无。
 */
function hillFrame(site: Site): Frame {
  const { bounds, km } = site;
  const height = site.data.height;
  const center = bounds.center;
  let angle = 0;
  if (bounds.maxY - bounds.minY > bounds.maxX - bounds.minX) {
    angle = STREET.quarter;
  }
  if (height && slopeAt(center, km, height) >= HILL.flat) {
    const r = HILL.radiusM / km;
    const dx = height(move(center, 0, r)) - height(move(center, 0, -r));
    const dy = height(move(center, STREET.quarter, r)) - height(move(center, STREET.quarter, -r));
    angle = Math.atan2(dy, dx) + STREET.quarter;
  }
  return { origin: center, angle };
}

/** 按上一个剖面的解预测，再沿剖面法向修正高程误差。限定漂移，防止谷底发散和多层重叠。
 * @throws 高程采样失败时透传错误。
 */
function terraces(site: Site, axis: Frame): Band[] {
  const { bounds, km } = site;
  const height = site.data.height;
  const radius = Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * km;
  const count = Math.ceil(radius / FORM.gardenM);
  const bands: Band[] = [];
  const normal = axis.angle + STREET.quarter;
  const at = (s: number, u: number): Point2D =>
    move(move(axis.origin, axis.angle, s / km), normal, u / km);
  for (let j = -count; j <= count; j++) {
    let current: Line = [];
    let drift = 0;
    let start = 0;
    const flush = (): void => {
      const end = start + (current.length - 1) * FORM.terraceM;
      if (end - start >= FORM.minRunM) {
        bands.push({ line: current, start, end, index: j });
      }
      current = [];
    };
    for (let s = -radius; s <= radius; s += FORM.terraceM) {
      const wave =
        FORM.hillWaveM * Math.sin(s / FORM.hillPeriodM + j * FORM.hillSweep) +
        FORM.organicWaveM * Math.sin((2 * s) / FORM.hillPeriodM - j * FORM.linkOffset);
      const u = j * FORM.gardenM + wave;
      const prev = current.at(-1);
      drift *= FORM.falloff;
      if (height && prev) {
        const p = at(s, u + drift);
        const gradient =
          (height(at(s, u + drift + FORM.terraceM)) - height(at(s, u + drift - FORM.terraceM))) /
          (2 * FORM.terraceM);
        const delta =
          ((height(prev) - height(p)) * gradient) / (gradient * gradient + HILL.flat ** 2);
        const limit = FORM.maxDriftM / 2;
        drift = Math.max(-limit, Math.min(limit, drift + FORM.contourFollow * delta));
      }
      const p = at(s, u + drift);
      if (!inside(site, p) || (height && slopeAt(p, km, height) > HILL.steep)) {
        flush();
        drift = 0;
        continue;
      }
      if (prev && !clearPath(site, [prev, p])) {
        flush();
      }
      if (!current.length) {
        start = s;
      }
      current.push(p);
    }
    flush();
  }
  return bands;
}

/** 以错位斜接和端部回转把等高线连成网。每条候选都用实测高程逐段复核。
 * @throws 无。
 */
function hillside(site: Site): Candidate[] {
  const { km } = site;
  const axis = hillFrame(site);
  const bands = terraces(site, axis);
  const result: Candidate[] = [];
  const routes = new Map<Band, Candidate>();
  for (const band of bands) {
    const route: Candidate = { points: band.line, major: false, curve: 'spline', role: 'hill' };
    result.push(route);
    routes.set(band, route);
  }
  const linked = new Set<Band>();
  const normal = axis.angle + STREET.quarter;
  const at = (band: Band, s: number): Point2D =>
    band.line[Math.round((s - band.start) / FORM.terraceM)]!;
  const pairs = bands
    .flatMap((a) =>
      bands
        .filter((b) => b.index === a.index + 1)
        .map((b) => ({ a, b, start: Math.max(a.start, b.start), end: Math.min(a.end, b.end) })),
    )
    .sort((a, b) => b.end - b.start - (a.end - a.start));
  for (const { a, b, start, end } of pairs) {
    const span = end - start;
    if (span < FORM.minRunM) {
      continue;
    }
    const major = !linked.size;
    const bends: Candidate[] = [];
    for (const sign of [-1, 1]) {
      let s = start;
      if (sign > 0) {
        s = end;
      }
      const sides = [a, b].map((band) => routes.get(band)!);
      const paired = sides.some((r) => r.points !== a.line && r.points !== b.line);
      if (paired || (Math.abs(a.index) % 2 !== 0 && !major)) {
        continue;
      }
      if (
        (sign < 0 && Math.abs(a.start - b.start) > FORM.capSpacingM) ||
        (sign > 0 && Math.abs(a.end - b.end) > FORM.capSpacingM)
      ) {
        continue;
      }
      s -= sign * FORM.endBufferM;
      const p = at(a, s),
        q = at(b, s);
      const r = distance(p, q) * FORM.turnHandle * sign;
      const arc = cubic(p, move(p, axis.angle, r), move(q, axis.angle, r), q);
      if (
        clearPath(site, arc) &&
        !result.some(
          (road) =>
            road.role === 'hill' &&
            road.points !== a.line &&
            road.points !== b.line &&
            road.points.some(
              (v) => distance(v, arc[Math.floor(arc.length / 2)]!) * km < STREET.contactM,
            ),
        )
      ) {
        const trim = (band: Band, point: Point2D): void => {
          const route = routes.get(band)!;
          const index = route.points.indexOf(point);
          if (sign < 0) {
            route.points = route.points.slice(index);
          } else {
            route.points = route.points.slice(0, index + 1);
          }
        };
        trim(a, p);
        trim(b, q);
        bends.push({ points: arc, major, role: 'hill', curve: 'spline' });
      }
    }
    if (major) {
      routes.get(a)!.major = true;
      routes.get(b)!.major = true;
      linked.add(a);
      linked.add(b);
    }
    result.push(...bends);
    const steps = Math.max(1, Math.round(span / FORM.linkPitchM));
    const shift = Math.sign(Math.cos(a.index * Math.PI)) * FORM.linkOffset;
    for (let i = 0; i < steps; i++) {
      const s = start + (span * (i + STREET.half + shift)) / steps;
      const t = Math.max(start, Math.min(end, s + FORM.linkSkew * FORM.gardenM));
      const p = at(a, s),
        q = at(b, t);
      const d = distance(p, q);
      if (
        bends.some((r) => distance(p, r.points[0]!) * km < FORM.capSpacingM) ||
        !routes.get(a)!.points.includes(p) ||
        !routes.get(b)!.points.includes(q) ||
        d * km > FORM.maxBandLinkM
      ) {
        continue;
      }
      const line = cubic(
        p,
        move(p, normal, d * FORM.linkHandle),
        move(q, normal, -d * FORM.linkHandle),
        q,
      );
      if (clearPath(site, line)) {
        result.push({
          points: line,
          role: 'hill',
          major: major && (i === 0 || i === steps - 1),
          curve: 'spline',
        });
      }
    }
  }
  // 高差太大无法闭合时仅保留短而有回转净空的上坡街道。
  const tails: Candidate[] = [];
  for (const band of bands.slice().sort((a, b) => b.line.length - a.line.length)) {
    for (const host of site.hosts) {
      for (let i = 1; i < host.points.length; i++) {
        const a = host.points[i - 1]!,
          b = host.points[i]!;
        for (let j = 1; j < band.line.length; j++) {
          const p = band.line[j - 1]!,
            q = band.line[j]!;
          const t = intersection(p, q, a, b);
          if (t === null) {
            continue;
          }
          const root = mix(p, q, t);
          if (site.data.height && slopeAt(root, km, site.data.height) > HILL.maximum) {
            let side = band.line.slice(j);
            if (j > side.length) {
              side = band.line.slice(0, j).reverse();
            }
            const path = [root, ...side.slice(0, Math.floor(HILL.terminalM / FORM.terraceM) - 1)];
            if (
              path.length > FORM.minBands &&
              stationing(path).length * km >= HILL.minTailM &&
              turningSpace(path.at(-1)!, km, (v) => inside(site, v))
            ) {
              tails.push({
                points: path,
                major: host.tier === 'arterial',
                role: 'tail',
                curve: 'spline',
              });
            }
          }
        }
      }
    }
  }
  if (
    tails.length &&
    site.data.height &&
    slopeAt(site.bounds.center, km, site.data.height) > HILL.maximum
  ) {
    return tails.slice(0, FORM.maxTails);
  }
  tails.length = 0;
  for (const band of bands.slice().sort((a, b) => Math.abs(b.index) - Math.abs(a.index))) {
    if (tails.length >= FORM.maxTails) {
      break;
    }
    const side = Math.sign(band.index) || 1;
    for (const f of FORM.tailSites) {
      const root = at(band, band.start + f * (band.end - band.start));
      const d = FORM.spurLengthM / km;
      const angle = normal + Math.PI * Number(side < 0);
      const tip = move(root, angle + FORM.linkSkew, d);
      const line = cubic(
        root,
        move(root, angle, d * FORM.turnHandle),
        move(tip, angle + FORM.spurTurn, -d * STREET.half),
        tip,
      );
      if (
        !clearPath(site, line) ||
        !turningSpace(tip, km, (p) => inside(site, p)) ||
        result
          .concat(tails)
          .some(
            (r) =>
              r !== routes.get(band) &&
              r.points.some((p) => distance(p, tip) * km < FORM.tailRadiusM),
          )
      ) {
        continue;
      }
      tails.push({ points: line, role: 'tail', major: false, curve: 'spline' });
      break;
    }
  }
  return result.concat(basinStreets(site, result, normal), tails);
}

/**
 * 在临街侧沿网格法线量到服务街的进深，保留内陆锚定排。
 * 将过窄的一排并入邻排，余量均分到最后两三排，横街由统一路网求交截断。
 * @throws 无，弯道折返或道路斜交时保留原网格。
 */
function fitEdgeRows(site: Site, axis: Frame, grid: Candidate[], edge: Candidate): void {
  if (!edge.inward) {
    return;
  }
  const first = edge.points[0]!;
  const last = edge.points.at(-1)!;
  const heading = Math.atan2(last.y - first.y, last.x - first.x);
  let direction = axis.angle;
  let pitch = site.pitch[0] / site.km;
  let role: Candidate['role'] = 'row';
  if (Math.abs(Math.sin(heading - direction)) > Math.SQRT1_2) {
    direction += STREET.quarter;
    pitch = site.pitch[1] / site.km;
    role = 'column';
  }
  const alignment = Math.cos(heading - direction);
  if (Math.abs(alignment) < STREET.parallelCos) {
    return;
  }
  const sign = Math.sign(alignment) * edge.inward;
  const u = Math.cos(direction);
  const v = Math.sin(direction);
  const along = (p: Point2D): number => p.x * u + p.y * v;
  const depth = (p: Point2D): number => sign * (p.y * u - p.x * v);
  const line = edge.points.slice().sort((a, b) => along(a) - along(b));
  if (!edge.points.every((p, i) => !i || (along(p) - along(edge.points[i - 1]!)) * alignment > 0)) {
    return;
  }
  const low = Math.min(...line.map(depth));
  const high = Math.max(...line.map(depth));
  const mean = (high + low) * FORM.midpoint;
  const rows = grid
    .filter(
      (r) =>
        r.role === role &&
        r.points.length === 2 &&
        depth(r.points[0]!) > low - STREET.serviceOffsetM / site.km,
    )
    .sort((a, b) => depth(a.points[0]!) - depth(b.points[0]!));
  const anchor = rows.findIndex(
    (r) => depth(r.points[0]!) >= high + (FORM.edgeRows - FORM.midpoint) * pitch,
  );
  if (anchor < 1) {
    return;
  }
  const fixed = depth(rows[anchor]!.points[0]!);
  const count = Math.max(FORM.minBands, Math.round((fixed - mean) / pitch));
  for (let i = 0; i < anchor; i++) {
    const row = rows[i]!;
    const [a, b] = row.points;
    const rank = count - (anchor - i);
    const before = projectPoint(line[0]!, a!, b!);
    const after = projectPoint(line.at(-1)!, a!, b!);
    if (rank <= 0) {
      // 服务街替代过窄末排，保留走廊两端以外的街段。
      grid.splice(
        grid.indexOf(row),
        1,
        { ...row, points: [a!, before] },
        { ...row, points: [after, b!] },
      );
      continue;
    }
    const adjusted = line.map((p) => {
      const delta = ((fixed - depth(p)) * rank) / count;
      return move(p, direction + STREET.quarter, sign * delta);
    });
    row.points = [
      a!,
      move(before, direction, -pitch),
      ...adjusted,
      move(after, direction, pitch),
      b!,
    ];
  }
}

/** 先固定骨架和跨线主街，再填入按风貌生成的住宅支路。所有候选共用同一拓扑求解。
 * @throws 地形采样或分区退化时透传错误。
 */
export function morphology(site: Site): Candidate[] {
  const axis = frame(site);
  if (site.style === 'organic') {
    return hillside(site);
  }
  if (site.style === 'campus') {
    return campus(site, axis);
  }
  let grid = straight(site, axis);
  const outer = services(site);
  if (site.waterfront) {
    grid = waterfront(site, grid);
  }
  bridgeRows(site, grid);
  for (const edge of outer) {
    if (edge.role === 'service') {
      fitEdgeRows(site, axis, grid, edge);
    }
  }
  if (!site.tracks.length && !site.highways.length) {
    outer.push(...rims(site, axis));
  }
  const rail = outer.filter((r) => r.role === 'rail');
  if (!rail.length) {
    return outer.concat(grid);
  }
  // 先将纵街截到服务路，避免未建设的格网线切断跨线桥面。
  const cols = grid.filter((r) => r.role === 'column');
  const clipped: Candidate[] = [];
  for (const e of streetGraph([...rail, ...cols]).edges) {
    const col = cols[e.index - rail.length];
    if (!col) {
      continue;
    }
    const blocked = [...site.barriers.query(e.from, e.to, STREET.railOffsetM / site.km)].some(
      (limit) =>
        limit.rail &&
        intrudes(e.from, e.to, { ...limit, gap: (STREET.railOffsetM - STREET.smoothM) / site.km }),
    );
    if (!blocked) {
      clipped.push({ ...col, points: e.points });
    }
  }
  return outer.concat(
    grid.filter((r) => r.role !== 'column'),
    clipped,
  );
}

/**
 * 切坡造成成片空白时，在闭合面内改沿另一组等高线试铺。先实测全部纵坡，
 * 再把合格路线交还统一切边，无法安全贯通的山脊保留为林地。
 * @throws 高程采样失败时透传错误。
 */
function basinStreets(site: Site, roads: Candidate[], angle: number): Candidate[] {
  const result: Candidate[] = [];
  const { km } = site;
  for (const face of streetFaces(roads)) {
    if (face.area * km * km < FORM.minBasinM2) {
      continue;
    }
    const { center } = polygonInfo(face.polygon);
    const cross = angle + STREET.quarter;
    const offsets = face.polygon.map(
      (p) => (p.x - center.x) * Math.cos(cross) + (p.y - center.y) * Math.sin(cross),
    );
    const start = Math.min(...offsets),
      end = Math.max(...offsets);
    const count = Math.round(((end - start) * km) / FORM.gardenM);
    const ring = { points: face.polygon.concat(face.polygon[0]!) };
    const span = Math.max(...face.polygon.map((p) => distance(center, p)));
    for (let i = 1; i < count; i++) {
      for (const shift of FORM.skewOffsets) {
        const origin = move(center, cross, start + ((end - start) * (i + shift)) / count);
        const line = { points: [move(origin, angle, -span), move(origin, angle, span)] };
        const [edge] = streetGraph([ring, line])
          .edges.filter((e) => e.index === 1 && e.from.edges.length > 1 && e.to.edges.length > 1)
          .sort((a, b) => b.end - b.start - (a.end - a.start));
        if (!edge || (edge.end - edge.start) * km < FORM.minRunM) {
          continue;
        }
        const p = xy(edge.from),
          q = xy(edge.to);
        const offset = FORM.bendM / km;
        const points = cubic(
          p,
          move(mix(p, q, FORM.linkHandle), cross, offset),
          move(mix(q, p, FORM.linkHandle), cross, -offset),
          q,
        );
        if (clearPath(site, points)) {
          result.push({ points, role: 'hill', major: false, curve: 'spline' });
          break;
        }
      }
    }
  }
  return result;
}
