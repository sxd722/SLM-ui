import { describe, expect, it } from 'vitest';
import { decideGate } from './qwen-orchestrator';
import type { PrefabCandidate, PrefabGenerationResult, PrefabRenderPlan, OrchestrationItem } from '../prefab/prefab-engine';

/**
 * Calibrated-gate unit tests (Task 3). Verifies that controlled, bounded scenes
 * (weather / alarm / dnd / media / sports) pass the local gate and avoid GLM
 * fallback, while open-ended, risky, generic-only, parse-repair and
 * hallucinated-tool results still fall back.
 */

function candidate(prefabId: string, score: number): PrefabCandidate {
  return {
    prefabId,
    intentId: prefabId,
    title: prefabId,
    description: '',
    score,
    facetScore: score,
    lexicalScore: score,
    embeddingScore: score,
    slotCoveragePrior: 0,
    matchedFacets: [],
    domainTags: [],
    taskTags: [],
    uiIntentTags: [],
    dataNeeds: ['user_context'],
    requiredSlots: [],
    optionalSlots: []
  };
}

function item(prefabId: string, selectedTool: string, confidence: number, slots: Record<string, string> = { a: '1' }): OrchestrationItem {
  return {
    prefabId,
    intentId: prefabId,
    role: 'primary',
    size: 'large',
    displayPriority: 1,
    layoutArea: 'main',
    slots,
    selectedTool: selectedTool as OrchestrationItem['selectedTool'],
    toolArgs: {},
    confidence,
    requiresConfirmation: false
  };
}

function buildResult(opts: {
  prompt: string;
  items: OrchestrationItem[];
  candidates: PrefabCandidate[];
  normalizedFrom: PrefabGenerationResult['debug']['normalizedFrom'];
  fallbackRequired?: boolean;
  validatorErrors?: string[];
  parseError?: string;
  planConfidence?: number;
}): PrefabGenerationResult {
  const plan: PrefabRenderPlan = {
    version: 'prefab.0.1',
    intentId: opts.items[0]?.intentId ?? 'x',
    prefabId: opts.items[0]?.prefabId ?? 'x',
    bundleId: 'single_card',
    confidence: opts.planConfidence ?? 0.7,
    slots: {},
    dataHints: { dataSource: 'user_context', riskLevel: 'low' }
  };
  return {
    id: 'test',
    prompt: opts.prompt,
    plan,
    props: {},
    orchestrationPlan: {
      version: 'orchestration.0.1',
      intentSummary: opts.prompt,
      items: opts.items,
      composition: { mode: 'single', layoutMode: 'single', reason: 'test' },
      needsCloudFallback: false
    },
    localOrchestratorTrace: { rawOutput: '', parseError: opts.parseError },
    validatorTrace: {
      errors: opts.validatorErrors ?? [],
      repairs: [],
      fallbackRequired: opts.fallbackRequired ?? false,
      fallbackReason: opts.fallbackRequired ? 'forced' : undefined
    },
    debug: {
      routeMarkdown: '',
      profile: 'qwen05b_orchestrator',
      model: 'qwen2.5-0.5b',
      elapsedMs: 1000,
      rawOutput: '',
      normalizedFrom: opts.normalizedFrom,
      candidates: opts.candidates,
      queryFacets: { domainTags: [], taskTags: [], uiIntentTags: [], entities: [] },
      embeddingStatus: 'disabled',
      skippedModel: false,
      retrievalElapsedMs: 0,
      modelElapsedMs: 0,
      missingData: []
    }
  };
}

