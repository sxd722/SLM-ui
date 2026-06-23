import type { CapabilityField, KnownCapabilityFieldId } from './types';

export interface RankFieldsInput {
  taskId: string;
  entityType: string;
  explicitDimensions: KnownCapabilityFieldId[];
  userGoals: string[];
  capabilities: CapabilityField[];
  subjectCount: number;
}

export interface RankedCapabilityField extends CapabilityField {
  score: number;
  components: {
    explicitDimensionMatch: number;
    taskPrior: number;
    entityTypePrior: number;
    userGoalMatch: number;
    providerCoverage: number;
    crossSubjectComparability: number;
  };
}

const goalTagMap: Partial<Record<KnownCapabilityFieldId, string[]>> = {
  compute: ['local_ai', 'performance'],
  memory: ['local_ai', 'capacity'],
  memory_bandwidth: ['local_ai', 'throughput'],
  price: ['budget', 'value'],
  power: ['efficiency'],
  portability: ['portability', 'travel']
};

export function rankFields(input: RankFieldsInput): RankedCapabilityField[] {
  const explicitSet = new Set(input.explicitDimensions);
  const goalSet = new Set(input.userGoals);
  const providerCoverage = input.capabilities.length > 0 ? 1 : 0;
  const crossSubjectComparability = input.subjectCount >= 2 ? 1 : 0;

  return input.capabilities
    .map((field) => {
      const explicitDimensionMatch = explicitSet.has(field.fieldId) ? 1 : 0;
      const taskPrior = field.importance[input.taskId] ?? 0;
      const entityTypePrior =
        input.entityType === 'ai_workstation'
          ? aiWorkstationEntityPrior[field.fieldId] ?? 0.35
          : aiWorkstationFields.has(field.fieldId)
            ? 0.65
            : 0.35;
      const userGoalMatch = goalMatchScore(goalSet, field.fieldId);
      const components = {
        explicitDimensionMatch,
        taskPrior,
        entityTypePrior,
        userGoalMatch,
        providerCoverage,
        crossSubjectComparability
      };
      const score =
        1.0 * explicitDimensionMatch +
        0.35 * taskPrior +
        0.3 * entityTypePrior +
        0.25 * userGoalMatch +
        0.2 * providerCoverage +
        0.15 * crossSubjectComparability;

      return {
        ...field,
        score,
        components
      };
    })
    .sort(compareRankedFields);
}

const aiWorkstationFields = new Set<KnownCapabilityFieldId>([
  'price',
  'compute',
  'memory',
  'memory_bandwidth',
  'power',
  'portability'
]);

const aiWorkstationEntityPrior: Partial<Record<KnownCapabilityFieldId, number>> = {
  price: 1,
  compute: 0.84,
  memory: 0.82,
  memory_bandwidth: 0.8,
  power: 0.72,
  portability: 0.7
};

function goalMatchScore(goals: Set<string>, fieldId: KnownCapabilityFieldId): number {
  const candidates = goalTagMap[fieldId] ?? [];
  if (!candidates.some((candidate) => goals.has(candidate))) return 0;
  if (goals.has('local_ai') && ['compute', 'memory', 'memory_bandwidth'].includes(fieldId)) return 0.18;
  return 1;
}

function compareRankedFields(a: RankedCapabilityField, b: RankedCapabilityField): number {
  if (b.score !== a.score) return b.score - a.score;
  if (b.components.explicitDimensionMatch !== a.components.explicitDimensionMatch) {
    return b.components.explicitDimensionMatch - a.components.explicitDimensionMatch;
  }
  if (b.components.providerCoverage !== a.components.providerCoverage) {
    return b.components.providerCoverage - a.components.providerCoverage;
  }
  const aImportance = a.importance['product.compare'] ?? 0;
  const bImportance = b.importance['product.compare'] ?? 0;
  if (bImportance !== aImportance) return bImportance - aImportance;
  return a.fieldId.localeCompare(b.fieldId);
}
