import { z } from 'zod';
import type { GeneratedA2UICase, RuntimeUsage } from '../inference/types';
import { generateA2UI } from '../inference/generator';
import { generatePrefab, allowedToolsForPrefab, appendRunTrace, type PrefabGenerationResult } from '../prefab/prefab-engine';
import { generateStructure, type UIStructureGenerationResult } from '../structure/structure-engine';
import type { GenerationMetrics } from '../arkui/arkui-engine';
import { resolveLocalOrchestratorProfile } from '../inference/local-profile';

export interface QwenGateDecision {
  passed: boolean;
  reason: string;
  route: 'local_semantic' | 'glm_semantic' | 'glm_structure' | 'clarify';
  confidence: {
    intent: number;
    route: number;
    slots: number;
    overall: number;
  };
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}

export interface QwenOrchestratorCompareResult {
  id: string;
  prompt: string;
  qwenLocalResult: PrefabGenerationResult;
  gateDecision: QwenGateDecision;
  selectedRoute: QwenGateDecision['route'];
  selectedResult: 'qwen_local' | 'glm_semantic' | 'glm_structure';
  glmSemanticResult?: PrefabGenerationResult;
  glmStructureResult?: UIStructureGenerationResult;
  glmA2UIBaseline?: GeneratedA2UICase;
  fallbackErrors?: {
    glmSemantic?: string;
    glmStructure?: string;
    glmA2UI?: string;
  };
  comparison: {
    qwen: GenerationMetrics;
    glmSemantic?: GenerationMetrics;
    glmStructure?: GenerationMetrics;
    glmA2UI?: GenerationMetrics;
  };
}

export interface QwenOrchestratorFallbackResult {
  id: string;
  prompt: string;
  selectedRoute: Extract<QwenGateDecision['route'], 'glm_semantic' | 'glm_structure'>;
  selectedResult: 'glm_semantic' | 'glm_structure';
  glmSemanticResult?: PrefabGenerationResult;
  glmStructureResult?: UIStructureGenerationResult;
  glmA2UIBaseline?: GeneratedA2UICase;
  fallbackErrors?: {
    glmSemantic?: string;
    glmStructure?: string;
    glmA2UI?: string;
  };
  comparison: {
    glmSemantic?: GenerationMetrics;
    glmStructure?: GenerationMetrics;
    glmA2UI?: GenerationMetrics;
  };
}

export const qwenOrchestratorRequestSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  profile: z.string().optional(),
  includeBaselines: z.boolean().optional()
});

export const qwenOrchestratorFallbackRequestSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  selectedRoute: z.enum(['glm_semantic', 'glm_structure']),
  includeA2UIBaseline: z.boolean().optional()
});

export async function generateQwenOrchestratorLocal(
  request: { id: string; prompt: string; profile?: string },
  options: { configPath?: string } = {}
): Promise<QwenOrchestratorCompareResult> {
  const localProfile = resolveLocalOrchestratorProfile(request.profile);
  const qwenLocalResult = await generatePrefab(
    {
      id: request.id,
      prompt: request.prompt,
      profile: localProfile
    },
    {
      configPath: options.configPath,
      profileName: localProfile,
      orchestrator: 'local-0.5b',
      teacherTrace: false,
      allowCloudFallback: false
    }
  );
  const gateDecision = decideGate(qwenLocalResult, request.prompt);
  const selectedRoute = gateDecision.passed ? 'local_semantic' : chooseFallbackRoute(request.prompt);
  return {
    id: request.id,
    prompt: request.prompt,
    qwenLocalResult,
    gateDecision,
    selectedRoute,
    selectedResult: 'qwen_local',
    comparison: {
      qwen: metricsFromPrefab(qwenLocalResult, gateDecision.passed ? 'local direct' : gateDecision.reason)
    }
  };
}

