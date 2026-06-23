import { beforeEach, describe, expect, it, vi } from 'vitest';

const { generatePrefab } = vi.hoisted(() => ({ generatePrefab: vi.fn() }));

vi.mock('../prefab/prefab-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../prefab/prefab-engine')>();
  return { ...actual, generatePrefab };
});

import { generateQwenOrchestratorLocal } from './qwen-orchestrator';

describe('local orchestrator model migration', () => {
  beforeEach(() => {
    generatePrefab.mockReset();
    generatePrefab.mockResolvedValue(localResult());
  });

  it('passes the requested Qwen3.5 profile through and disables hidden cloud fallback', async () => {
    await generateQwenOrchestratorLocal({ id: 'profile', prompt: '上海今天带伞吗', profile: 'qwen35_2b_orchestrator' });

    expect(generatePrefab).toHaveBeenCalledWith(
      expect.objectContaining({ profile: 'qwen35_2b_orchestrator' }),
      expect.objectContaining({ profileName: 'qwen35_2b_orchestrator', allowCloudFallback: false })
    );
  });
});

function localResult() {
  return {
    id: 'profile',
    prompt: '上海今天带伞吗',
    plan: { version: 'prefab.0.1', intentId: 'weather.action', prefabId: 'weather.action_advice', bundleId: 'single_card', confidence: 0.8, slots: { city: '上海' }, dataHints: {} },
    props: {},
    orchestrationPlan: { version: 'orchestration.0.1', intentSummary: '天气', items: [], composition: { mode: 'single', layoutMode: 'single', reason: '' }, needsCloudFallback: false },
    validatorTrace: { errors: [], repairs: [], fallbackRequired: false },
    debug: { profile: 'qwen35_2b_orchestrator', model: 'Qwen3.5-2B-Q4_K_M.gguf', elapsedMs: 1, rawOutput: '{}', normalizedFrom: 'model', candidates: [], queryFacets: { domainTags: [], taskTags: [], uiIntentTags: [], entities: [] }, embeddingStatus: 'disabled', skippedModel: false, retrievalElapsedMs: 0, modelElapsedMs: 1, missingData: [], routeMarkdown: '' }
  };
}
