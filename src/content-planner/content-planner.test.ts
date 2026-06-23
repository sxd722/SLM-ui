import { describe, expect, it } from 'vitest';
import { createAppFunctionRegistry } from './appfunction-registry';
import { planPrefabContent } from './content-planner';
import { createLocalProductProvider } from './local-product-provider';
import { normalizeIntentFrame } from './intent-frame';

describe('planPrefabContent', () => {
  it('builds a local shopping comparison content plan', async () => {
    const registry = createAppFunctionRegistry([createLocalProductProvider()]);
    const intentFrame = normalizeIntentFrame(
      {
        taskId: 'product.compare',
        entities: ['Mac Studio', 'DGX Spark', 'AI Max'],
        userGoals: ['local_ai'],
        explicitDimensions: [],
        constraints: {}
      },
      '帮助我比较 Mac Studio、DGX Spark 以及 AI Max'
    );

    const result = await planPrefabContent({
      prefabId: 'shopping.price_decision',
      intentFrame,
      registry
    });

    expect(result.plan.prefabId).toBe('shopping.price_decision');
    expect(result.plan.subjects).toHaveLength(3);
    expect(result.plan.selectedFields.map((item) => item.fieldId)).toEqual([
      'price',
      'compute',
      'memory',
      'memory_bandwidth'
    ]);
    expect(result.plan.planner).toBe('local-rules');
    expect(result.plan.confidence).toBeGreaterThanOrEqual(0.75);
    expect(result.dataset.rows).toHaveLength(3);
  });

  it('sanitizes duplicate and illegal field requests during validation', async () => {
    const registry = createAppFunctionRegistry([createLocalProductProvider()]);
    const intentFrame = normalizeIntentFrame(
      {
        taskId: 'product.compare',
        entities: ['Mac Studio', 'DGX Spark', 'AI Max'],
        userGoals: [],
        explicitDimensions: ['price', 'memory'],
        constraints: {}
      },
      '比较三者的价格和内存'
    );

    const result = await planPrefabContent({
      prefabId: 'shopping.price_decision',
      intentFrame,
      registry,
      selectedFieldIds: ['price', 'price', 'memory', 'invented_field' as never]
    });

    expect(result.plan.selectedFields.map((item) => item.fieldId)).toEqual(['price', 'memory', 'compute']);
    expect(result.trace.repairs).toEqual(
      expect.arrayContaining(['dropped illegal field: invented_field', 'dropped duplicate field: price'])
    );
  });
});
