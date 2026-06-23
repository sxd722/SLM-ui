import { rankFields } from './field-ranker';
import type { AppFunctionRegistry } from './appfunction-registry';
import type { ContentDataset, IntentFrame, KnownCapabilityFieldId, PrefabContentPlan } from './types';
import { contentPlanSchema, knownCapabilityFieldIds } from './types';

export interface PlanPrefabContentInput {
  prefabId: string;
  intentFrame: IntentFrame;
  registry: AppFunctionRegistry;
  selectedFieldIds?: KnownCapabilityFieldId[];
}

export interface ContentPlannerTrace {
  planner: 'local-rules';
  resolvedEntities: string[];
  candidateFields: KnownCapabilityFieldId[];
  selectedFieldIds: KnownCapabilityFieldId[];
  repairs: string[];
}

export async function planPrefabContent(
  input: PlanPrefabContentInput
): Promise<{ plan: PrefabContentPlan; dataset: ContentDataset; trace: ContentPlannerTrace }> {
  const resolvedEntities = await input.registry.resolveEntities(input.intentFrame.entities.map((item) => item.mention));
  const primaryEntityType = resolvedEntities[0]?.entityType ?? 'generic';
  const capabilities = await input.registry.getCapabilities(primaryEntityType, input.intentFrame.taskId);
  const ranked = rankFields({
    taskId: input.intentFrame.taskId,
    entityType: primaryEntityType,
    explicitDimensions: input.intentFrame.explicitDimensions,
    userGoals: input.intentFrame.userGoals,
    capabilities,
    subjectCount: resolvedEntities.length
  });

  const repairs: string[] = [];
  const selectedFieldIds = validateSelectedFieldIds(input.selectedFieldIds, ranked.map((item) => item.fieldId), repairs);
  const finalFieldIds = selectedFieldIds.length >= 3 ? selectedFieldIds : fillToMinimum(selectedFieldIds, ranked.map((item) => item.fieldId), 3);
  const dataset = await input.registry.fetchData({
    providerId: resolvedEntities[0]?.providerId ?? 'local-product-catalog',
    subjectIds: resolvedEntities.map((item) => item.canonicalId),
    fieldIds: finalFieldIds
  });

  const selectedFields = finalFieldIds.map((fieldId, index) => {
    const capability = ranked.find((item) => item.fieldId === fieldId);
    return {
      fieldId,
      displayLabel: capability?.label ?? fieldId,
      role: index === 0 ? ('primary' as const) : ('secondary' as const),
      reasonCode: input.intentFrame.explicitDimensions.includes(fieldId) ? 'explicit_dimension' : 'ranked_default'
    };
  });

  const plan = contentPlanSchema.parse({
    version: 'prefab-content.0.1',
    prefabId: input.prefabId,
    taskId: input.intentFrame.taskId,
    subjects: resolvedEntities.map((item) => ({
      id: item.canonicalId,
      label: item.mention,
      providerId: item.providerId
    })),
    selectedFields,
    dataRequests: [
      {
        providerId: dataset.providerId,
        subjectIds: resolvedEntities.map((item) => item.canonicalId),
        fieldIds: finalFieldIds
      }
    ],
    confidence: computeConfidence(resolvedEntities.length, finalFieldIds.length, input.intentFrame.explicitDimensions.length),
    planner: 'local-rules',
    missing: []
  });

  return {
    plan,
    dataset,
    trace: {
      planner: 'local-rules',
      resolvedEntities: resolvedEntities.map((item) => item.canonicalId),
      candidateFields: ranked.map((item) => item.fieldId),
      selectedFieldIds: finalFieldIds,
      repairs
    }
  };
}

function validateSelectedFieldIds(
  selectedFieldIds: KnownCapabilityFieldId[] | undefined,
  candidateFieldIds: KnownCapabilityFieldId[],
  repairs: string[]
): KnownCapabilityFieldId[] {
  if (!selectedFieldIds || selectedFieldIds.length === 0) {
    return candidateFieldIds.slice(0, 4);
  }

  const candidateSet = new Set(candidateFieldIds);
  const seen = new Set<KnownCapabilityFieldId>();
  const valid: KnownCapabilityFieldId[] = [];

  for (const fieldId of selectedFieldIds) {
    if (!knownCapabilityFieldIds.includes(fieldId)) {
      repairs.push(`dropped illegal field: ${fieldId}`);
      continue;
    }
    if (!candidateSet.has(fieldId)) {
      repairs.push(`dropped unavailable field: ${fieldId}`);
      continue;
    }
    if (seen.has(fieldId)) {
      repairs.push(`dropped duplicate field: ${fieldId}`);
      continue;
    }
    seen.add(fieldId);
    valid.push(fieldId);
  }

  return valid;
}

function fillToMinimum(selected: KnownCapabilityFieldId[], ranked: KnownCapabilityFieldId[], minCount: number): KnownCapabilityFieldId[] {
  const filled = [...selected];
  for (const fieldId of ranked) {
    if (filled.includes(fieldId)) continue;
    filled.push(fieldId);
    if (filled.length >= minCount) break;
  }
  return filled;
}

function computeConfidence(entityCount: number, fieldCount: number, explicitDimensionCount: number): number {
  return Math.min(0.98, 0.45 + entityCount * 0.08 + fieldCount * 0.06 + explicitDimensionCount * 0.03);
}
