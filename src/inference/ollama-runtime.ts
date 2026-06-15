import type { InferenceRuntime } from './runtime';
import type { RuntimeGenerationOptions, RuntimeResponse } from './types';

export class OllamaRuntime implements InferenceRuntime {
  async generate(options: RuntimeGenerationOptions): Promise<RuntimeResponse> {
    const endpoint = options.profile.endpoint ?? 'http://127.0.0.1:11434';
    const response = await fetch(`${endpoint.replace(/\/$/, '')}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: options.profile.model,
        system: options.systemPrompt,
        prompt: options.userPrompt,
        stream: false,
        options: {
          num_ctx: options.profile.ctxSize,
          num_predict: options.profile.maxTokens,
          temperature: options.profile.temperature,
          top_p: options.profile.topP,
          repeat_penalty: options.profile.repeatPenalty,
          num_thread: options.profile.threads
        }
      })
    });

    if (!response.ok) {
      throw new Error(`ollama request failed: ${response.status} ${await response.text()}`);
    }

    const json = (await response.json()) as { response?: string };
    if (!json.response) {
      throw new Error('ollama response missing `response` field');
    }

    return { text: json.response, backend: 'ollama', raw: json };
  }
}
