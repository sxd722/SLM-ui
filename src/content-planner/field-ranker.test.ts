import { describe, expect, it } from 'vitest';
import { rankFields } from './field-ranker';
import type { CapabilityField } from './types';

const aiComparisonFields: CapabilityField[] = [
  field('price', ['cost', 'budget'], 1),
  field('compute', ['compute', 'throughput'], 0.95),
  field('memory', ['memory', 'capacity'], 0.92),
  field('memory_bandwidth', ['memory', 'bandwidth'], 0.9),
  field('power', ['power', 'energy'], 0.74),
  field('portability', ['mobility', 'form_factor'], 0.7)
];

describe('rankFields', () => {
  it('prefers core AI workstation comparison dimensions by default', () => {
    expect(
      rankFields({
        taskId: 'product.compare',
        entityType: 'ai_workstation',
        explicitDimensions: [],
        userGoals: ['local_ai'],
        capabilities: aiComparisonFields,
        subjectCount: 3
      })
        .slice(0, 4)
        .map((item) => item.fieldId)
    ).toEqual(['price', 'compute', 'memory', 'memory_bandwidth']);
  });

  it('promotes explicit dimensions over defaults', () => {
    expect(
      rankFields({
        taskId: 'product.compare',
        entityType: 'ai_workstation',
        explicitDimensions: ['power'],
        userGoals: [],
        capabilities: aiComparisonFields,
        subjectCount: 3
      })[0].fieldId
    ).toBe('power');
  });
});

function field(fieldId: CapabilityField['fieldId'], semanticTags: string[], importance: number): CapabilityField {
  return {
    fieldId,
    label: fieldId,
    aliases: [fieldId],
    valueType: fieldId === 'portability' ? 'enum' : fieldId === 'compute' ? 'text' : 'number',
    semanticTags,
    importance: { 'product.compare': importance },
    availability: 'available'
  };
}
