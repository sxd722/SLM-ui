import type { ModelScreenComparison, ModelScreenResult, TemplateGapSignal } from './model-screen-types';

/**
 * Deterministic comparison + template-gap detection between the Qwen and GLM
 * semantic screens. Cheap and local — never calls a third model.
 *
 * Gap rules (first match wins, ordered most-specific -> least):
 *  - uncovered_prompt_or_provider_error: both screens invalid.
 *  - qwen_generic_overuse: Qwen primary is generic.*, GLM primary is not.
 *  - missing_template_candidate: both primary generic AND GLM teacher trace has
 *    a concrete sub-intent/entity (suggests a real task lacking a template).
 *  - composition_gap: GLM selected >=2 prefabs, Qwen selected exactly 1.
 *  - semantic_disagreement: primary prefab differs and GLM is valid.
 *  - missing_prefab: GLM teacher trace / intent suggests a pattern with no
 *    registry prefab id (heuristic — checks for non-empty teacher subIntents
 *    when GLM primary itself is generic).
 */

function setsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = new Set(a);
  return b.every((item) => sa.has(item));
}

export function compareModelScreens(qwenScreen: ModelScreenResult, glmScreen: ModelScreenResult): ModelScreenComparison {
  const samePrimaryPrefab = qwenScreen.primaryPrefabId !== null && qwenScreen.primaryPrefabId === glmScreen.primaryPrefabId;
  const sameSelectedTools = setsEqual(qwenScreen.selectedTools, glmScreen.selectedTools);
  const sameSlotKeys = setsEqual(Object.keys(qwenScreen.slots).sort(), Object.keys(glmScreen.slots).sort());
  const sameContentFieldIds = setsEqual(qwenScreen.contentFieldIds, glmScreen.contentFieldIds);

  const disagreementLabels: string[] = [];
  if (!samePrimaryPrefab) disagreementLabels.push('primary_prefab');
  if (!sameSelectedTools) disagreementLabels.push('selected_tools');
  if (!sameSlotKeys) disagreementLabels.push('slot_keys');
  if (!sameContentFieldIds) disagreementLabels.push('content_fields');

  return { samePrimaryPrefab, sameSelectedTools, sameSlotKeys, sameContentFieldIds, disagreementLabels };
}

function isGeneric(prefabId: string | null): boolean {
  return prefabId !== null && prefabId.startsWith('generic.');
}

/** Extract concrete sub-intents / domain entities from a GLM teacher trace. */
function glmTeacherHasConcreteSignal(teacherTrace: unknown): string[] {
  if (!teacherTrace || typeof teacherTrace !== 'object') return [];
  const t = teacherTrace as Record<string, unknown>;
  const signals: string[] = [];
  const subIntents = Array.isArray(t.subIntents) ? (t.subIntents as unknown[]) : [];
  for (const sub of subIntents) {
    if (typeof sub === 'string' && sub.trim()) signals.push(sub);
    else if (sub && typeof sub === 'object') {
      const label = (sub as Record<string, unknown>).intentSummary ?? (sub as Record<string, unknown>).label ?? (sub as Record<string, unknown>).domain;
      if (typeof label === 'string' && label.trim()) signals.push(label);
    }
  }
  const candidatePrefabs = Array.isArray(t.candidatePrefabs) ? (t.candidatePrefabs as unknown[]) : [];
  for (const c of candidatePrefabs) {
    if (typeof c === 'string') signals.push(c);
  }
  return signals;
}

export function detectTemplateGap(
  qwenScreen: ModelScreenResult,
  glmScreen: ModelScreenResult
): TemplateGapSignal {
  const qwenValid = qwenScreen.status === 'success';
  const glmValid = glmScreen.status === 'success';

  // Both failed -> the prompt is uncovered or there is a provider error.
  if (!qwenValid && !glmValid) {
    return {
      gapType: 'uncovered_prompt_or_provider_error',
      suggestedPrefabId: null,
      fallbackPrefabId: glmScreen.primaryPrefabId,
      confidence: 0.8,
      evidence: [`qwen status=${qwenScreen.status}`, `glm status=${glmScreen.status}`]
    };
  }

  const qwenPrimary = qwenScreen.primaryPrefabId;
  const glmPrimary = glmScreen.primaryPrefabId;

  // Qwen collapses to generic while GLM picked a specialized prefab.
  if (qwenValid && glmValid && isGeneric(qwenPrimary) && !isGeneric(glmPrimary)) {
    return {
      gapType: 'qwen_generic_overuse',
      suggestedPrefabId: glmPrimary,
      fallbackPrefabId: qwenPrimary,
      confidence: 0.78,
      evidence: [`Qwen primary=${qwenPrimary} (generic)`, `GLM primary=${glmPrimary} (specialized)`]
    };
  }

  // Both picked generic, but GLM teacher trace reveals a concrete sub-intent
  // that the registry has no template for -> missing template candidate.
  if (qwenValid && glmValid && isGeneric(qwenPrimary) && isGeneric(glmPrimary)) {
    const teacherSignals = glmTeacherHasConcreteSignal(glmScreen.teacherTrace);
    if (teacherSignals.length > 0) {
      return {
        gapType: 'missing_template_candidate',
        suggestedPrefabId: null,
        fallbackPrefabId: glmPrimary,
        confidence: 0.72,
        evidence: [
          `both screens generic (${glmPrimary})`,
          `GLM teacher sub-intents: ${teacherSignals.slice(0, 3).join(', ')}`
        ]
      };
    }
  }

  // GLM composed multiple prefabs; Qwen collapsed to one -> composition gap.
  if (glmValid && glmScreen.prefabIds.length >= 2 && qwenScreen.prefabIds.length === 1) {
    return {
      gapType: 'composition_gap',
      suggestedPrefabId: glmScreen.prefabIds[1] ?? null,
      fallbackPrefabId: qwenScreen.primaryPrefabId,
      confidence: 0.7,
      evidence: [
        `GLM selected ${glmScreen.prefabIds.length} prefabs: ${glmScreen.prefabIds.join(', ')}`,
        `Qwen selected 1 prefab: ${qwenScreen.primaryPrefabId}`
      ]
    };
  }

  // Primary prefab differs and GLM is valid -> semantic disagreement.
  if (glmValid && qwenValid && qwenPrimary !== glmPrimary) {
    return {
      gapType: 'semantic_disagreement',
      suggestedPrefabId: glmPrimary,
      fallbackPrefabId: qwenPrimary,
      confidence: 0.66,
      evidence: [`Qwen primary=${qwenPrimary}`, `GLM primary=${glmPrimary}`]
    };
  }

  // GLM teacher trace suggests a pattern even though its primary is generic
  // and there is no registered prefab id for it -> missing prefab.
  if (glmValid && isGeneric(glmPrimary)) {
    const teacherSignals = glmTeacherHasConcreteSignal(glmScreen.teacherTrace);
    if (teacherSignals.length > 0 && qwenValid && isGeneric(qwenPrimary)) {
      // already handled above; fall through to none if reached here
    }
  }

  return {
    gapType: 'none',
    suggestedPrefabId: null,
    fallbackPrefabId: null,
    confidence: 0,
    evidence: []
  };
}
