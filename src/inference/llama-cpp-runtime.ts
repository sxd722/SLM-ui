import { spawn } from 'node:child_process';
import type { InferenceRuntime } from './runtime';
import { formatPrompt, resolveModelPath } from './runtime';
import type { RuntimeGenerationOptions, RuntimeResponse } from './types';
import { getLlama, LlamaChatSession, QwenChatWrapper } from 'node-llama-cpp';

export interface LlamaCppBinaryOptions {
  binaryPath?: string;
}

export class LlamaCppRuntime implements InferenceRuntime {
  constructor(private readonly binaryOptions: LlamaCppBinaryOptions = {}) {}

  async generate(options: RuntimeGenerationOptions): Promise<RuntimeResponse> {
    const modelPath = resolveModelPath(options.profile);
    const prompt = formatPrompt(options.systemPrompt, options.userPrompt);
    const nativeChat = buildNativeChatInput(options.systemPrompt, options.userPrompt, options.profile.modelFamily);

    try {
      const text = await generateWithNodeLlamaCpp(modelPath, nativeChat, options.profile);
      return { text, backend: 'node-llama-cpp', raw: { backend: 'node-llama-cpp', modelPath } };
    } catch (nodeError) {
      const binary = this.binaryOptions.binaryPath ?? process.env.LLAMA_CLI_PATH ?? 'llama-cli';
      try {
        const args = [
          '--model',
          modelPath,
          '--ctx-size',
          String(options.profile.ctxSize),
          '--threads',
          String(options.profile.threads),
          '--temp',
          String(options.profile.temperature),
          '--top-p',
          String(options.profile.topP),
          '--repeat-penalty',
          String(options.profile.repeatPenalty),
          '--predict',
          String(options.profile.maxTokens),
          '--gpu-layers',
          String(options.profile.gpuLayers ?? 0),
          '--no-display-prompt',
          '--simple-io',
          '-p',
          prompt
        ];

        const { stdout, stderr, code } = await spawnCollect(binary, args);
        if (code !== 0) {
          throw new Error(`llama.cpp exited with code ${code}: ${stderr || stdout}`);
        }

        return { text: stdout.trim(), backend: 'llama-cli', raw: { stdout, stderr, code, backend: 'llama-cli' } };
      } catch (cliError) {
        throw new Error(
          `node-llama-cpp failed: ${(nodeError as Error).message}\nllama.cpp fallback failed: ${
            (cliError as Error).message
          }`
        );
      }
    }
  }
}

// Exported for tests: the model-load cache and default timeout so the cache
// eviction + per-profile timeout behaviour can be exercised without loading a
// real GGUF file.
export const modelLoadCache = new Map<string, Promise<Awaited<ReturnType<typeof loadNodeModel>>>>();

export const MODEL_TIMEOUT_MS = 30000;

/** Resolve the effective generation timeout for a profile (fallback to default). */
export function resolveTimeoutMs(profile: { generationTimeoutMs?: number } | undefined): number {
  return profile?.generationTimeoutMs ?? MODEL_TIMEOUT_MS;
}

/** Build the timeout error message: includes the model path, never the prompt. */
export function timeoutErrorMessage(timeoutMs: number, modelPath: string): string {
  return `local model generation timed out after ${timeoutMs / 1000}s (model: ${modelPath})`;
}

export function buildNativeChatInput(systemPrompt: string, userPrompt: string, modelFamily?: string) {
  const normalizedUserPrompt = userPrompt.trim();
  // Qwen3.5 thinking suppression is handled by the explicit QwenChatWrapper
  // (thoughts: 'discourage') in generateWithNodeLlamaCpp, not by appending
  // "/no_think" text — that only worked loosely when no wrapper was set.
  void modelFamily;
  return {
    systemPrompt: systemPrompt.trim(),
    userPrompt: normalizedUserPrompt
  };
}

interface LlamaProfile {
  maxTokens: number;
  temperature: number;
  topP: number;
  ctxSize: number;
  threads: number;
  // Per-profile generation timeout. Falls back to MODEL_TIMEOUT_MS when unset.
  // Lets the 2B profile (slower) use 45s while 0.5B keeps its 30s default.
  generationTimeoutMs?: number;
  // When set, selects the matching native chat wrapper. Critical for Qwen3.5:
  // node-llama-cpp 3.18.1 does NOT auto-detect the Qwen3.5 chat template
  // (wrapperName resolves to "unknown"), so the thinking model defaults to
  // "auto" thoughts and emits <think> blocks / early EOS nondeterministically.
  // An explicit QwenChatWrapper(variation:3.5, thoughts:discourage) gives the
  // model the correct chat formatting and disables thinking reliably — far
  // more stable than appending "/no_think" as user text without a wrapper.
  modelFamily?: string;
}

async function generateWithNodeLlamaCpp(
  modelPath: string,
  chat: { systemPrompt: string; userPrompt: string },
  profile: LlamaProfile
): Promise<string> {
  const model = await getCachedNodeModel(modelPath);
  // Cap context to what we actually need (prompt ~620 tokens + maxTokens 320 + headroom).
  // A 4096 ctx allocates a much larger KV cache and slows every token eval.
  const contextSize = Math.min(profile.ctxSize, 2048);
  const context = await model.createContext({
    threads: profile.threads,
    contextSize,
    sequences: 1
  } as Parameters<typeof model.createContext>[0]);
  const session = new LlamaChatSession({
    contextSequence: context.getSequence(),
    systemPrompt: chat.systemPrompt,
    // Qwen3.5 is a thinking model. node-llama-cpp 3.18.1 fails to auto-select
    // a Qwen chat wrapper (wrapperName is "unknown"), so without an explicit
    // wrapper the model produces empty/unstable output. Force the native Qwen
    // 3.5 wrapper with thinking discouraged for deterministic JSON output.
    chatWrapper: profile.modelFamily === 'qwen3.5'
      ? new QwenChatWrapper({ variation: '3.5', thoughts: 'discourage' })
      : undefined
  });
  const timeoutMs = resolveTimeoutMs(profile);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const text = await session.prompt(chat.userPrompt, {
      maxTokens: Math.min(profile.maxTokens, 512),
      temperature: profile.temperature,
      topP: profile.topP,
      signal: controller.signal
    });
    return text;
  } catch (error) {
    if (controller.signal.aborted) {
      // Include the model path (not the prompt) so timeout traces identify
      // which profile/model was slow without leaking user input.
      throw new Error(timeoutErrorMessage(timeoutMs, modelPath));
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function getCachedNodeModel(modelPath: string) {
  const cached = modelLoadCache.get(modelPath);
  if (cached) {
    // A rejected load promise must be evicted from the cache, otherwise a
    // transient failure (missing file, one-off parse error) poisons the entry
    // and every subsequent request for the same model fails permanently.
    return cached.catch((error) => {
      modelLoadCache.delete(modelPath);
      throw error;
    });
  }
  const loaded = loadNodeModel(modelPath);
  modelLoadCache.set(modelPath, loaded);
  // Also evict on the first-set path so a fresh failure clears itself.
  loaded.catch(() => {
    modelLoadCache.delete(modelPath);
  });
  return loaded;
}

async function loadNodeModel(modelPath: string) {
  const llama = await getLlama();
  return llama.loadModel({ modelPath });
}

function spawnCollect(command: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ stdout, stderr, code: code ?? -1 });
    });
  });
}
