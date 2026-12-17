import { buildPlanningPrompt, PLANNER_SYSTEM_PROMPT } from './prompt-builder';
import { parseMapPlanJson } from './schema';
import type { AiProviderConfig, MapPlan, PromptOptions } from '../types/planner';

interface ChatCompletionChoice {
  finish_reason?: string;
  message?: {
    refusal?: string;
    content?: string | Array<{ type?: string; text?: string }>;
  };
}

interface ChatCompletionResponse {
  output_text?: string;
  output?: Array<{ content?: Array<{ text?: string }> }>;
  choices?: ChatCompletionChoice[];
  error?: {
    message?: string;
  };
}

export interface AiGenerateRequest {
  provider: AiProviderConfig;
  promptOptions: PromptOptions;
  terrainImageDataUrl: string | null;
  fetchImpl?: typeof fetch;
}

export class AiClientError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'AiClientError';
  }
}

function normalizeEndpoint(baseUrl: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(cleaned)) {
    throw new AiClientError('API 地址必须以 http:// 或 https:// 开头');
  }
  if (cleaned.endsWith('/chat/completions')) {
    return cleaned;
  }
  return `${cleaned}/chat/completions`;
}

function extractMessageText(payload: ChatCompletionResponse): string {
  const choice = payload?.choices?.[0];
  if (choice?.finish_reason === 'length')
    throw new AiClientError('输出被截断，请精简规划要求或选用输出上限更高的模型。');
  if (choice?.message?.refusal || choice?.finish_reason === 'content_filter')
    throw new AiClientError('模型未接受这次规划，请调整要求。');
  const content =
    choice?.message?.content ??
    payload?.output_text ??
    payload?.output?.flatMap((row) => row.content ?? []);
  if (typeof content === 'string' && content.trim().length > 0) {
    return content;
  }
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim();
    if (joined.length > 0) {
      return joined;
    }
  }
  throw new AiClientError('模型响应中未包含有效文本内容');
}

/**
 * Calls an OpenAI-compatible chat completion endpoint directly from the browser (BYOK)
 * and strictly validates the returned MapPlan JSON.
 */
export async function generateMapPlanViaAi(request: AiGenerateRequest): Promise<{
  plan: MapPlan;
  rawResponse: string;
}> {
  const { provider, promptOptions, terrainImageDataUrl } = request;
  const endpoint = normalizeEndpoint(provider.baseUrl);
  const url = new URL(endpoint);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new AiClientError('使用 HTTPS 或本机地址，地址中不要包含密钥和查询参数。');
  if (url.origin === 'https://api.openai.com' && !provider.apiKey.trim())
    throw new AiClientError('请填写 OpenAI API Key，或复制提示词交给网页模型。');
  if (provider.model.trim().length === 0) {
    throw new AiClientError('请先填写模型名称（如 deepseek-chat、gpt-4o、qwen-vl-max）');
  }

  const userPrompt = buildPlanningPrompt(promptOptions);
  const userContent: string | Array<Record<string, unknown>> =
    provider.sendImage && terrainImageDataUrl
      ? [
          { type: 'text', text: userPrompt },
          {
            type: 'image_url',
            image_url: {
              url: terrainImageDataUrl,
            },
          },
        ]
      : userPrompt;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (provider.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  }

  const fetchFn = request.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(180000),
      body: JSON.stringify({
        model: provider.model.trim(),
        ...(new URL(endpoint).origin === 'https://api.openai.com'
          ? { response_format: { type: 'json_object' } }
          : {}),
        messages: [
          { role: 'system', content: PLANNER_SYSTEM_PROMPT },
          { role: 'user', content: userContent },
        ],
      }),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError')
      throw new AiClientError('请求超过 3 分钟，请精简要求后重试');
    const detail = error instanceof Error ? error.message : String(error);
    throw new AiClientError(
      `网络请求失败（若为浏览器跨域 CORS 限制，可改用“复制提示词”模式或支持 CORS 的中转/Ollama）：${detail}`,
    );
  }

  if (!response.ok) {
    const tips: Record<number, string> = {
      400: '检查模型是否支持图片和 JSON 输出',
      401: '核对密钥与服务地址',
      403: '检查模型访问权限',
      404: '检查模型名称与 API 路径',
      413: '缩小底图或关闭图片发送',
      429: '检查配额与速率限制，稍后重试',
    };
    throw new AiClientError(
      'HTTP ' + response.status + ' · ' + (tips[response.status] ?? '模型服务暂不可用，请稍后重试'),
    );
  }
  let data: ChatCompletionResponse;
  try {
    data = await response.json();
  } catch {
    throw new AiClientError('响应不是 JSON，请检查是否使用了 API 地址');
  }
  const rawResponse = extractMessageText(data);
  const plan = parseMapPlanJson(rawResponse);
  if (plan.gameVersion !== promptOptions.gameVersion)
    throw new AiClientError('模型返回了错误的游戏版本，请重新生成');
  return { plan, rawResponse };
}
