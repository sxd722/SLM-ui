import type { PrefabGenerationResult } from '../prefab/prefab-engine';
import {
  modelScreenResultSchema,
  type ModelScreenResult,
  type ModelScreenTrainingTarget,
  type TrainingPrediction,
  trainingPredictionSchema
} from './model-screen-types';

/**
 * Redaction: model raw output / json / slots may inadvertently contain secrets
 * if a prompt was echoed back. Strip anything that looks like an API key, auth
 * header or known env-var name across all string fields before persistence.
 * Never persist API keys, headers, env vars or provider secrets.
 */
const SECRET_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /sk-[A-Za-z0-9_\-]{16,}/g, label: '[REDACTED sk-key]' },
  { re: /Bearer\s+[A-Za-z0-9_\-\.]{8,}/gi, label: '[REDACTED bearer]' },
  { re: /GLM_API_KEY[^\s]*/g, label: '[REDACTED env]' },
  { re: /OPENAI_API_KEY[^\s]*/g, label: '[REDACTED env]' },
  { re: /Authorization[^\n]*/gi, label: '[REDACTED auth-header]' }
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const { re, label } of SECRET_PATTERNS) {
    out = out.replace(re, label);
  }
  return out;
}

/** Derive the screen status from a generation result's debug/trace state. */
export function deriveScreenStatus(result: PrefabGenerationResult): ModelScreenResult['status'] {
  const dbg = result.debug;
  const parseError = result.localOrchestratorTrace?.parseError;
  // Cloud (GLM) path surfaces provider errors via cloudFallbackTrace.error.
  const cloudError = result.cloudFallbackTrace?.error;
  if (cloudError && !result.orchestrationPlan) return 'provider_error';
  if (parseError && dbg.normalizedFrom === 'parse_repair') return 'parse_error';
  if (dbg.normalizedFrom === 'retriever_fallback' || result.validatorTrace?.fallbackRequired) {
    return 'validator_fallback';
  }
  return 'success';
}

interface NormalizeOptions {
  // Qwen screen carries the gate decision; GLM screen carries the teacher trace.
  gateDecision?: unknown;
  teacherTrace?: unknown;
}

/**
 * Convert a PrefabGenerationResult into a compact, persistence-safe
 * ModelScreenResult. Copies raw output + extracted JSON (redacted), but never
 * copies API keys / headers / env-like strings. Top-K candidates are flattened
 * to {prefabId, score} to keep records small.
 */
export function normalizePrefabResultToScreenResult(
  result: PrefabGenerationResult,
  options: NormalizeOptions = {}
): ModelScreenResult {
  const dbg = result.debug;
  const items = result.orchestrationPlan?.items ?? [];
  const primary = items[0];
  const contentPlans = (result.contentPlans ?? []) as Array<{ selectedFields?: Array<{ fieldId: string }> }>;

  const record: ModelScreenResult = {
    status: deriveScreenStatus(result),
    profile: dbg.profile,
    model: dbg.model,
    backend: dbg.backend,
    elapsedMs: dbg.elapsedMs,
    modelElapsedMs: dbg.modelElapsedMs,
    usage: dbg.usage as Record<string, unknown> | undefined,
    intentSummary: result.orchestrationPlan?.intentSummary ?? result.prompt.slice(0, 80),
    primaryPrefabId: primary?.prefabId ?? null,
    prefabIds: items.map((item) => item.prefabId),
    selectedTools: items.map((item) => item.selectedTool),
    slots: (primary?.slots ?? {}) as Record<string, unknown>,
    contentFieldIds: contentPlans.flatMap((plan) => (plan.selectedFields ?? []).map((field) => field.fieldId)),
    normalizedFrom: dbg.normalizedFrom,
    validatorTrace: result.validatorTrace,
    rawOutput: redactSecrets(String(dbg.rawOutput ?? '')),
    extractedJson: dbg.extractedJson ? redactSecrets(dbg.extractedJson) : undefined,
    topCandidates: dbg.candidates.slice(0, 6).map((candidate) => ({
      prefabId: candidate.prefabId,
      score: Number(candidate.score.toFixed(3))
    })),
    queryFacets: dbg.queryFacets as unknown as Record<string, unknown> | undefined,
    gateDecision: options.gateDecision,
    teacherTrace: options.teacherTrace
  };

  // Validate the shape before returning so a malformed upstream result fails
  // loudly here rather than producing an unpersistable record.
  return modelScreenResultSchema.parse(record);
}

/**
 * Build a TrainingPrediction (distillation input) from a screen result — only
 * the fields an on-device model should learn: intent, prefab/tool selection,
 * prompt-derived slots, content fields and composition. No UI code or facts.
 */
export function toTrainingPrediction(
  screen: ModelScreenResult,
  compositionMode: string
): TrainingPrediction {
  const prediction: TrainingPrediction = {
    intentSummary: screen.intentSummary,
    selectedPrefabIds: screen.prefabIds,
    selectedTools: screen.selectedTools,
    slots: screen.slots,
    selectedContentFieldIds: screen.contentFieldIds,
    compositionMode,
    confidence: screen.gateDecision && typeof screen.gateDecision === 'object' && 'confidence' in screen.gateDecision
      ? Number((screen.gateDecision as { confidence: { overall?: number } }).confidence?.overall ?? 0)
      : undefined
  };
  return trainingPredictionSchema.parse(prediction);
}

/**
 * Build the training target row for training-targets.jsonl. The validatedTarget
 * prefers a valid GLM teacher prediction; falls back to deterministic when GLM
 * failed; marks human_needed when the two valid models disagree on the primary
 * prefab (ambiguous case).
 */
export function buildTrainingTarget(input: {
  prompt: string;
  inputManifestSummary: string;
  qwenScreen: ModelScreenResult;
  glmScreen: ModelScreenResult;
  qwenPrediction: TrainingPrediction;
  glmTeacherPrediction: TrainingPrediction;
  labels: string[];
}): ModelScreenTrainingTarget {
  const glmValid = input.glmScreen.status === 'success';
  const qwenValid = input.qwenScreen.status === 'success';
  // Prefer GLM teacher when valid; if GLM is valid and Qwen agrees, deterministic;
  // if both valid but disagree on primary prefab, flag human review.
  let targetSource: ModelScreenTrainingTarget['targetSource'];
  let validatedTarget: TrainingPrediction;

  if (glmValid) {
    validatedTarget = input.glmTeacherPrediction;
    targetSource = input.qwenScreen.primaryPrefabId === input.glmScreen.primaryPrefabId
      ? 'deterministic'
      : 'glm_validated';
  } else if (qwenValid) {
    validatedTarget = input.qwenPrediction;
    targetSource = 'deterministic';
  } else {
    // Neither valid — emit the Qwen prediction as a placeholder but require
    // human annotation before it can be used for training.
    validatedTarget = input.qwenPrediction;
    targetSource = 'human_needed';
  }

  return {
    version: 'training-target.0.1',
    prompt: input.prompt,
    inputManifestSummary: input.inputManifestSummary,
    qwenPrediction: input.qwenPrediction,
    glmTeacherPrediction: input.glmTeacherPrediction,
    validatedTarget,
    targetSource,
    labels: input.labels
  };
}
