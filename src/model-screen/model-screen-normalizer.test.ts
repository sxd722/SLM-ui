import { describe, expect, it } from 'vitest';
import type { PrefabGenerationResult } from '../prefab/prefab-engine';
import {
  redactSecrets,
  deriveScreenStatus,
  normalizePrefabResultToScreenResult,
  buildTrainingTarget,
  toTrainingPrediction
} from './model-screen-normalizer';
import { modelScreenRecordSchema } from './model-screen-types';

/**
 * Minimal valid PrefabGenerationResult fixture. Only the fields the normalizer
 * reads are populated; the rest are typed as the interface requires.
 */
function makeResult(overrides: Partial<PrefabGenerationResult> = {}): PrefabGenerationResult {
  return {
    id: 'test',
    prompt: '上海今天需要带伞吗',
    plan: {
      version: 'prefab.0.1',
      intentId: 'weather.action',
      prefabId: 'weather.action_advice',
      bundleId: 'single_card',
      confidence: 0.7,
      slots: { city: '上海' },
      dataHints: { dataSource: 'user_context', riskLevel: 'low' }
    },
    props: {},
    orchestrationPlan: {
      version: 'orchestration.0.1',
      intentSummary: '查询上海今日天气',
      items: [
        {
          prefabId: 'weather.action_advice',
          intentId: 'weather.action',
          role: 'primary',
          size: 'large',
          displayPriority: 1,
          layoutArea: 'main',
          slots: { city: '上海', date: '今天' },
          selectedTool: 'weather.getForecast',
          toolArgs: {},
          confidence: 0.7,
          requiresConfirmation: false
        }
      ],
      composition: { mode: 'single', layoutMode: 'single', reason: '' },
      needsCloudFallback: false
    },
    localOrchestratorTrace: { rawOutput: '{"items":[{"prefabId":"weather.action_advice"}]}' },
    validatorTrace: { errors: [], repairs: [], fallbackRequired: false },
    cloudFallbackTrace: { attempted: false, used: false },
    toolBindings: [],
    toolResults: [],
    debug: {
      routeMarkdown: '',
      backend: 'node-llama-cpp',
      profile: 'qwen35_2b_orchestrator',
      model: 'Qwen3.5-2B-Q4_K_M.gguf',
      elapsedMs: 50000,
      rawOutput: '{"items":[{"prefabId":"weather.action_advice"}]}',
      extractedJson: '{"items":[{"prefabId":"weather.action_advice"}]}',
      normalizedFrom: 'model',
      candidates: [
        { prefabId: 'weather.action_advice', intentId: 'weather.action', title: 'Weather', description: '', score: 0.55, facetScore: 0.5, lexicalScore: 0.5, embeddingScore: 0.5, slotCoveragePrior: 0, matchedFacets: [], domainTags: [], taskTags: [], uiIntentTags: [], dataNeeds: [], requiredSlots: [], optionalSlots: [] }
      ],
      queryFacets: { domainTags: ['weather'], taskTags: [], uiIntentTags: [], entities: ['上海'] },
      embeddingStatus: 'enabled',
      skippedModel: false,
      retrievalElapsedMs: 10,
      modelElapsedMs: 49000,
      missingData: []
    },
    ...overrides
  } as PrefabGenerationResult;
}

