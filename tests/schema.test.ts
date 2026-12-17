import { describe, expect, it } from 'vitest';

import { SAMPLE_PRESETS } from '@/core/presets';
import { extractJsonPayload, parseMapPlanJson, PlanValidationError } from '@/core/schema';

describe('schema parser', () => {
  it('parses fenced markdown JSON payload produced by LLMs', () => {
    const sample = SAMPLE_PRESETS[0]!.plan;
    const wrapped = `这是为你生成的路网蓝图：\n\`\`\`json\n${JSON.stringify(sample, null, 2)}\n\`\`\``;
    const parsed = parseMapPlanJson(wrapped);
    expect(parsed.title).toBe(sample.title);
    expect(parsed.roads.length).toBe(sample.roads.length);
    expect(parsed.zones.length).toBe(sample.zones.length);
  });

  it('throws clear validation error when coordinates exceed 0..1000', () => {
    const bad = {
      schemaVersion: '1.0',
      title: '越界测试',
      summary: '测试坐标越界',
      gameVersion: 'cs2',
      mapSizeKm: 14.336,
      roads: [
        {
          id: 'r1',
          name: '测试路',
          tier: 'highway',
          points: [
            { x: 10, y: 20 },
            { x: 1200, y: 500 },
          ],
        },
      ],
      zones: [],
    };
    expect(() => parseMapPlanJson(JSON.stringify(bad))).toThrow(PlanValidationError);
  });

  it('rejects empty text without silent fallback', () => {
    expect(() => extractJsonPayload('   ')).toThrow(PlanValidationError);
  });
});
