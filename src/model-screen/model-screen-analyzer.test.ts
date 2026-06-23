import { describe, expect, it } from 'vitest';
import type { ModelScreenRecord } from './model-screen-types';
import { analyzeModelScreenRecords, renderAnalysisMarkdown } from './model-screen-analyzer';

/** Build a minimal valid ModelScreenRecord for testing. */
function record(overrides: Partial<ModelScreenRecord> = {}): ModelScreenRecord {
  return {
    version: 'model-screen.0.1',
    id: 'coverage.test.001',
    timestamp: new Date().toISOString(),
    prompt: 'p',
    qwenScreen: {
      status: 'success',
      profile: 'qwen35_2b_orchestrator',
      model: 'Qwen3.5-2B',
      elapsedMs: 1000,
      modelElapsedMs: 900,
      intentSummary: 's',
      primaryPrefabId: 'weather.action_advice',
      prefabIds: ['weather.action_advice'],
      selectedTools: ['weather.getForecast'],
      slots: {},
      contentFieldIds: [],
      normalizedFrom: 'model',
      rawOutput: '{}',
      topCandidates: [{ prefabId: 'weather.action_advice', score: 0.6 }]
    },
    glmScreen: {
      status: 'success',
      profile: 'glm51_orchestrator',
      model: 'GLM-5.1',
      elapsedMs: 1000,
      modelElapsedMs: 900,
      intentSummary: 's',
      primaryPrefabId: 'weather.action_advice',
      prefabIds: ['weather.action_advice'],
      selectedTools: ['weather.getForecast'],
      slots: {},
      contentFieldIds: [],
      normalizedFrom: 'model',
      rawOutput: '{}',
      topCandidates: []
    },
    comparison: { samePrimaryPrefab: true, sameSelectedTools: true, sameSlotKeys: true, sameContentFieldIds: true, disagreementLabels: [] },
    templateGap: { gapType: 'none', suggestedPrefabId: null, confidence: 0, evidence: [] },
    trainingTarget: {
      version: 'training-target.0.1',
      prompt: 'p',
      inputManifestSummary: 'm',
      qwenPrediction: { intentSummary: 's', selectedPrefabIds: ['weather.action_advice'], selectedTools: ['weather.getForecast'], slots: {}, selectedContentFieldIds: [], compositionMode: 'single' },
      glmTeacherPrediction: { intentSummary: 's', selectedPrefabIds: ['weather.action_advice'], selectedTools: ['weather.getForecast'], slots: {}, selectedContentFieldIds: [], compositionMode: 'single' },
      validatedTarget: { intentSummary: 's', selectedPrefabIds: ['weather.action_advice'], selectedTools: ['weather.getForecast'], slots: {}, selectedContentFieldIds: [], compositionMode: 'single' },
      targetSource: 'deterministic',
      labels: []
    },
    ...overrides
  } as ModelScreenRecord;
}

