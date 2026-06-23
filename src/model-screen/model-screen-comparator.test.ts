import { describe, expect, it } from 'vitest';
import type { ModelScreenResult } from './model-screen-types';
import { compareModelScreens, detectTemplateGap } from './model-screen-comparator';

/** Build a screen result with sensible defaults + overrides. */
function screen(overrides: Partial<ModelScreenResult> = {}): ModelScreenResult {
  return {
    status: 'success',
    profile: 'qwen35_2b_orchestrator',
    model: 'Qwen3.5-2B-Q4_K_M.gguf',
    backend: 'node-llama-cpp',
    elapsedMs: 50000,
    modelElapsedMs: 49000,
    usage: { totalTokens: 100, estimated: true },
    intentSummary: '查询天气',
    primaryPrefabId: 'weather.action_advice',
    prefabIds: ['weather.action_advice'],
    selectedTools: ['weather.getForecast'],
    slots: { city: '上海' },
    contentFieldIds: [],
    normalizedFrom: 'model',
    validatorTrace: { errors: [], repairs: [], fallbackRequired: false },
    rawOutput: '{}',
    extractedJson: '{}',
    topCandidates: [{ prefabId: 'weather.action_advice', score: 0.55 }],
    ...overrides
  };
}

describe('compareModelScreens', () => {
  it('flags agreement when both screens match', () => {
    const c = compareModelScreens(screen(), screen());
    expect(c.samePrimaryPrefab).toBe(true);
    expect(c.sameSelectedTools).toBe(true);
    expect(c.sameSlotKeys).toBe(true);
    expect(c.disagreementLabels).toEqual([]);
  });

  it('labels primary_prefab disagreement', () => {
    const c = compareModelScreens(screen(), screen({ primaryPrefabId: 'time.alarm_set' }));
    expect(c.samePrimaryPrefab).toBe(false);
    expect(c.disagreementLabels).toContain('primary_prefab');
  });

  it('labels content_fields disagreement', () => {
    const c = compareModelScreens(screen({ contentFieldIds: ['price', 'compute'] }), screen({ contentFieldIds: ['price'] }));
    expect(c.sameContentFieldIds).toBe(false);
    expect(c.disagreementLabels).toContain('content_fields');
  });
});

describe('detectTemplateGap rules', () => {
  it('uncovered_prompt_or_provider_error when both screens invalid', () => {
    const q = screen({ status: 'parse_error' });
    const g = screen({ status: 'provider_error', primaryPrefabId: null });
    const gap = detectTemplateGap(q, g);
    expect(gap.gapType).toBe('uncovered_prompt_or_provider_error');
  });

  it('qwen_generic_overuse when Qwen is generic and GLM is specialized', () => {
    const q = screen({ primaryPrefabId: 'generic.comparison_card', prefabIds: ['generic.comparison_card'] });
    const g = screen({ primaryPrefabId: 'product.comparison_matrix', prefabIds: ['product.comparison_matrix'] });
    const gap = detectTemplateGap(q, g);
    expect(gap.gapType).toBe('qwen_generic_overuse');
    expect(gap.suggestedPrefabId).toBe('product.comparison_matrix');
  });

  it('missing_template_candidate when both generic + GLM teacher has sub-intents', () => {
    const q = screen({ primaryPrefabId: 'generic.comparison_card', prefabIds: ['generic.comparison_card'] });
    const g = screen({
      primaryPrefabId: 'generic.comparison_card',
      prefabIds: ['generic.comparison_card'],
      teacherTrace: { subIntents: ['product.spec.compare'] }
    });
    const gap = detectTemplateGap(q, g);
    expect(gap.gapType).toBe('missing_template_candidate');
    expect(gap.evidence.some((e) => e.includes('product.spec.compare'))).toBe(true);
  });

  it('composition_gap when GLM composes >=2 and Qwen has 1', () => {
    const q = screen({ primaryPrefabId: 'weather.action_advice', prefabIds: ['weather.action_advice'] });
    const g = screen({ primaryPrefabId: 'mobility.ride_hailing', prefabIds: ['mobility.ride_hailing', 'focus.dnd_session'] });
    const gap = detectTemplateGap(q, g);
    expect(gap.gapType).toBe('composition_gap');
  });

  it('semantic_disagreement when primary prefab differs and both valid', () => {
    const q = screen({ primaryPrefabId: 'weather.action_advice', prefabIds: ['weather.action_advice'] });
    const g = screen({ primaryPrefabId: 'time.alarm_set', prefabIds: ['time.alarm_set'] });
    const gap = detectTemplateGap(q, g);
    expect(gap.gapType).toBe('semantic_disagreement');
    expect(gap.suggestedPrefabId).toBe('time.alarm_set');
  });

  it('none when both screens agree on the same valid specialized prefab', () => {
    const gap = detectTemplateGap(screen(), screen());
    expect(gap.gapType).toBe('none');
  });

  it('confidence is always within 0..1', () => {
    const cases = [
      [screen({ status: 'parse_error' }), screen({ status: 'provider_error' })],
      [screen({ primaryPrefabId: 'generic.x', prefabIds: ['generic.x'] }), screen({ primaryPrefabId: 'product.x', prefabIds: ['product.x'] })],
      [screen(), screen()]
    ] as const;
    for (const [q, g] of cases) {
      const gap = detectTemplateGap(q, g);
      expect(gap.confidence).toBeGreaterThanOrEqual(0);
      expect(gap.confidence).toBeLessThanOrEqual(1);
    }
  });
});
