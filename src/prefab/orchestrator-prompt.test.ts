import { describe, expect, it } from 'vitest';
import { buildOrchestratorSystemPrompt, type PrefabCandidate } from './prefab-engine';

describe('Qwen3.5 orchestrator prompt', () => {
  it('keeps a six-candidate local manifest under 1800 characters', () => {
    const candidates = Array.from({ length: 6 }, (_, index): PrefabCandidate => ({
      prefabId: index === 0 ? 'weather.action_advice' : `candidate.${index}`,
      intentId: `intent.${index}`,
      title: `候选${index}`,
      description: '用于展示领域信息、收集缺失字段并绑定一个允许的本地工具。',
      score: 0.8 - index * 0.05,
      facetScore: 0.7,
      lexicalScore: 0.6,
      embeddingScore: 0.5,
      slotCoveragePrior: 0.4,
      matchedFacets: ['weather', 'query'],
      domainTags: ['weather'],
      taskTags: ['query'],
      uiIntentTags: ['dashboard'],
      dataNeeds: ['provider'],
      requiredSlots: ['city'],
      optionalSlots: ['date', 'unit']
    }));

    const prompt = buildOrchestratorSystemPrompt(candidates, false, '上海今天需要带伞吗');
    expect(prompt.length).toBeLessThanOrEqual(1800);
    expect(prompt).toContain('weather.action_advice');
    expect(prompt).toContain('items');
    expect(prompt).toContain('allowedTools');
  });
});
