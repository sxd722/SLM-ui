import path from 'node:path';
import type { ModelProfile, RuntimeGenerationOptions, RuntimeResponse } from './types';

export interface InferenceRuntime {
  generate(options: RuntimeGenerationOptions): Promise<RuntimeResponse>;
}

export function formatPrompt(systemPrompt: string, userPrompt: string): string {
  return [
    '### System',
    systemPrompt.trim(),
    '',
    '### User',
    userPrompt.trim(),
    '',
    '### Assistant',
    ''
  ].join('\n');
}

export function sanitizeModelPath(modelPath?: string): string {
  if (!modelPath) {
    throw new Error('modelPath is required for llama.cpp runtime');
  }
  return modelPath;
}

export function resolveModelPath(profile: ModelProfile): string {
  return path.resolve(process.cwd(), sanitizeModelPath(profile.modelPath));
}
