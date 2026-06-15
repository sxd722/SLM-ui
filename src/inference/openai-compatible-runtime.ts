import type { InferenceRuntime } from './runtime';
import type { RuntimeGenerationOptions, RuntimeResponse, RuntimeUsage } from './types';

interface ChatCompletionResponse {
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
  };
  choices?: Array<{
    text?: string;
    finish_reason?: string;
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
}

interface ResponsesApiResponse {
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  output_text?: string;
  output?: Array<{
    content?: Array<{
      type?: string;
      text?: string;
    }>;
  }>;
}

export class OpenAICompatibleRuntime implements InferenceRuntime {
  async generate(options: RuntimeGenerationOptions): Promise<RuntimeResponse> {
    if (options.profile.apiStyle === 'responses') {
      return generateWithResponsesApi(options);
    }
    return generateWithChatCompletions(options);
  }
}

async function generateWithChatCompletions(options: RuntimeGenerationOptions): Promise<RuntimeResponse> {
  const endpoint = normalizeChatCompletionsEndpoint(options.profile.endpoint ?? 'https://api.openai.com/v1/chat/completions');
  const apiKey = readApiKey(options);

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: options.profile.model,
      messages: [
        { role: 'system', content: options.systemPrompt },
        { role: 'user', content: options.userPrompt }
      ],
      temperature: options.profile.temperature,
      top_p: options.profile.topP,
      max_tokens: options.profile.maxTokens
    })
  });

  if (!response.ok) {
    throw new Error(`openai-compatible request failed: ${response.status} ${await response.text()}`);
  }

  const json = (await response.json()) as ChatCompletionResponse;
  const text = extractChatCompletionText(json);
  if (!text) {
    throw new Error(`openai-compatible response missing choices[0].message.content (${summarizeChatResponse(json)})`);
  }

  return { text, backend: 'openai-compatible', raw: json, usage: extractUsage(json) };
}

async function generateWithResponsesApi(options: RuntimeGenerationOptions): Promise<RuntimeResponse> {
  const endpoint = normalizeResponsesEndpoint(options.profile.endpoint ?? 'https://api.openai.com/v1/responses');
  const apiKey = readApiKey(options);

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: options.profile.model,
      instructions: options.systemPrompt,
      input: options.userPrompt,
      temperature: options.profile.temperature,
      top_p: options.profile.topP,
      max_output_tokens: options.profile.maxTokens
    })
  });

  if (!response.ok) {
    throw new Error(`openai-compatible responses request failed: ${response.status} ${await response.text()}`);
  }

  const json = (await response.json()) as ResponsesApiResponse;
  const text = extractResponsesText(json);
  if (!text) {
    throw new Error('openai-compatible response missing output text');
  }

  return { text, backend: 'openai-compatible-responses', raw: json, usage: extractUsage(json) };
}

function readApiKey(options: RuntimeGenerationOptions): string {
    const apiKeyEnv = options.profile.apiKeyEnv ?? 'OPENAI_API_KEY';
    const apiKey = process.env[apiKeyEnv];
    if (!apiKey) {
      throw new Error(`missing API key env var: ${apiKeyEnv}`);
    }
    return apiKey;
}

function normalizeChatCompletionsEndpoint(endpoint: string): string {
  const normalized = endpoint.replace(/\/$/, '');
  if (normalized.endsWith('/chat/completions')) {
    return normalized;
  }
  return `${normalized}/chat/completions`;
}

function normalizeResponsesEndpoint(endpoint: string): string {
  const normalized = endpoint.replace(/\/$/, '');
  if (normalized.endsWith('/responses')) {
    return normalized;
  }
  return `${normalized}/responses`;
}

function extractResponsesText(json: ResponsesApiResponse): string {
  if (json.output_text) {
    return json.output_text;
  }
  return (
    json.output
      ?.flatMap((item) => item.content ?? [])
      .map((content) => content.text ?? '')
      .filter(Boolean)
      .join('\n') ?? ''
  );
}

function extractChatCompletionText(json: ChatCompletionResponse): string {
  const choice = json.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => item.text ?? '')
      .filter(Boolean)
      .join('\n');
  }
  return choice?.text ?? '';
}

function summarizeChatResponse(json: ChatCompletionResponse): string {
  const choice = json.choices?.[0];
  return JSON.stringify({
    choiceCount: json.choices?.length ?? 0,
    finishReason: choice?.finish_reason,
    hasMessage: Boolean(choice?.message),
    contentType: typeof choice?.message?.content,
    hasText: Boolean(choice?.text),
    usage: json.usage
  });
}

function extractUsage(json: ChatCompletionResponse | ResponsesApiResponse): RuntimeUsage | undefined {
  const usage = json.usage;
  if (!usage) return undefined;
  const promptTokens = usage.prompt_tokens ?? usage.input_tokens;
  const completionTokens = usage.completion_tokens ?? usage.output_tokens;
  const totalTokens = usage.total_tokens ?? sumIfPresent(promptTokens, completionTokens);
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) return undefined;
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    estimated: false
  };
}

function sumIfPresent(a?: number, b?: number): number | undefined {
  if (a === undefined || b === undefined) return undefined;
  return a + b;
}