export async function generateQwenOrchestratorFallback(
  request: {
    id: string;
    prompt: string;
    selectedRoute: Extract<QwenGateDecision['route'], 'glm_semantic' | 'glm_structure'>;
    includeA2UIBaseline?: boolean;
  },
  options: { configPath?: string } = {}
): Promise<QwenOrchestratorFallbackResult> {
  // GLM semantic now runs UNCONDITIONALLY with the full registry — no pre-classification,
  // no top-K retrieval. GLM sees all 35 prefabs and picks/composes freely.
  const semanticPromise = generatePrefab(
    {
      id: `${request.id}.glm-semantic`,
      prompt: request.prompt,
      profile: 'glm51_orchestrator'
    },
    {
      configPath: options.configPath,
      profileName: 'glm51_orchestrator',
      orchestrator: 'glm51',
      teacherTrace: false,
      fullRegistry: true
    }
  );
  const structurePromise = generateStructure(
    {
      id: `${request.id}.glm-structure`,
      prompt: request.prompt,
      profile: 'glm51_api'
    },
    { configPath: options.configPath, profileName: 'glm51_api' }
  );
  const a2uiPromise = generateA2UI(
    {
      id: `${request.id}.glm-a2ui`,
      prompt: request.prompt,
      profile: 'glm51_api'
    },
    { configPath: options.configPath, repairAttempts: 1 }
  );

  const [semanticSettled, structureSettled, a2uiSettled] = await Promise.allSettled([
    semanticPromise,
    structurePromise,
    a2uiPromise
  ]);
  const glmSemanticResult = valueIfFulfilled(semanticSettled);
  const glmStructureResult = valueIfFulfilled(structureSettled);
  const glmA2UIBaseline = valueIfFulfilled(a2uiSettled);
  const fallbackErrors = {
    glmSemantic: errorIfRejected(semanticSettled),
    glmStructure: errorIfRejected(structureSettled),
    glmA2UI: errorIfRejected(a2uiSettled)
  };
  // Capture GLM structure + a2ui baseline traces for future training data (fire-and-forget).
  const traceTs = new Date().toISOString();
  if (glmStructureResult) {
    void appendRunTrace('glm-structure.jsonl', {
      timestamp: traceTs,
      prompt: request.prompt,
      profile: glmStructureResult.profile,
      rawOutput: glmStructureResult.rawOutput,
      structurePlan: glmStructureResult.structurePlan,
      validationTrace: glmStructureResult.validationTrace,
      usage: glmStructureResult.usage,
      modelElapsedMs: glmStructureResult.modelElapsedMs
    }).catch(() => undefined);
  }
  if (glmA2UIBaseline) {
    void appendRunTrace('glm-a2ui.jsonl', {
      timestamp: traceTs,
      prompt: request.prompt,
      a2ui: glmA2UIBaseline.a2ui,
      generationError: glmA2UIBaseline.generationError,
      rawOutput: glmA2UIBaseline.rawOutput,
      validation: glmA2UIBaseline.validation,
      generation: glmA2UIBaseline.generation
    }).catch(() => undefined);
  }
  const comparison = {
    glmSemantic: glmSemanticResult
      ? metricsFromPrefab(glmSemanticResult, 'fallback semantic')
      : request.selectedRoute === 'glm_semantic'
        ? errorMetrics('glm51_orchestrator', fallbackErrors.glmSemantic)
        : errorMetrics('glm51_orchestrator', 'skipped to save time/tokens'),
    glmStructure: glmStructureResult
      ? metricsFromStructure(glmStructureResult)
      : errorMetrics('glm51_api', fallbackErrors.glmStructure),
    glmA2UI: glmA2UIBaseline
      ? metricsFromA2UI(glmA2UIBaseline)
      : errorMetrics('glm51_api', fallbackErrors.glmA2UI)
  };
  return {
    id: request.id,
    prompt: request.prompt,
    selectedRoute: request.selectedRoute,
    selectedResult: request.selectedRoute,
    glmSemanticResult,
    glmStructureResult,
    glmA2UIBaseline,
    fallbackErrors,
    comparison
  };
}

