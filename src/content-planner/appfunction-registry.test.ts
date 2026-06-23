import { describe, expect, it } from 'vitest';
import { createAppFunctionRegistry } from './appfunction-registry';
import { createLocalProductProvider } from './local-product-provider';

describe('AppFunction registry', () => {
  it('resolves known AI workstation products to canonical entities', async () => {
    const registry = createAppFunctionRegistry([createLocalProductProvider()]);
    const resolutions = await registry.resolveEntities(['Mac Studio', 'DGX Spark', 'AI Max']);

    expect(resolutions.map((item) => item.canonicalId)).toEqual([
      'local-product:mac-studio',
      'local-product:dgx-spark',
      'local-product:ai-max'
    ]);
    expect(new Set(resolutions.map((item) => item.entityType))).toEqual(new Set(['ai_workstation']));
  });

  it('returns expected capability fields and simulation provenance', async () => {
    const registry = createAppFunctionRegistry([createLocalProductProvider()]);
    const capabilities = await registry.getCapabilities('ai_workstation', 'product.compare');

    expect(capabilities.map((item) => item.fieldId)).toEqual(
      expect.arrayContaining(['price', 'compute', 'memory', 'memory_bandwidth', 'power', 'portability'])
    );

    const dataset = await registry.fetchData({
      providerId: 'local-product-catalog',
      subjectIds: ['local-product:mac-studio', 'local-product:dgx-spark'],
      fieldIds: ['price', 'compute', 'memory']
    });

    expect(dataset.providerId).toBe('local-product-catalog');
    expect(dataset.simulation).toBe(true);
    expect(dataset.sourceTimestamp).toEqual(expect.any(String));
    expect(dataset.rows).toHaveLength(2);
  });
});
