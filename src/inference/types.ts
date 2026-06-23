import type { A2UICase, A2UISpec } from '../shared/a2ui-types';

export type InferenceRuntimeKind = 'llama.cpp' | 'ollama' | 'openai-compatible';

export interface PromptInput {
  id: string;
  prompt: string;
  expected?: Record<string, unknown>;
  domainHint?: string;
  complexity?: 'simple' | 'medium' | 'complex';
  styleHint?: string;
  profile?: string;
}

export interface ModelProfile {
  runtime: InferenceRuntimeKind;
  model: string;
  modelPath?: string;
  endpoint?: string;
  apiKeyEnv?: string;
  apiStyle?: 'chat-completions' | 'responses';
  systemPromptPath?: string;
  repairPromptPath?: string;
  generationMode?: 'raw-a2ui' | 'plan-compiler' | 'task-card' | 'prefab';
  ctxSize: number;
  threads: number;
  temperature: number;
  topP: number;
  repeatPenalty: number;
  maxTokens: number;
  gpuLayers?: number;
  estimatedParamsB?: number;
  estimatedRamGB?: number;
  generationTimeoutMs?: number;
  modelFamily?: 'qwen2.5' | 'qwen3.5' | 'gemma';
  role?: 'raw' | 'planner' | 'task-card' | 'prefab' | 'orchestrator';
  description?: string;
}

export interface ModelConfig {
  defaultProfile: string;
  profiles: Record<string, ModelProfile>;
}

export interface GenerationRequest extends PromptInput {
  profileName?: string;
  repairAttempts?: number;
}

export interface GenerationAttempt {
  attempt: number;
  rawOutput: string;
  extractedJson?: string;
  a2ui?: A2UISpec;
  errors: string[];
  valid: boolean;
}

export interface GeneratedA2UICase extends A2UICase {
  generationError?: string;
  rawOutput?: string;
  generation?: {
    profileName: string;
    runtime: InferenceRuntimeKind;
    model: string;
    modelPath?: string;
    endpoint?: string;
    ctxSize: number;
    threads: number;
    temperature: number;
    topP: number;
    repeatPenalty: number;
    maxTokens: number;
    attempts: number;
    elapsedMs: number;
  };
}

export interface RuntimeGenerationOptions {
  systemPrompt: string;
  userPrompt: string;
  profile: ModelProfile;
}

export interface RuntimeUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  estimated?: boolean;
}

export interface RuntimeResponse {
  text: string;
  raw?: unknown;
  backend?: string;
  usage?: RuntimeUsage;
}
