import type { GameMap } from '../atlas/official';
import { paintSheet } from './paint';

const PAPER_SIZE_PX = 1152;

/**
 * 在浏览器画布上绘制指定官方地图的参考底图并返回 PNG DataURL。
 * @throws 当浏览器不支持 2D Canvas 上下文时抛出错误。
 */
export function renderOfficialReferencePaper(map: GameMap): string {
  const canvas = document.createElement('canvas');
  canvas.width = PAPER_SIZE_PX;
  canvas.height = PAPER_SIZE_PX;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('当前浏览器无法绘制地图');
  }

  paintSheet(ctx, map, canvas.width, false);
  return canvas.toDataURL('image/png');
}