describe('analyzeModelScreenRecords metrics', () => {
  it('computes agreement rates and success counts', () => {
    const summary = analyzeModelScreenRecords([record(), record()]);
    expect(summary.metrics.total).toBe(2);
    expect(summary.metrics.primaryPrefabAgreementRate).toBe(1);
    expect(summary.metrics.selectedToolAgreementRate).toBe(1);
    expect(summary.metrics.qwenSuccess).toBe(2);
    expect(summary.metrics.glmSuccess).toBe(2);
  });

  it('counts qwen generic overuse when Qwen is generic but GLM is specialized', () => {
    const r = record({
      qwenScreen: { ...record().qwenScreen, primaryPrefabId: 'generic.comparison_card', prefabIds: ['generic.comparison_card'] },
      glmScreen: { ...record().glmScreen, primaryPrefabId: 'product.comparison_matrix', prefabIds: ['product.comparison_matrix'] },
      templateGap: { gapType: 'qwen_generic_overuse', suggestedPrefabId: 'product.comparison_matrix', fallbackPrefabId: null, confidence: 0.78, evidence: ['x'] }
    });
    const summary = analyzeModelScreenRecords([r]);
    expect(summary.metrics.qwenGenericOveruseRate).toBe(1);
    expect(summary.finetuneCandidates.some((c) => c.kind === 'preference_pair')).toBe(true);
  });

  it('flags retrieval_candidate when GLM primary is absent from Qwen topK', () => {
    const r = record({
      qwenScreen: { ...record().qwenScreen, primaryPrefabId: 'weather.action_advice', topCandidates: [{ prefabId: 'weather.action_advice', score: 0.6 }] },
      glmScreen: { ...record().glmScreen, primaryPrefabId: 'time.alarm_set' },
      templateGap: { gapType: 'semantic_disagreement', suggestedPrefabId: 'time.alarm_set', fallbackPrefabId: null, confidence: 0.66, evidence: ['x'] }
    });
    const summary = analyzeModelScreenRecords([r]);
    expect(summary.suggestions.some((s) => s.kind === 'retrieval_candidate')).toBe(true);
    expect(summary.suggestions.some((s) => s.kind === 'routing_rule_gap')).toBe(true);
  });

  it('flags hard_negative when GLM primary is IN topK but Qwen chose otherwise', () => {
    const r = record({
      qwenScreen: { ...record().qwenScreen, primaryPrefabId: 'weather.action_advice', topCandidates: [{ prefabId: 'time.alarm_set', score: 0.5 }, { prefabId: 'weather.action_advice', score: 0.4 }] },
      glmScreen: { ...record().glmScreen, primaryPrefabId: 'time.alarm_set' },
      templateGap: { gapType: 'semantic_disagreement', suggestedPrefabId: 'time.alarm_set', fallbackPrefabId: null, confidence: 0.66, evidence: ['x'] }
    });
    const summary = analyzeModelScreenRecords([r]);
    expect(summary.finetuneCandidates.some((c) => c.kind === 'hard_negative')).toBe(true);
  });

  it('records missing_prefab suggestion for missing_template_candidate gaps', () => {
    const r = record({ templateGap: { gapType: 'missing_template_candidate', suggestedPrefabId: null, fallbackPrefabId: null, confidence: 0.7, evidence: ['both generic + teacher sub-intent'] } });
    const summary = analyzeModelScreenRecords([r]);
    expect(summary.suggestions.some((s) => s.kind === 'missing_prefab')).toBe(true);
  });

  it('records human_label_needed when both screens failed', () => {
    const r = record({
      qwenScreen: { ...record().qwenScreen, status: 'parse_error' },
      glmScreen: { ...record().glmScreen, status: 'provider_error' },
      trainingTarget: { ...record().trainingTarget, targetSource: 'human_needed' }
    });
    const summary = analyzeModelScreenRecords([r]);
    expect(summary.metrics.humanLabelNeededCount).toBe(1);
    expect(summary.suggestions.some((s) => s.kind === 'human_label_needed')).toBe(true);
  });

  it('builds confusion matrix keyed by glmPrimary -> qwenPrimary', () => {
    const r = record({
      qwenScreen: { ...record().qwenScreen, primaryPrefabId: 'weather.action_advice' },
      glmScreen: { ...record().glmScreen, primaryPrefabId: 'time.alarm_set' }
    });
    const summary = analyzeModelScreenRecords([r]);
    expect(summary.metrics.confusionMatrix['time.alarm_set']['weather.action_advice']).toBe(1);
  });

  it('renders a non-empty, readable markdown summary', () => {
    const md = renderAnalysisMarkdown(analyzeModelScreenRecords([record(), record()]));
    expect(md).toContain('Model Screen Batch Analysis');
    expect(md).toContain('Primary prefab agreement');
    expect(md).toContain('Qwen primary prefab distribution');
  });
});
