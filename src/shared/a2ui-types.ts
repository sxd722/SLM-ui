export type A2UIFieldWidget = 'text' | 'number' | 'date' | 'select';
export type A2UICardType = 'form' | 'summary' | 'list' | 'detail' | 'confirm' | 'success';
export type A2UIActionKind = 'navigate' | 'update_state' | 'select_item' | 'submit' | 'reset';

export interface A2UIField {
  key: string;
  label: string;
  widget: A2UIFieldWidget;
  required?: boolean;
  options?: string[];
}

export interface A2UIAction {
  id: string;
  label: string;
  kind: A2UIActionKind;
  target?: string;
  state?: Record<string, unknown>;
}

export interface A2UICard {
  id: string;
  type: A2UICardType;
  variant?: string;
  title: string;
  description?: string;
  fields?: A2UIField[];
  items?: Array<Record<string, unknown>>;
  actions?: A2UIAction[];
  metadata?: Record<string, unknown>;
}

export interface A2UISpec {
  version: '0.1';
  screen: string;
  startCard: string;
  state: Record<string, unknown>;
  cards: A2UICard[];
}

export interface A2UICase {
  id: string;
  intent: string;
  expected?: {
    minScore?: number;
    expectedTaskId?: string;
    expectedRecipeId?: string;
    expectedSlots?: Record<string, string>;
    expectedMissingSlots?: string[];
    expectedFallback?: boolean;
    [key: string]: unknown;
  };
  a2ui: A2UISpec;
  generator?: A2UIGenerator;
  generationTrace?: A2UIGenerationTrace;
  generationError?: string;
  rawOutput?: string;
  validation?: A2UIValidationSummary;
}

export interface A2UIGenerator {
  profile: string;
  runtime: string;
  model: string;
  modelPath?: string;
  endpoint?: string;
  ctxSize: number;
  threads: number;
  temperature: number;
  topP: number;
  repeatPenalty: number;
  maxTokens: number;
  attempt: number;
  elapsedMs?: number;
}

export interface A2UIValidationSummary {
  valid: boolean;
  errors: string[];
  graphReachable: boolean;
  submitReachable: boolean;
}

export interface A2UIGenerationTrace {
  provider: 'local-gguf' | 'ollama' | 'api';
  backend?: string;
  generationMode?: 'raw-a2ui' | 'plan-compiler' | 'task-card' | 'prefab';
  profile: string;
  runtime: string;
  model: string;
  modelPath?: string;
  endpoint?: string;
  attempt: number;
  elapsedMs?: number;
  parameters: {
    ctxSize: number;
    threads: number;
    temperature: number;
    topP: number;
    repeatPenalty: number;
    maxTokens: number;
  };
  prompts?: {
    systemPrompt: string;
    userPrompt: string;
  };
  rawOutput?: string;
  extractedJson?: string;
  plannerRawOutput?: string;
  parsedPlan?: unknown;
  fewshotIds?: string[];
  compilerApplied?: boolean;
  compilerTemplate?: string;
  modelContribution?: 'a2ui' | 'plan' | 'fallback';
  taskCardRawOutput?: string;
  parsedTaskCardPlan?: unknown;
  taskId?: string;
  recipeId?: string;
  taskCardConfidence?: number;
  recipeCompileSuccess?: boolean;
  policyRepairs?: string[];
  validationErrors: string[];
  normalizationApplied: boolean;
  normalizationReason?: string;
}