describe('model screen normalizer', () => {
  it('produces a valid ModelScreenResult from a success result', () => {
    const screen = normalizePrefabResultToScreenResult(makeResult());
    expect(screen.status).toBe('success');
    expect(screen.primaryPrefabId).toBe('weather.action_advice');
    expect(screen.prefabIds).toEqual(['weather.action_advice']);
    expect(screen.selectedTools).toEqual(['weather.getForecast']);
    expect(screen.slots).toEqual({ city: '上海', date: '今天' });
    expect(screen.rawOutput).toContain('weather.action_advice');
  });

  it('derives status as parse_error when normalizedFrom is parse_repair', () => {
    const r = makeResult({ debug: { ...makeResult().debug, normalizedFrom: 'parse_repair' }, localOrchestratorTrace: { rawOutput: '', parseError: 'unterminated json' } });
    expect(deriveScreenStatus(r)).toBe('parse_error');
  });

  it('derives status as provider_error when GLM cloud trace errors with no plan', () => {
    const r = makeResult({
      orchestrationPlan: undefined,
      cloudFallbackTrace: { attempted: true, used: false, error: 'GLM 429 rate limit' }
    });
    expect(deriveScreenStatus(r)).toBe('provider_error');
  });

  it('derives status as validator_fallback when retriever_fallback', () => {
    const r = makeResult({ debug: { ...makeResult().debug, normalizedFrom: 'retriever_fallback' } });
    expect(deriveScreenStatus(r)).toBe('validator_fallback');
  });

  it('redacts sk-keys, GLM_API_KEY, OPENAI_API_KEY, Authorization, Bearer', () => {
    const dirty = 'token sk-1234567890abcdefg and GLM_API_KEY=xyz OPENAI_API_KEY=abc Bearer abc.def.ghi Authorization: Bearer secret';
    const clean = redactSecrets(dirty);
    expect(clean).not.toContain('sk-1234567890abcdefg');
    expect(clean).not.toContain('GLM_API_KEY=xyz');
    expect(clean).not.toContain('OPENAI_API_KEY=abc');
    expect(clean).not.toContain('Bearer abc.def.ghi');
    expect(clean).not.toContain('Authorization: Bearer secret');
    expect(clean).toContain('[REDACTED');
  });

  it('redacts secrets embedded in rawOutput / extractedJson of a normalized result', () => {
    const r = makeResult({
      debug: {
        ...makeResult().debug,
        rawOutput: 'leaked sk-abcdefghijklmnop1234 in echo',
        extractedJson: 'token GLM_API_KEY=secretvalue'
      }
    });
    const screen = normalizePrefabResultToScreenResult(r);
    expect(screen.rawOutput).not.toContain('sk-abcdefghijklmnop1234');
    expect(screen.extractedJson).not.toContain('GLM_API_KEY=secretvalue');
  });

  it('accepts a full ModelScreenRecord built from two screens', () => {
    const qwen = normalizePrefabResultToScreenResult(makeResult(), { gateDecision: { passed: true } });
    const glm = normalizePrefabResultToScreenResult(makeResult(), { teacherTrace: { subIntents: ['weather'] } });
    const qwenPred = toTrainingPrediction(qwen, 'single');
    const glmPred = toTrainingPrediction(glm, 'single');
    const record = {
      version: 'model-screen.0.1' as const,
      id: 'test',
      timestamp: new Date().toISOString(),
      prompt: '上海今天需要带伞吗',
      qwenScreen: qwen,
      glmScreen: glm,
      comparison: { samePrimaryPrefab: true, sameSelectedTools: true, sameSlotKeys: true, sameContentFieldIds: true, disagreementLabels: [] },
      templateGap: { gapType: 'none' as const, suggestedPrefabId: null, fallbackPrefabId: null, confidence: 0, evidence: [] },
      trainingTarget: buildTrainingTarget({
        prompt: '上海今天需要带伞吗',
        inputManifestSummary: 'weather.action_advice;time.countdown_card',
        qwenScreen: qwen,
        glmScreen: glm,
        qwenPrediction: qwenPred,
        glmTeacherPrediction: glmPred,
        labels: []
      })
    };
    expect(() => modelScreenRecordSchema.parse(record)).not.toThrow();
  });

  it('training target prefers GLM teacher when valid and models agree (deterministic)', () => {
    const qwen = normalizePrefabResultToScreenResult(makeResult());
    const glm = normalizePrefabResultToScreenResult(makeResult());
    const target = buildTrainingTarget({
      prompt: 'p',
      inputManifestSummary: 'm',
      qwenScreen: qwen,
      glmScreen: glm,
      qwenPrediction: toTrainingPrediction(qwen, 'single'),
      glmTeacherPrediction: toTrainingPrediction(glm, 'single'),
      labels: []
    });
    expect(target.targetSource).toBe('deterministic');
  });

  it('training target is human_needed when both screens failed', () => {
    const qwen = normalizePrefabResultToScreenResult(makeResult({ debug: { ...makeResult().debug, normalizedFrom: 'parse_repair' }, localOrchestratorTrace: { rawOutput: '', parseError: 'x' } }));
    const glm = normalizePrefabResultToScreenResult(makeResult({ orchestrationPlan: undefined, cloudFallbackTrace: { attempted: true, used: false, error: '429' } }));
    const target = buildTrainingTarget({
      prompt: 'p',
      inputManifestSummary: 'm',
      qwenScreen: qwen,
      glmScreen: glm,
      qwenPrediction: toTrainingPrediction(qwen, 'single'),
      glmTeacherPrediction: toTrainingPrediction(glm, 'single'),
      labels: []
    });
    expect(target.targetSource).toBe('human_needed');
  });
});
