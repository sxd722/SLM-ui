import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { validateA2UI } from '../shared/a2ui-validation';
import type { A2UICase } from '../shared/a2ui-types';
import { extractFirstJsonObject, safeJsonParse } from './json-extractor';
import { normalizeA2UI } from './a2ui-normalizer';
import { buildRepairPrompt, buildUserPrompt, loadPromptTemplates } from './prompt-builder';
import {
  buildPlannerSystemPrompt,
  buildPlannerUserPrompt,
  compilePlanToA2UI,
  parsePlanFromOutput,
  selectFewshots
} from './a2ui-plan';
import {
  buildTaskCardSystemPrompt,
  buildTaskCardUserPrompt,
  compileTaskCardPlan,
  parseTaskCardPlan,
  selectTaskCardFewshots
} from './task-card';
import { loadModelConfig } from './config';
import { LlamaCppRuntime } from './llama-cpp-runtime';
import { OllamaRuntime } from './ollama-runtime';
import { OpenAICompatibleRuntime } from './openai-compatible-runtime';
import type { GeneratedA2UICase, GenerationAttempt, GenerationRequest, ModelConfig, ModelProfile } from './types';

export const promptInputSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  expected: z.record(z.unknown()).optional(),
  domainHint: z.string().optional(),
  complexity: z.enum(['simple', 'medium', 'complex']).optional(),
  styleHint: z.string().optional(),
  profile: z.string().optional()
});

const promptBatchSchema = z.array(promptInputSchema);