export async function generateQwenOrchestratorCompare(
  request: { id: string; prompt: string; profile?: string },
  options: { configPath?: string; includeBaselines?: boolean } = {}
): Promise<QwenOrchestratorCompareResult> {
  const local = await generateQwenOrchestratorLocal(request, { configPath: options.configPath });
  if (local.gateDecision.passed && !options.includeBaselines) {
    return local;
  }

  if (!options.includeBaselines) {
    const fallback = await generateQwenOrchestratorFallback(
      {
        id: request.id,
        prompt: request.prompt,
        selectedRoute: local.selectedRoute === 'glm_structure' ? 'glm_structure' : 'glm_semantic'
      },
      { configPath: options.configPath }
    );
    return mergeLocalAndFallback(local, fallback);
  }

  const [semanticSettled, structureSettled, a2uiSettled] = await Promise.allSettled([
    generatePrefab(
      {
        id: `${request.id}.glm-semantic`,
        prompt: request.prompt,
        profile: 'glm51_orchestrator'
      },
      {
        configPath: options.configPath,
        profileName: 'glm51_orchestrator',
        orchestrator: 'glm51',
        teacherTrace: false,
        fullRegistry: true
      }
    ),
    generateStructure(
      {
        id: `${request.id}.glm-structure`,
        prompt: request.prompt,
        profile: 'glm51_api'
      },
      { configPath: options.configPath, profileName: 'glm51_api' }
    ),
    generateA2UI(
      {
        id: `${request.id}.glm-a2ui`,
        prompt: request.prompt,
        profile: 'glm51_api'
      },
      { configPath: options.configPath, repairAttempts: 1 }
    )
  ]);

  const glmSemanticResult = valueIfFulfilled(semanticSettled);
  const glmStructureResult = valueIfFulfilled(structureSettled);
  const glmA2UIBaseline = valueIfFulfilled(a2uiSettled);
  const fallbackErrors = {
    glmSemantic: errorIfRejected(semanticSettled),
    glmStructure: errorIfRejected(structureSettled),
    glmA2UI: errorIfRejected(a2uiSettled)
  };
  const selectedResult = chooseFallbackRoute(request.prompt, glmSemanticResult, glmStructureResult);
  return {
    ...local,
    selectedRoute: selectedResult === 'glm_structure' ? 'glm_structure' : 'glm_semantic',
    selectedResult,
    glmSemanticResult,
    glmStructureResult,
    glmA2UIBaseline,
    fallbackErrors,
    comparison: {
      qwen: local.comparison.qwen,
      glmSemantic: glmSemanticResult ? metricsFromPrefab(glmSemanticResult, 'fallback semantic') : errorMetrics('glm51_orchestrator', fallbackErrors.glmSemantic),
      glmStructure: glmStructureResult ? metricsFromStructure(glmStructureResult) : errorMetrics('glm51_api', fallbackErrors.glmStructure),
      glmA2UI: glmA2UIBaseline ? metricsFromA2UI(glmA2UIBaseline) : errorMetrics('glm51_api', fallbackErrors.glmA2UI)
    }
  };
}

function mergeLocalAndFallback(
  local: QwenOrchestratorCompareResult,
  fallback: QwenOrchestratorFallbackResult
): QwenOrchestratorCompareResult {
  return {
    ...local,
    selectedRoute: fallback.selectedRoute,
    selectedResult: fallback.selectedResult,
    glmSemanticResult: fallback.glmSemanticResult,
    glmStructureResult: fallback.glmStructureResult,
    glmA2UIBaseline: fallback.glmA2UIBaseline,
    fallbackErrors: fallback.fallbackErrors,
    comparison: {
      qwen: local.comparison.qwen,
      glmSemantic: fallback.comparison.glmSemantic,
      glmStructure: fallback.comparison.glmStructure,
      glmA2UI: fallback.comparison.glmA2UI
    }
  };
}

/**
 * Decide whether the local 0.5B orchestrator result is good enough to render
 * directly without a GLM fallback.
 *
 * Recalibrated per the handoff spec: the model's self-reported confidence is a
 * weak feature and must NOT have a veto. The pass decision is driven by a
 * calibrated combination of (a) a valid, non-fallback local result, (b) a clean
 * validator, (c) a specialized top-1 that clears the route threshold with a
 * healthy retrieval margin, (d) acceptable slot coverage, (e) a legal tool
 * binding, (f) a bounded (non-open-ended) task, and (g) no unguarded risky
 * execution.
 *
 * Both the full 0.5B model path and the retriever fast-path are trusted local
 * sources; only parse-repair and retriever-fallback are treated as weak.
 */
