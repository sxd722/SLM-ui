import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { extractFirstJsonObject, safeJsonParse } from '../inference/json-extractor';
import { LlamaCppRuntime } from '../inference/llama-cpp-runtime';
import { OllamaRuntime } from '../inference/ollama-runtime';
import { OpenAICompatibleRuntime } from '../inference/openai-compatible-runtime';
import type { InferenceRuntime } from '../inference/runtime';
import type { GenerationRequest, ModelProfile, RuntimeUsage } from '../inference/types';
import { loadModelConfig } from '../inference/config';
import { estimateUsage, generatePrefab, type OrchestratorMode, type PrefabGenerationResult } from '../prefab/prefab-engine';

export type ArkUIComponentType =
  | 'Page'
  | 'Column'
  | 'Row'
  | 'Card'
  | 'Text'
  | 'Badge'
  | 'Button'
  | 'Input'
  | 'List'
  | 'Metric'
  | 'Divider'
  | 'Notice';

export interface ArkUINode {
  type: ArkUIComponentType;
  props?: Record<string, string>;
  children?: ArkUINode[];
}

export interface ArkUIRenderPlan {
  version: 'arkui-json.0.1';
  title: string;
  intentSummary: string;
  theme: 'neutral' | 'blue' | 'green' | 'warm' | 'red' | 'purple';
  nodes: ArkUINode[];
  actions: Array<{ id: string; label: string; kind: 'draft' | 'confirm' | 'refresh' | 'navigate'; requiresConfirmation: boolean }>;
  missingData: string[];
}

export interface GenerationMetrics {
  backend?: string;
  model: string;
  profile: string;
  modelElapsedMs: number;
  totalElapsedMs: number;
  usage: RuntimeUsage;
  valid: boolean;
  status: string;
}

export interface ArkUIValidationTrace {
  valid: boolean;
  errors: string[];
  repairs: string[];
}

export interface ArkUIGenerationResult {
  id: string;
  prompt: string;
  arkuiPlan: ArkUIRenderPlan;
  rawOutput: string;
  extractedJson?: string;
  validationTrace: ArkUIValidationTrace;
  usage: RuntimeUsage;
  elapsedMs: number;
  modelElapsedMs: number;
  backend?: string;
  profile: string;
  model: string;
}

export interface CompareGenerationResult {
  id: string;
  prompt: string;
  templateResult: PrefabGenerationResult;
  arkuiResult: ArkUIGenerationResult;
  comparison: {
    template: GenerationMetrics;
    arkui: GenerationMetrics;
  };
}

export const arkuiRequestSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  profile: z.string().optional()
});

export const compareRequestSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  profile: z.string().optional()
});

const allowedTypes = new Set<ArkUIComponentType>([
  'Page',
  'Column',
  'Row',
  'Card',
  'Text',
  'Badge',
  'Button',
  'Input',
  'List',
  'Metric',
  'Divider',
  'Notice'
]);

export async function generateArkUI(
  request: GenerationRequest,
  options: { configPath?: string; profileName?: string } = {}
): Promise<ArkUIGenerationResult> {
  const config = await loadModelConfig(options.configPath);
  const profileName = options.profileName ?? request.profileName ?? request.profile ?? 'glm51_api';
  const profile = config.profiles[profileName] ?? config.profiles.glm51_api;
  if (!profile) throw new Error(`unknown model profile: ${profileName}`);

  const startedAt = performance.now();
  const systemPrompt = buildArkUISystemPrompt();
  const userPrompt = buildArkUIUserPrompt(request.prompt);
  let rawOutput = '';
  let extractedJson: string | undefined;
  let backend: string | undefined;
  let usage: RuntimeUsage | undefined;
  const modelStartedAt = performance.now();
  const response = await createRuntime(profile).generate({ profile, systemPrompt, userPrompt });
  const modelElapsedMs = Math.round(performance.now() - modelStartedAt);
  rawOutput = response.text;
  backend = response.backend;
  usage = estimateUsage(response.usage, systemPrompt, userPrompt, rawOutput);
  extractedJson = extractFirstJsonObject(rawOutput);

  let parsed: unknown;
  const errors: string[] = [];
  const repairs: string[] = [];
  try {
    parsed = safeJsonParse<unknown>(extractedJson);
  } catch (error) {
    parsed = fallbackArkUIPlan(request.prompt);
    errors.push((error as Error).message);
    repairs.push('fallback plan created because model output was not valid JSON');
  }
  const { plan, trace } = validateArkUIPlan(parsed, request.prompt, errors, repairs);
  const elapsedMs = Math.round(performance.now() - startedAt);
  return {
    id: request.id,
    prompt: request.prompt,
    arkuiPlan: plan,
    rawOutput,
    extractedJson,
    validationTrace: trace,
    usage,
    elapsedMs,
    modelElapsedMs,
    backend,
    profile: profileName,
    model: profile.model
  };
}

