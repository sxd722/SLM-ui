import { z } from 'zod';
import type { GeneratedA2UICase, RuntimeUsage } from '../inference/types';
import { generateA2UI } from '../inference/generator';
import { generatePrefab, type PrefabGenerationResult } from '../prefab/prefab-engine';
import { generateStructure, type UIStructureGenerationResult } from '../structure/structure-engine';
import type { GenerationMetrics } from '../arkui/arkui-engine';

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
  const qwenLocalResult = await generatePrefab(
    {
      id: request.id,
      prompt: request.prompt,
      profile: 'qwen05b_orchestrator'
    },
    {
      configPath: options.configPath,
      profileName: 'qwen05b_orchestrator',
      orchestrator: 'local-0.5b',
      teacherTrace: false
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
  const semanticPromise =
    request.selectedRoute === 'glm_semantic'
      ? generatePrefab(
          {
            id: `${request.id}.glm-semantic`,
            prompt: request.prompt,
            profile: 'glm51_orchestrator'
          },
          {
            configPath: options.configPath,
            profileName: 'glm51_orchestrator',
            orchestrator: 'glm51',
            teacherTrace: false
          }
        )
      : undefined;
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
    { configPath: options.configPath, repairAttempts: 0 }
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
        teacherTrace: false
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
      { configPath: options.configPath, repairAttempts: 0 }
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

function decideGate(result: PrefabGenerationResult, prompt: string): QwenGateDecision {
  const items = result.orchestrationPlan?.items ?? [];
  const avgConfidence = items.length
    ? items.reduce((sum, item) => sum + item.confidence, 0) / items.length
    : result.plan.confidence;
  const topScores = result.debug.candidates.slice(0, 2).map((item) => item.score);
  const margin = topScores.length >= 2 ? topScores[0] - topScores[1] : topScores[0] ?? 0;
  const confidence = {
    intent: clamp(avgConfidence),
    route: clamp(Math.max(result.plan.confidence, topScores[0] ?? 0)),
    slots: clamp(slotCoverage(items)),
    overall: clamp((avgConfidence + result.plan.confidence + (topScores[0] ?? 0) + slotCoverage(items)) / 4)
  };
  const risky = isRisky(prompt);
  const checks = [
    {
      name: 'json_and_model',
      passed: result.debug.normalizedFrom === 'model' && !result.localOrchestratorTrace?.parseError,
      detail: result.localOrchestratorTrace?.parseError ?? result.debug.normalizedFrom
    },
    {
      name: 'confidence',
      passed: confidence.overall >= 0.68 && confidence.intent >= 0.65 && confidence.route >= 0.65 && confidence.slots >= 0.6,
      detail: JSON.stringify(confidence)
    },
    {
      name: 'retrieval_margin',
      passed: margin >= 0.12,
      detail: String(Number.isFinite(margin) ? margin.toFixed(3) : margin)
    },
    {
      name: 'validator',
      passed: !(result.validatorTrace?.fallbackRequired) && (result.validatorTrace?.errors.length ?? 0) === 0,
      detail: result.validatorTrace?.fallbackReason ?? 'ok'
    },
    {
      name: 'risk_confirmation',
      passed: !risky || items.every((item) => item.requiresConfirmation),
      detail: risky ? 'risky prompt requires all items confirmation' : 'not risky'
    },
    {
      name: 'not_open_ended',
      passed: !isOpenEnded(prompt),
      detail: isOpenEnded(prompt) ? 'open-ended prompt' : 'bounded task'
    }
  ];
  const passed = checks.every((item) => item.passed);
  return {
    passed,
    reason: passed ? 'qwen_high_confidence_direct' : checks.find((item) => !item.passed)?.name ?? 'unknown',
    route: passed ? 'local_semantic' : isOpenEnded(prompt) ? 'glm_structure' : 'glm_semantic',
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