export async function generateA2UI(request: GenerationRequest, options: { configPath?: string; repairAttempts?: number } = {}): Promise<GeneratedA2UICase> {
  const config = await loadModelConfig(options.configPath);
  const profileName = request.profileName ?? request.profile ?? config.defaultProfile;
  const profile = config.profiles[profileName];
  if (!profile) {
    throw new Error(`unknown model profile: ${profileName}`);
  }

  const templates = await loadPromptTemplates(profile.systemPromptPath, profile.repairPromptPath);
  const runtime = createRuntime(profile);
  if (profile.generationMode === 'plan-compiler') {
    return generateA2UIWithPlanCompiler(request, profileName, profile, runtime);
  }
  if (profile.generationMode === 'task-card') {
    return generateA2UIWithTaskCard(request, profileName, profile, runtime);
  }
  const userPrompt = buildUserPrompt(request, profile);
  const repairAttempts = options.repairAttempts ?? 1;
  const startedAt = performance.now();
  const attempts: GenerationAttempt[] = [];

  let finalCase: A2UICase | null = null;
  let lastRaw = '';
  let lastBackend: string | undefined;
  let lastExtracted = '';
  let lastNormalizationApplied = false;
  let lastNormalizationReason = '';
  let lastErrors: string[] = [];

  for (let attempt = 1; attempt <= repairAttempts + 1; attempt += 1) {
    const response = await runtime.generate({
      systemPrompt: templates.systemPrompt,
      userPrompt: attempt === 1 ? userPrompt : buildRepairPrompt(templates.repairTemplate, {
        intent: request.prompt,
        errors: lastErrors,
        json: lastRaw
      }),
      profile
    });

    lastRaw = response.text;
    lastBackend = response.backend ?? backendFromRaw(response.raw);
    lastExtracted = '';
    lastNormalizationApplied = false;
    lastNormalizationReason = '';

    try {
      const extracted = extractFirstJsonObject(response.text);
      lastExtracted = extracted;
      const parsed = safeJsonParse<unknown>(extracted);
      const validation = validateA2UI(parsed);
      if (validation.valid) {
        finalCase = {
          id: request.id,
          intent: request.prompt,
          expected: request.expected,
          a2ui: parsed as A2UICase['a2ui'],
          generator: {
            profile: profileName,
            runtime: profile.runtime,
            model: profile.model,
            modelPath: profile.modelPath,
            endpoint: profile.endpoint,
            ctxSize: profile.ctxSize,
            threads: profile.threads,
            temperature: profile.temperature,
            topP: profile.topP,
            repeatPenalty: profile.repeatPenalty,
            maxTokens: profile.maxTokens,
            attempt,
            elapsedMs: Math.round(performance.now() - startedAt)
          },
          generationTrace: buildGenerationTrace({
            profileName,
            profile,
            backend: lastBackend,
            attempt,
            elapsedMs: Math.round(performance.now() - startedAt),
            systemPrompt: templates.systemPrompt,
            userPrompt: attempt === 1 ? userPrompt : buildRepairPrompt(templates.repairTemplate, {
              intent: request.prompt,
              errors: lastErrors,
              json: lastRaw
            }),
            rawOutput: response.text,
            extractedJson: extracted,
            validationErrors: [],
            normalizationApplied: false
          }),
          rawOutput: response.text,
          validation
        };
        attempts.push({ attempt, rawOutput: response.text, extractedJson: extracted, a2ui: parsed as A2UICase['a2ui'], errors: [], valid: true });
        break;
      }

      const normalized = normalizeA2UI(parsed, {
        intent: request.prompt,
        domainHint: request.domainHint,
        complexity: request.complexity,
        styleHint: request.styleHint
      });
      const normalizedValidation = validateA2UI(normalized);
      if (normalizedValidation.valid) {
        lastNormalizationApplied = true;
        lastNormalizationReason = normalizationReason(validation.errors, parsed);
        finalCase = {
          id: request.id,
          intent: request.prompt,
          expected: request.expected,
          a2ui: normalized,
          generator: {
            profile: profileName,
            runtime: profile.runtime,
            model: profile.model,
            modelPath: profile.modelPath,
            endpoint: profile.endpoint,
            ctxSize: profile.ctxSize,
            threads: profile.threads,
            temperature: profile.temperature,
            topP: profile.topP,
            repeatPenalty: profile.repeatPenalty,
            maxTokens: profile.maxTokens,
            attempt,
            elapsedMs: Math.round(performance.now() - startedAt)
          },
          generationTrace: buildGenerationTrace({
            profileName,
            profile,
            backend: lastBackend,
            attempt,
            elapsedMs: Math.round(performance.now() - startedAt),
            systemPrompt: templates.systemPrompt,
            userPrompt: attempt === 1 ? userPrompt : buildRepairPrompt(templates.repairTemplate, {
              intent: request.prompt,
              errors: lastErrors,
              json: lastRaw
            }),
            rawOutput: response.text,
            extractedJson: extracted,
            validationErrors: validation.errors,
            normalizationApplied: true,
            normalizationReason: lastNormalizationReason
          }),
          rawOutput: response.text,
          validation: normalizedValidation
        };
        attempts.push({
          attempt,
          rawOutput: response.text,
          extractedJson: extracted,
          a2ui: normalized,
          errors: normalizedValidation.errors,
          valid: true
        });
        break;
      }

      lastErrors = validation.errors;
      attempts.push({ attempt, rawOutput: response.text, extractedJson: extracted, a2ui: parsed as A2UICase['a2ui'], errors: validation.errors, valid: false });
    } catch (error) {
      lastErrors = [(error as Error).message];
      attempts.push({ attempt, rawOutput: response.text, errors: lastErrors, valid: false });
    }
  }

  if (finalCase) {
    return finalCase;
  }

  return {
    id: request.id,
    intent: request.prompt,
    expected: request.expected,
    a2ui: {
      version: '0.1',
      screen: 'generation.failed',
      startCard: 'failure',
      state: {},
      cards: [
        {
          id: 'failure',
          type: 'summary',
          title: '生成失败',
          description: `Unable to generate valid A2UI after ${attempts.length} attempts.`
        }
      ]
    },
    generationError: lastErrors.join('; ') || 'unknown generation failure',
    rawOutput: lastRaw,
    generator: {
      profile: profileName,
      runtime: profile.runtime,
      model: profile.model,
      modelPath: profile.modelPath,
      endpoint: profile.endpoint,
      ctxSize: profile.ctxSize,
      threads: profile.threads,
      temperature: profile.temperature,
      topP: profile.topP,
      repeatPenalty: profile.repeatPenalty,
      maxTokens: profile.maxTokens,
      attempt: attempts.length,
      elapsedMs: Math.round(performance.now() - startedAt)
    },
    generationTrace: buildGenerationTrace({
      profileName,
      profile,
      backend: lastBackend,
      attempt: attempts.length,
      elapsedMs: Math.round(performance.now() - startedAt),
      systemPrompt: templates.systemPrompt,
      userPrompt,
      rawOutput: lastRaw,
      extractedJson: lastExtracted,
      validationErrors: lastErrors,
      normalizationApplied: lastNormalizationApplied,
      normalizationReason: lastNormalizationReason
    }),
    validation: {
      valid: false,
      errors: lastErrors,
      graphReachable: false,
      submitReachable: false
    }
  };
}

