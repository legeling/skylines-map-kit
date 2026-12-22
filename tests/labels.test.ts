import { expect, it } from 'vitest';
import { drawLabels } from '../src/core/cartography';
import { blankPlan } from '../src/core/projects';
import { createDefaultLayers } from '../src/core/presets';
import { nodeIO } from '../src/cli/exchange';
import type { Point2D } from '../src/types/planner';

// Measure rendered label pixels independently of the layout algorithm.
function clearance(points: Point2D[], withRail: boolean): void {
  const plan = blankPlan('cs2', '河岸');
  plan.roads.push({ id: 'bridge', name: '跨江联络桥', tier: 'arterial', lanes: 4, points });
  if (withRail)
    plan.transit.push({
      id: 'line',
      name: '沿江线',
      mode: 'metro',
      stops: [
        { x: 200, y: 480 },
        { x: 800, y: 480 },
      ],
    });
  const size = 2048;
  const scale = size / 1000;
  const surface = nodeIO.create(size);
  try {
    drawLabels(surface.context, plan, {
      size,
      layers: createDefaultLayers(),
      terrainImage: null,
      geojsonOverlay: null,
      transparentBackground: true,
      includeLegend: false,
      includeAuthorBadge: false,
      selectedItem: null,
      draftPoints: [],
      showControlHandles: false,
    });
    const pixels = surface.context.getImageData(0, 0, size, size).data;
    let ink = 0,
      overRoute = 0;
    for (let k = 3; k < pixels.length; k += 4) {
      if (!pixels[k]) continue;
      ink++;
      const x = ((((k - 3) / 4) % size) + 0.5) / scale,
        y = (Math.floor(k / (4 * size)) + 0.5) / scale;
      if (withRail && Math.abs(y - 480) < 3 && x >= 200 && x <= 800) overRoute++;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!,
          b = points[i]!,
          dx = b.x - a.x,
          dy = b.y - a.y;
        const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx ** 2 + dy ** 2)));
        if (Math.hypot(x - a.x - t * dx, y - a.y - t * dy) < 6) overRoute++;
      }
    }
    expect(ink).toBeGreaterThan(400);
    expect(overRoute).toBe(0);
  } finally {
    surface.release();
  }
}
it('斜向跨河路段左右换向时路名都要保留且不盖住路幅', () => {
  const path = [
    { x: 315, y: 606 },
    { x: 347, y: 573 },
    { x: 361, y: 515 },
    { x: 433, y: 492 },
    { x: 468, y: 472 },
  ];
  clearance(path, false);
  clearance([...path].reverse(), false);
});
it('上方有轨交线时自动避让，贴近边界的路名仍在图内', () => {
  clearance(
    [
      { x: 250, y: 500 },
      { x: 620, y: 500 },
    ],
    true,
  );
  clearance(
    [
      { x: 995, y: 950 },
      { x: 995, y: 100 },
    ],
    false,
  );
});
