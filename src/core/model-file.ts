import { modelLimit, modelRecord, type ModelOptions, type ModelRecord } from './model-spec';
function encode(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取模型文件'));
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.readAsDataURL(file);
  });
}

export async function fileRecord(file: File, rule: ModelOptions): Promise<ModelRecord> {
  if (!(file instanceof File) || !file.name.toLowerCase().endsWith('.glb'))
    throw new Error('请选择 .glb 格式的模型');
  if (file.size > modelLimit || file.size < 28) throw new Error('请选择 8 MiB 以内的有效 GLB 文件');
  return modelRecord.parse({ ...rule, name: file.name, glb: await encode(file) });
}
export async function helix(): Promise<File> {
  const res = await fetch('./models/helix.glb');
  if (!res.ok) throw new Error('旋光塔模型读取失败');
  return new File([await res.blob()], '旋光塔.glb', { type: 'model/gltf-binary' });
}
