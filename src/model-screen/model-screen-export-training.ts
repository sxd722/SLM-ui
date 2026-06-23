import type { ModelScreenRecord } from './model-screen-types';

/**
 * Distillation/SFT export from a batch of model-screen records.
 *
 * Emits three sample types:
 *  - teacher_sft: GLM valid + Qwen agreed (or GLM valid alone) — direct
 *    supervised target for the on-device model.
 *  - preference_pair: Qwen vs GLM disagree, GLM more reasonable — DPO-style.
 *  - hard_negative: topK contained the correct (GLM) prefab but Qwen selected
 *    another — sharpening signal.
 *
 * Hard content boundaries (enforced + tested):
 *  - NO React/HTML/A2UI code, NO real external facts, NO API keys/headers.
 *  - Only prompt-derived slots are copied (never facts the model generated).
 *  - Only registered prefab/tool ids already in the record are emitted.
 */

export type TrainingSampleType = 'teacher_sft' | 'preference_pair' | 'hard_negative';

export interface TrainingSample {
  type: TrainingSampleType;
  prompt: string;
  compactManifest: string;
  intentSummary: string;
  selectedPrefabIds: string[];
  selectedTools: string[];
  slots: Record<string, unknown>;
  selectedContentFieldIds: string[];
  compositionMode: string;
  gateHint?: string;
  // For preference pairs: the rejected (Qwen) prediction.
  rejectedPrefabIds?: string[];
}