export async function generateCompare(
  request: GenerationRequest,
  options: { configPath?: string; profileName?: string; orchestrator?: OrchestratorMode } = {}
): Promise<CompareGenerationResult> {
  const id = request.id;
  const profileName = options.profileName ?? request.profileName ?? request.profile ?? 'glm51_orchestrator';
  const arkuiProfile = profileName === 'glm4_flash_orchestrator' || profileName === 'glm_api' ? 'glm_api' : 'glm51_api';
  const [templateResult, arkuiResult] = await Promise.all([
    generatePrefab(request, {
      configPath: options.configPath,
      profileName,
      orchestrator: options.orchestrator ?? (profileName === 'glm4_flash_orchestrator' ? 'glm4-flash' : 'glm51'),
      teacherTrace: true
    }),
    generateArkUI({ ...request, profile: arkuiProfile }, { configPath: options.configPath, profileName: arkuiProfile })
  ]);
  return {
    id,
    prompt: request.prompt,
    templateResult,
    arkuiResult,
    comparison: {
      template: metricsFromTemplate(templateResult),
      arkui: metricsFromArkUI(arkuiResult)
    }
  };
}

function buildArkUISystemPrompt(): string {
  return [
    'You generate a safe ArkUI-style JSON AST for preview in an H5 renderer.',
    'Return exactly one JSON object. Do not use markdown, ArkTS, HTML, CSS, JavaScript, comments, or prose.',
    'The JSON must use version "arkui-json.0.1".',
    'Allowed node type only: Page, Column, Row, Card, Text, Badge, Button, Input, List, Metric, Divider, Notice.',
    'Never claim real-world side effects happened. Do not output text like 已付款, 付款成功, 已发送, 已执行, 设备已控制.',
    'If external facts are missing, put them in missingData and show a Notice asking for data source or user confirmation.',
    'Shape: {"version":"arkui-json.0.1","title":"...","intentSummary":"...","theme":"blue","nodes":[{"type":"Page","props":{"title":"..."},"children":[{"type":"Card","props":{"title":"..."},"children":[{"type":"Text","props":{"text":"..."}}]}]}],"actions":[{"id":"confirm","label":"确认草稿","kind":"confirm","requiresConfirmation":true}],"missingData":["city"]}'
  ].join('\n');
}

function buildArkUIUserPrompt(prompt: string): string {
  return [
    `User prompt: ${prompt}`,
    'Create a useful mobile card UI. Prefer multiple cards when the prompt has multiple intents.',
    'For weather, prices, scores, payment, sending messages, and device control, show missing/confirmation states unless explicit data is provided.',
    'Return JSON only.'
  ].join('\n');
}

function validateArkUIPlan(input: unknown, prompt: string, inheritedErrors: string[] = [], inheritedRepairs: string[] = []): { plan: ArkUIRenderPlan; trace: ArkUIValidationTrace } {
  const errors = [...inheritedErrors];
  const repairs = [...inheritedRepairs];
  const record = toRecord(input);
  if (!record || record.version !== 'arkui-json.0.1') {
    errors.push('missing or invalid arkui-json.0.1 version');
    repairs.push('normalized top-level ArkUI plan shape');
  }
  const title = cleanText(stringValue(record?.title) || '生成式 UI');
  const intentSummary = cleanText(stringValue(record?.intentSummary) || prompt.slice(0, 80));
  const theme = normalizeTheme(record?.theme);
  const nodesInput = Array.isArray(record?.nodes) ? record.nodes : fallbackArkUIPlan(prompt).nodes;
  const nodes = nodesInput.map((node, index) => normalizeNode(node, repairs, `nodes.${index}`));
  if (nodes.length === 0) {
    nodes.push({ type: 'Notice', props: { title: '需要补充信息', text: '无法生成可渲染节点，请补充目标和数据来源。' } });
    repairs.push('inserted Notice because nodes were empty');
  }
  const actions = normalizeActions(record?.actions, prompt, repairs);
  const missingData = normalizeStringArray(record?.missingData);
  if (/(付款|支付|发短信|发送|空调|灯|设备)/.test(prompt) && !missingData.includes('user_confirmation')) {
    missingData.push('user_confirmation');
    repairs.push('added user_confirmation for risky prompt');
  }
  return {
    plan: {
      version: 'arkui-json.0.1',
      title,
      intentSummary,
      theme,
      nodes,
      actions,
      missingData
    },
    trace: {
      valid: errors.length === 0,
      errors,
      repairs
    }
  };
}

function normalizeNode(input: unknown, repairs: string[], path: string): ArkUINode {
  const record = toRecord(input);
  const rawType = stringValue(record?.type);
  const type = allowedTypes.has(rawType as ArkUIComponentType) ? (rawType as ArkUIComponentType) : 'Notice';
  if (type !== rawType) repairs.push(`replaced illegal node at ${path} with Notice`);
  const props = normalizeProps(record?.props);
  const children = Array.isArray(record?.children) ? record.children.slice(0, 12).map((child, index) => normalizeNode(child, repairs, `${path}.children.${index}`)) : undefined;
  return children?.length ? { type, props, children } : { type, props };
}

