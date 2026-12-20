export async function decodeTerrain(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
  } catch {
    throw new Error('底图解码失败，请检查 PNG、JPEG 或 WebP 文件');
  }
  return image;
}
export function visionPreview(image: HTMLImageElement | HTMLCanvasElement): string {
  const ratio = Math.min(1, 1280 / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * ratio));
  canvas.height = Math.max(1, Math.round(image.height * ratio));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法生成视觉模型预览');
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.82);
}
