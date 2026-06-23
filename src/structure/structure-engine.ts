import { performance } from 'node:perf_hooks';
import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import {
  generateArkUI,
  generateCompare,
  type ArkUIComponentType,
  type ArkUINode,
  type CompareGenerationResult,
  type GenerationMetrics
} from '../arkui/arkui-engine';
import { loadModelConfig } from '../inference/config';
import { extractFirstJsonObject, safeJsonParse } from '../inference/json-extractor';
import { LlamaCppRuntime } from '../inference/llama-cpp-runtime';
import { OllamaRuntime } from '../inference/ollama-runtime';
import { OpenAICompatibleRuntime } from '../inference/openai-compatible-runtime';
import type { InferenceRuntime } from '../inference/runtime';
import type { GenerationRequest, ModelProfile, RuntimeUsage } from '../inference/types';
import { estimateUsage, generatePrefab, type OrchestratorMode, type PrefabGenerationResult } from '../prefab/prefab-engine';

export type UIPatternId =
  | 'single_status'
  | 'multi_step_timeline'
  | 'form_collect'
  | 'dashboard_summary'
  | 'comparison_matrix'
  | 'decision_support'
  | 'draft_confirm'
  | 'monitoring_panel'
  | 'itinerary_flow'
  | 'mixed_stack';

export type StructureDomain = 'mobility' | 'flight' | 'hotel' | 'finance' | 'weather' | 'message' | 'device' | 'generic';
export type DataHandleKind = 'user_input' | 'tool_result' | 'external_provider' | 'derived';
export type SourceStatus = 'provided' | 'missing' | 'provider_missing' | 'confirmation_required';
export type RiskLevel = 'low' | 'medium' | 'high';

export interface UIStructureField {
  key: string;
  label: string;
  value?: string;
  required: boolean;
  inputType: 'text' | 'date' | 'time' | 'select' | 'number';
}

export interface UIStructureMetric {
  label: string;
  value: string;
  status: SourceStatus;
}

export interface UIStructureStep {
  title: string;
  description: string;
  status: SourceStatus;
  dataHandleIds: string[];
}

export interface UIStructureSection {
  sectionId: string;
  title: string;
  role: 'primary' | 'supporting' | 'confirm' | 'notice';
  layout: 'card' | 'timeline' | 'form' | 'metric_grid' | 'list';
  fields: UIStructureField[];
  metrics: UIStructureMetric[];
  steps: UIStructureStep[];
  dataHandleIds: string[];
}

export interface UIDataHandle {
  handleId: string;
  domain: StructureDomain;
  kind: DataHandleKind;
  requiredFields: string[];
  providedFields: Record<string, string>;
  sourceStatus: SourceStatus;
  riskLevel: RiskLevel;
}

export interface UIStructureAction {
  id: string;
  label: string;
  kind: 'draft' | 'confirm' | 'refresh' | 'navigate';
  dataHandleIds: string[];
  requiresConfirmation: boolean;
}

export interface UIStructurePlan {
  version: 'ui-structure.0.1';
  intentSummary: string;
  uiPatternId: UIPatternId;
  composition: {
    layoutMode: 'single' | 'stack' | 'grid' | 'timeline';
    density: 'compact' | 'comfortable';
  };
  sections: UIStructureSection[];
  dataHandles: UIDataHandle[];
  actions: UIStructureAction[];
  missingData: string[];
  risk: {
    level: RiskLevel;
    requiresConfirmation: boolean;
    reason: string;
  };
}

export interface UIStructureValidationTrace {
  valid: boolean;
  errors: string[];
  repairs: string[];
}

export interface UIStructureGenerationResult {
  id: string;
  prompt: string;
  structurePlan: UIStructurePlan;
  compiledTree: ArkUINode[];
  rawOutput: string;
  extractedJson?: string;
  validationTrace: UIStructureValidationTrace;
  usage: RuntimeUsage;
  elapsedMs: number;
  modelElapsedMs: number;
  backend?: string;
  profile: string;
  model: string;
}

export interface HypothesisCompareResult {
  id: string;
  prompt: string;
  templateResult: PrefabGenerationResult;
  arkuiResult: Awaited<ReturnType<typeof generateArkUI>>;
  structureResult: UIStructureGenerationResult;
  comparison: {
    template: GenerationMetrics;
    arkui: GenerationMetrics;
    structure: GenerationMetrics;
  };
}

