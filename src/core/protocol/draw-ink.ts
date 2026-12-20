import type { MapPlan, RenderOptions } from '../../types/planner';
import { paintConstruction } from '../construction';
import { completeLayers } from '../preset-index';
import { renderBlueprint, requireInk, transitGrade } from '../renderer';
import type { RasterIO } from './exchange';
import { checkAlpha } from './png';
import type { Size } from './schema';

/**
 * 按网页的独立图层绘制透明预览，临时全关时允许空画布。
 * @throws 画布绘制失败时透传异常。
 */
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

/**
 * v1 单张交换图关闭底图及其余所有层，仍按原路级或交通制式收录地下要素。
 * 保留整张地面路网用于计算立交，避免导出单层时改变匝道。工作台预览走独立图层。
 * @throws 无。
 */
function singleSheet(
  plan: MapPlan,
  layers: RenderOptions['layers'],
): Pick<RenderOptions, 'layers'> & { plan: MapPlan } {
  const [only, other] = Object.values(layers).filter((layer) => layer.visible);
  if (
    !only ||
    other ||
    (only.id !== 'highways' && only.id !== 'arterials' && only.id !== 'transit')
  ) {
    return { plan, layers };
  }
  const sheet = {
    ...layers,
    underground: {
      ...layers.underground,
      visible: true,
      opacity: only.opacity,
    },
  };
  const roads = plan.roads.filter((r) => {
    if (r.grade !== 'tunnel') {
      return true;
    }
    if (r.tier === 'highway') {
      return only.id === 'highways';
    }
    return only.id === 'arterials';
  });
  const transit = plan.transit.filter(
    (line) => only.id === 'transit' || transitGrade(line) !== 'tunnel',
  );
  return {
    plan: { ...plan, roads, transit },
    layers: sheet,
  };
}

/**
 * 导出游戏内施工描红（独立 PNG 与 v1 分层图），按真实路幅与真实设施尺寸绘制，释放编码画布。
 * 工作台里的蓝图透明预览仍走 `paintInk`。
 * @throws 无可见要素、绘制失败或透明通道不合规时抛出错误。
 */
export function drawInk(
  io: RasterIO,
  plan: MapPlan,
  layers: RenderOptions['layers'],
  size: Size,
): string {
  const ink = singleSheet(plan, completeLayers(layers));
  requireInk(ink.plan, ink.layers);
  const surface = io.create(size);
  try {
    paintConstruction(surface.context, ink.plan, ink.layers, size);
    checkAlpha(surface.context.getImageData(0, 0, size, size).data);
    return surface.png();
  } finally {
    surface.release();
  }
}
