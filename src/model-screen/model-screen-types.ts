import { z } from 'zod';

/**
 * Data contracts for the dual-model semantic screen subsystem
 * (`prompt -> Qwen3.5 2B screen + GLM-5.1 screen -> comparison/gap/training -> JSONL`).
 *
 * This is a *bypass observation/data-collection* layer: it runs both models on
 * the same prompt and records structured disagreement, template-gap signals and
 * a distilled training target. It never changes the final UI route selection.
 *
 * Persistence target: data/model-screens/*.jsonl
 * Forbidden in any persisted field: API keys, headers, env-like strings, real
 * external facts, React/HTML/UI code.
 */

// ── ModelScreenResult: one model's view of a prompt ───────────────────────────

export const modelScreenResultSchema = z.object({
  status: z.enum(['success', 'provider_error', 'parse_error', 'validator_fallback']),
  profile: z.string(),
  model: z.string(),
  backend: z.string().optional(),
  elapsedMs: z.number(),
  modelElapsedMs: z.number(),
  usage: z
    .object({
      promptTokens: z.number().optional(),
      completionTokens: z.number().optional(),
      totalTokens: z.number().optional(),
      estimated: z.boolean().optional()
    })
    .passthrough()
    .optional(),
  intentSummary: z.string(),
  primaryPrefabId: z.string().nullable(),
  prefabIds: z.array(z.string()),
  selectedTools: z.array(z.string()),
  slots: z.record(z.string(), z.unknown()),
  contentFieldIds: z.array(z.string()),
  normalizedFrom: z.string(),
  validatorTrace: z
    .object({
      errors: z.array(z.string()),
      repairs: z.array(z.string()),
      fallbackRequired: z.boolean(),
      fallbackReason: z.string().optional()
    })
    .passthrough()
    .optional(),
  rawOutput: z.string(),
  extractedJson: z.string().optional(),
  topCandidates: z.array(
    z.object({ prefabId: z.string(), score: z.number() }).passthrough()
  ),
  queryFacets: z.record(z.string(), z.unknown()).optional(),
  // Gate is Qwen-only; teacher trace is GLM-only. Both optional so one schema
  // covers both screens.
  gateDecision: z.unknown().optional(),
  teacherTrace: z.unknown().optional()
});
export type ModelScreenResult = z.infer<typeof modelScreenResultSchema>;

// ── ModelScreenComparison: deterministic diff between the two screens ─────────

export const modelScreenComparisonSchema = z.object({
  samePrimaryPrefab: z.boolean(),
  sameSelectedTools: z.boolean(),
  sameSlotKeys: z.boolean(),
  sameContentFieldIds: z.boolean(),
  disagreementLabels: z.array(z.string())
});
export type ModelScreenComparison = z.infer<typeof modelScreenComparisonSchema>;

// ── TemplateGapSignal: suspected missing/over-used template ───────────────────

export const templateGapSignalSchema = z.object({
  gapType: z.enum([
    'none',
    'qwen_generic_overuse',
    'missing_template_candidate',
    'composition_gap',
    'semantic_disagreement',
    'missing_prefab',
    'uncovered_prompt_or_provider_error'
  ]),
  suggestedPrefabId: z.string().nullable(),
  fallbackPrefabId: z.string().nullable(),
  confidence: z.number().min(0).max(1),
  evidence: z.array(z.string())
});
export type TemplateGapSignal = z.infer<typeof templateGapSignalSchema>;

// ── TrainingPrediction / TrainingTarget: distillation-ready data ──────────────

export const trainingPredictionSchema = z.object({
  intentSummary: z.string(),
  selectedPrefabIds: z.array(z.string()),
  selectedTools: z.array(z.string()),
  slots: z.record(z.string(), z.unknown()),
  selectedContentFieldIds: z.array(z.string()),
  compositionMode: z.string(),
  confidence: z.number().optional()
});
export type TrainingPrediction = z.infer<typeof trainingPredictionSchema>;

export const modelScreenTrainingTargetSchema = z.object({
  version: z.literal('training-target.0.1'),
  prompt: z.string(),
  inputManifestSummary: z.string(),
  qwenPrediction: trainingPredictionSchema,
  glmTeacherPrediction: trainingPredictionSchema,
  validatedTarget: trainingPredictionSchema,
  targetSource: z.enum(['glm_validated', 'deterministic', 'human_needed']),
  labels: z.array(z.string())
});
export type ModelScreenTrainingTarget = z.infer<typeof modelScreenTrainingTargetSchema>;

// ── ModelScreenRecord: the full per-prompt record persisted to JSONL ──────────

export const modelScreenRecordSchema = z.object({
  version: z.literal('model-screen.0.1'),
  id: z.string(),
  timestamp: z.string(),
  prompt: z.string(),
  qwenScreen: modelScreenResultSchema,
  glmScreen: modelScreenResultSchema,
  comparison: modelScreenComparisonSchema,
  templateGap: templateGapSignalSchema,
  trainingTarget: modelScreenTrainingTargetSchema
});
export type ModelScreenRecord = z.infer<typeof modelScreenRecordSchema>;

// ── API request schema for /api/generate-model-screen ─────────────────────────

export const modelScreenRequestSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  qwenProfile: z.string().optional(),
  glmProfile: z.string().optional(),
  persist: z.boolean().optional()
});
export type ModelScreenRequest = z.infer<typeof modelScreenRequestSchema>;