async function generateA2UIWithTaskCard(
  request: GenerationRequest,
  profileName: string,
  profile: ModelProfile,
  runtime: ReturnType<typeof createRuntime>
): Promise<GeneratedA2UICase> {
  const startedAt = performance.now();
  const fewshots = selectTaskCardFewshots(request.prompt, 2);
  const systemPrompt = buildTaskCardSystemPrompt();
  const userPrompt = buildTaskCardUserPrompt(request, fewshots);
  const response = await runtime.generate({ systemPrompt, userPrompt, profile });
  const elapsedMs = Math.round(performance.now() - startedAt);
  const backend = response.backend ?? backendFromRaw(response.raw);

  try {
    const plan = parseTaskCardPlan(response.text, request);
    const compiled = compileTaskCardPlan(plan, request);
    const validation = validateA2UI(compiled.spec);
    return {
      id: request.id,
      intent: request.prompt,
      expected: request.expected,
      a2ui: compiled.spec,
      generator: {
        profile: profileName,
        runtime: profile.runtime,
        model: profile.model,
        modelPath: profile.modelPath,
        endpoint: profile.endpoint,
        ctxSize: profile.ctxSize,
        threads: profile.threads,
        temperature: profile.temperature,
        topP: profile.topP,
        repeatPenalty: profile.repeatPenalty,
        maxTokens: profile.maxTokens,
        attempt: 1,
        elapsedMs
      },
      generationTrace: buildGenerationTrace({
        profileName,
        profile,
        backend,
        attempt: 1,
        elapsedMs,
        systemPrompt,
        userPrompt,
        rawOutput: response.text,
        extractedJson: JSON.stringify(plan, null, 2),
        validationErrors: validation.errors,
        normalizationApplied: false,
        taskCardRawOutput: response.text,
        parsedTaskCardPlan: plan,
        taskId: compiled.taskId,
        recipeId: compiled.recipeId,
        taskCardConfidence: compiled.confidence,
        recipeCompileSuccess: compiled.compileSuccess,
        policyRepairs: compiled.policyRepairs,
        compilerApplied: true,
        compilerTemplate: compiled.recipeId,
        modelContribution: 'plan'
      }),
      rawOutput: response.text,
      validation
    };
  } catch (error) {
    const plan = {
      version: 'task-card.0.1' as const,
      taskId: 'unknown' as const,
      recipeId: 'generic.intent_clarify' as const,
      confidence: 0,
      slots: { keyword: request.prompt },
      dataHints: {}
    };
    const compiled = compileTaskCardPlan(plan, request);
    const validation = validateA2UI(compiled.spec);
    return {
      id: request.id,
      intent: request.prompt,
      expected: request.expected,
      a2ui: compiled.spec,
      generationError: (error as Error).message,
      generator: {
        profile: profileName,
        runtime: profile.runtime,
        model: profile.model,
        modelPath: profile.modelPath,
        endpoint: profile.endpoint,
        ctxSize: profile.ctxSize,
        threads: profile.threads,
        temperature: profile.temperature,
        topP: profile.topP,
        repeatPenalty: profile.repeatPenalty,
        maxTokens: profile.maxTokens,
        attempt: 1,
        elapsedMs
      },
      generationTrace: buildGenerationTrace({
        profileName,
        profile,
        backend,
        attempt: 1,
        elapsedMs,
        systemPrompt,
        userPrompt,
        rawOutput: response.text,
        validationErrors: [(error as Error).message],
        normalizationApplied: true,
        normalizationReason: 'task_card_parse_failed_clarify',
        taskCardRawOutput: response.text,
        parsedTaskCardPlan: plan,
        taskId: compiled.taskId,
        recipeId: compiled.recipeId,
        taskCardConfidence: 0,
        recipeCompileSuccess: compiled.compileSuccess,
        policyRepairs: ['parse_failed', ...compiled.policyRepairs],
        compilerApplied: true,
        compilerTemplate: compiled.recipeId,
        modelContribution: 'fallback'
      }),
      rawOutput: response.text,
      validation
    };
  }
}

