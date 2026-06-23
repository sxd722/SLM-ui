import { mkdir, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { generatePrefab, type PrefabGenerationResult } from '../prefab/prefab-engine';
import { decideGate } from '../orchestrator/qwen-orchestrator';
import {
  normalizePrefabResultToScreenResult,
  toTrainingPrediction,
  buildTrainingTarget,
  deriveScreenStatus
} from './model-screen-normalizer';
import { compareModelScreens, detectTemplateGap } from './model-screen-comparator';
import {
  modelScreenRecordSchema,
  type ModelScreenRecord,
  type ModelScreenResult,
  type ModelScreenRequest
} from './model-screen-types';

export const DEFAULT_QWEN_PROFILE = 'qwen35_2b_orchestrator';
export const DEFAULT_GLM_PROFILE = 'glm51_orchestrator';
const SCREENS_DIR = path.resolve(process.cwd(), 'data', 'model-screens');

export interface GenerateModelScreenOptions {
  configPath?: string;
  /** Append records to data/model-screens/*.jsonl. Default true. */
  persist?: boolean;
  /** Run the Qwen (local) screen. Default true. When false, the Qwen screen is
   * synthesized as a skipped provider_error and no local model is invoked —
   * used by --qwen-only=false / --glm-only batch modes. */
  runQwen?: boolean;
  /** Run the GLM (cloud) screen. Default true. */
  runGlm?: boolean;
}

export interface GenerateModelScreenResponse {
  record: ModelScreenRecord;
  persistedPaths: string[];
  errors: string[];
}

/** Build a minimal ModelScreenResult for a failed generation (no real result). */
function errorScreen(
  result: PrefabGenerationResult | undefined,
  error: unknown,
  profile: string,
  model: string
): ModelScreenResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    status: result ? deriveScreenStatus(result) === 'success' ? 'provider_error' : deriveScreenStatus(result) : 'provider_error',
    profile,
    model,
    backend: result?.debug.backend,
    elapsedMs: result?.debug.elapsedMs ?? 0,
    modelElapsedMs: result?.debug.modelElapsedMs ?? 0,
    usage: result?.debug.usage as Record<string, unknown> | undefined,
    intentSummary: result?.prompt?.slice(0, 80) ?? '',
    primaryPrefabId: result?.orchestrationPlan?.items?.[0]?.prefabId ?? null,
    prefabIds: result?.orchestrationPlan?.items?.map((i) => i.prefabId) ?? [],
    selectedTools: result?.orchestrationPlan?.items?.map((i) => i.selectedTool) ?? [],
    slots: {},
    contentFieldIds: [],
    normalizedFrom: result?.debug.normalizedFrom ?? 'retriever_fallback',
    validatorTrace: result?.validatorTrace,
    rawOutput: result?.debug.rawOutput ?? '',
    extractedJson: result?.debug.extractedJson,
    topCandidates: (result?.debug.candidates ?? []).slice(0, 6).map((c) => ({ prefabId: c.prefabId, score: Number(c.score.toFixed(3)) })),
    queryFacets: result?.debug.queryFacets as unknown as Record<string, unknown> | undefined
  };
}

/**
 * Run both Qwen (2B local orchestrator) and GLM-5.1 (full-registry semantic)
 * on the same prompt in parallel, then derive a deterministic comparison,
 * template-gap signal and training target. Either model failing must not break
 * the other screen — Promise.allSettled preserves both results.
 *
 * This is a bypass observation/data-collection layer: it does NOT change the
 * final UI route selection. Records are persisted to
 * data/model-screens/{model-screen-records,training-targets}.jsonl.
 */
