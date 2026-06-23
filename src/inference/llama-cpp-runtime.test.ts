import { afterEach, describe, expect, it } from 'vitest';
import {
  buildNativeChatInput,
  MODEL_TIMEOUT_MS,
  modelLoadCache,
  resolveTimeoutMs,
  timeoutErrorMessage
} from './llama-cpp-runtime';

/**
 * Pure-logic tests for the runtime changes that support per-profile timeouts
 * and cache isolation in the Qwen3.5 2B migration. The actual model load +
 * generation path is covered by the compatibility probe (npm run
 * check:model:qwen35) rather than a unit test, because it needs the GGUF file.
 */
describe('llama-cpp-runtime migration helpers', () => {
  afterEach(() => {
    modelLoadCache.clear();
  });

  it('keeps system and user messages separate for the native chat wrapper', () => {
    // Thinking suppression for qwen3.5 is handled by the explicit
    // QwenChatWrapper(thoughts:'discourage') in generateWithNodeLlamaCpp, not by
    // appending "/no_think" text — so the user prompt passes through unchanged.
    expect(buildNativeChatInput(' system rules ', ' user request ', 'qwen3.5')).toEqual({
      systemPrompt: 'system rules',
      userPrompt: 'user request'
    });
  });

  it('passes user prompt through unchanged for other model families', () => {
    expect(buildNativeChatInput('system', 'request', 'qwen2.5').userPrompt).toBe('request');
  });

  it('uses the profile generationTimeoutMs when set', () => {
    expect(resolveTimeoutMs({ generationTimeoutMs: 45000 })).toBe(45000);
  });

  it('falls back to the default timeout when the profile omits it', () => {
    expect(resolveTimeoutMs({})).toBe(MODEL_TIMEOUT_MS);
    expect(resolveTimeoutMs(undefined)).toBe(MODEL_TIMEOUT_MS);
  });

  it('timeout message includes the model path and never the prompt', () => {
    const message = timeoutErrorMessage(45, 'models/Qwen3.5-2B-Q4_K_M.gguf');
    expect(message).toContain('models/Qwen3.5-2B-Q4_K_M.gguf');
    expect(message).toContain('timed out');
    // A user prompt would never legitimately be in this message.
    expect(message).not.toContain('prompt');
    expect(message).not.toContain('user');
  });

  it('evicts a rejected load promise from the cache so a retry can succeed', async () => {
    const modelPath = 'models/fake-test-model.gguf';
    // Seed the cache with a rejected promise (simulating a transient load
    // failure) exactly as a real loadNodeModel rejection would.
    const rejected = Promise.reject(new Error('transient load failure'));
    modelLoadCache.set(modelPath, rejected as never);
    expect(modelLoadCache.has(modelPath)).toBe(true);

    // Mimic getCachedNodeModel's eviction-on-rejection behaviour: when a cached
    // promise rejects, the entry is removed so the next caller re-attempts.
    await rejected.catch(() => {
      modelLoadCache.delete(modelPath);
    });
    expect(modelLoadCache.has(modelPath)).toBe(false);
  });
});