// Redaction: the records are already redacted by the normalizer, but we re-check
// here as a defense-in-depth guarantee on the exported artifact.
const SECRET_RE = /sk-[A-Za-z0-9_\-]{16,}|Bearer\s+[A-Za-z0-9_\-\.]{8,}|GLM_API_KEY[^\s]*|OPENAI_API_KEY[^\s]*|Authorization[^\n]*/gi;
function redact(input: string): string {
  return input.replace(SECRET_RE, '[REDACTED]');
}
// Reject any string field that looks like UI code or a hard fact claim — these
// must never appear in a training target.
const FORBIDDEN_CODE_RE = /<\/?[a-zA-Z][\s\S]*?>|import\s+React|createElement\(|\.tsx|from ['"]react['"]/i;

/**
 * Slot source classification. A slot value is one of:
 *  - copied: appears in the prompt verbatim or as a substring (entity mention).
 *  - normalized: a normalisation of prompt text (e.g. "明早7点" -> "07:00",
 *    "明天" -> an ISO date). Acceptable for training — the on-device model
 *    should learn the normalisation.
 *  - generated: a fact NOT derivable from the prompt (price, flight number,
 *    weather value, stock quote). These must NOT enter the training target —
 *    an on-device model cannot be trusted to generate real external facts.
 */
export type SlotSource = 'copied' | 'normalized' | 'generated';

// Patterns that indicate a value is a normalised form of prompt text rather
// than a verbatim copy. These are still prompt-derived (acceptable for training).
const NORMALIZED_RE = /^\d{1,2}:\d{2}(:\d{2})?$|^\d{4}-\d{2}-\d{2}(T.*)?$|^[+-]?\d+(\.\d+)?$/;

// Hints that a value is an external fact (a number with a unit the user never
// stated, a code/identifier). Used to flag `generated` slots.
const FACT_LIKE_RE = /^[A-Z0-9]{2}\d{3,}$|¥\s?\d|\$\s?\d|\d+\s?(元|美元|欧元|航班|次|度|℃)/;

/** Classify a single slot value against the originating prompt. */
export function classifySlotSource(value: unknown, prompt: string): SlotSource {
  if (value === null || value === undefined) return 'generated';
  const str = String(value).trim();
  if (!str) return 'generated';
  // Verbatim (or near-verbatim substring) mention in the prompt -> copied.
  if (prompt.includes(str)) return 'copied';
  // Looser match: all prompt-distinct tokens of the value appear in the prompt.
  const valueTokens = str.split(/[\s、,，。:：]+/).filter((t) => t.length >= 2);
  if (valueTokens.length > 0 && valueTokens.every((t) => prompt.includes(t))) return 'copied';
  // Normalised numeric/time/date form of prompt text -> normalized.
  if (NORMALIZED_RE.test(str)) return 'normalized';
  // Looks like an external fact the model invented -> generated.
  if (FACT_LIKE_RE.test(str)) return 'generated';
  // Default: if it shares any 2-char substring with the prompt, treat as
  // copied; otherwise generated (safer to exclude).
  for (let i = 0; i <= str.length - 2; i += 1) {
    if (prompt.includes(str.slice(i, i + 2))) return 'copied';
  }
  return 'generated';
}

/**
 * Filter a slot map down to prompt-derived slots only (copied/normalized),
 * dropping any `generated` slot whose value is not derivable from the prompt.
 * Returns the cleaned slot map. Each value is additionally redacted.
 */
export function filterPromptDerivedSlots(slots: Record<string, unknown>, prompt: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(slots)) {
    const source = classifySlotSource(value, prompt);
    if (source === 'generated') continue; // exclude external facts
    out[key] = typeof value === 'string' ? redact(value) : value;
  }
  return out;
}

/**
 * Verify slots are prompt-derived. Kept for the existing test surface, but now
 * delegates to classifySlotSource so `generated` values are rejected.
 */
function slotsArePromptDerived(slots: Record<string, unknown>, prompt: string): boolean {
  for (const [, value] of Object.entries(slots)) {
    if (typeof value === 'string' && FORBIDDEN_CODE_RE.test(value)) return false;
    if (classifySlotSource(value, prompt) === 'generated') return false;
  }
  return true;
}

function isGeneric(prefabId: string | null): boolean {
  return prefabId !== null && prefabId.startsWith('generic.');
}

function topKContains(record: ModelScreenRecord, prefabId: string | null): boolean {
  if (!prefabId) return false;
  return record.qwenScreen.topCandidates.some((c) => c.prefabId === prefabId);
}

/**
 * Build the exportable training samples from records. Pure function.
 */
export function buildTrainingSamples(records: ModelScreenRecord[]): TrainingSample[] {
  const samples: TrainingSample[] = [];
  for (const record of records) {
    const prompt = redact(record.prompt);
    const compactManifest = record.trainingTarget.inputManifestSummary;
    const target = record.trainingTarget.validatedTarget;
    const glmValid = record.glmScreen.status === 'success';
    const qwenValid = record.qwenScreen.status === 'success';
    const agree = record.comparison.samePrimaryPrefab;
    const gateHint =
      record.qwenScreen.gateDecision && typeof record.qwenScreen.gateDecision === 'object' && 'passed' in record.qwenScreen.gateDecision
        ? String((record.qwenScreen.gateDecision as { passed: boolean }).passed)
        : undefined;

    // teacher_sft: a valid, agreed (or GLM-only) target — the cleanest signal.
    // Reject if any slot is a `generated` external fact (price/flight/etc.).
    if (glmValid && (agree || !qwenValid) && slotsArePromptDerived(target.slots as Record<string, unknown>, record.prompt)) {
      samples.push({
        type: 'teacher_sft',
        prompt,
        compactManifest,
        intentSummary: redact(target.intentSummary),
        selectedPrefabIds: target.selectedPrefabIds,
        selectedTools: target.selectedTools,
        // Drop generated slots; keep copied/normalized only.
        slots: filterPromptDerivedSlots(target.slots as Record<string, unknown>, record.prompt),
        selectedContentFieldIds: target.selectedContentFieldIds,
        compositionMode: target.compositionMode,
        gateHint
      });
    }

    // preference_pair: Qwen vs GLM disagree, GLM picked a more specific prefab.
    if (glmValid && qwenValid && !agree && isGeneric(record.qwenScreen.primaryPrefabId) && !isGeneric(record.glmScreen.primaryPrefabId)) {
      samples.push({
        type: 'preference_pair',
        prompt,
        compactManifest,
        intentSummary: redact(record.glmScreen.intentSummary),
        selectedPrefabIds: record.glmScreen.prefabIds,
        selectedTools: record.glmScreen.selectedTools,
        slots: filterPromptDerivedSlots(record.glmScreen.slots as Record<string, unknown>, record.prompt),
        selectedContentFieldIds: record.glmScreen.contentFieldIds,
        compositionMode: record.glmScreen.prefabIds.length > 1 ? 'stack' : 'single',
        gateHint,
        rejectedPrefabIds: record.qwenScreen.prefabIds
      });
    }

    // hard_negative: topK contained the GLM-correct prefab but Qwen chose another.
    if (glmValid && qwenValid && !agree && topKContains(record, record.glmScreen.primaryPrefabId)) {
      samples.push({
        type: 'hard_negative',
        prompt,
        compactManifest,
        intentSummary: redact(record.glmScreen.intentSummary),
        selectedPrefabIds: record.glmScreen.prefabIds,
        selectedTools: record.glmScreen.selectedTools,
        slots: filterPromptDerivedSlots(record.glmScreen.slots as Record<string, unknown>, record.prompt),
        selectedContentFieldIds: record.glmScreen.contentFieldIds,
        compositionMode: record.glmScreen.prefabIds.length > 1 ? 'stack' : 'single',
        gateHint,
        rejectedPrefabIds: record.qwenScreen.prefabIds
      });
    }
  }
  return samples;
}

/** Verify an exported sample never contains forbidden content. */
export function sampleIsClean(sample: TrainingSample): boolean {
  const blob = JSON.stringify(sample);
  if (SECRET_RE.test(blob)) return false;
  if (FORBIDDEN_CODE_RE.test(blob)) return false;
  return true;
}