export async function generateModelScreen(
  request: ModelScreenRequest,
  options: GenerateModelScreenOptions = {}
): Promise<GenerateModelScreenResponse> {
  const qwenProfile = request.qwenProfile ?? DEFAULT_QWEN_PROFILE;
  const glmProfile = request.glmProfile ?? DEFAULT_GLM_PROFILE;
  const persist = options.persist ?? true;
  const runQwen = options.runQwen ?? true;
  const runGlm = options.runGlm ?? true;
  const errors: string[] = [];

  const [qwenSettled, glmSettled] = await Promise.allSettled([
    runQwen
      ? generatePrefab(
          { id: request.id, prompt: request.prompt, profile: qwenProfile },
          { configPath: options.configPath, profileName: qwenProfile, orchestrator: 'local-0.5b', allowCloudFallback: false, teacherTrace: false }
        )
      : Promise.reject(new Error('qwen screen skipped (runQwen=false)')),
    runGlm
      ? generatePrefab(
          { id: `${request.id}.glm-screen`, prompt: request.prompt, profile: glmProfile },
          { configPath: options.configPath, profileName: glmProfile, orchestrator: 'glm51', fullRegistry: true, teacherTrace: true }
        )
      : Promise.reject(new Error('glm screen skipped (runGlm=false)'))
  ]);

  // Qwen screen (carries gateDecision).
  let qwenScreen: ModelScreenResult;
  if (qwenSettled.status === 'fulfilled') {
    const gate = decideGate(qwenSettled.value, request.prompt);
    qwenScreen = normalizePrefabResultToScreenResult(qwenSettled.value, { gateDecision: gate });
  } else {
    const reason = qwenSettled.reason instanceof Error ? qwenSettled.reason.message : String(qwenSettled.reason);
    // A deliberate skip (runQwen=false) is not an error to surface; a real
    // failure (model timeout/parse) is recorded for the batch errors log.
    if (!reason.includes('skipped (runQwen=false)')) errors.push(`qwen: ${reason}`);
    qwenScreen = errorScreen(undefined, qwenSettled.reason, qwenProfile, 'local');
  }

  // GLM screen (carries teacherTrace).
  let glmScreen: ModelScreenResult;
  if (glmSettled.status === 'fulfilled') {
    glmScreen = normalizePrefabResultToScreenResult(glmSettled.value, { teacherTrace: glmSettled.value.teacherTrace });
  } else {
    const reason = glmSettled.reason instanceof Error ? glmSettled.reason.message : String(glmSettled.reason);
    if (!reason.includes('skipped (runGlm=false)')) errors.push(`glm: ${reason}`);
    // GLM failures are expected (rate limit / no key) — degrade gracefully to a
    // provider_error screen and keep the Qwen result intact.
    glmScreen = errorScreen(undefined, glmSettled.reason, glmProfile, 'glm-5.1');
    glmScreen.status = 'provider_error';
  }

  const comparison = compareModelScreens(qwenScreen, glmScreen);
  const templateGap = detectTemplateGap(qwenScreen, glmScreen);
  const inputManifestSummary = qwenScreen.topCandidates.map((c) => c.prefabId).join(';') || '(none)';
  const qwenPrediction = toTrainingPrediction(qwenScreen, qwenScreen.prefabIds.length > 1 ? 'stack' : 'single');
  const glmTeacherPrediction = toTrainingPrediction(glmScreen, glmScreen.prefabIds.length > 1 ? 'stack' : 'single');
  const trainingTarget = buildTrainingTarget({
    prompt: request.prompt,
    inputManifestSummary,
    qwenScreen,
    glmScreen,
    qwenPrediction,
    glmTeacherPrediction,
    labels: [...comparison.disagreementLabels, templateGap.gapType === 'none' ? '' : templateGap.gapType].filter(Boolean)
  });

  const record: ModelScreenRecord = modelScreenRecordSchema.parse({
    version: 'model-screen.0.1',
    id: request.id,
    timestamp: new Date().toISOString(),
    prompt: request.prompt,
    qwenScreen,
    glmScreen,
    comparison,
    templateGap,
    trainingTarget
  });

  const persistedPaths: string[] = [];
  if (persist) {
    try {
      await mkdir(SCREENS_DIR, { recursive: true });
      const recordsPath = path.join(SCREENS_DIR, 'model-screen-records.jsonl');
      const targetsPath = path.join(SCREENS_DIR, 'training-targets.jsonl');
      await appendFile(recordsPath, `${JSON.stringify(record)}\n`, 'utf8');
      await appendFile(targetsPath, `${JSON.stringify(trainingTarget)}\n`, 'utf8');
      persistedPaths.push(recordsPath, targetsPath);
    } catch (persistError) {
      errors.push(`persist: ${persistError instanceof Error ? persistError.message : String(persistError)}`);
    }
  }

  return { record, persistedPaths, errors };
}