export function decideGate(result: PrefabGenerationResult, prompt: string): QwenGateDecision {
  const items = result.orchestrationPlan?.items ?? [];
  const avgConfidence = items.length
    ? items.reduce((sum, item) => sum + item.confidence, 0) / items.length
    : result.plan.confidence;
  const topScores = result.debug.candidates.slice(0, 2).map((item) => item.score);
  const margin = topScores.length >= 2 ? topScores[0] - topScores[1] : topScores[0] ?? 0;
  const top1Score = topScores[0] ?? 0;
  // Model confidence is kept as a weak, non-vetoing signal for reporting.
  const confidence = {
    intent: clamp(avgConfidence),
    route: clamp(Math.max(result.plan.confidence, top1Score)),
    slots: clamp(slotCoverage(items)),
    overall: clamp((avgConfidence + result.plan.confidence + top1Score + slotCoverage(items)) / 4)
  };

  const risky = isRisky(prompt);
  const openEnded = isOpenEnded(prompt);

  // A "trusted" local source: full model run, or a strong retriever fast-path.
  // parse_repair / retriever_fallback are NOT trusted (degraded paths).
  const trustedSource = result.debug.normalizedFrom === 'model' || result.debug.normalizedFrom === 'retriever_fast_path';
  const hasParseError = Boolean(result.localOrchestratorTrace?.parseError);

  // The primary item's prefab must appear among the retriever candidates — i.e.
  // the model did not hallucinate a prefab outside the candidate set — and the
  // selected tool must be a legal binding for that prefab (verified against the
  // prefab's actual allowed-tools list, not just a loose "not generic" check).
  const candidateIds = new Set(result.debug.candidates.map((item) => item.prefabId));
  const primary = items[0];
  const primaryInCandidates = primary ? candidateIds.has(primary.prefabId) : false;
  const primaryIsGeneric = primary ? primary.prefabId.startsWith('generic.') : true;
  const toolBindingLegal = primary ? allowedToolsForPrefab(primary.prefabId).includes(primary.selectedTool) : false;

  // Calibrated route threshold. Generic primary needs a higher bar; a
  // specialized primary can pass at a lower score because the specialized
  // template + validator already constrain the output.
  const routeThreshold = primaryIsGeneric ? 0.55 : 0.30;
  const specializedTop1Score = !primaryIsGeneric && primaryInCandidates ? Math.max(top1Score, primary.confidence) : top1Score;

  const checks = [
    {
      name: 'local_result_valid',
      passed: trustedSource && !hasParseError && items.length > 0,
      detail: hasParseError ? (result.localOrchestratorTrace?.parseError ?? 'parse_error') : result.debug.normalizedFrom
    },
    {
      name: 'validator',
      passed: !(result.validatorTrace?.fallbackRequired) && (result.validatorTrace?.errors.length ?? 0) === 0,
      detail: result.validatorTrace?.fallbackReason ?? 'ok'
    },
    {
      name: 'specialized_top1_score',
      passed: primaryInCandidates && !primaryIsGeneric && specializedTop1Score >= routeThreshold,
      detail: `primary=${primary?.prefabId ?? 'none'} top1=${top1Score.toFixed(3)} threshold=${routeThreshold}`
    },
    {
      name: 'retrieval_margin',
      passed: margin >= 0.06,
      detail: String(Number.isFinite(margin) ? margin.toFixed(3) : margin)
    },
    {
      name: 'slot_coverage',
      passed: confidence.slots >= 0.4,
      detail: confidence.slots.toFixed(3)
    },
    {
      name: 'tool_binding_legal',
      passed: toolBindingLegal,
      detail: primary ? `${primary.prefabId} -> ${primary.selectedTool}` : 'no primary'
    },
    {
      name: 'risk_confirmation',
      passed: !risky || items.every((item) => item.requiresConfirmation),
      detail: risky ? 'risky prompt requires all items confirmation' : 'not risky'
    },
    {
      name: 'not_open_ended',
      passed: !openEnded,
      detail: openEnded ? 'open-ended prompt' : 'bounded task'
    }
  ];
  const passed = checks.every((item) => item.passed);
  return {
    passed,
    reason: passed ? 'qwen_high_confidence_direct' : checks.find((item) => !item.passed)?.name ?? 'unknown',
    route: passed ? 'local_semantic' : openEnded ? 'glm_structure' : 'glm_semantic',
    confidence,
    checks
  };
}

