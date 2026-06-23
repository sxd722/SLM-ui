import { describe, expect, it } from 'vitest';
import type { ModelScreenRecord } from './model-screen-types';
import { buildTrainingSamples, sampleIsClean } from './model-screen-export-training';

function record(overrides: Partial<ModelScreenRecord> = {}): ModelScreenRecord {
  const base = {
    version: 'model-screen.0.1',
    id: 'coverage.test.001',
    timestamp: new Date().toISOString(),
    prompt: '比较 Mac Studio 和 DGX Spark',
    qwenScreen: {
      status: 'success', profile: 'qwen', model: 'qwen', elapsedMs: 1, modelElapsedMs: 1, intentSummary: '产品对比',
      primaryPrefabId: 'product.comparison_matrix', prefabIds: ['product.comparison_matrix'],
      selectedTools: ['generic.prepareCard'], slots: {}, contentFieldIds: [], normalizedFrom: 'model',
      rawOutput: '{}', topCandidates: [{ prefabId: 'product.comparison_matrix', score: 0.5 }]
    },
    glmScreen: {
      status: 'success', profile: 'glm', model: 'glm', elapsedMs: 1, modelElapsedMs: 1, intentSummary: '产品对比',
      primaryPrefabId: 'product.comparison_matrix', prefabIds: ['product.comparison_matrix'],
      selectedTools: ['generic.prepareCard'], slots: {}, contentFieldIds: [], normalizedFrom: 'model',
      rawOutput: '{}', topCandidates: []
    },
    comparison: { samePrimaryPrefab: true, sameSelectedTools: true, sameSlotKeys: true, sameContentFieldIds: true, disagreementLabels: [] },
    templateGap: { gapType: 'none', suggestedPrefabId: null, confidence: 0, evidence: [] },
    trainingTarget: {
      version: 'training-target.0.1', prompt: '比较 Mac Studio 和 DGX Spark', inputManifestSummary: 'product.comparison_matrix',
      qwenPrediction: { intentSummary: 's', selectedPrefabIds: ['product.comparison_matrix'], selectedTools: ['generic.prepareCard'], slots: {}, selectedContentFieldIds: [], compositionMode: 'single' },
      glmTeacherPrediction: { intentSummary: 's', selectedPrefabIds: ['product.comparison_matrix'], selectedTools: ['generic.prepareCard'], slots: {}, selectedContentFieldIds: [], compositionMode: 'single' },
      validatedTarget: { intentSummary: '产品对比', selectedPrefabIds: ['product.comparison_matrix'], selectedTools: ['generic.prepareCard'], slots: {}, selectedContentFieldIds: [], compositionMode: 'single' },
      targetSource: 'deterministic', labels: []
    }
  };
  return { ...base, ...overrides } as ModelScreenRecord;
}

describe('buildTrainingSamples', () => {
  it('emits teacher_sft when GLM valid and models agree', () => {
    const samples = buildTrainingSamples([record()]);
    expect(samples.some((s) => s.type === 'teacher_sft')).toBe(true);
  });

  it('emits preference_pair when Qwen generic + GLM specialized disagree', () => {
    const r = record({
      qwenScreen: { ...record().qwenScreen, primaryPrefabId: 'generic.comparison_card', prefabIds: ['generic.comparison_card'] },
      comparison: { samePrimaryPrefab: false, sameSelectedTools: false, sameSlotKeys: true, sameContentFieldIds: true, disagreementLabels: ['primary_prefab'] }
    });
    const samples = buildTrainingSamples([r]);
    expect(samples.some((s) => s.type === 'preference_pair')).toBe(true);
  });

  it('emits hard_negative when GLM primary is in Qwen topK but Qwen chose another', () => {
    const r = record({
      qwenScreen: { ...record().qwenScreen, primaryPrefabId: 'weather.action_advice', topCandidates: [{ prefabId: 'product.comparison_matrix', score: 0.5 }, { prefabId: 'weather.action_advice', score: 0.4 }] },
      comparison: { samePrimaryPrefab: false, sameSelectedTools: true, sameSlotKeys: true, sameContentFieldIds: true, disagreementLabels: ['primary_prefab'] }
    });
    const samples = buildTrainingSamples([r]);
    expect(samples.some((s) => s.type === 'hard_negative')).toBe(true);
  });

  it('does NOT emit teacher_sft when slots contain code-like content', () => {
    const r = record({
      trainingTarget: {
        ...record().trainingTarget,
        validatedTarget: { ...record().trainingTarget.validatedTarget, slots: { x: '<div>html</div>' } }
      }
    });
    const samples = buildTrainingSamples([r]);
    expect(samples.filter((s) => s.type === 'teacher_sft')).toEqual([]);
  });
});

describe('sampleIsClean (export boundaries)', () => {
  it('rejects samples containing sk-keys, Bearer, GLM_API_KEY, Authorization', () => {
    const dirty = {
      type: 'teacher_sft' as const,
      prompt: 'leaked sk-1234567890abcdefg and GLM_API_KEY=xyz Bearer aaa.bbb.ccc Authorization: x',
      compactManifest: 'm', intentSummary: 's', selectedPrefabIds: [], selectedTools: [], slots: {}, selectedContentFieldIds: [], compositionMode: 'single'
    };
    expect(sampleIsClean(dirty)).toBe(false);
  });

  it('rejects samples containing HTML/React code', () => {
    const dirty = {
      type: 'teacher_sft' as const,
      prompt: '<div className="x">render this</div>',
      compactManifest: 'm', intentSummary: 's', selectedPrefabIds: [], selectedTools: [], slots: {}, selectedContentFieldIds: [], compositionMode: 'single'
    };
    expect(sampleIsClean(dirty)).toBe(false);
  });

  it('accepts a clean sample with only prompt-derived slots', () => {
    const clean = {
      type: 'teacher_sft' as const,
      prompt: '比较 Mac Studio 和 DGX Spark',
      compactManifest: 'product.comparison_matrix', intentSummary: '产品对比',
      selectedPrefabIds: ['product.comparison_matrix'], selectedTools: ['generic.prepareCard'],
      slots: { subjects: 'Mac Studio、DGX Spark' }, selectedContentFieldIds: ['price', 'compute'], compositionMode: 'single'
    };
    expect(sampleIsClean(clean)).toBe(true);
  });

  it('every sample produced from clean records is clean', () => {
    const samples = buildTrainingSamples([record(), record({
      qwenScreen: { ...record().qwenScreen, primaryPrefabId: 'generic.comparison_card', prefabIds: ['generic.comparison_card'] },
      comparison: { samePrimaryPrefab: false, sameSelectedTools: false, sameSlotKeys: true, sameContentFieldIds: true, disagreementLabels: ['primary_prefab'] }
    })]);
    for (const s of samples) expect(sampleIsClean(s)).toBe(true);
  });
});
