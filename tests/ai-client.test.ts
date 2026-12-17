import { describe, expect, it } from 'vitest';

import { AiClientError, generateMapPlanViaAi } from '@/core/ai-client';
import { SAMPLE_PRESETS } from '@/core/presets';

describe('ai client', () => {
  it('sends OpenAI-compatible multimodal request and validates returned plan', async () => {
    const sample = SAMPLE_PRESETS[0]!.plan;
    let capturedUrl = '';
    let capturedBody = '';

    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: `\`\`\`json\n${JSON.stringify(sample)}\n\`\`\`` } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const result = await generateMapPlanViaAi({
      provider: {
        providerLabel: 'Test',
        baseUrl: 'https://example.com/v1/',
        apiKey: 'sk-test',
        model: 'vision-model',
        sendImage: true,
      },
      promptOptions: {
        gameVersion: 'cs2',
        style: 'balanced',
        terrainSummary: '双河平原',
        windDirection: '西北风',
        extraConstraints: '',
      },
      terrainImageDataUrl: 'data:image/png;base64,AAAA',
      fetchImpl: fakeFetch,
    });

    expect(capturedUrl).toBe('https://example.com/v1/chat/completions');
    expect(capturedBody).toContain('image_url');
    expect(result.plan.title).toBe(sample.title);
  });

  it('surfaces upstream API errors explicitly', async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });

    await expect(
      generateMapPlanViaAi({
        provider: {
          providerLabel: 'Test',
          baseUrl: 'https://example.com/v1',
          apiKey: 'bad',
          model: 'deepseek-chat',
          sendImage: false,
        },
        promptOptions: {
          gameVersion: 'cs2',
          style: 'balanced',
          terrainSummary: '',
          windDirection: '西风',
          extraConstraints: '',
        },
        terrainImageDataUrl: null,
        fetchImpl: fakeFetch,
      }),
    ).rejects.toThrow(AiClientError);
  });
});

it('reads split content and distinguishes incomplete output and oversized input', async () => {
  const plan = SAMPLE_PRESETS[0]!.plan;
  const raw = JSON.stringify(plan);
  const request = (body: unknown, status = 200): ReturnType<typeof generateMapPlanViaAi> =>
    generateMapPlanViaAi({
      provider: {
        providerLabel: 'Local',
        baseUrl: 'http://localhost:11434/v1',
        model: 'local',
        apiKey: '',
        sendImage: false,
      },
      promptOptions: {
        gameVersion: 'cs2',
        style: 'balanced',
        terrainSummary: '',
        windDirection: '',
        extraConstraints: '',
      },
      terrainImageDataUrl: null,
      fetchImpl: async () => Response.json(body, { status }),
    });
  expect(
    (
      await request({
        choices: [{ message: { content: [{ text: raw.slice(0, 4) }, { text: raw.slice(4) }] } }],
      })
    ).plan,
  ).toEqual(plan);
  await expect(request({ choices: [{ finish_reason: 'length' }] })).rejects.toThrow('截断');
  await expect(request({}, 413)).rejects.toThrow('底图');
});
