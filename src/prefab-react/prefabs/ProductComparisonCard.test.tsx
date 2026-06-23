import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ProductComparisonCard } from './ProductComparisonCard';
import type { PrefabContentPlan, ContentDataset, ReactPrefabProps } from '../types';

const plan: PrefabContentPlan = {
  version: 'prefab-content.0.1',
  prefabId: 'product.comparison_matrix',
  taskId: 'product.compare',
  subjects: [
    { id: 'local-product:mac-studio', label: 'Mac Studio', providerId: 'local-product-catalog' },
    { id: 'local-product:dgx-spark', label: 'DGX Spark', providerId: 'local-product-catalog' },
    { id: 'local-product:ai-max', label: 'AI Max', providerId: 'local-product-catalog' }
  ],
  selectedFields: [
    { fieldId: 'price', displayLabel: '价格', role: 'primary', reasonCode: 'ranked_default' },
    { fieldId: 'compute', displayLabel: '算力', role: 'secondary', reasonCode: 'ranked_default' },
    { fieldId: 'memory', displayLabel: '内存', role: 'secondary', reasonCode: 'ranked_default' },
    { fieldId: 'memory_bandwidth', displayLabel: '内存带宽', role: 'secondary', reasonCode: 'ranked_default' }
  ],
  dataRequests: [{ providerId: 'local-product-catalog', subjectIds: ['local-product:mac-studio'], fieldIds: ['price'] }],
  confidence: 0.93,
  planner: 'local-rules',
  missing: []
};

const dataset: ContentDataset = {
  providerId: 'local-product-catalog',
  simulation: true,
  sourceTimestamp: '2026-06-22T00:00:00.000Z',
  rows: [
    { subjectId: 'local-product:mac-studio', values: { price: 19999, compute: 38, memory: 128, memory_bandwidth: 800 } },
    { subjectId: 'local-product:dgx-spark', values: { price: 3999, compute: 20, memory: 128, memory_bandwidth: 273 } },
    // AI Max has a missing memory_bandwidth value to verify the missing cell.
    { subjectId: 'local-product:ai-max', values: { price: null, compute: 18, memory: 96, memory_bandwidth: null } }
  ]
};

function baseProps(overrides: Partial<ReactPrefabProps> = {}): ReactPrefabProps {
  return {
    instanceKey: 'test:0:product.comparison_matrix',
    prefabId: 'product.comparison_matrix',
    size: 'large',
    intentId: 'product.comparison_matrix',
    confidence: 0.93,
    slots: {},
    missingData: [],
    toolBinding: { prefabId: 'product.comparison_matrix', intentId: 'product.comparison_matrix', role: 'primary', size: 'large', displayPriority: 1, layoutArea: 'main', slots: {}, selectedTool: 'generic.prepareCard', toolArgs: {}, confidence: 0.93, requiresConfirmation: false },
    busy: false,
    onAction: async () => undefined,
    contentPlan: plan,
    contentData: dataset,
    ...overrides
  };
}

describe('ProductComparisonCard', () => {
  it('renders all three subjects', () => {
    render(<ProductComparisonCard {...baseProps()} />);
    expect(screen.getByText('Mac Studio')).toBeDefined();
    expect(screen.getByText('DGX Spark')).toBeDefined();
    expect(screen.getByText('AI Max')).toBeDefined();
  });

  it('shows only the ContentPlan dynamic fields, not fixed 性能/预算/口碑', () => {
    const { container } = render(<ProductComparisonCard {...baseProps()} />);
    const headers = Array.from(container.querySelectorAll('thead th')).map((th) => th.textContent);
    expect(headers).toEqual(['产品', '价格', '算力', '内存', '内存带宽']);
    expect(headers.some((h) => h && /性能|预算|口碑/.test(h))).toBe(false);
  });

  it('shows 数据缺失 for missing values', () => {
    render(<ProductComparisonCard {...baseProps()} />);
    const missing = screen.getAllByText('数据缺失');
    // AI Max has missing price + memory_bandwidth = 2 missing cells.
    expect(missing.length).toBeGreaterThanOrEqual(2);
  });

  it('shows simulation provenance badge', () => {
    render(<ProductComparisonCard {...baseProps()} />);
    // The provenance chip carries the simulation marker; at least one present.
    expect(screen.getAllByText(/simulation/).length).toBeGreaterThanOrEqual(1);
  });

  it('dimension editor toggles field visibility without invoking the model', () => {
    const { container } = render(<ProductComparisonCard {...baseProps()} />);
    // All 4 fields present initially.
    expect(container.querySelectorAll('thead th').length).toBe(5); // 产品 + 4 fields
    // Target the 价格 editor chip by scoping to the editor container, which
    // holds only the dimension toggle buttons (the matrix <th> is excluded).
    const editorButtons = Array.from(container.querySelectorAll(`[class*="editor"] button`));
    const editorChip = editorButtons.find((btn) => btn.textContent === '价格');
    expect(editorChip).toBeDefined();
    fireEvent.click(editorChip!);
    // 价格 column header should be gone.
    const headers = Array.from(container.querySelectorAll('thead th')).map((th) => th.textContent);
    expect(headers).not.toContain('价格');
    expect(headers).toContain('算力');
  });

  it('tiny size shows subject count and top-2 fields, no matrix', () => {
    const { container } = render(<ProductComparisonCard {...baseProps({ size: 'tiny' })} />);
    expect(container.querySelector('table')).toBeNull();
    expect(screen.getByText('3')).toBeDefined();
  });

  it('degrades to missing state without a contentPlan (no fabricated specs)', () => {
    const { container } = render(<ProductComparisonCard {...baseProps({ contentPlan: undefined, contentData: undefined })} />);
    expect(container.querySelector('table')).toBeNull();
    expect(screen.getByText(/未解析到对比产品/)).toBeDefined();
  });
});