function chooseFallbackRoute(
  prompt: string,
  semantic?: PrefabGenerationResult,
  structure?: UIStructureGenerationResult
): 'glm_semantic' | 'glm_structure' {
  if (/(打车|飞机|机场|航班|宾馆|酒店|出行|行程|工作台|仪表盘|多段|覆盖)/.test(prompt)) return 'glm_structure';
  if ((semantic?.orchestrationPlan?.items.length ?? 0) > 2) return 'glm_structure';
  if (structure?.structurePlan.uiPatternId === 'itinerary_flow' || structure?.structurePlan.uiPatternId === 'mixed_stack') return 'glm_structure';
  return 'glm_semantic';
}

function valueIfFulfilled<T>(result: PromiseSettledResult<T>): T | undefined {
  return result.status === 'fulfilled' ? result.value : undefined;
}

function errorIfRejected(result: PromiseSettledResult<unknown>): string | undefined {
  if (result.status === 'fulfilled') return undefined;
  return result.reason instanceof Error ? result.reason.message : String(result.reason);
}

function metricsFromPrefab(result: PrefabGenerationResult, status: string): GenerationMetrics {
  return {
    backend: result.debug.backend,
    model: result.debug.model,
    profile: result.debug.profile,
    modelElapsedMs: result.debug.modelElapsedMs,
    totalElapsedMs: result.debug.elapsedMs,
    usage: result.debug.usage ?? estimateUsageFromText(result.debug.rawOutput),
    valid: !(result.validatorTrace?.fallbackRequired),
    status
  };
}

function metricsFromStructure(result: UIStructureGenerationResult): GenerationMetrics {
  return {
    backend: result.backend,
    model: result.model,
    profile: result.profile,
    modelElapsedMs: result.modelElapsedMs,
    totalElapsedMs: result.elapsedMs,
    usage: result.usage,
    valid: result.validationTrace.valid,
    status: result.structurePlan.uiPatternId
  };
}

function metricsFromA2UI(result: GeneratedA2UICase): GenerationMetrics {
  const output = result.rawOutput ?? result.generationTrace?.rawOutput ?? '';
  return {
    backend: result.generationTrace?.backend,
    model: result.generator?.model ?? 'glm-5.1',
    profile: result.generator?.profile ?? 'glm51_api',
    modelElapsedMs: result.generator?.elapsedMs ?? 0,
    totalElapsedMs: result.generator?.elapsedMs ?? 0,
    usage: estimateUsageFromText(output),
    valid: result.validation?.valid ?? false,
    status: result.validation?.valid ? 'valid' : result.generationError ?? 'invalid'
  };
}

function errorMetrics(profile: string, error?: string): GenerationMetrics {
  const status = error?.startsWith('skipped') ? error : error ? `error: ${error}` : 'skipped';
  return {
    profile,
    model: profile,
    modelElapsedMs: 0,
    totalElapsedMs: 0,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: true },
    valid: false,
    status
  };
}

function estimateUsageFromText(text: string): RuntimeUsage {
  const completionTokens = Math.max(1, Math.ceil(text.length / 4));
  return {
    promptTokens: 0,
    completionTokens,
    totalTokens: completionTokens,
    estimated: true
  };
}

function slotCoverage(items: NonNullable<PrefabGenerationResult['orchestrationPlan']>['items']): number {
  if (items.length === 0) return 0;
  const scores = items.map((item) => {
    const values = Object.values(item.slots ?? {});
    if (values.length === 0) return 0.55;
    return values.filter(Boolean).length / values.length;
  });
  return scores.reduce((sum, item) => sum + item, 0) / scores.length;
}

function isRisky(prompt: string): boolean {
  return /(付款|支付|发短信|发送|打车|叫车|空调|灯|设备|控制|下单|订票)/.test(prompt);
}

function isOpenEnded(prompt: string): boolean {
  return /(设计|工作台|动态|完整|系统|平台|运营|销售主管|随便|自由|开放)/.test(prompt);
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
