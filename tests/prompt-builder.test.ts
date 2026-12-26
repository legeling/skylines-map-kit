import { describe, expect, it } from 'vitest';

import { buildPlanningPrompt, PLANNER_SYSTEM_PROMPT } from '@/core/prompt-builder';

describe('prompt builder', () => {
  it('includes CS2 map size, wind direction and style guidance', () => {
    const prompt = buildPlanningPrompt({
      gameVersion: 'cs2',
      style: 'transit_first',
      terrainSummary: '中间有一条南北向河流',
      windDirection: '西北风',
      extraConstraints: '工业区靠右下角',
    });

    expect(PLANNER_SYSTEM_PROMPT).toContain('0..1000');
    expect(prompt).toContain('14.336');
    expect(prompt).toContain('连续平原共享街道主轴');
    expect(prompt).toContain('local');
    expect(prompt).toContain('freight_rail');
    expect(prompt + PLANNER_SYSTEM_PROMPT).not.toMatch(/85%|≥ 14|全图规划饱满/);
    expect(prompt).toContain('西北风');
    expect(prompt).toContain('工业区靠右下角');
    expect(prompt).toContain('"gameVersion": "cs2"');
  });

  it('switches map scale for CS1 target', () => {
    const prompt = buildPlanningPrompt({
      gameVersion: 'cs1',
      style: 'balanced',
      terrainSummary: '',
      windDirection: '东风',
      extraConstraints: '',
    });

    expect(prompt).toContain('17.28');
    expect(prompt).toContain('"gameVersion": "cs1"');
  });
});
