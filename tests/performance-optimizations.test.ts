import { describe, expect, it } from 'vitest';
import { loadPreset, presetMeta } from '../src/core/preset-index';

describe('首屏性能拆分', () => {
  it('示例城市先返回轻量索引，再按标识懒加载完整规划', async () => {
    const meta = presetMeta('twin-rivers-cs2');
    expect(meta.roads).toBe(440);
    expect(meta.gameVersion).toBe('cs2');

    const preset = await loadPreset(meta.id);
    expect(preset.id).toBe(meta.id);
    expect(preset.plan.roads.length).toBe(meta.roads);
  });

  it('地形标识与示例城市标识共用同一索引', () => {
    expect(presetMeta('twin_rivers').id).toBe('twin-rivers-cs2');
    expect(presetMeta('lakeside-cs1').terrainKind).toBe('lake_basin');
  });
});
