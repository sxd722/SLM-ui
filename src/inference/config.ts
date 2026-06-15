import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { ModelConfig } from './types';

const profileSchema = z.object({
  runtime: z.enum(['llama.cpp', 'ollama', 'openai-compatible']),
  model: z.string().min(1),
  modelPath: z.string().optional(),
  endpoint: z.string().url().optional(),
  apiKeyEnv: z.string().min(1).optional(),
  apiStyle: z.enum(['chat-completions', 'responses']).optional(),
  systemPromptPath: z.string().min(1).optional(),
  repairPromptPath: z.string().min(1).optional(),
  generationMode: z.enum(['raw-a2ui', 'plan-compiler', 'task-card', 'prefab']).optional(),
  ctxSize: z.number().int().positive(),
  threads: z.number().int().positive(),
  temperature: z.number().min(0),
  topP: z.number().min(0).max(1),
  repeatPenalty: z.number().min(1),
  maxTokens: z.number().int().positive(),
  gpuLayers: z.number().int().nonnegative().optional(),
  estimatedParamsB: z.number().positive().optional(),
  estimatedRamGB: z.number().positive().optional(),
  description: z.string().optional()
});

const modelConfigSchema = z.object({
  defaultProfile: z.string().min(1),
  profiles: z.record(z.string(), profileSchema)
});

export async function loadModelConfig(configPath = 'config/models.json'): Promise<ModelConfig> {
  const resolved = path.resolve(process.cwd(), configPath);
  const raw = await readFile(resolved, 'utf8');
  const parsed = modelConfigSchema.parse(JSON.parse(raw));
  return parsed;
}