async function generateA2UIWithPlanCompiler(
  request: GenerationRequest,
  profileName: string,
  profile: ModelProfile,
  runtime: ReturnType<typeof createRuntime>
): Promise<GeneratedA2UICase> {
  const startedAt = performance.now();
  const fewshots = await selectFewshots(request.prompt, 2);
  const systemPrompt = buildPlannerSystemPrompt();
  const userPrompt = buildPlannerUserPrompt(request, fewshots);
  const response = await runtime.generate({ systemPrompt, userPrompt, profile });
  const elapsedMs = Math.round(performance.now() - startedAt);
  const backend = response.backend ?? backendFromRaw(response.raw);

  try {
    const plan = parsePlanFromOutput(response.text, request);
    const compiled = compilePlanToA2UI(plan, request);
    const validation = validateA2UI(compiled.spec);
    return {
      id: request.id,
      intent: request.prompt,
      expected: request.expected,
      a2ui: compiled.spec,
      generator: {
        profile: profileName,
        runtime: profile.runtime,
        model: profile.model,
        modelPath: profile.modelPath,
        endpoint: profile.endpoint,
        ctxSize: profile.ctxSize,
        threads: profile.threads,
        temperature: profile.temperature,
        topP: profile.topP,
        repeatPenalty: profile.repeatPenalty,
        maxTokens: profile.maxTokens,
        attempt: 1,
        elapsedMs
      },
      generationTrace: buildGenerationTrace({
        profileName,
        profile,
        backend,
        attempt: 1,
        elapsedMs,
        systemPrompt,
        userPrompt,
        rawOutput: response.text,
        extractedJson: JSON.stringify(plan, null, 2),
        validationErrors: validation.errors,
        normalizationApplied: false,
        plannerRawOutput: response.text,
        parsedPlan: plan,
        fewshotIds: fewshots.map((shot) => shot.id),
        compilerApplied: true,
        compilerTemplate: compiled.template,
        modelContribution: 'plan'
      }),
      rawOutput: response.text,
      validation
    };
  } catch (error) {
    const normalized = normalizeA2UI({}, {
      intent: request.prompt,
      domainHint: request.domainHint,
      complexity: request.complexity,
      styleHint: request.styleHint
    });
    const validation = validateA2UI(normalized);
    return {
      id: request.id,
      intent: request.prompt,
      expected: request.expected,
      a2ui: normalized,
      generationError: (error as Error).message,
      generator: {
        profile: profileName,
        runtime: profile.runtime,
        model: profile.model,
        modelPath: profile.modelPath,
        endpoint: profile.endpoint,
        ctxSize: profile.ctxSize,
        threads: profile.threads,
        temperature: profile.temperature,
        topP: profile.topP,
        repeatPenalty: profile.repeatPenalty,
        maxTokens: profile.maxTokens,
        attempt: 1,
        elapsedMs
      },
      generationTrace: buildGenerationTrace({
        profileName,
        profile,
        backend,
        attempt: 1,
        elapsedMs,
        systemPrompt,
        userPrompt,
        rawOutput: response.text,
        validationErrors: [(error as Error).message],
        normalizationApplied: true,
        normalizationReason: 'planner_parse_failed_fallback',
        plannerRawOutput: response.text,
        fewshotIds: fewshots.map((shot) => shot.id),
        compilerApplied: false,
        modelContribution: 'fallback'
      }),
      rawOutput: response.text,
      validation
    };
  }
}

export async function generateA2UIBatch(
  requests: GenerationRequest[],
  options: { configPath?: string; repairAttempts?: number; outputPath?: string } = {}
): Promise<GeneratedA2UICase[]> {
  const results: GeneratedA2UICase[] = [];
  for (const request of requests) {
    results.push(await generateA2UI(request, options));
  }
  if (options.outputPath) {
    await mkdir(path.dirname(options.outputPath), { recursive: true });
    await writeFile(options.outputPath, results.map((item) => JSON.stringify(item)).join('\n') + '\n', 'utf8');
  }
  return results;
}

export async function readPromptBatch(filePath: string): Promise<GenerationRequest[]> {
  const raw = await readFile(path.resolve(process.cwd(), filePath), 'utf8');
  const rows = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

  return promptBatchSchema.parse(
    rows.map((row) => ({
      id: String(row.id),
      prompt: String(row.prompt ?? row.intent ?? ''),
      expected: toExpected(row),
      domainHint: row.domainHint === undefined ? undefined : String(row.domainHint),
      complexity:
        row.complexity === undefined ? undefined : (String(row.complexity) as 'simple' | 'medium' | 'complex'),
      styleHint: row.styleHint === undefined ? undefined : String(row.styleHint),
      profile: row.profile === undefined ? undefined : String(row.profile)
    }))
  );
}