describe('decideGate recalibration', () => {
  it('passes a clean weather scene on the local model path', () => {
    const result = buildResult({
      prompt: '上海今天带伞吗',
      items: [item('weather.action_advice', 'weather.getForecast', 0.5, { city: '上海' })],
      candidates: [candidate('weather.action_advice', 0.553), candidate('generic.timeline_card', 0.039)],
      normalizedFrom: 'model'
    });
    const gate = decideGate(result, '上海今天带伞吗');
    expect(gate.passed).toBe(true);
    expect(gate.route).toBe('local_semantic');
  });

  it('passes an alarm scene even with modest model confidence', () => {
    const result = buildResult({
      prompt: '明早7点叫我',
      items: [item('time.alarm_set', 'time.prepareAlarm', 0.45, { alarmTime: '07:00' })],
      candidates: [candidate('time.alarm_set', 0.567), candidate('time.countdown_card', 0)],
      normalizedFrom: 'model',
      planConfidence: 0.5
    });
    const gate = decideGate(result, '明早7点叫我');
    expect(gate.passed).toBe(true);
  });

  it('passes a dnd scene (model confidence is a weak, non-veto signal)', () => {
    const result = buildResult({
      prompt: '会议期间帮我开启1.5小时免打扰',
      items: [item('focus.dnd_session', 'focus.prepareDndSession', 0.4, { duration: '1.5' })],
      candidates: [candidate('focus.dnd_session', 0.5), candidate('care.proactive_message', 0.2)],
      normalizedFrom: 'model'
    });
    const gate = decideGate(result, '会议期间帮我开启1.5小时免打扰');
    expect(gate.passed).toBe(true);
  });

  it('passes a strong retriever fast-path (trusted source)', () => {
    const result = buildResult({
      prompt: 'AirPods连接后播放Blinding Lights',
      items: [item('media.headphone_music', 'media.preparePlayback', 0.665, { songName: 'Blinding Lights' })],
      candidates: [candidate('media.headphone_music', 0.665), candidate('home.iot_control', 0.239)],
      normalizedFrom: 'retriever_fast_path'
    });
    const gate = decideGate(result, 'AirPods连接后播放Blinding Lights');
    expect(gate.passed).toBe(true);
  });

  it('falls back when normalizedFrom is parse_repair (degraded path)', () => {
    const result = buildResult({
      prompt: '上海今天带伞吗',
      items: [item('weather.action_advice', 'weather.getForecast', 0.5, { city: '上海' })],
      candidates: [candidate('weather.action_advice', 0.553)],
      normalizedFrom: 'parse_repair',
      parseError: 'unterminated json'
    });
    const gate = decideGate(result, '上海今天带伞吗');
    expect(gate.passed).toBe(false);
    expect(gate.reason).toBe('local_result_valid');
  });

  it('falls back when validator forces fallback', () => {
    const result = buildResult({
      prompt: '上海今天带伞吗',
      items: [item('weather.action_advice', 'weather.getForecast', 0.5)],
      candidates: [candidate('weather.action_advice', 0.553)],
      normalizedFrom: 'model',
      fallbackRequired: true
    });
    const gate = decideGate(result, '上海今天带伞吗');
    expect(gate.passed).toBe(false);
    expect(gate.reason).toBe('validator');
  });

  it('falls back when the only candidate is generic (no specialized template)', () => {
    const result = buildResult({
      prompt: '随便设计一个东西',
      items: [item('generic.status_card', 'generic.prepareCard', 0.4)],
      candidates: [candidate('generic.status_card', 0.3)],
      normalizedFrom: 'model'
    });
    const gate = decideGate(result, '随便设计一个东西');
    expect(gate.passed).toBe(false);
  });

  it('falls back when the tool binding is illegal for the prefab (weather + focus tool)', () => {
    // weather.action_advice bound to focus.prepareDndSession must NOT pass:
    // the gate now verifies the tool is in the prefab's allowed-tools list,
    // not just that it differs from generic.prepareCard.
    const result = buildResult({
      prompt: '上海今天带伞吗',
      items: [item('weather.action_advice', 'focus.prepareDndSession', 0.7)],
      candidates: [candidate('weather.action_advice', 0.6), candidate('time.countdown_card', 0.1)],
      normalizedFrom: 'model'
    });
    const gate = decideGate(result, '上海今天带伞吗');
    expect(gate.passed).toBe(false);
    expect(gate.reason).toBe('tool_binding_legal');
  });

  it('falls back on open-ended prompts', () => {
    const result = buildResult({
      prompt: '设计一个完整的工作台',
      items: [item('weather.action_advice', 'weather.getForecast', 0.7)],
      candidates: [candidate('weather.action_advice', 0.6)],
      normalizedFrom: 'model'
    });
    const gate = decideGate(result, '设计一个完整的工作台');
    expect(gate.passed).toBe(false);
    expect(gate.route).toBe('glm_structure');
  });

  it('falls back when tool binding is the generic fallback tool', () => {
    const result = buildResult({
      prompt: '上海今天带伞吗',
      items: [item('weather.action_advice', 'generic.prepareCard', 0.5)],
      candidates: [candidate('weather.action_advice', 0.553)],
      normalizedFrom: 'model'
    });
    const gate = decideGate(result, '上海今天带伞吗');
    expect(gate.passed).toBe(false);
    expect(gate.reason).toBe('tool_binding_legal');
  });

  it('falls back when the primary prefab is not in the retriever candidates (hallucination)', () => {
    const result = buildResult({
      prompt: '上海今天带伞吗',
      items: [item('weather.action_advice', 'weather.getForecast', 0.5)],
      candidates: [candidate('generic.timeline_card', 0.4), candidate('time.countdown_card', 0.2)],
      normalizedFrom: 'model'
    });
    const gate = decideGate(result, '上海今天带伞吗');
    expect(gate.passed).toBe(false);
  });

  it('falls back when retrieval margin is too small (ambiguous candidates)', () => {
    const result = buildResult({
      prompt: '上海今天带伞吗',
      items: [item('weather.action_advice', 'weather.getForecast', 0.5)],
      candidates: [candidate('weather.action_advice', 0.4), candidate('weather.action_advice_alt', 0.39)],
      normalizedFrom: 'model'
    });
    const gate = decideGate(result, '上海今天带伞吗');
    expect(gate.passed).toBe(false);
    expect(gate.reason).toBe('retrieval_margin');
  });
});