function normalizeActions(input: unknown, prompt: string, repairs: string[]): ArkUIRenderPlan['actions'] {
  const rawActions = Array.isArray(input) ? input : [];
  const actions = rawActions.slice(0, 6).map((item, index) => {
    const record = toRecord(item);
    const kind = ['draft', 'confirm', 'refresh', 'navigate'].includes(stringValue(record?.kind)) ? (record?.kind as 'draft' | 'confirm' | 'refresh' | 'navigate') : 'confirm';
    if (kind !== record?.kind) repairs.push(`normalized action kind at actions.${index}`);
    return {
      id: stringValue(record?.id) || `action_${index + 1}`,
      label: cleanText(stringValue(record?.label) || '确认'),
      kind,
      requiresConfirmation: Boolean(record?.requiresConfirmation) || /(付款|支付|发送|发短信|空调|灯|设备)/.test(prompt)
    };
  });
  if (actions.length === 0) {
    actions.push({
      id: 'confirm',
      label: /(付款|支付|发送|发短信|空调|灯|设备)/.test(prompt) ? '确认后继续' : '刷新',
      kind: /(付款|支付|发送|发短信|空调|灯|设备)/.test(prompt) ? 'confirm' : 'refresh',
      requiresConfirmation: /(付款|支付|发送|发短信|空调|灯|设备)/.test(prompt)
    });
    repairs.push('inserted default action');
  }
  return actions;
}

function fallbackArkUIPlan(prompt: string): ArkUIRenderPlan {
  return {
    version: 'arkui-json.0.1',
    title: '生成式 UI',
    intentSummary: prompt.slice(0, 80),
    theme: /(付款|支付|账单)/.test(prompt) ? 'red' : 'blue',
    nodes: [
      {
        type: 'Page',
        props: { title: '安全预览' },
        children: [
          {
            type: 'Card',
            props: { title: '需要确认的信息' },
            children: [
              { type: 'Text', props: { text: prompt.slice(0, 80) } },
              { type: 'Notice', props: { title: '待接入', text: '缺少真实数据源或用户确认，不执行外部动作。' } }
            ]
          }
        ]
      }
    ],
    actions: [{ id: 'confirm', label: '确认配置', kind: 'confirm', requiresConfirmation: true }],
    missingData: ['data_source', 'user_confirmation']
  };
}

function metricsFromTemplate(result: PrefabGenerationResult): GenerationMetrics {
  return {
    backend: result.debug.backend,
    model: result.debug.model,
    profile: result.debug.profile,
    modelElapsedMs: result.debug.modelElapsedMs,
    totalElapsedMs: result.debug.elapsedMs,
    usage: result.debug.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: true },
    valid: !(result.validatorTrace?.fallbackRequired),
    status: result.validatorTrace?.fallbackRequired ? result.validatorTrace.fallbackReason ?? 'fallback required' : result.debug.normalizedFrom
  };
}

function metricsFromArkUI(result: ArkUIGenerationResult): GenerationMetrics {
  return {
    backend: result.backend,
    model: result.model,
    profile: result.profile,
    modelElapsedMs: result.modelElapsedMs,
    totalElapsedMs: result.elapsedMs,
    usage: result.usage,
    valid: result.validationTrace.valid,
    status: result.validationTrace.valid ? 'valid' : `repaired ${result.validationTrace.repairs.length}`
  };
}

function createRuntime(profile: ModelProfile): InferenceRuntime {
  if (profile.runtime === 'ollama') return new OllamaRuntime();
  if (profile.runtime === 'openai-compatible') return new OpenAICompatibleRuntime();
  return new LlamaCppRuntime();
}

function normalizeTheme(input: unknown): ArkUIRenderPlan['theme'] {
  const value = stringValue(input);
  if (['neutral', 'blue', 'green', 'warm', 'red', 'purple'].includes(value)) return value as ArkUIRenderPlan['theme'];
  return 'blue';
}

function normalizeProps(input: unknown): Record<string, string> {
  const record = toRecord(input);
  if (!record) return {};
  return Object.fromEntries(
    Object.entries(record)
      .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
      .map(([key, value]) => [key, cleanText(String(value))])
  );
}

function normalizeStringArray(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter((item) => ['string', 'number', 'boolean'].includes(typeof item)).map((item) => String(item).trim()).filter(Boolean))];
}

function cleanText(input: string): string {
  return input
    .replace(/已付款|付款成功|支付成功/g, '待用户确认付款')
    .replace(/已发送|发送成功/g, '待用户确认发送')
    .replace(/已执行|设备已控制/g, '待用户确认执行')
    .trim();
}

function stringValue(input: unknown): string {
  return typeof input === 'string' || typeof input === 'number' || typeof input === 'boolean' ? String(input) : '';
}

function toRecord(input: unknown): Record<string, unknown> | undefined {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;
}