function toExpected(row: Record<string, unknown>): Record<string, unknown> | undefined {
  const expected = row.expected && typeof row.expected === 'object' && !Array.isArray(row.expected) ? { ...(row.expected as Record<string, unknown>) } : {};
  for (const key of ['expectedTaskId', 'expectedRecipeId', 'expectedSlots', 'expectedMissingSlots', 'expectedFallback']) {
    if (row[key] !== undefined) {
      expected[key] = row[key];
    }
  }
  return Object.keys(expected).length > 0 ? expected : undefined;
}

function createRuntime(profile: ModelProfile) {
  if (profile.runtime === 'ollama') {
    return new OllamaRuntime();
  }
  if (profile.runtime === 'openai-compatible') {
    return new OpenAICompatibleRuntime();
  }
  return new LlamaCppRuntime();
}

function providerForProfile(profile: ModelProfile): 'local-gguf' | 'ollama' | 'api' {
  if (profile.runtime === 'llama.cpp') return 'local-gguf';
  if (profile.runtime === 'ollama') return 'ollama';
  return 'api';
}

function backendFromRaw(raw: unknown): string | undefined {
  return raw && typeof raw === 'object' && 'backend' in raw ? String((raw as { backend?: unknown }).backend) : undefined;
}

function normalizationReason(errors: string[], parsed: unknown): string {
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { cards?: unknown }).cards) && (parsed as { cards: unknown[] }).cards.length === 0) {
    return 'empty_cards_fallback';
  }
  if (errors.length > 0) {
    return `schema_repair: ${errors.join('; ')}`;
  }
  return 'deterministic_repair';
}

function buildGenerationTrace(input: {
  profileName: string;
  profile: ModelProfile;
  backend?: string;
  attempt: number;
  elapsedMs: number;
  systemPrompt: string;
  userPrompt: string;
  rawOutput?: string;
  extractedJson?: string;
  validationErrors: string[];
  normalizationApplied: boolean;
  normalizationReason?: string;
  plannerRawOutput?: string;
  parsedPlan?: unknown;
  fewshotIds?: string[];
  compilerApplied?: boolean;
  compilerTemplate?: string;
  modelContribution?: 'a2ui' | 'plan' | 'fallback';
  taskCardRawOutput?: string;
  parsedTaskCardPlan?: unknown;
  taskId?: string;
  recipeId?: string;
  taskCardConfidence?: number;
  recipeCompileSuccess?: boolean;
  policyRepairs?: string[];
}): A2UICase['generationTrace'] {
  return {
    provider: providerForProfile(input.profile),
    backend: input.backend,
    generationMode: input.profile.generationMode ?? 'raw-a2ui',
    profile: input.profileName,
    runtime: input.profile.runtime,
    model: input.profile.model,
    modelPath: input.profile.modelPath,
    endpoint: input.profile.endpoint,
    attempt: input.attempt,
    elapsedMs: input.elapsedMs,
    parameters: {
      ctxSize: input.profile.ctxSize,
      threads: input.profile.threads,
      temperature: input.profile.temperature,
      topP: input.profile.topP,
      repeatPenalty: input.profile.repeatPenalty,
      maxTokens: input.profile.maxTokens
    },
    prompts: {
      systemPrompt: input.systemPrompt,
      userPrompt: input.userPrompt
    },
    rawOutput: input.rawOutput,
    extractedJson: input.extractedJson,
    plannerRawOutput: input.plannerRawOutput,
    parsedPlan: input.parsedPlan,
    fewshotIds: input.fewshotIds,
    compilerApplied: input.compilerApplied,
    compilerTemplate: input.compilerTemplate,
    modelContribution: input.modelContribution ?? 'a2ui',
    taskCardRawOutput: input.taskCardRawOutput,
    parsedTaskCardPlan: input.parsedTaskCardPlan,
    taskId: input.taskId,
    recipeId: input.recipeId,
    taskCardConfidence: input.taskCardConfidence,
    recipeCompileSuccess: input.recipeCompileSuccess,
    policyRepairs: input.policyRepairs,
    validationErrors: input.validationErrors,
    normalizationApplied: input.normalizationApplied,
    normalizationReason: input.normalizationReason
  };
}
