import { SAMPLE_PRESETS } from '../src/core/presets';
import { newProject } from '../src/core/projects';
import { pngURL } from '../src/core/protocol/png';
import { projectSchema, type Project } from '../src/core/schema';
import { fromMetres } from '../src/core/terrain/grid';
import { encodeHeight } from '../src/core/terrain/height-png';
import { waterOverlay } from '../src/core/terrain/shore';
import type { GameVersion } from '../src/types/planner';

const valley = Object.freeze({
  side: 128,
  minM: 0,
  maxM: 512,
  waterM: {
    cs1: 40,
    cs2: 64,
  },
  rivers: [25, 76, 120],
  halfWidth: 2,
  depthM: 12,
  plainM: 84,
  lakeX: 49,
  lakeY: 40,
  lakeRadius: 9,
  hillX: 94,
  hillY: 75,
  hillRadius: 12,
  riseM: 32,
});

/**
 * 生成带米制标定的合成 16 位工程。三条河把平原分成四块，湖泊和陡山在陆地内部形成孔洞。
 * 规划复用同代教学案例，空图只保留地形和水岸，供命令行及浏览器共用。
 * @throws 高度图编码失败、对应教学案例缺失或工程未通过契约校验时抛出错误。
 */
export function heightProject(game: GameVersion = 'cs2', empty = false): Project {
  const { side, minM, maxM, rivers, halfWidth, lakeX, lakeY, hillX, hillY } = valley;
  const waterM = valley.waterM[game];
  const samples = new Uint16Array(side * side);
  const grid = {
    side,
    minM,
    maxM,
    waterM,
    samples,
  };

  for (let i = 0; i < samples.length; i++) {
    const x = i % side;
    const y = Math.floor(i / side);
    const river = rivers.some((axis) => Math.abs(axis - x) <= halfWidth);
    const lake = Math.hypot(x - lakeX, y - lakeY) <= valley.lakeRadius;
    const rise = Math.max(0, valley.hillRadius - Math.hypot(x - hillX, y - hillY));
    let height = valley.plainM + rise * valley.riseM;
    if (lake || river) {
      height = waterM - valley.depthM;
    }
    samples[i] = fromMetres(grid, height);
  }

  const terrain = pngURL(encodeHeight(grid));
  const shore = waterOverlay(grid);
  const doc = newProject(game, '合成河谷', terrain, 'height', shore, 'test-valley-' + game);
  const elevation = {
    minM,
    maxM,
  };
  const landscape: NonNullable<Project['landscape']> = {
    waterM,
    derivedPolygons: shore.polygons.length,
  };
  if (game === 'cs2') {
    landscape.world = terrain;
  }
  if (!empty) {
    const preset = SAMPLE_PRESETS.find((entry) => entry.plan.gameVersion === game);
    if (!preset) {
      throw new Error('缺少同代教学案例');
    }
    doc.plan = structuredClone(preset.plan);
  }

  return projectSchema.parse({
    ...doc,
    elevation,
    landscape,
  });
}