export const structureRequestSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  profile: z.string().optional()
});

export const hypothesisCompareRequestSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  profile: z.string().optional()
});

const uiPatternIds = new Set<UIPatternId>([
  'single_status',
  'multi_step_timeline',
  'form_collect',
  'dashboard_summary',
  'comparison_matrix',
  'decision_support',
  'draft_confirm',
  'monitoring_panel',
  'itinerary_flow',
  'mixed_stack'
]);

interface PrefabPatternMap {
  patternByPrefab: Record<string, UIPatternId>;
  patternByBundle: Record<string, UIPatternId>;
}

let prefabPatternMapCache: PrefabPatternMap | null | undefined;
function prefabPatternMap(): PrefabPatternMap | undefined {
  if (prefabPatternMapCache !== undefined) return prefabPatternMapCache ?? undefined;
  try {
    const filePath = path.join(process.cwd(), 'data', 'prefabs', 'prefab-to-pattern.json');
    if (!fs.existsSync(filePath)) {
      prefabPatternMapCache = null;
      return undefined;
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as PrefabPatternMap;
    prefabPatternMapCache = {
      patternByPrefab: raw.patternByPrefab ?? {},
      patternByBundle: raw.patternByBundle ?? {}
    };
    return prefabPatternMapCache;
  } catch {
    prefabPatternMapCache = null;
    return undefined;
  }
}

export function uiPatternIdForPrefab(prefabId: string, bundleId?: string): UIPatternId | undefined {
  const map = prefabPatternMap();
  if (!map) return undefined;
  return map.patternByPrefab[prefabId] ?? (bundleId ? map.patternByBundle[bundleId] : undefined);
}

export async function generateStructure(
  request: GenerationRequest,
  options: { configPath?: string; profileName?: string } = {}
): Promise<UIStructureGenerationResult> {
  const config = await loadModelConfig(options.configPath);
  const profileName = options.profileName ?? request.profileName ?? request.profile ?? 'glm51_api';
  const profile = config.profiles[profileName] ?? config.profiles.glm51_api;
  if (!profile) throw new Error(`unknown model profile: ${profileName}`);

  const startedAt = performance.now();
  const systemPrompt = buildStructureSystemPrompt();
  const userPrompt = buildStructureUserPrompt(request.prompt);
  const modelStartedAt = performance.now();
  const response = await createRuntime(profile).generate({ profile, systemPrompt, userPrompt });
  const modelElapsedMs = Math.round(performance.now() - modelStartedAt);
  const rawOutput = response.text;
  const usage = estimateUsage(response.usage, systemPrompt, userPrompt, rawOutput);
  const extractedJson = extractFirstJsonObject(rawOutput);
  const errors: string[] = [];
  const repairs: string[] = [];
  let parsed: unknown;
  try {
    parsed = safeJsonParse<unknown>(extractedJson);
  } catch (error) {
    parsed = fallbackStructurePlan(request.prompt);
    errors.push((error as Error).message);
    repairs.push('fallback structure plan created because model output was not valid JSON');
  }
  const { plan, trace } = validateStructurePlan(parsed, request.prompt, errors, repairs);
  const compiledTree = compileStructurePlan(plan);
  const elapsedMs = Math.round(performance.now() - startedAt);
  return {
    id: request.id,
    prompt: request.prompt,
    structurePlan: plan,
    compiledTree,
    rawOutput,
    extractedJson,
    validationTrace: trace,
    usage,
    elapsedMs,
    modelElapsedMs,
    backend: response.backend,
    profile: profileName,
    model: profile.model
  };
}

export async function generateHypothesisCompare(
  request: GenerationRequest,
  options: { configPath?: string; profileName?: string; orchestrator?: OrchestratorMode } = {}
): Promise<HypothesisCompareResult> {
  const profileName = options.profileName ?? request.profileName ?? request.profile ?? 'glm51_orchestrator';
  const structureProfile = profileName === 'glm4_flash_orchestrator' || profileName === 'glm_api' ? 'glm_api' : 'glm51_api';
  const [templateResult, arkuiResult, structureResult] = await Promise.all([
    generatePrefab(request, {
      configPath: options.configPath,
      profileName,
      orchestrator: options.orchestrator ?? (profileName === 'glm4_flash_orchestrator' ? 'glm4-flash' : 'glm51'),
      teacherTrace: true
    }),
    generateArkUI({ ...request, profile: structureProfile }, { configPath: options.configPath, profileName: structureProfile }),
    generateStructure({ ...request, profile: structureProfile }, { configPath: options.configPath, profileName: structureProfile })
  ]);
  return {
    id: request.id,
    prompt: request.prompt,
    templateResult,
    arkuiResult,
    structureResult,
    comparison: {
      template: metricsFromTemplate(templateResult),
      arkui: metricsFromArkUI(arkuiResult),
      structure: metricsFromStructure(structureResult)
    }
  };
}

export function compileStructurePlan(plan: UIStructurePlan): ArkUINode[] {
  return [
    {
      type: 'Page',
      props: { title: plan.intentSummary },
      children: [
        {
          type: 'Card',
          props: { title: patternTitle(plan.uiPatternId), subtitle: plan.risk.reason },
          children: [
            { type: 'Badge', props: { text: `${plan.uiPatternId} · ${plan.risk.level}` } },
            ...plan.sections.map((section) => compileSection(section, plan.dataHandles))
          ]
        },
        ...compileMissingNotices(plan),
        {
          type: 'Row',
          children: plan.actions.map((action) => ({
            type: 'Button' as ArkUIComponentType,
            props: { label: `${action.label}${action.requiresConfirmation ? ' · confirm' : ''}` }
          }))
        }
      ]
    }
  ];
}

function buildStructureSystemPrompt(): string {
  return [
    'You produce a UI structure plan, not final UI widgets and not business prefabs.',
    'Return exactly one JSON object. No markdown, no prose, no HTML, no CSS, no JavaScript, no ArkTS.',
    'The plan must use version "ui-structure.0.1".',
    'Choose uiPatternId only from: single_status, multi_step_timeline, form_collect, dashboard_summary, comparison_matrix, decision_support, draft_confirm, monitoring_panel, itinerary_flow, mixed_stack.',
    'Sections describe visual structure only. Data handles describe business data, providers, missing fields, and risk.',
    'Do not invent live facts such as prices, weather, scores, flights, vehicles, payment status, sent-message status, or device execution status.',
    'For risky actions like ride hailing, payment, sending messages, or device control, set risk.requiresConfirmation=true and dataHandle.sourceStatus="confirmation_required".',
    'For multi-leg travel, prefer uiPatternId="itinerary_flow" with one section per leg and separate data handles for ride, flight, hotel, and missing provider data.',
    'Shape: {"version":"ui-structure.0.1","intentSummary":"...","uiPatternId":"itinerary_flow","composition":{"layoutMode":"timeline","density":"comfortable"},"sections":[{"sectionId":"leg_1","title":"...","role":"primary","layout":"timeline","fields":[{"key":"origin","label":"出发地","value":"当前位置","required":true,"inputType":"text"}],"metrics":[{"label":"预估费用","value":"未提供","status":"provider_missing"}],"steps":[],"dataHandleIds":["ride_1"]}],"dataHandles":[{"handleId":"ride_1","domain":"mobility","kind":"external_provider","requiredFields":["origin","destination","time"],"providedFields":{"destination":"浦东机场"},"sourceStatus":"confirmation_required","riskLevel":"high"}],"actions":[{"id":"confirm","label":"确认草稿","kind":"confirm","dataHandleIds":["ride_1"],"requiresConfirmation":true}],"missingData":["出发地址"],"risk":{"level":"high","requiresConfirmation":true,"reason":"涉及出行订单，仅生成草稿"}}'
  ].join('\n');
}

function buildStructureUserPrompt(prompt: string): string {
  return [
    `User prompt: ${prompt}`,
    'Return a compact but complete structure plan. Prefer sections and dataHandles over final UI node trees.',
    'Return JSON only.'
  ].join('\n');
}

function validateStructurePlan(input: unknown, prompt: string, inheritedErrors: string[] = [], inheritedRepairs: string[] = []): { plan: UIStructurePlan; trace: UIStructureValidationTrace } {
  const errors = [...inheritedErrors];
  const repairs = [...inheritedRepairs];
  const record = toRecord(input);
  if (!record || record.version !== 'ui-structure.0.1') {
    errors.push('missing or invalid ui-structure.0.1 version');
    repairs.push('normalized top-level structure plan shape');
  }
  const dataHandles = normalizeDataHandles(record?.dataHandles, prompt, repairs);
  const sections = normalizeSections(record?.sections, prompt, dataHandles, repairs);
  const missingData = normalizeStringArray(record?.missingData);
  const risk = normalizeRisk(record?.risk, prompt, dataHandles, repairs);
  const plan: UIStructurePlan = {
    version: 'ui-structure.0.1',
    intentSummary: cleanText(stringValue(record?.intentSummary) || prompt.slice(0, 90)),
    uiPatternId: normalizePattern(record?.uiPatternId, prompt, repairs),
    composition: normalizeComposition(record?.composition, sections.length),
    sections,
    dataHandles,
    actions: normalizeActions(record?.actions, prompt, dataHandles, repairs),
    missingData: normalizeMissing(missingData, dataHandles),
    risk
  };
  if (plan.sections.length === 0) {
    plan.sections.push(fallbackSection(prompt, dataHandles));
    repairs.push('inserted fallback section because sections were empty');
  }
  return {
    plan,
    trace: {
      valid: errors.length === 0,
      errors,
      repairs
    }
  };
}

function normalizePattern(input: unknown, prompt: string, repairs: string[]): UIPatternId {
  const value = stringValue(input);
  if (uiPatternIds.has(value as UIPatternId)) return value as UIPatternId;
  repairs.push('normalized uiPatternId');
  if (/(打车|飞机|机场|航班|宾馆|酒店|出行|行程)/.test(prompt)) return 'itinerary_flow';
  if (/(付款|支付|短信|发送|空调|灯|设备)/.test(prompt)) return 'draft_confirm';
  if (/(对比|比较)/.test(prompt)) return 'comparison_matrix';
  if (/(仪表盘|指标|概览)/.test(prompt)) return 'dashboard_summary';
  return 'mixed_stack';
}

function normalizeComposition(input: unknown, sectionCount: number): UIStructurePlan['composition'] {
  const record = toRecord(input);
  const layout = stringValue(record?.layoutMode);
  const density = stringValue(record?.density);
  return {
    layoutMode: ['single', 'stack', 'grid', 'timeline'].includes(layout) ? (layout as UIStructurePlan['composition']['layoutMode']) : sectionCount > 1 ? 'timeline' : 'single',
    density: density === 'compact' ? 'compact' : 'comfortable'
  };
}

function normalizeSections(input: unknown, prompt: string, handles: UIDataHandle[], repairs: string[]): UIStructureSection[] {
  const raw = Array.isArray(input) ? input : fallbackSectionsForPrompt(prompt, handles);
  return raw.slice(0, 8).map((item, index) => {
    const record = toRecord(item);
    const fields = normalizeFields(record?.fields);
    const metrics = normalizeMetrics(record?.metrics);
    const steps = normalizeSteps(record?.steps);
    const handleIds = normalizeStringArray(record?.dataHandleIds).filter((id) => handles.some((handle) => handle.handleId === id));
    if (handleIds.length === 0 && handles[index]) handleIds.push(handles[index].handleId);
    return {
      sectionId: stringValue(record?.sectionId) || `section_${index + 1}`,
      title: cleanText(stringValue(record?.title) || `步骤 ${index + 1}`),
      role: normalizeRole(record?.role),
      layout: normalizeLayout(record?.layout),
      fields,
      metrics,
      steps,
      dataHandleIds: handleIds
    };
  });
}

function normalizeDataHandles(input: unknown, prompt: string, repairs: string[]): UIDataHandle[] {
  const raw = Array.isArray(input) ? input : fallbackHandlesForPrompt(prompt);
  const handles = raw.slice(0, 12).map((item, index) => {
    const record = toRecord(item);
    const domain = normalizeDomain(record?.domain, prompt);
    const risk = normalizeRiskLevel(record?.riskLevel, riskForDomain(domain, prompt));
    const sourceStatus = normalizeSourceStatus(record?.sourceStatus, risk === 'high' ? 'confirmation_required' : 'missing');
    return {
      handleId: stringValue(record?.handleId) || `${domain}_${index + 1}`,
      domain,
      kind: normalizeKind(record?.kind, domain),
      requiredFields: normalizeStringArray(record?.requiredFields),
      providedFields: normalizeFlat(record?.providedFields),
      sourceStatus,
      riskLevel: risk
    };
  });
  if (handles.length === 0) {
    repairs.push('inserted generic data handle');
    handles.push({
      handleId: 'generic_1',
      domain: 'generic',
      kind: 'user_input',
      requiredFields: ['topic'],
      providedFields: { topic: prompt.slice(0, 60) },
      sourceStatus: 'missing',
      riskLevel: 'low'
    });
  }
  return handles;
}

function normalizeActions(input: unknown, prompt: string, handles: UIDataHandle[], repairs: string[]): UIStructureAction[] {
  const raw = Array.isArray(input) ? input : [];
  const risky = isRiskyPrompt(prompt) || handles.some((handle) => handle.riskLevel === 'high');
  const actions = raw.slice(0, 6).map((item, index) => {
    const record = toRecord(item);
    const kind = ['draft', 'confirm', 'refresh', 'navigate'].includes(stringValue(record?.kind)) ? (record?.kind as UIStructureAction['kind']) : risky ? 'confirm' : 'refresh';
    if (kind !== record?.kind) repairs.push(`normalized structure action kind at actions.${index}`);
    return {
      id: stringValue(record?.id) || `action_${index + 1}`,
      label: cleanText(stringValue(record?.label) || (risky ? '确认草稿' : '刷新')),
      kind,
      dataHandleIds: normalizeStringArray(record?.dataHandleIds).filter((id) => handles.some((handle) => handle.handleId === id)),
      requiresConfirmation: Boolean(record?.requiresConfirmation) || risky
    };
  });
  if (actions.length === 0) {
    actions.push({
      id: risky ? 'confirm_draft' : 'refresh',
      label: risky ? '确认草稿' : '刷新',
      kind: risky ? 'confirm' : 'refresh',
      dataHandleIds: handles.map((handle) => handle.handleId),
      requiresConfirmation: risky
    });
    repairs.push('inserted default structure action');
  }
  return actions;
}

function normalizeRisk(input: unknown, prompt: string, handles: UIDataHandle[], repairs: string[]): UIStructurePlan['risk'] {
  const record = toRecord(input);
  const highRisk = isRiskyPrompt(prompt) || handles.some((handle) => handle.riskLevel === 'high');
  const level = normalizeRiskLevel(record?.level, highRisk ? 'high' : 'low');
  const requiresConfirmation = Boolean(record?.requiresConfirmation) || highRisk;
  if (highRisk && !record?.requiresConfirmation) repairs.push('enforced confirmation for risky structure plan');
  return {
    level,
    requiresConfirmation,
    reason: cleanText(stringValue(record?.reason) || (requiresConfirmation ? '涉及外部动作，仅生成草稿并等待确认。' : '展示型结构，无外部副作用。'))
  };
}

function fallbackStructurePlan(prompt: string): UIStructurePlan {
  const handles = fallbackHandlesForPrompt(prompt);
  return {
    version: 'ui-structure.0.1',
    intentSummary: prompt.slice(0, 90),
    uiPatternId: /(打车|飞机|机场|航班|宾馆|酒店|出行|行程)/.test(prompt) ? 'itinerary_flow' : isRiskyPrompt(prompt) ? 'draft_confirm' : 'mixed_stack',
    composition: { layoutMode: 'timeline', density: 'comfortable' },
    sections: fallbackSectionsForPrompt(prompt, handles),
    dataHandles: handles,
    actions: [
      {
        id: 'confirm_draft',
        label: '确认草稿',
        kind: 'confirm',
        dataHandleIds: handles.map((handle) => handle.handleId),
        requiresConfirmation: isRiskyPrompt(prompt)
      }
    ],
    missingData: normalizeMissing([], handles),
    risk: {
      level: isRiskyPrompt(prompt) ? 'high' : 'low',
      requiresConfirmation: isRiskyPrompt(prompt),
      reason: isRiskyPrompt(prompt) ? '涉及外部动作，仅生成草稿。' : '展示型结构。'
    }
  };
}

function fallbackHandlesForPrompt(prompt: string): UIDataHandle[] {
  if (/(打车|飞机|机场|航班|宾馆|酒店|出行|行程)/.test(prompt)) {
    return [
      {
        handleId: 'ride_to_airport',
        domain: 'mobility',
        kind: 'external_provider',
        requiredFields: ['origin', 'destination', 'departureTime'],
        providedFields: { destination: /浦东/.test(prompt) ? '上海浦东国际机场' : '机场' },
        sourceStatus: 'confirmation_required',
        riskLevel: 'high'
      },
      {
        handleId: 'flight_segment',
        domain: 'flight',
        kind: 'external_provider',
        requiredFields: ['flightNo', 'departureAirport', 'arrivalAirport', 'departureTime'],
        providedFields: { departureAirport: /浦东/.test(prompt) ? '上海浦东国际机场' : '出发机场', arrivalCity: /深圳/.test(prompt) ? '深圳' : '目的城市' },
        sourceStatus: 'provider_missing',
        riskLevel: 'medium'
      },
      {
        handleId: 'ride_to_hotel',
        domain: 'mobility',
        kind: 'external_provider',
        requiredFields: ['origin', 'destination'],
        providedFields: { origin: /深圳/.test(prompt) ? '深圳机场' : '到达机场', destination: /宾馆|酒店/.test(prompt) ? '宾馆/酒店' : '目的地' },
        sourceStatus: 'confirmation_required',
        riskLevel: 'high'
      }
    ];
  }
  return [
    {
      handleId: 'generic_1',
      domain: isRiskyPrompt(prompt) ? riskyDomain(prompt) : 'generic',
      kind: isRiskyPrompt(prompt) ? 'external_provider' : 'user_input',
      requiredFields: ['topic'],
      providedFields: { topic: prompt.slice(0, 60) },
      sourceStatus: isRiskyPrompt(prompt) ? 'confirmation_required' : 'missing',
      riskLevel: isRiskyPrompt(prompt) ? 'high' : 'low'
    }
  ];
}

function fallbackSectionsForPrompt(prompt: string, handles: UIDataHandle[]): UIStructureSection[] {
  if (handles.some((handle) => handle.handleId === 'ride_to_airport')) {
    return [
      makeTravelSection('leg_1', '第一段：打车前往浦东机场', 'ride_to_airport', [
        field('origin', '出发地址', '', true),
        field('destination', '目的地', '上海浦东国际机场', true),
        field('departureTime', '出发时间', '', true)
      ]),
      makeTravelSection('leg_2', '第二段：飞机前往深圳', 'flight_segment', [
        field('flightNo', '航班号', '', true),
        field('departureAirport', '出发机场', '上海浦东国际机场', true),
        field('arrivalAirport', '到达机场', '深圳宝安国际机场', true),
        field('departureTime', '起飞时间', '', true)
      ]),
      makeTravelSection('leg_3', '第三段：深圳机场打车去宾馆', 'ride_to_hotel', [
        field('origin', '出发地', '深圳机场', true),
        field('destination', '宾馆名称或地址', '', true)
      ])
    ];
  }
  return [fallbackSection(prompt, handles)];
}

function fallbackSection(prompt: string, handles: UIDataHandle[]): UIStructureSection {
  return {
    sectionId: 'summary',
    title: isRiskyPrompt(prompt) ? '确认草稿' : '信息卡片',
    role: 'primary',
    layout: isRiskyPrompt(prompt) ? 'form' : 'card',
    fields: [field('topic', '目标', prompt.slice(0, 60), true)],
    metrics: [],
    steps: [],
    dataHandleIds: handles.map((handle) => handle.handleId)
  };
}

function makeTravelSection(sectionId: string, title: string, handleId: string, fields: UIStructureField[]): UIStructureSection {
  return {
    sectionId,
    title,
    role: 'primary',
    layout: 'timeline',
    fields,
    metrics: [
      { label: '预估时间', value: '未提供', status: 'provider_missing' },
      { label: '预估费用', value: '未提供', status: 'provider_missing' }
    ],
    steps: [],
    dataHandleIds: [handleId]
  };
}

function compileSection(section: UIStructureSection, handles: UIDataHandle[]): ArkUINode {
  const relatedHandles = section.dataHandleIds.map((id) => handles.find((handle) => handle.handleId === id)).filter((handle): handle is UIDataHandle => Boolean(handle));
  const status = relatedHandles.find((handle) => handle.sourceStatus !== 'provided')?.sourceStatus ?? 'provided';
  return {
    type: 'Card',
    props: { title: section.title, subtitle: `${section.layout} · ${status}` },
    children: [
      {
        type: 'Row',
        children: relatedHandles.map((handle) => ({
          type: 'Badge' as ArkUIComponentType,
          props: { text: `${handle.domain}:${handle.sourceStatus}` }
        }))
      },
      ...section.fields.map((item) => ({
        type: 'Input' as ArkUIComponentType,
        props: {
          label: item.label,
          placeholder: item.value || '待补充'
        }
      })),
      ...section.metrics.map((item) => ({
        type: 'Metric' as ArkUIComponentType,
        props: { label: item.label, value: item.value || item.status }
      })),
      ...section.steps.map((item) => ({
        type: 'Notice' as ArkUIComponentType,
        props: { title: item.title, text: item.description || item.status }
      }))
    ]
  };
}

function compileMissingNotices(plan: UIStructurePlan): ArkUINode[] {
  const missing = plan.missingData.slice(0, 10);
  if (missing.length === 0) return [];
  return [
    {
      type: 'Notice',
      props: {
        title: '缺失数据与安全状态',
        text: `${missing.join('、')}。${plan.risk.requiresConfirmation ? '涉及外部动作，必须确认后继续。' : '请补充数据源。'}`
      }
    }
  ];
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

function metricsFromArkUI(result: CompareGenerationResult['arkuiResult']): GenerationMetrics {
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

function metricsFromStructure(result: UIStructureGenerationResult): GenerationMetrics {
  return {
    backend: result.backend,
    model: result.model,
    profile: result.profile,
    modelElapsedMs: result.modelElapsedMs,
    totalElapsedMs: result.elapsedMs,
    usage: result.usage,
    valid: result.validationTrace.valid,
    status: result.validationTrace.valid ? result.structurePlan.uiPatternId : `repaired ${result.validationTrace.repairs.length}`
  };
}

function normalizeFields(input: unknown): UIStructureField[] {
  return (Array.isArray(input) ? input : []).slice(0, 12).map((item, index) => {
    const record = toRecord(item);
    return field(stringValue(record?.key) || `field_${index + 1}`, stringValue(record?.label) || `字段 ${index + 1}`, stringValue(record?.value), Boolean(record?.required), normalizeInputType(record?.inputType));
  });
}

function normalizeMetrics(input: unknown): UIStructureMetric[] {
  return (Array.isArray(input) ? input : []).slice(0, 8).map((item, index) => {
    const record = toRecord(item);
    return {
      label: cleanText(stringValue(record?.label) || `指标 ${index + 1}`),
      value: cleanText(stringValue(record?.value) || '未提供'),
      status: normalizeSourceStatus(record?.status, 'missing')
    };
  });
}

function normalizeSteps(input: unknown): UIStructureStep[] {
  return (Array.isArray(input) ? input : []).slice(0, 8).map((item, index) => {
    const record = toRecord(item);
    return {
      title: cleanText(stringValue(record?.title) || `步骤 ${index + 1}`),
      description: cleanText(stringValue(record?.description)),
      status: normalizeSourceStatus(record?.status, 'missing'),
      dataHandleIds: normalizeStringArray(record?.dataHandleIds)
    };
  });
}

function field(key: string, label: string, value: string, required: boolean, inputType: UIStructureField['inputType'] = 'text'): UIStructureField {
  return { key, label: cleanText(label), value: cleanText(value), required, inputType };
}

function normalizeRole(input: unknown): UIStructureSection['role'] {
  const value = stringValue(input);
  return ['primary', 'supporting', 'confirm', 'notice'].includes(value) ? (value as UIStructureSection['role']) : 'primary';
}

function normalizeLayout(input: unknown): UIStructureSection['layout'] {
  const value = stringValue(input);
  return ['card', 'timeline', 'form', 'metric_grid', 'list'].includes(value) ? (value as UIStructureSection['layout']) : 'card';
}

function normalizeInputType(input: unknown): UIStructureField['inputType'] {
  const value = stringValue(input);
  return ['text', 'date', 'time', 'select', 'number'].includes(value) ? (value as UIStructureField['inputType']) : 'text';
}

function normalizeDomain(input: unknown, prompt: string): StructureDomain {
  const value = stringValue(input);
  if (['mobility', 'flight', 'hotel', 'finance', 'weather', 'message', 'device', 'generic'].includes(value)) return value as StructureDomain;
  return riskyDomain(prompt);
}

function normalizeKind(input: unknown, domain: StructureDomain): DataHandleKind {
  const value = stringValue(input);
  if (['user_input', 'tool_result', 'external_provider', 'derived'].includes(value)) return value as DataHandleKind;
  return ['mobility', 'flight', 'hotel', 'weather', 'finance', 'device'].includes(domain) ? 'external_provider' : 'user_input';
}

function normalizeSourceStatus(input: unknown, fallback: SourceStatus): SourceStatus {
  const value = stringValue(input);
  return ['provided', 'missing', 'provider_missing', 'confirmation_required'].includes(value) ? (value as SourceStatus) : fallback;
}

function normalizeRiskLevel(input: unknown, fallback: RiskLevel): RiskLevel {
  const value = stringValue(input);
  return ['low', 'medium', 'high'].includes(value) ? (value as RiskLevel) : fallback;
}

function riskForDomain(domain: StructureDomain, prompt: string): RiskLevel {
  if (isRiskyPrompt(prompt) || ['mobility', 'finance', 'device', 'message'].includes(domain)) return 'high';
  if (['flight', 'hotel'].includes(domain)) return 'medium';
  return 'low';
}

function normalizeMissing(missing: string[], handles: UIDataHandle[]): string[] {
  const fromHandles = handles.flatMap((handle) => handle.requiredFields.filter((key) => !handle.providedFields[key]));
  return [...new Set([...missing, ...fromHandles])].filter(Boolean).slice(0, 20);
}

function patternTitle(pattern: UIPatternId): string {
  const map: Record<UIPatternId, string> = {
    single_status: '状态卡结构',
    multi_step_timeline: '多步骤时间线',
    form_collect: '信息收集表单',
    dashboard_summary: '指标概览',
    comparison_matrix: '对比矩阵',
    decision_support: '决策辅助',
    draft_confirm: '草稿确认',
    monitoring_panel: '监控面板',
    itinerary_flow: '复合行程卡',
    mixed_stack: '混合结构卡'
  };
  return map[pattern];
}

function isRiskyPrompt(prompt: string): boolean {
  return /(付款|支付|发短信|发送|打车|叫车|空调|灯|设备|控制|下单|订票)/.test(prompt);
}

function riskyDomain(prompt: string): StructureDomain {
  if (/(付款|支付|账单)/.test(prompt)) return 'finance';
  if (/(发短信|短信|微信|发送|回复)/.test(prompt)) return 'message';
  if (/(空调|灯|设备|控制)/.test(prompt)) return 'device';
  if (/(打车|叫车|机场|出行)/.test(prompt)) return 'mobility';
  if (/(天气|气温|带伞)/.test(prompt)) return 'weather';
  return 'generic';
}

function cleanText(input: string): string {
  return input
    .replace(/已付款|付款成功|支付成功/g, '待用户确认付款')
    .replace(/已发送|发送成功/g, '待用户确认发送')
    .replace(/已执行|设备已控制/g, '待用户确认执行')
    .trim();
}

function normalizeFlat(input: unknown): Record<string, string> {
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
  return [...new Set(input.filter((item) => ['string', 'number', 'boolean'].includes(typeof item)).map((item) => cleanText(String(item))).filter(Boolean))];
}

function stringValue(input: unknown): string {
  return typeof input === 'string' || typeof input === 'number' || typeof input === 'boolean' ? String(input) : '';
}

function toRecord(input: unknown): Record<string, unknown> | undefined {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;
}

function createRuntime(profile: ModelProfile): InferenceRuntime {
  if (profile.runtime === 'ollama') return new OllamaRuntime();
  if (profile.runtime === 'openai-compatible') return new OpenAICompatibleRuntime();
  return new LlamaCppRuntime();
}
