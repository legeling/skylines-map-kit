import { decodeTerrain } from '../image';
import { checkAlpha, pngPrefix } from './png';
import type { RasterIO, Surface } from './exchange';

// Canvas creation flags cannot be changed later on a live context.
export function inkContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('浏览器无法创建画布');
  return context;
}

function create(side: number): Surface {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side;
  const context = inkContext(canvas);
  return {
    context,
    png: () => canvas.toDataURL('image/png'),
    release: () => {
      canvas.width = canvas.height = 1;
    },
  };
}
export const browserIO: RasterIO = {
  create,
  async read(url, size) {
    const image = await decodeTerrain(url);
    if (image.width !== image.height || image.width > 8192 || (size && size !== image.width))
      throw new Error('请先裁剪为正确比例的正方形地图，边长上限 8192');
    if (!size && url.startsWith(pngPrefix)) return url;
    const surface = create(image.width);
    try {
      surface.context.drawImage(image, 0, 0);
      if (size) checkAlpha(surface.context.getImageData(0, 0, size, size).data);
      return size ? url : surface.png();
    } finally {
      surface.release();
    }
  },
};
