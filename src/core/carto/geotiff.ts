import { fromArrayBuffer, type TypedArray } from 'geotiff';
import { depthOverlay } from './water-surface';
import type { WaterSurface } from '../terrain/grid';
import { SPAN_M } from '../protocol/coordinates';
import { pngURL } from '../protocol/png';
import { encodeHeight } from '../terrain/height-png';
import { cartoFrameSchema, type CartoFrame } from './reference';
import type { GeoJsonPolygon } from '../../types/planner';

async function readRaster(
  file: File,
  side: number,
): Promise<{ values: TypedArray; frame: CartoFrame; noData: number | null }> {
  if (file.size > 90 * 1024 * 1024) throw new Error('Carto 单张高程文件不能超过 90 MiB');
  const tiff = await fromArrayBuffer(await file.arrayBuffer());
  const image = await tiff.getImage();
  const dir = image.getFileDirectory();
  if (
    image.getWidth() !== side ||
    image.getHeight() !== side ||
    image.getSamplesPerPixel() !== 1 ||
    dir.hasTag('ModelTransformation')
  )
    throw new Error('请选择 Carto 导出的可建区 Elevation.tif（4096）或配套 Depth.tif（2048）');
  const kind = image.getSampleFormat(),
    bits = image.getBitsPerSample();
  if (!((kind === 2 && bits === 16) || (kind === 3 && bits === 32)))
    throw new Error('请在 Carto 中选择 Int16 或 Float32。Norm16 缺少原始米制范围。');
  const [dx, dy] = image.getResolution();
  const [pin] = await image.getTiePoints();
  const keys = image.getGeoKeys();
  const scale = SPAN_M.cs2 / side;
  if (
    !pin ||
    dx !== scale ||
    dy !== -scale ||
    keys?.ProjLinearUnitsGeoKey !== 9001 ||
    keys.GTRasterTypeGeoKey !== 1
  )
    throw new Error('这不是 CS2 可建区。请导出以米为单位的可建区高程，不要使用 World Elevation。');
  // Carto references the middle of the raster. getOrigin() alone is not the NW corner.
  const frame = cartoFrameSchema.safeParse({
    epsg: keys.ProjectedCSTypeGeoKey,
    left: pin.x - pin.i * dx,
    top: pin.y - pin.j * dy,
  });
  if (!frame.success) throw new Error('暂不支持此投影。请在 Carto 中选择 WGS84 / UTM 后重新导出。');
  const values = await image.readRasters({ interleave: true, samples: [0] });
  return { values, frame: frame.data, noData: image.getGDALNoData() };
}
export async function readElevation(file: File): Promise<{
  bed: TypedArray;
  terrain: string;
  elevation: { minM: number; maxM: number };
  frame: CartoFrame;
}> {
  const side = 4096;
  const { values, frame, noData } = await readRaster(file, side);
  let min = Infinity,
    max = -Infinity;
  for (const value of values) {
    if (!Number.isFinite(value) || value === noData)
      throw new Error('高程含无效值，请选择完整的 Elevation.tif');
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  if (max === min) throw new Error('高程全为同一高度，请检查文件');
  // Store absolute elevations, not a false assumption about sea level. Use a centimetre-scale
  // interval for modest terrain and a power of two for higher mountains.
  const minM = Math.min(0, Math.floor(min)),
    maxM = minM + Math.max(256, 2 ** Math.ceil(Math.log2(max - minM)));
  const samples = Uint16Array.from(values, (v) => Math.round(((v - minM) * 65535) / (maxM - minM)));
  return {
    bed: values,
    frame,
    elevation: { minM, maxM },
    terrain: pngURL(encodeHeight({ side, samples })),
  };
}
export async function readDepth(
  file: File,
  reference: CartoFrame,
  bed: TypedArray,
): Promise<{ polygons: GeoJsonPolygon[]; surface?: WaterSurface }> {
  const side = 2048;
  const { values, frame, noData } = await readRaster(file, side);
  if (
    frame.epsg !== reference.epsg ||
    Math.abs(frame.top - reference.top) > 0.01 ||
    Math.abs(frame.left - reference.left) > 0.01
  )
    throw new Error('水深与高程使用了不同的坐标，请选同一存档同一次导出的数据');
  return depthOverlay(bed, values, noData);
}
