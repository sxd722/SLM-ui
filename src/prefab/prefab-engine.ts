import { z } from 'zod';
import path from 'node:path';
import fs from 'node:fs';
import { mkdir, appendFile } from 'node:fs/promises';
import { loadModelConfig } from '../inference/config';
import { extractFirstJsonObject, safeJsonParse } from '../inference/json-extractor';
import { LlamaCppRuntime } from '../inference/llama-cpp-runtime';
import { OllamaRuntime } from '../inference/ollama-runtime';
import { OpenAICompatibleRuntime } from '../inference/openai-compatible-runtime';
import type { InferenceRuntime } from '../inference/runtime';
import type { GenerationRequest, ModelProfile, RuntimeUsage } from '../inference/types';
import { normalizeIntentFrame } from '../content-planner/intent-frame';
import { createAppFunctionRegistry } from '../content-planner/appfunction-registry';
import { createLocalProductProvider } from '../content-planner/local-product-provider';
import { planPrefabContent } from '../content-planner/content-planner';

export type BundleId = 'single_card' | 'card_with_confirm' | 'dashboard_stack' | 'timeline_flow' | 'form_then_result';
export type PrefabSize = 'tiny' | 'medium' | 'large';
export type OrchestratorMode = 'local-0.5b' | 'glm51' | 'glm4-flash' | 'auto';

export interface PrefabRenderPlan {
  version: 'prefab.0.1';
  intentId: string;
  prefabId: string;
  bundleId: BundleId;
  confidence: number;
  slots: Record<string, string>;
  dataHints: Record<string, string>;
}

export interface RenderConfig {
  tone: string;
  fields: string[];
  fieldLabels?: Record<string, string>;
  note?: string;
  actions?: string[];
  list?: string[];
}

export interface ContentContract {
  requiredProviderType: string;
  subjectRole: string;
  defaultFieldRoles: string[];
  minSubjects: number;
  minFields: number;
  maxFields: number;
}

export interface PrefabDefinition {
  intentId: string;
  prefabId: string;
  title: string;
  description: string;
  bundleId: BundleId;
  requiredSlots: string[];
  optionalSlots: string[];
  examples: string[];
  keywords: string[];
  domainTags: string[];
  taskTags: string[];
  uiIntentTags: string[];
  dataNeeds: string[];
  riskLevel: 'low' | 'medium' | 'high';
  renderConfig?: RenderConfig;
  contentContract?: ContentContract;
}

export interface PrefabCandidate {
  prefabId: string;
  intentId: string;
  title: string;
  description: string;
  score: number;
  facetScore: number;
  lexicalScore: number;
  embeddingScore: number;
  slotCoveragePrior: number;
  matchedFacets: string[];
  domainTags: string[];
  taskTags: string[];
  uiIntentTags: string[];
  dataNeeds: string[];
  requiredSlots: string[];
  optionalSlots: string[];
}

export interface QueryFacets {
  domainTags: string[];
  taskTags: string[];
  uiIntentTags: string[];
  entities: string[];
  time?: string;
  action?: string;
}

export type ToolName =
  | 'time.resolveCountdownTarget'
  | 'time.prepareAlarm'
  | 'time.startTimer'
  | 'time.lookupWorldClock'
  | 'weather.getForecast'
  | 'message.composeGreeting'
  | 'communication.prepareSendConfirmation'
  | 'mobility.prepareRideRequest'
  | 'device.prepareSystemAction'
  | 'sports.getLiveContext'
  | 'media.preparePlayback'
  | 'health.prepareSleepNudge'
  | 'health.prepareMedicationReminder'
  | 'health.logWaterIntake'
  | 'health.logWorkout'
  | 'focus.prepareDndSession'
  | 'iot.prepareDeviceCommand'
  | 'shopping.prepareDecision'
  | 'finance.prepareBillReminder'
  | 'communication.prepareReplyDraft'
  | 'communication.prepareQuickReply'
  | 'communication.prepareShareCard'
  | 'security.prepareSafetyChecklist'
  | 'checklist.prepareItems'
  | 'util.calculateAaSplit'
  | 'util.convertUnit'
  | 'util.prepareQrAction'
  | 'generic.prepareCard';

export interface ToolDefinition {
  name: ToolName;
  description: string;
  requiredArgs: string[];
  riskLevel: 'low' | 'medium' | 'high';
  requiresConfirmation: boolean;
}

export interface OrchestrationItem {
  prefabId: string;
  intentId: string;
  role: 'primary' | 'supporting' | 'confirm' | 'clarify';
  size: PrefabSize;
  displayPriority: number;
  layoutArea: string;
  slots: Record<string, string>;
  selectedTool: ToolName;
  toolArgs: Record<string, string>;
  confidence: number;
  requiresConfirmation: boolean;
}

export interface OrchestrationPlan {
  version: 'orchestration.0.1';
  intentSummary: string;
  items: OrchestrationItem[];
  composition: {
    mode: 'single' | 'stack' | 'sequence';
    layoutMode: 'single' | 'stack' | 'grid' | 'summary_plus_actions';
    reason: string;
  };
  needsCloudFallback: boolean;
}

export interface TeacherTrace {
  version: 'teacher-trace.0.1';
  intentSummary: string;
  subIntents: Array<{ id: string; summary: string; evidence: string }>;
  candidatePrefabs: Array<{ prefabId: string; reason: string; score?: number }>;
  selectedElements: Array<{ prefabId: string; size: PrefabSize; reason: string }>;
  compositionDecision: { layoutMode: OrchestrationPlan['composition']['layoutMode']; reason: string };
  toolBindingDecision: Array<{ prefabId: string; toolName: ToolName; reason: string }>;
  riskDecision: Array<{ prefabId: string; risk: string; requiresConfirmation: boolean; reason: string }>;
  trainingTarget: {
    orchestrationPlan: OrchestrationPlan;
  };
}

export interface ToolCallInput {
  toolName: ToolName;
  prefabId: string;
  slots?: Record<string, string>;
  toolArgs?: Record<string, string>;
  context?: Record<string, unknown>;
}

export interface ToolCallResult {
  toolName: ToolName;
  prefabId: string;
  status: 'ready' | 'needs_input' | 'provider_missing' | 'draft_only' | 'confirmation_required';
  provider: 'local-mock';
  data: Record<string, unknown>;
  missing: string[];
  elapsedMs: number;
  requiresConfirmation: boolean;
  simulation: {
    enabled: true;
    state: 'preview' | 'draft' | 'confirmation' | 'simulated_complete';
    disclaimer: string;
  };
}

export interface PrefabGenerationResult {
  id: string;
  prompt: string;
  plan: PrefabRenderPlan;
  props: Record<string, unknown>;
  orchestrationPlan?: OrchestrationPlan;
  localOrchestratorTrace?: {
    rawOutput: string;
    extractedJson?: string;
    parseError?: string;
  };
  validatorTrace?: {
    errors: string[];
    repairs: string[];
    fallbackRequired: boolean;
    fallbackReason?: string;
  };
  cloudFallbackTrace?: {
    attempted: boolean;
    used: boolean;
    rawOutput?: string;
    error?: string;
    elapsedMs?: number;
  };
  toolBindings?: OrchestrationItem[];
  toolResults?: ToolCallResult[];
  teacherTrace?: TeacherTrace;
  // Capability-aware content planning. Attached only for prefabs that declare a
  // contentContract; absent (undefined) for legacy prefabs so old renderers and
  // A2UI/structure baselines keep working unchanged.
  contentPlans?: unknown[];
  contentData?: unknown[];
  contentPlannerTrace?: unknown[];
  debug: {
    routeMarkdown: string;
    backend?: string;
    profile: string;
    model: string;
    elapsedMs: number;
    rawOutput: string;
    extractedJson?: string;
    normalizedFrom: 'model' | 'retriever_fallback' | 'parse_repair' | 'retriever_fast_path';
    candidates: PrefabCandidate[];
    queryFacets: QueryFacets;
    embeddingStatus: 'enabled' | 'disabled' | 'failed';
    embeddingModel?: string;
    embeddingError?: string;
    skippedModel: boolean;
    skipReason?: string;
    retrievalElapsedMs: number;
    modelElapsedMs: number;
    usage?: RuntimeUsage;
    missingData: string[];
    fallbackReason?: string;
  };
}

export interface PrefabChatResult {
  id: string;
  prompt: string;
  profile: string;
  backend?: string;
  elapsedMs: number;
  text: string;
}

export const prefabRequestSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  profile: z.string().optional(),
  orchestrator: z.enum(['local-0.5b', 'glm51', 'glm4-flash', 'auto']).optional(),
  teacherTrace: z.boolean().optional()
});

export const prefabChatSchema = z.object({
  id: z.string().min(1).optional(),
  prompt: z.string().min(1),
  profile: z.string().optional()
});

export const prefabToolCallSchema = z.object({
  actionId: z.string().min(1).optional(),
  toolName: z.string().min(1),
  prefabId: z.string().min(1),
  slots: z.record(z.string()).optional(),
  toolArgs: z.record(z.string()).optional(),
  context: z.record(z.unknown()).optional()
});

export interface PrefabRetrievalHealth {
  embeddingStatus: 'idle' | 'warming' | 'ready' | 'failed' | 'disabled';
  embeddingModel: string;
  prefabEmbeddingCount: number;
  warmupElapsedMs?: number;
  error?: string;
}

const retrievalHealth: PrefabRetrievalHealth = {
  embeddingStatus: process.env.PREFAB_EMBEDDING_DISABLED === '1' ? 'disabled' : 'idle',
  embeddingModel: embeddingModelName(),
  prefabEmbeddingCount: 0
};

interface RegistryEntryJson extends PrefabDefinition {
  tags?: Partial<Pick<PrefabDefinition, 'domainTags' | 'taskTags' | 'uiIntentTags' | 'dataNeeds'>>;
}

interface IntentRule {
  id: string;
  regex: string;
  prefabId?: string;
  disambiguator?: {
    sportsRegex: string;
    sportsPrefabId: string;
    defaultPrefabId: string;
  };
}

interface DomainVocab {
  domains: Array<{ tag: string; regex: string }>;
  tasks: Array<{ tag: string; regex: string }>;
  uiIntents: Array<{ tag: string; regex: string }>;
  promptClasses?: Record<string, { regex: string; description?: string }>;
}

const prefabsDataDir = path.resolve(process.cwd(), 'data', 'prefabs');

interface PrefabFileLoadStatus {
  name: string;
  source: 'json' | 'missing' | 'error';
  error?: string;
}

const prefabFileLoadStatus: PrefabFileLoadStatus[] = [];

function readPrefabsJson<T>(name: string): T | undefined {
  try {
    const filePath = path.join(prefabsDataDir, name);
    if (!fs.existsSync(filePath)) {
      prefabFileLoadStatus.push({ name, source: 'missing' });
      return undefined;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
    prefabFileLoadStatus.push({ name, source: 'json' });
    return parsed;
  } catch (error) {
    prefabFileLoadStatus.push({ name, source: 'error', error: (error as Error).message });
    return undefined;
  }
}

export interface RegistryHealth {
  registrySource: 'json' | 'fallback';
  prefabCount: number;
  baseCount: number;
  additionsCount: number;
  intentRuleCount: number;
  domainCount: number;
  taskCount: number;
  files: PrefabFileLoadStatus[];
}

export function registryHealth(): RegistryHealth {
  return {
    registrySource: registryFromJson.length > 0 ? 'json' : 'fallback',
    prefabCount: registry.length,
    baseCount: baseLoadedCount,
    additionsCount: additionsLoadedCount,
    intentRuleCount: intentRules.length,
    domainCount: domainVocab?.domains.length ?? 0,
    taskCount: domainVocab?.tasks.length ?? 0,
    files: prefabFileLoadStatus
  };
}

const domainVocab: DomainVocab | undefined = readPrefabsJson<DomainVocab>('domain-vocab.json');
const intentRules: IntentRule[] = readPrefabsJson<{ rules: IntentRule[] }>('intent-rules.json')?.rules ?? [];

function normalizeRegistryEntry(entry: RegistryEntryJson): PrefabDefinition {
  return {
    intentId: entry.intentId,
    prefabId: entry.prefabId,
    title: entry.title,
    description: entry.description,
    bundleId: entry.bundleId,
    requiredSlots: entry.requiredSlots,
    optionalSlots: entry.optionalSlots,
    examples: entry.examples,
    keywords: entry.keywords,
    riskLevel: entry.riskLevel,
    domainTags: entry.tags?.domainTags ?? ['generic'],
    taskTags: entry.tags?.taskTags ?? [],
    uiIntentTags: entry.tags?.uiIntentTags ?? ['card'],
    dataNeeds: entry.tags?.dataNeeds ?? ['user_context'],
    renderConfig: entry.renderConfig,
    contentContract: entry.contentContract
  };
}

function loadRegistryFromJson(): { entries: PrefabDefinition[]; baseCount: number; additionsCount: number } {
  const base = readPrefabsJson<{ prefabs: RegistryEntryJson[] }>('registry-base.json');
  const additions = readPrefabsJson<{ prefabs: RegistryEntryJson[] }>('registry-additions.json');
  const baseCount = base?.prefabs?.length ?? 0;
  const additionsCount = additions?.prefabs?.length ?? 0;
  const entries: PrefabDefinition[] = [];
  if (base?.prefabs) entries.push(...base.prefabs.map(normalizeRegistryEntry));
  if (additions?.prefabs) entries.push(...additions.prefabs.map(normalizeRegistryEntry));
  return { entries, baseCount, additionsCount };
}

const registryFromJsonResult = loadRegistryFromJson();
const registryFromJson = registryFromJsonResult.entries;
const additionsLoadedCount = registryFromJsonResult.additionsCount;
const baseLoadedCount = registryFromJsonResult.baseCount;

/**
 * Surface registry-loading problems loudly instead of silently degrading.
 * A missing/failed registry JSON means intent matching falls back to the tiny
 * built-in set, which looks like "the model/retriever is broken" but is really
 * a startup-path problem (wrong cwd, missing data/, corrupted file). Warn once
 * so the operator sees the real cause in the console.
 */
function warnRegistryFallback(): void {
  const missing = prefabFileLoadStatus.filter((item) => item.source === 'missing' || item.source === 'error');
  if (missing.length === 0) return;
  console.warn(
    `[prefab-engine] registry JSON missing/failed in ${prefabsDataDir} — using built-in fallback. ` +
      `Check the data/prefabs directory is present relative to the process cwd. ` +
      `Affected: ${missing.map((item) => `${item.name}(${item.source})`).join(', ')}.`
  );
}
// Also warn at load time when ANY key file failed, even if the registry
// partially loaded (silent degradation is the failure mode this guards).
warnRegistryFallback();

function compiledDomainRegexes(): Array<{ kind: 'domain' | 'task' | 'ui'; tag: string; re: RegExp }> {
  if (!domainVocab) return [];
  const out: Array<{ kind: 'domain' | 'task' | 'ui'; tag: string; re: RegExp }> = [];
  for (const item of domainVocab.domains) out.push({ kind: 'domain', tag: item.tag, re: new RegExp(item.regex, 'i') });
  for (const item of domainVocab.tasks) out.push({ kind: 'task', tag: item.tag, re: new RegExp(item.regex, 'i') });
  for (const item of domainVocab.uiIntents) out.push({ kind: 'ui', tag: item.tag, re: new RegExp(item.regex, 'i') });
  return out;
}

const facetRegexBank = compiledDomainRegexes();

function compiledIntentRules(): Array<{ id: string; re: RegExp; prefabId?: string; disambiguator?: { sportsRe: RegExp; sportsPrefabId: string; defaultPrefabId: string } }> {
  return intentRules.map((rule) => ({
    id: rule.id,
    re: new RegExp(rule.regex, 'i'),
    prefabId: rule.prefabId,
    disambiguator: rule.disambiguator
      ? {
          sportsRe: new RegExp(rule.disambiguator.sportsRegex, 'i'),
          sportsPrefabId: rule.disambiguator.sportsPrefabId,
          defaultPrefabId: rule.disambiguator.defaultPrefabId
        }
      : undefined
  }));
}

const intentRuleBank = compiledIntentRules();

export const toolRegistry: ToolDefinition[] = [
  tool('time.resolveCountdownTarget', 'Resolve user-provided countdown target time without inventing dates.', ['eventName'], 'low', false),
  tool('weather.getForecast', 'Prepare a weather data request. Mock mode never invents weather facts.', ['city'], 'low', false),
  tool('message.composeGreeting', 'Draft a greeting or care message for user confirmation.', ['target'], 'medium', true),
  tool('communication.prepareSendConfirmation', 'Prepare a send-confirmation UI, never send automatically.', ['recipient'], 'high', true),
  tool('mobility.prepareRideRequest', 'Prepare a ride request draft without price or vehicle facts.', ['destination'], 'high', true),
  tool('device.prepareSystemAction', 'Prepare a device/system maintenance action list.', ['issue'], 'medium', true),
  tool('sports.getLiveContext', 'Prepare a sports data request. Mock mode never invents scores.', ['eventName'], 'low', false),
  tool('media.preparePlayback', 'Prepare local playback controls without starting playback.', ['deviceName'], 'low', true),
  tool('health.prepareSleepNudge', 'Prepare a non-medical sleep reminder.', ['sleepHours'], 'medium', true),
  tool('focus.prepareDndSession', 'Prepare a do-not-disturb session configuration.', ['eventName'], 'medium', true),
  tool('iot.prepareDeviceCommand', 'Prepare an IoT command confirmation, never execute directly.', ['deviceName', 'action'], 'high', true),
  tool('shopping.prepareDecision', 'Prepare shopping comparison dimensions without live price facts.', ['product'], 'medium', false),
  tool('finance.prepareBillReminder', 'Prepare a bill reminder, never pay automatically.', ['billName'], 'high', true),
  tool('communication.prepareReplyDraft', 'Prepare a reply draft for user confirmation.', ['recipient', 'topic'], 'medium', true),
  tool('security.prepareSafetyChecklist', 'Prepare a security checklist, never change account state.', ['issue'], 'high', true),
  tool('checklist.prepareItems', 'Prepare a checklist scaffold from user context.', ['eventName'], 'low', false),
  tool('time.prepareAlarm', 'Prepare an alarm confirmation; never modify system alarms without user confirm.', ['alarmTime'], 'low', true),
  tool('time.startTimer', 'Start a local countdown timer for the given duration.', ['duration'], 'low', false),
  tool('time.lookupWorldClock', 'Look up the current time in another timezone; missing data shows placeholder.', ['city'], 'low', false),
  tool('health.prepareMedicationReminder', 'Prepare a non-medical medication reminder for confirmation.', ['medicationName'], 'medium', true),
  tool('health.logWaterIntake', 'Record a local water-intake entry and show progress.', ['amount'], 'low', false),
  tool('health.logWorkout', 'Record a local workout entry and show summary.', ['activity'], 'low', false),
  tool('communication.prepareQuickReply', 'Draft a quick-reply template for user confirmation before sending.', ['recipient'], 'medium', true),
  tool('communication.prepareShareCard', 'Wrap content into a share confirmation card; never auto-send.', ['recipient'], 'medium', true),
  tool('util.calculateAaSplit', 'Locally compute per-person split amount; no external data.', ['totalAmount'], 'low', false),
  tool('util.convertUnit', 'Locally convert length/weight/temperature units; FX shows placeholder when missing.', ['expression'], 'low', false),
  tool('util.prepareQrAction', 'Prepare a QR-code action confirmation; never auto-navigate or auto-pay.', ['qrTarget'], 'medium', true),
  tool('generic.prepareCard', 'Prepare generic card placeholder data.', ['topic'], 'low', false)
];

export const registry: PrefabDefinition[] = registryFromJson.length > 0
  ? registryFromJson
  : (warnRegistryFallback(), [
      prefab('time.countdown', 'time.countdown_card', '倒计时卡片', '为日期、考试、发布、纪念日等事件生成倒计时卡片；没有目标时间时显示待补充。', 'single_card', ['eventName'], ['targetDate', 'targetTime'], ['给6月28日马拉松做一个倒计时', '产品发布会倒计时', '明天考试倒计时'], ['倒计时', '计时', '距离', '还有多久', '发布会', '考试', '纪念日'], 'low', {
        domainTags: ['time', 'event'],
        taskTags: ['countdown'],
        uiIntentTags: ['single_card', 'countdown'],
        dataNeeds: ['user_context']
      }),
      prefab('event.countdown', 'event.countdown_card', '活动倒计时', '为演出、比赛、会议、发布等活动生成观赛/参与倒计时卡片。', 'single_card', ['eventName'], ['targetDate', 'venue'], ['演唱会开场倒计时', '明天会议倒计时', '活动开始前提醒我'], ['活动', '演唱会', '会议', '比赛', '开场', '开始', '倒计时', '观赛'], 'low', {
        domainTags: ['event'],
        taskTags: ['countdown', 'reminder'],
        uiIntentTags: ['single_card', 'countdown'],
        dataNeeds: ['user_context']
      }),
      prefab('sports.watch.countdown', 'sports.watch_countdown', '观赛倒计时', '为体育赛事、联赛、球队比赛生成观赛倒计时；不伪造开赛时间或比分。', 'single_card', ['eventName'], ['targetDate', 'leagueName', 'homeTeam', 'awayTeam'], ['生成一场苏超观赛倒计时', '世界杯观赛倒计时', '湖人勇士比赛开始倒计时'], ['苏超', '英超', '中超', '世界杯', 'NBA', '观赛', '看球', '比赛', '联赛', '足球', '篮球', '倒计时', '开赛'], 'low', {
        domainTags: ['sports', 'event'],
        taskTags: ['countdown'],
        uiIntentTags: ['single_card', 'countdown'],
        dataNeeds: ['user_context']
      }),
      prefab('care.proactive.message', 'care.proactive_message', '主动关怀消息', '天气、健康、出行异常时生成一条待确认的关怀消息。', 'card_with_confirm', ['target', 'reason'], ['channel', 'messageTone'], ['天气突然降温提醒妈妈', '暴雨给家人发微信提醒', '帮我关心一下朋友别忘带伞'], ['关怀', '亲人', '家人', '妈妈', '老妈', '朋友', '提醒', '微信', '短信', '降温', '暴雨'], 'medium'),
      prefab('mobility.ride.hailing', 'mobility.ride_hailing', '打车出行建议', '根据目的地和出行原因展示叫车确认卡；没有真实运力数据时显示待接入状态。', 'card_with_confirm', ['destination'], ['origin', 'reason'], ['下雨了帮我打车去公司', '去机场叫车', '帮我生成打车卡片'], ['打车', '叫车', '网约车', '出租车', '公司', '机场', '目的地', '下雨'], 'high'),
      prefab('device.system.governance', 'device.system_governance', '系统治理建议', '电量、存储、网络、隐私等设备问题的一键治理确认卡。', 'card_with_confirm', ['issue'], ['severity', 'suggestionAction'], ['电量低开启省电', '存储空间不足清理缓存', '屏幕使用太久提醒休息'], ['电量', '省电', '存储', '内存', '清理', '屏幕', '网络', '隐私', '设备'], 'medium'),
      prefab('sports.live.companion', 'sports.live_companion', '赛事实时伴随', '展示赛事、球队和实时数据缺失态；不伪造比分。', 'dashboard_stack', ['matchName'], ['homeTeam', 'awayTeam'], ['湖人勇士比分', 'NBA比赛实时卡片', '世界杯赛程伴随'], ['比赛', '比分', 'NBA', '足球', '篮球', '赛程', '湖人', '勇士'], 'low'),
      prefab('media.audio.play', 'media.headphone_music', '耳机音乐控制', '耳机连接后展示音乐控制卡；仅展示用户给出的歌曲和设备。', 'single_card', ['deviceName'], ['songName', 'artist', 'playState'], ['AirPods连接后播放音乐', '耳机连接放一首歌', '播放Blinding Lights'], ['耳机', 'AirPods', '音乐', '播放', '歌曲', '暂停', '音量'], 'low'),
      prefab('health.sleep.nudge', 'health.sleep_nudge', '睡眠健康提醒', '展示睡眠不足提醒和助眠确认，不生成医疗结论。', 'card_with_confirm', ['sleepHours'], ['suggestion', 'targetBedtime'], ['昨晚只睡了5小时提醒早睡', '睡眠不足生成助眠卡片'], ['睡眠', '早睡', '助眠', '休息', '熬夜', '健康'], 'medium'),
      prefab('focus.dnd.start', 'focus.dnd_session', '日程免打扰', '根据会议或深度工作日程生成免打扰状态卡。', 'single_card', ['eventName'], ['duration', 'allowedContacts'], ['会议期间打开免打扰', '架构评审会1小时免打扰', '深度工作勿扰'], ['免打扰', '会议', '日程', '专注', '勿扰', '拦截', '通知'], 'medium'),
      prefab('weather.action', 'weather.action_advice', '天气行动建议', '基于城市、日期和用户目标展示天气数据源缺失态与行动建议入口。', 'dashboard_stack', ['city'], ['date', 'action'], ['上海今天带伞吗', '明天北京天气行动卡', '降温提醒穿衣'], ['天气', '温度', '降雨', '带伞', '气温', '穿衣', '城市'], 'low'),
      prefab('home.iot.control', 'home.iot_control', '智能家居控制', '空调、灯、窗帘等设备控制确认卡；不直接执行真实设备动作。', 'card_with_confirm', ['deviceName', 'action'], ['room'], ['回家前打开空调', '关闭客厅灯', '调高卧室温度'], ['空调', '灯', '窗帘', '家居', '打开', '关闭', '温度', '房间'], 'high'),
      prefab('shopping.decision', 'shopping.price_decision', '购物决策', '商品、预算、比较维度和购买确认；无实时价格时显示数据源缺失。', 'dashboard_stack', ['product'], ['budget', 'criteria'], ['耳机降价了买不买', '对比两款手机', '帮我判断这个商品值得买吗'], ['购物', '商品', '买', '比价', '价格', '预算', '优惠', '值得'], 'medium'),
      prefab('finance.bill.reminder', 'finance.bill_reminder', '账单提醒', '账单到期、金额和风险提醒；资金动作必须确认。', 'card_with_confirm', ['billName'], ['amount', 'dueDate'], ['信用卡账单快到期', '提醒我还花呗', '房租到期提醒'], ['账单', '信用卡', '还款', '到期', '金额', '房租', '花呗'], 'high'),
      prefab('communication.reply.draft', 'communication.reply_draft', '回复草稿', '为消息生成待确认回复草稿，用户确认前不发送。', 'form_then_result', ['recipient', 'topic'], ['tone', 'channel'], ['帮我回复老板今晚会议', '给客户写个确认回复', '礼貌回复朋友'], ['回复', '老板', '客户', '消息', '草稿', '微信', '邮件', '语气'], 'medium'),
      prefab('security.privacy.alert', 'security.privacy_alert', '安全隐私提醒', '异地登录、权限风险、改密冻结等安全建议。', 'card_with_confirm', ['issue'], ['account', 'deviceName'], ['发现异地登录怎么办', '账号安全提醒', '应用权限异常'], ['安全', '隐私', '登录', '异地', '账号', '密码', '权限', '冻结'], 'high'),
      prefab('checklist.preparation', 'checklist.preparation', '准备清单', '为考试、马拉松、旅行、会议等生成待办清单结构。', 'timeline_flow', ['eventName'], ['targetDate'], ['明天马拉松准备清单', '出差前准备事项', '考试前要准备什么'], ['清单', '准备', '待办', '马拉松', '考试', '出差', '旅行'], 'low'),
      prefab('generic.status', 'generic.status_card', '通用状态卡', '展示一个状态、原因和下一步。', 'single_card', ['topic'], ['status'], ['帮我生成状态卡', '展示当前进展'], ['状态', '进展', '概览'], 'low'),
      prefab('generic.action', 'generic.action_card', '通用行动卡', '展示目标、行动和确认按钮。', 'card_with_confirm', ['action'], ['target'], ['帮我做一个操作卡片', '生成一个一键处理入口'], ['操作', '行动', '一键', '处理'], 'medium'),
      prefab('generic.form', 'generic.form_card', '通用表单卡', '收集用户需要补充的信息。', 'form_then_result', ['topic'], ['field'], ['做一个登记表单', '收集报名信息'], ['表单', '登记', '收集', '填写', '报名'], 'low'),
      prefab('generic.comparison', 'generic.comparison_card', '通用对比卡', '对比多个候选项；无数据时提示需提供候选。', 'dashboard_stack', ['topic'], ['criteria'], ['帮我对比两个方案', '比较不同选择'], ['对比', '比较', '方案', '选择'], 'low'),
      prefab('generic.timeline', 'generic.timeline_card', '通用时间线卡', '展示事件进度或计划安排。', 'timeline_flow', ['eventName'], ['targetDate'], ['做一个项目时间线', '安排今天的计划'], ['时间线', '计划', '安排', '流程'], 'low'),
      prefab('generic.dashboard', 'generic.dashboard_card', '通用仪表盘', '聚合多个指标；缺数据时显示待接入。', 'dashboard_stack', ['topic'], ['metric'], ['生成一个仪表盘', '做一个概览面板'], ['仪表盘', '面板', '概览', '指标'], 'low'),
      prefab('generic.clarify', 'generic.clarify_card', '需求澄清', '当无法确定需求时，请用户补充目标、数据和动作。', 'form_then_result', ['topic'], [], ['我想做个东西', '帮我弄一下'], ['帮助', '生成', '卡片', '界面'], 'low')
    ]);

export async function generatePrefab(
  request: GenerationRequest,
  options: {
    configPath?: string;
    profileName?: string;
    orchestrator?: OrchestratorMode;
    teacherTrace?: boolean;
    fullRegistry?: boolean;
    allowCloudFallback?: boolean;
  } = {}
): Promise<PrefabGenerationResult> {
  const config = await loadModelConfig(options.configPath);
  const requestedProfileName = options.profileName ?? request.profileName ?? request.profile ?? 'qwen05b_prefab';
  const orchestrator = options.orchestrator ?? orchestratorForProfile(requestedProfileName);
  const profileName = profileNameForOrchestrator(requestedProfileName, orchestrator);
  const profile = config.profiles[profileName];
  if (!profile) throw new Error(`Unknown model profile: ${profileName}`);
  const wantsTeacherTrace = options.teacherTrace ?? (orchestrator === 'glm51' || orchestrator === 'glm4-flash');
  const cloudFirst = orchestrator === 'glm51' || orchestrator === 'glm4-flash' || Boolean(options.fullRegistry);

  const startedAt = performance.now();
  const queryFacets = analyzeQueryFacets(request.prompt);
  // fullRegistry mode: skip retrieval entirely — synthesize ALL prefabs as candidates so GLM sees
  // the complete template registry and can pick/compose freely. No top-K pre-classification.
  let candidates: PrefabCandidate[];
  let retrieval: { candidates: PrefabCandidate[]; embeddingStatus: PrefabGenerationResult['debug']['embeddingStatus']; embeddingModel?: string; embeddingError?: string };
  let retrievalElapsedMs = 0;
  if (options.fullRegistry) {
    candidates = registry.map((def) => ({
      prefabId: def.prefabId,
      intentId: def.intentId,
      title: def.title,
      description: def.description,
      score: 0.5, // uniform placeholder — no retrieval ranking in full-registry mode
      facetScore: 0,
      lexicalScore: 0,
      embeddingScore: 0,
      slotCoveragePrior: 0,
      matchedFacets: [],
      domainTags: def.domainTags,
      taskTags: def.taskTags,
      uiIntentTags: def.uiIntentTags,
      dataNeeds: def.dataNeeds,
      requiredSlots: def.requiredSlots,
      optionalSlots: def.optionalSlots
    }));
    retrieval = { candidates, embeddingStatus: 'disabled', embeddingModel: embeddingModelName() };
  } else {
    const retrievalStartedAt = performance.now();
    retrieval = await retrievePrefabsWithEmbeddings(request.prompt, 6, queryFacets);
    retrievalElapsedMs = Math.round(performance.now() - retrievalStartedAt);
    candidates = retrieval.candidates;
  }
  // decideFastPath is on by default: for a strong, unambiguous top-1 candidate we skip the 0.5B
  // model entirely (it adds latency and can pick a worse prefab). Set PREFAB_RETRIEVER_ONLY=0 to force the model on.
  // Note: weak-retrieval prompts still run the 0.5B model (bounded by a 30s timeout in the runtime);
  // final GPU/NPU devices will be much faster, so we keep the model in the loop.
  // fullRegistry mode always runs the cloud model — no fast-path skip.
  const fastPath = options.fullRegistry || process.env.PREFAB_RETRIEVER_ONLY === '0' ? { skip: false } : decideFastPath(candidates, request.prompt);
  const deterministicOnly = shouldUseSafetyDeterministic(request.prompt) && !cloudFirst;
  const systemPrompt = buildOrchestratorSystemPrompt(candidates, wantsTeacherTrace, request.prompt);
  const userPrompt = buildOrchestratorUserPrompt(request.prompt);
  let rawOutput = '';
  let backend: string | undefined;
  let extractedJson: string | undefined;
  let normalizedFrom: PrefabGenerationResult['debug']['normalizedFrom'] = fastPath.skip ? 'retriever_fast_path' : 'model';
  let fallbackReason = '';
  let modelElapsedMs = 0;
  let localParseError: string | undefined;
  let parsed: unknown | undefined;
  let usage: RuntimeUsage | undefined;

  let teacherTrace: TeacherTrace | undefined;
  if (cloudFirst && !deterministicOnly) {
    const modelStartedAt = performance.now();
    try {
      const cloud = await runCloudOrchestrator(request.prompt, {}, candidates, config, profileName, wantsTeacherTrace);
      modelElapsedMs = Math.round(performance.now() - modelStartedAt);
      rawOutput = cloud.rawOutput;
      backend = cloud.backend;
      extractedJson = cloud.extractedJson;
      parsed = cloud.parsed ?? {};
      teacherTrace = cloud.teacherTrace;
      usage = cloud.usage;
    } catch (error) {
      modelElapsedMs = Math.round(performance.now() - modelStartedAt);
      rawOutput = rawOutput || '';
      fallbackReason = (error as Error).message;
      localParseError = fallbackReason;
      normalizedFrom = 'parse_repair';
    }
  } else if (!fastPath.skip && !deterministicOnly) {
    const modelStartedAt = performance.now();
    try {
      const runtime = createRuntime(profile);
      const response = await runtime.generate({ systemPrompt, userPrompt, profile });
      modelElapsedMs = Math.round(performance.now() - modelStartedAt);
      rawOutput = response.text;
      backend = response.backend;
      usage = estimateUsage(response.usage, systemPrompt, userPrompt, rawOutput);
      extractedJson = extractFirstJsonObject(rawOutput);
      safeJsonParse<unknown>(extractedJson);
    } catch (error) {
      modelElapsedMs = Math.round(performance.now() - modelStartedAt);
      rawOutput = rawOutput || '';
      fallbackReason = (error as Error).message;
      localParseError = fallbackReason;
      normalizedFrom = 'parse_repair';
    }
  }

  parsed = typeof parsed !== 'undefined'
    ? parsed
    : fastPath.skip
    ? fastPathPlan(candidates[0], request.prompt)
    : deterministicOnly
      ? fallbackOrchestrationPlan(request.prompt, candidates)
      : {};
  if (extractedJson) {
    try {
      parsed = safeJsonParse<unknown>(extractedJson);
    } catch (error) {
      fallbackReason = (error as Error).message;
      localParseError = fallbackReason;
      normalizedFrom = 'parse_repair';
    }
  }

  let orchestrationPlan = fastPath.skip
    ? orchestrationFromPrefabPlan(parsed as PrefabRenderPlan, request.prompt)
    : validateOrchestrationPlan(parsed, request.prompt, candidates);
  let validatorTrace = validateOrchestrationTrace(orchestrationPlan, parsed, request.prompt, candidates);
  const cloudFallbackTrace: NonNullable<PrefabGenerationResult['cloudFallbackTrace']> = { attempted: false, used: false };

  if (!fastPath.skip && validatorTrace.fallbackRequired && options.allowCloudFallback !== false) {
    const cloudStartedAt = performance.now();
    cloudFallbackTrace.attempted = true;
    try {
      const cloud = await runCloudOrchestrator(request.prompt, parsed, candidates, config, 'glm51_api', wantsTeacherTrace);
      cloudFallbackTrace.rawOutput = cloud.rawOutput;
      if (cloud.plan) {
        orchestrationPlan = cloud.plan;
        teacherTrace = cloud.teacherTrace ?? teacherTrace;
        validatorTrace = validateOrchestrationTrace(orchestrationPlan, cloud.parsed, request.prompt, candidates);
        cloudFallbackTrace.used = !validatorTrace.fallbackRequired;
        normalizedFrom = cloudFallbackTrace.used ? 'model' : normalizedFrom;
      }
    } catch (error) {
      cloudFallbackTrace.error = (error as Error).message;
    } finally {
      cloudFallbackTrace.elapsedMs = Math.round(performance.now() - cloudStartedAt);
    }
  }

  if (validatorTrace.fallbackRequired && !cloudFallbackTrace.used) {
    orchestrationPlan = fallbackOrchestrationPlan(request.prompt, candidates);
    validatorTrace = validateOrchestrationTrace(orchestrationPlan, orchestrationPlan, request.prompt, candidates);
    normalizedFrom = 'retriever_fallback';
  }

  const plan = planFromOrchestration(orchestrationPlan);
  if (normalizedFrom !== 'model' || fallbackReason) plan.dataHints.fallbackReason = fallbackReason || normalizedFrom;
  const props = buildPrefabProps(plan);
  const toolResults = orchestrationPlan.items.map((item) =>
    executePrefabTool({
      toolName: item.selectedTool,
      prefabId: item.prefabId,
      slots: item.slots,
      toolArgs: item.toolArgs
    })
  );
  const missingData = [...new Set([...missingDataForPlan(plan), ...toolResults.flatMap((item) => item.missing)])];
  // Capability-aware content planning: only engages for prefabs with a
  // contentContract. Failures are isolated per-item and never break generation.
  const { contentPlans, contentData, contentPlannerTrace } = await planContentForOrchestration(orchestrationPlan, request.prompt);
  const elapsedMs = Math.round(performance.now() - startedAt);
  teacherTrace = wantsTeacherTrace ? normalizeTeacherTrace(teacherTrace, request.prompt, orchestrationPlan, candidates) : undefined;
  if (teacherTrace && cloudFirst) {
    await appendTeacherTrace({
      prompt: request.prompt,
      profile: requestedProfileName,
      rawOutput,
      validatedPlan: orchestrationPlan,
      teacherTrace,
      toolResults,
      validatorTrace
    });
  }

  // Per-run training trace capture (fire-and-forget; never blocks or breaks the main flow).
  const traceTimestamp = new Date().toISOString();
  if (options.fullRegistry) {
    // GLM full-registry path: save raw output + final plan + tool bindings for future training.
    void appendRunTrace('glm-full-registry.jsonl', {
      timestamp: traceTimestamp,
      prompt: request.prompt,
      profile: requestedProfileName,
      rawOutput,
      extractedJson,
      orchestrationPlan,
      toolBindings: orchestrationPlan.items,
      toolResults,
      validatorTrace,
      usage
    }).catch(() => undefined);
  } else if (!cloudFirst) {
    // 0.5B local orchestrator path: save retrieval (hybrid rerank) + 0.5B raw + validator + final plan.
    void appendRunTrace('local-05b-orchestrator.jsonl', {
      timestamp: traceTimestamp,
      prompt: request.prompt,
      profile: requestedProfileName,
      candidates,
      queryFacets,
      localOrchestratorTrace: { rawOutput, extractedJson, parseError: localParseError },
      orchestrationPlan,
      validatorTrace,
      toolBindings: orchestrationPlan.items,
      toolResults,
      normalizedFrom,
      retrievalElapsedMs,
      modelElapsedMs,
      usage
    }).catch(() => undefined);
  }

  return {
    id: request.id,
    prompt: request.prompt,
    plan,
    props,
    orchestrationPlan,
    localOrchestratorTrace: {
      rawOutput,
      extractedJson,
      parseError: localParseError
    },
    validatorTrace,
    cloudFallbackTrace,
    toolBindings: orchestrationPlan.items,
    toolResults,
    teacherTrace,
    contentPlans: contentPlans.length ? contentPlans : undefined,
    contentData: contentData.length ? contentData : undefined,
    contentPlannerTrace: contentPlannerTrace.length ? contentPlannerTrace : undefined,
    debug: {
      routeMarkdown: routeMarkdown(),
      backend,
      profile: profileName,
      model: profile.model,
      elapsedMs,
      rawOutput,
      extractedJson,
      normalizedFrom,
      candidates,
      queryFacets,
      embeddingStatus: retrieval.embeddingStatus,
      embeddingModel: retrieval.embeddingModel,
      embeddingError: retrieval.embeddingError,
      skippedModel: fastPath.skip,
      skipReason: fastPath.reason,
      retrievalElapsedMs,
      modelElapsedMs,
      usage,
      missingData,
      fallbackReason: fallbackReason || undefined
    }
  };
}

export async function chatWithPrefabModel(
  prompt: string,
  options: { configPath?: string; profileName?: string; id?: string } = {}
): Promise<PrefabChatResult> {
  const config = await loadModelConfig(options.configPath);
  const profileName = options.profileName ?? 'qwen05b_prefab';
  const profile = config.profiles[profileName];
  if (!profile) throw new Error(`Unknown model profile: ${profileName}`);
  const startedAt = performance.now();
  const response = await createRuntime(profile).generate({
    profile,
    systemPrompt: 'You are a tiny local assistant. Answer briefly. If asked about UI generation, prefer compact JSON when useful.',
    userPrompt: prompt
  });
  return {
    id: options.id ?? `chat.${Date.now()}`,
    prompt,
    profile: profileName,
    backend: response.backend,
    elapsedMs: Math.round(performance.now() - startedAt),
    text: response.text.trim()
  };
}

export function getPrefabRetrievalHealth(): PrefabRetrievalHealth {
  return { ...retrievalHealth };
}

export async function warmupPrefabRetrieval(): Promise<PrefabRetrievalHealth> {
  if (process.env.PREFAB_EMBEDDING_DISABLED === '1') {
    retrievalHealth.embeddingStatus = 'disabled';
    return getPrefabRetrievalHealth();
  }
  const startedAt = performance.now();
  retrievalHealth.embeddingStatus = 'warming';
  retrievalHealth.error = undefined;
  try {
    await getEmbeddingExtractor();
    await Promise.all(registry.map((definition) => getDefinitionEmbedding(definition)));
    retrievalHealth.embeddingStatus = 'ready';
    retrievalHealth.prefabEmbeddingCount = definitionEmbeddingCache.size;
    retrievalHealth.warmupElapsedMs = Math.round(performance.now() - startedAt);
  } catch (error) {
    retrievalHealth.embeddingStatus = 'failed';
    retrievalHealth.error = (error as Error).message;
    retrievalHealth.warmupElapsedMs = Math.round(performance.now() - startedAt);
  }
  return getPrefabRetrievalHealth();
}

export function executePrefabTool(input: ToolCallInput): ToolCallResult {
  const startedAt = performance.now();
  const definition = toolRegistry.find((item) => item.name === input.toolName) ?? toolRegistry[toolRegistry.length - 1];
  const slots = input.slots ?? {};
  const toolArgs = input.toolArgs ?? {};
  const merged = { ...slots, ...toolArgs };
  const missing = definition.requiredArgs.filter((key) => !merged[key]);
  const status: ToolCallResult['status'] =
    missing.length > 0
      ? 'needs_input'
      : input.toolName === 'weather.getForecast' ||
          input.toolName === 'sports.getLiveContext' ||
          input.toolName === 'shopping.prepareDecision' ||
          input.toolName === 'mobility.prepareRideRequest' ||
          input.toolName === 'time.lookupWorldClock'
        ? 'provider_missing'
        : input.toolName.includes('compose') ||
            input.toolName.includes('ReplyDraft') ||
            input.toolName === 'communication.prepareQuickReply' ||
            input.toolName === 'communication.prepareShareCard'
          ? 'draft_only'
          : input.toolName === 'util.convertUnit' && !canConvertUnit(merged.expression)
            ? 'provider_missing'
            : definition.requiresConfirmation
              ? 'confirmation_required'
              : 'ready';

  return {
    toolName: definition.name,
    prefabId: input.prefabId,
    status,
    provider: 'local-mock',
    data: mockToolData(definition.name, merged, status),
    missing,
    elapsedMs: Math.round(performance.now() - startedAt),
    requiresConfirmation: definition.requiresConfirmation,
    simulation: {
      enabled: true,
      state:
        status === 'draft_only'
          ? 'draft'
          : status === 'confirmation_required'
            ? 'confirmation'
            : status === 'ready'
              ? 'simulated_complete'
              : 'preview',
      disclaimer: '本地模拟结果，不代表真实服务或系统动作已经执行。'
    }
  };
}

function tool(
  name: ToolName,
  description: string,
  requiredArgs: string[],
  riskLevel: ToolDefinition['riskLevel'],
  requiresConfirmation: boolean
): ToolDefinition {
  return { name, description, requiredArgs, riskLevel, requiresConfirmation };
}

function schemaExample(candidates: PrefabCandidate[]): string {
  // Generate a DYNAMIC example from the actual top candidates, so the model's
  // "template to copy" is always the correct shape for THIS prompt — never a stale
  // weather.action_advice + city:上海 hardcode that causes plagiarism.
  const top1 = candidates[0];
  const top2 = candidates[1];
  if (!top1) {
    return '{"version":"orchestration.0.1","intentSummary":"<用一句中文概括用户意图>","items":[{"prefabId":"generic.clarify_card","role":"primary","size":"large","displayPriority":1,"layoutArea":"main","slots":{},"selectedTool":"generic.prepareCard","toolArgs":{},"confidence":0.3}],"composition":{"mode":"single","layoutMode":"single","reason":""},"needsCloudFallback":false}';
  }
  const tool1 = allowedToolsForPrefab(top1.prefabId)[0] ?? 'generic.prepareCard';
  const twoItems = top2 && !top2.prefabId.startsWith('generic.') && !top1.prefabId.startsWith('generic.') && top1.prefabId !== top2.prefabId;
  const tool2 = top2 ? (allowedToolsForPrefab(top2.prefabId)[0] ?? 'generic.prepareCard') : 'generic.prepareCard';
  const single = `{"version":"orchestration.0.1","intentSummary":"<用一句中文概括用户意图>","items":[{"prefabId":"${top1.prefabId}","role":"primary","size":"large","displayPriority":1,"layoutArea":"main","slots":{},"selectedTool":"${tool1}","toolArgs":{},"confidence":0.6}],"composition":{"mode":"single","layoutMode":"single","reason":""},"needsCloudFallback":false}`;
  if (!twoItems || !top2) return single;
  const multi = `\nWhen the user prompt contains multiple distinct tasks, output multiple items like:\n{"version":"orchestration.0.1","intentSummary":"<概括多个意图>","items":[{"prefabId":"${top1.prefabId}","role":"primary","size":"large","displayPriority":1,"layoutArea":"main","slots":{},"selectedTool":"${tool1}","toolArgs":{},"confidence":0.6},{"prefabId":"${top2.prefabId}","role":"supporting","size":"medium","displayPriority":2,"layoutArea":"support-1","slots":{},"selectedTool":"${tool2}","toolArgs":{},"confidence":0.5}],"composition":{"mode":"stack","layoutMode":"stack","reason":"multi intent"},"needsCloudFallback":false}`;
  return single + multi;
}

const MULTI_INTENT_REGEX = /(并|同时|然后|顺便|以及|和|还有).{2,}/;

function detectMultiIntent(prompt: string, candidates: PrefabCandidate[]): boolean {
  if (!MULTI_INTENT_REGEX.test(prompt)) return false;
  // At least two candidates from DIFFERENT domains in the top results
  const domains = new Set<string>();
  for (const candidate of candidates.slice(0, 4)) {
    for (const tag of candidate.domainTags) {
      if (tag !== 'generic') domains.add(tag);
    }
  }
  return domains.size >= 2;
}

export function buildOrchestratorSystemPrompt(candidates: PrefabCandidate[], includeTeacherTrace = false, prompt = ''): string {
  const isFullRegistry = candidates.length > 12;
  const multiIntent = detectMultiIntent(prompt, candidates);
  const base = [
    'You are a constrained GenUI orchestrator. Output one JSON object only.',
    'Rules:',
    '- Copy prefabId and selectedTool exactly from the manifest; never invent values.',
    '- Output 1-3 items, one per explicit user task. Use needsCloudFallback=true when uncertain.',
    '- Copy slot values only from the user prompt. Missing values use "". Never invent external facts.',
    ...(multiIntent
      ? ['- MULTI-INTENT detected: include one item for every distinct task.']
      : []),
    '- Prefer domain-specific candidates. One item=large; two=medium; three=medium,tiny,tiny.',
    ...(isFullRegistry
      ? ['Below is the COMPLETE template registry (all available prefabs). Choose 1 to 3 that best fit the user intent. You may compose multiple prefabs for complex multi-step tasks. Fill slots only from explicit user input.']
      : []),
    'Schema example:',
    schemaExample(candidates),
    'Candidate manifest:',
    ...manifestForCandidates(candidates)
  ];
  if (!includeTeacherTrace) return base.join('\n');
  return [
    ...base,
    'When teacherTrace is requested, return this wrapper JSON:',
    '{"orchestrationPlan":<the orchestration object above>,"teacherTrace":{"version":"teacher-trace.0.1","intentSummary":"...","subIntents":[],"candidatePrefabs":[],"selectedElements":[],"compositionDecision":{"layoutMode":"single","reason":""},"toolBindingDecision":[],"riskDecision":[],"trainingTarget":{"orchestrationPlan":<same orchestration object>}}}',
    'Teacher trace must be concise structured rationale, not hidden chain-of-thought.'
  ].join('\n');
}

function buildOrchestratorUserPrompt(prompt: string): string {
  return `User prompt: ${prompt}`;
}

function manifestForCandidates(candidates: PrefabCandidate[]): string[] {
  const seen = new Set<string>();
  const orderedIds: string[] = [];
  for (const candidate of candidates) {
    if (!seen.has(candidate.prefabId)) {
      seen.add(candidate.prefabId);
      orderedIds.push(candidate.prefabId);
    }
  }
  // Only inject the clarify fallback when retrieval is weak; never force-inject
  // unrelated domain prefabs (they enlarged the distractor set for the 0.5B model).
  const top = candidates[0];
  if (!top || top.score < 0.3) {
    if (!seen.has('generic.clarify_card')) {
      seen.add('generic.clarify_card');
      orderedIds.push('generic.clarify_card');
    }
  }
  return orderedIds.map((prefabId, index) => {
    const definition = registry.find((item) => item.prefabId === prefabId);
    if (!definition) return '';
    const candidate = candidates.find((item) => item.prefabId === prefabId);
    const isGeneric = prefabId.startsWith('generic.');
    const parts = [
      `[${index + 1}]`,
      `prefabId=${prefabId}`,
      `description=${candidate?.description || definition.description}`,
      `requiredSlots=${definition.requiredSlots.join(',') || '-'}`,
      `optionalSlots=${definition.optionalSlots.join(',') || '-'}`,
      `allowedTools=${allowedToolsForPrefab(definition.prefabId).join(',')}`,
      `risk=${definition.riskLevel}`
    ].filter((part) => part.length > 0);
    if (isGeneric) parts.push('GENERIC');
    return parts.join(' | ');
  });
}

/**
 * Safety net: if the 0.5B model picked a generic.* prefab as the primary item
 * but the retriever's top-1 is a domain-specific prefab with a clearly higher
 * score, override the primary to the retriever's pick. This mirrors the
 * `shouldTrustRetriever` logic in normalizePrefabPlan (single-prefab path) and
 * ports it to the orchestrator path, where it was previously dead code.
 *
 * Conservative: only fires when primary IS generic and top1 is NOT generic.
 * Does not touch specific-vs-specific disagreements (those need the model).
 */
function repairGenericChoice(items: OrchestrationItem[], candidates: PrefabCandidate[]): { items: OrchestrationItem[]; repaired: boolean } {
  if (items.length === 0) return { items, repaired: false };
  const top = candidates[0];
  const primary = items[0];
  if (!top || top.prefabId === primary.prefabId) return { items, repaired: false };
  if (!primary.prefabId.startsWith('generic.')) return { items, repaired: false };
  if (top.prefabId.startsWith('generic.')) return { items, repaired: false };
  const modelCandidate = candidates.find((candidate) => candidate.prefabId === primary.prefabId);
  const modelScore = modelCandidate?.score ?? 0;
  const shouldTrustRetriever = top.score >= 0.24 && (top.score - modelScore >= 0.12 || top.facetScore >= 0.55);
  if (!shouldTrustRetriever) return { items, repaired: false };
  const topDefinition = registry.find((entry) => entry.prefabId === top.prefabId);
  if (!topDefinition) return { items, repaired: false };
  const repairedPrimary: OrchestrationItem = {
    ...primary,
    prefabId: top.prefabId,
    intentId: topDefinition.intentId,
    confidence: clamp(Math.max(primary.confidence, top.score), 0, 1)
  };
  return { items: [repairedPrimary, ...items.slice(1)], repaired: true };
}

/**
 * Specialized-vs-generic sibling override. When a specialized prefab (e.g.
 * `sports.watch_countdown`) and a generic sibling (e.g. `event.countdown_card`,
 * `time.countdown_card`) belong to the same task family, the 0.5B model often
 * collapses to the generic sibling even when the retriever's top-1 is the
 * specialized one and the prompt carries a clear domain facet.
 *
 * Unlike repairGenericChoice this handles specific-vs-specific disagreements,
 * but only inside a declared family and only when:
 *   1. the retriever top-1 is the more specialized family member;
 *   2. the model picked a less specialized sibling;
 *   3. the top-1 score clears the specialized threshold AND beats the chosen
 *      sibling by the family margin;
 *   4. the prompt contains the family's domain facet.
 *
 * This is NOT a global "always trust top-1" rule: families are explicitly
 * enumerated, so composition intents and legitimate model choices are
 * preserved.
 */
interface SpecializableFamily {
  // Ordered most-specific -> least-specific. Earlier = more specialized.
  order: string[];
  // The retriever top-1 must be a member for the family rule to engage.
  domainFacet: RegExp;
  specializedScoreThreshold: number;
  marginThreshold: number;
}

const specializableFamilies: SpecializableFamily[] = [
  {
    // 倒计时家族：观赛 > 活动 > 通用倒计时
    order: ['sports.watch_countdown', 'event.countdown_card', 'time.countdown_card'],
    domainFacet: /(观赛|比赛|开赛|看球|联赛|苏超|世界杯|NBA|英超|中超|足球|篮球|球队|湖人|勇士|皇马|巴萨)/i,
    specializedScoreThreshold: 0.30,
    marginThreshold: 0.10
  }
];

export function repairSpecializedSiblingChoice(
  items: OrchestrationItem[],
  candidates: PrefabCandidate[],
  prompt: string
): { items: OrchestrationItem[]; repaired: boolean } {
  if (items.length === 0) return { items, repaired: false };
  const top = candidates[0];
  const primary = items[0];
  if (!top || top.prefabId === primary.prefabId) return { items, repaired: false };

  for (const family of specializableFamilies) {
    const familySet = new Set(family.order);
    if (!familySet.has(top.prefabId) || !familySet.has(primary.prefabId)) continue;
    // Only promote: top-1 must be MORE specialized than the model's choice.
    const topRank = family.order.indexOf(top.prefabId);
    const primaryRank = family.order.indexOf(primary.prefabId);
    if (topRank >= primaryRank) continue;
    if (top.score < family.specializedScoreThreshold) continue;
    const chosenCandidate = candidates.find((candidate) => candidate.prefabId === primary.prefabId);
    const chosenScore = chosenCandidate?.score ?? 0;
    if (top.score - chosenScore < family.marginThreshold) continue;
    if (!family.domainFacet.test(prompt)) continue;

    const topDefinition = registry.find((entry) => entry.prefabId === top.prefabId);
    if (!topDefinition) continue;
    const allowedTools = allowedToolsForPrefab(top.prefabId);
    const selectedTool = allowedTools.includes(primary.selectedTool) ? primary.selectedTool : defaultToolForPrefab(top.prefabId);
    const repairedPrimary: OrchestrationItem = {
      ...primary,
      prefabId: top.prefabId,
      intentId: topDefinition.intentId,
      selectedTool,
      // Preserve model-extracted slots but drop slots the new prefab does not declare.
      slots: normalizeSlots(primary.slots, prompt, topDefinition),
      toolArgs: normalizeToolArgs(primary.toolArgs, primary.slots, selectedTool),
      confidence: clamp(Math.max(primary.confidence, top.score), 0, 1)
    };
    return { items: [repairedPrimary, ...items.slice(1)], repaired: true };
  }
  return { items, repaired: false };
}

export function validateOrchestrationPlan(input: unknown, prompt: string, candidates: PrefabCandidate[]): OrchestrationPlan {
  const record = toRecord(unwrapOrchestrationPlanInput(input)) ?? {};
  const rawItems = Array.isArray(record.items) ? record.items : [];
  const candidateIds = new Set(candidates.map((item) => item.prefabId));
  const items = rawItems
    .map((item, index) => normalizeOrchestrationItem(item, prompt, candidates, index))
    .filter((item): item is OrchestrationItem => Boolean(item))
    .slice(0, 3);
  const repairedItems = mergeExplicitIntentItems(items.length ? items : inferOrchestrationItems(prompt, candidates), prompt, candidates);
  const genericRepair = repairGenericChoice(repairedItems, candidates);
  const specializedRepair = repairSpecializedSiblingChoice(genericRepair.items, candidates, prompt);
  const finalItems = specializedRepair.items;
  const mode = finalItems.length > 1 ? 'stack' : 'single';
  const layoutMode = normalizeLayoutMode(toRecord(record.composition)?.layoutMode, finalItems.length);
  const itemsWithLayout = applyLayoutDefaults(finalItems, layoutMode);
  return {
    version: 'orchestration.0.1',
    intentSummary: typeof record.intentSummary === 'string' ? record.intentSummary.slice(0, 80) : prompt.slice(0, 80),
    items: itemsWithLayout.map((item) => {
      const definition = registry.find((entry) => entry.prefabId === item.prefabId) ?? registry[registry.length - 1];
      const fallbackCandidate = candidates.find((candidate) => candidate.prefabId === item.prefabId) ?? candidates[0];
      const prefabId = candidateIds.has(item.prefabId) || definition.prefabId !== 'generic.clarify_card' ? item.prefabId : fallbackCandidate?.prefabId ?? item.prefabId;
      const fixedDefinition = registry.find((entry) => entry.prefabId === prefabId) ?? definition;
      const selectedTool = allowedToolsForPrefab(prefabId).includes(item.selectedTool) ? item.selectedTool : defaultToolForPrefab(prefabId);
      const toolDefinition = toolRegistry.find((toolItem) => toolItem.name === selectedTool) ?? toolRegistry[toolRegistry.length - 1];
      const slots = normalizeSlots(item.slots, prompt, fixedDefinition);
      const toolArgs = normalizeToolArgs(item.toolArgs, slots, selectedTool);
      return {
        ...item,
        prefabId,
        intentId: fixedDefinition.intentId,
        size: item.size,
        displayPriority: item.displayPriority,
        layoutArea: item.layoutArea,
        selectedTool,
        slots,
        toolArgs,
        confidence: clamp(item.confidence || fallbackCandidate?.score || 0.3, 0, 1),
        requiresConfirmation: toolDefinition.requiresConfirmation || fixedDefinition.riskLevel !== 'low'
      };
    }),
    composition: {
      mode,
      layoutMode,
      reason: typeof toRecord(record.composition)?.reason === 'string' ? String(toRecord(record.composition)?.reason).slice(0, 80) : mode
    },
    needsCloudFallback: Boolean(record.needsCloudFallback)
  };
}

function normalizeOrchestrationItem(input: unknown, prompt: string, candidates: PrefabCandidate[], index: number): OrchestrationItem | undefined {
  const record = toRecord(input);
  if (!record) return undefined;
  const rawPrefabId = typeof record.prefabId === 'string' ? record.prefabId : '';
  const fallback = candidates[index] ?? candidates[0];
  const definition = registry.find((item) => item.prefabId === rawPrefabId) ?? registry.find((item) => item.prefabId === fallback?.prefabId);
  if (!definition) return undefined;
  const rawTool = typeof record.selectedTool === 'string' ? record.selectedTool : '';
  const selectedTool = isToolName(rawTool) ? rawTool : defaultToolForPrefab(definition.prefabId);
  return {
    prefabId: definition.prefabId,
    intentId: definition.intentId,
    role: normalizeRole(record.role, index),
    size: normalizeSize(record.size, index, 1),
    displayPriority: clamp(typeof record.displayPriority === 'number' ? record.displayPriority : index + 1, 1, 9),
    layoutArea: typeof record.layoutArea === 'string' ? record.layoutArea.slice(0, 32) : index === 0 ? 'main' : `support-${index}`,
    slots: normalizeFlat(toRecord(record.slots) ?? {}),
    selectedTool,
    toolArgs: normalizeFlat(toRecord(record.toolArgs) ?? {}),
    confidence: clamp(typeof record.confidence === 'number' ? record.confidence : fallback?.score ?? 0.3, 0, 1),
    requiresConfirmation: false
  };
}

function validateOrchestrationTrace(
  plan: OrchestrationPlan,
  rawInput: unknown,
  prompt: string,
  candidates: PrefabCandidate[]
): NonNullable<PrefabGenerationResult['validatorTrace']> {
  const errors: string[] = [];
  const repairs: string[] = [];
  if (!toRecord(rawInput)) {
    errors.push('blocking: orchestrator output was not an object');
    repairs.push('inferred orchestration from retriever');
  }
  if (plan.items.length === 0) errors.push('empty orchestration items');
  for (const item of plan.items) {
    if (!registry.some((definition) => definition.prefabId === item.prefabId)) errors.push(`unknown prefab: ${item.prefabId}`);
    if (!allowedToolsForPrefab(item.prefabId).includes(item.selectedTool)) errors.push(`illegal tool for ${item.prefabId}: ${item.selectedTool}`);
    if (item.confidence < 0.45) errors.push(`low item confidence: ${item.prefabId}`);
    if (item.requiresConfirmation) repairs.push(`confirmation enforced for ${item.prefabId}`);
  }
  if (mentionsMultipleIntents(prompt) && plan.items.length < 2) errors.push('blocking: multi-intent prompt produced a single item');
  if (isOpenEndedPrompt(prompt)) errors.push('blocking: open-ended prompt needs cloud fallback');
  const top = candidates[0];
  if (top && plan.items[0]) {
    const primary = plan.items[0];
    if (primary.prefabId !== top.prefabId) {
      const margin = Math.abs(top.score - primary.confidence);
      if (primary.prefabId.startsWith('generic.') && !top.prefabId.startsWith('generic.')) {
        // Generic-over-specific was already repaired in validateOrchestrationPlan;
        // if it still shows generic here, record why (margin below threshold).
        repairs.push(`generic_over_specific: model chose ${primary.prefabId}, retriever top was ${top.prefabId} (margin ${margin.toFixed(2)})`);
      } else if (margin < 0.05) {
        errors.push('nonblocking: retriever/model conflict with low margin');
      }
    }
  }
  const fallbackRequired =
    plan.needsCloudFallback ||
    errors.some((error) => error.startsWith('blocking:') || error.startsWith('unknown prefab') || error.startsWith('illegal tool') || error === 'empty orchestration items');
  return {
    errors,
    repairs,
    fallbackRequired,
    fallbackReason: errors[0]
  };
}

async function runCloudOrchestrator(
  prompt: string,
  localParsed: unknown,
  candidates: PrefabCandidate[],
  config: Awaited<ReturnType<typeof loadModelConfig>>,
  profileName = 'glm51_api',
  includeTeacherTrace = false
): Promise<{ rawOutput: string; extractedJson?: string; parsed?: unknown; plan?: OrchestrationPlan; teacherTrace?: TeacherTrace; backend?: string; usage?: RuntimeUsage }> {
  const profile = config.profiles[profileName] ?? config.profiles.glm51_api;
  if (!profile) throw new Error(`missing ${profileName} profile`);
  const systemPrompt = buildOrchestratorSystemPrompt(candidates, includeTeacherTrace, prompt);
  const userPrompt = [
    buildOrchestratorUserPrompt(prompt),
    `Local parsed plan: ${JSON.stringify(localParsed).slice(0, 1600)}`,
    includeTeacherTrace
      ? 'Return the wrapper JSON with orchestrationPlan and teacherTrace. Do not execute tools.'
      : 'Repair it into the required orchestration JSON. Do not execute tools.'
  ].join('\n');
  const response = await createRuntime(profile).generate({
    profile,
    systemPrompt,
    userPrompt
  });
  const extracted = extractFirstJsonObject(response.text);
  const parsed = safeJsonParse<unknown>(extracted);
  return {
    rawOutput: response.text,
    extractedJson: extracted,
    parsed,
    plan: validateOrchestrationPlan(parsed, prompt, candidates),
    teacherTrace: parseTeacherTrace(parsed),
    backend: response.backend,
    usage: estimateUsage(response.usage, systemPrompt, userPrompt, response.text)
  };
}

function fallbackOrchestrationPlan(prompt: string, candidates: PrefabCandidate[]): OrchestrationPlan {
  const items = inferOrchestrationItems(prompt, candidates);
  const layoutMode = normalizeLayoutMode(undefined, items.length);
  return {
    version: 'orchestration.0.1',
    intentSummary: prompt.slice(0, 80),
    items: applyLayoutDefaults(items, layoutMode),
    composition: {
      mode: items.length > 1 ? 'stack' : 'single',
      layoutMode,
      reason: 'deterministic fallback'
    },
    needsCloudFallback: false
  };
}

/**
 * Task-first conflict suppression. A bare device entity (e.g. 耳机) can trigger
 * the media rule even when the prompt's actual task is purchase/compare
 * (`判断/值得买/预算/比价/买不买/对比`). In that case the media prefab is an
 * unrelated combo item and must be dropped — UNLESS the prompt also carries a
 * real media action verb (`播放/暂停/听/放一首/歌单/音量/下一首/试听`), in which
 * case shopping + media is a legitimate combination (e.g. "对比耳机并播放试听").
 *
 * Mirrors the analogous sports→weather suppression philosophy: a strong task
 * facet suppresses a weaker entity-only domain match.
 */
const shoppingTaskRe = /(判断|值得买|值不值得买|买不买|预算|比价|降价.*买|对比.*款|比较.*款|该不该买|划算|性价比)/;
const mediaActionRe = /(播放|暂停|听|放一首|放首歌|歌单|音量|下一首|上一首|试听|继续听|连接后播放|播放音乐)/;

function suppressMediaUnderShoppingTask(ids: string[], prompt: string): string[] {
  const hasShopping = ids.includes('shopping.price_decision');
  const hasMedia = ids.includes('media.headphone_music');
  if (!hasShopping || !hasMedia) return ids;
  if (mediaActionRe.test(prompt)) return ids; // legitimate shopping + media combo
  return ids.filter((id) => id !== 'media.headphone_music');
}

export function resolveIntentPrefabIds(prompt: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  if (intentRuleBank.length > 0) {
    for (const rule of intentRuleBank) {
      if (!rule.re.test(prompt)) continue;
      let prefabId = rule.prefabId;
      if (!prefabId && rule.disambiguator) {
        prefabId = rule.disambiguator.sportsRe.test(prompt) ? rule.disambiguator.sportsPrefabId : rule.disambiguator.defaultPrefabId;
      }
      if (prefabId && !seen.has(prefabId)) {
        seen.add(prefabId);
        ids.push(prefabId);
      }
    }
    return suppressMediaUnderShoppingTask(ids, prompt);
  }
  void shoppingTaskRe;
  const hasFocusIntent = /(免打扰|勿扰|专注|会议)/.test(prompt);
  const hasCareIntent = /(短信|微信|问候|关心|告诉|发给|发送).*(父母|爸妈|妈妈|爸爸|家人)|(?:父母|爸妈|妈妈|爸爸|家人).*(短信|微信|问候|关心|告诉|发送)/.test(prompt);
  const hasSportsCountdownIntent = /(倒计时|观赛|比赛|开赛|苏超|世界杯|NBA)/i.test(prompt);
  const push = (id: string) => { if (!seen.has(id)) { seen.add(id); ids.push(id); } };
  if (/(天气|带伞|降雨|气温|温度)/.test(prompt)) push('weather.action_advice');
  if (hasFocusIntent) push('focus.dnd_session');
  if (hasCareIntent) push('care.proactive_message');
  if (/(日程|计划|安排|提醒)/.test(prompt)) push('generic.timeline_card');
  if (hasSportsCountdownIntent) push(/(观赛|比赛|苏超|世界杯|NBA)/i.test(prompt) ? 'sports.watch_countdown' : 'time.countdown_card');
  if (/(付款|支付|账单|还款)/.test(prompt)) push('finance.bill_reminder');
  if (/(空调|灯|窗帘|设备|打开|关闭)/.test(prompt)) push('home.iot_control');
  return ids;
}

function inferOrchestrationItems(prompt: string, candidates: PrefabCandidate[]): OrchestrationItem[] {
  const selected = new Map<string, PrefabDefinition>();
  const add = (prefabId: string) => {
    const definition = registry.find((item) => item.prefabId === prefabId);
    if (definition) selected.set(prefabId, definition);
  };
  for (const prefabId of resolveIntentPrefabIds(prompt)) add(prefabId);
  if (selected.size === 0 && candidates[0]) add(candidates[0].prefabId);
  if (selected.size === 0) add('generic.clarify_card');
  return [...selected.values()].slice(0, 3).map((definition, index) => {
    const slots = normalizeSlots({}, prompt, definition);
    const selectedTool = defaultToolForPrefab(definition.prefabId);
    const toolDefinition = toolRegistry.find((item) => item.name === selectedTool) ?? toolRegistry[toolRegistry.length - 1];
    return {
      prefabId: definition.prefabId,
      intentId: definition.intentId,
      role: index === 0 ? 'primary' : 'supporting',
      size: normalizeSize(undefined, index, selected.size),
      displayPriority: index + 1,
      layoutArea: index === 0 ? 'main' : `support-${index}`,
      slots,
      selectedTool,
      toolArgs: normalizeToolArgs({}, slots, selectedTool),
      confidence: candidates.find((candidate) => candidate.prefabId === definition.prefabId)?.score ?? 0.62,
      requiresConfirmation: toolDefinition.requiresConfirmation || definition.riskLevel !== 'low'
    };
  });
}

function mergeExplicitIntentItems(items: OrchestrationItem[], prompt: string, candidates: PrefabCandidate[]): OrchestrationItem[] {
  const byPrefab = new Map(items.map((item) => [item.prefabId, item]));
  const inferred = inferOrchestrationItems(prompt, candidates);
  const explicitPrefabIds = resolveIntentPrefabIds(prompt);
  for (const prefabId of explicitPrefabIds) {
    if (!byPrefab.has(prefabId)) {
      const inferredItem = inferred.find((item) => item.prefabId === prefabId);
      if (inferredItem) byPrefab.set(prefabId, inferredItem);
    }
  }
  if (explicitPrefabIds.length > 0) {
    return explicitPrefabIds.map((prefabId) => byPrefab.get(prefabId)).filter((item): item is OrchestrationItem => Boolean(item)).slice(0, 3);
  }
  return [...byPrefab.values()].slice(0, 3);
}

function unwrapOrchestrationPlanInput(input: unknown): unknown {
  const record = toRecord(input);
  return record?.orchestrationPlan ?? input;
}

function normalizeLayoutMode(input: unknown, itemCount: number): OrchestrationPlan['composition']['layoutMode'] {
  if (itemCount <= 1) return 'single';
  if (itemCount === 2) return 'stack';
  if (input === 'grid' || input === 'summary_plus_actions') return input;
  return 'grid';
}

function normalizeSize(input: unknown, index: number, itemCount: number): PrefabSize {
  if (itemCount <= 1) return 'large';
  if (itemCount === 2) return 'medium';
  return index === 0 ? 'medium' : 'tiny';
}

function applyLayoutDefaults(items: OrchestrationItem[], layoutMode: OrchestrationPlan['composition']['layoutMode']): OrchestrationItem[] {
  const count = items.length;
  return items.map((item, index) => ({
    ...item,
    size: normalizeSize(item.size, index, count),
    displayPriority: item.displayPriority || index + 1,
    layoutArea: item.layoutArea || (layoutMode === 'summary_plus_actions' && index > 0 ? 'actions' : index === 0 ? 'main' : `support-${index}`)
  }));
}

function parseTeacherTrace(input: unknown): TeacherTrace | undefined {
  const record = toRecord(input);
  const trace = toRecord(record?.teacherTrace);
  if (!trace) return undefined;
  return trace as unknown as TeacherTrace;
}

function normalizeTeacherTrace(
  input: TeacherTrace | undefined,
  prompt: string,
  plan: OrchestrationPlan,
  candidates: PrefabCandidate[]
): TeacherTrace {
  const selectedElements = plan.items.map((item) => ({
    prefabId: item.prefabId,
    size: item.size,
    reason: `Selected for ${item.role} intent and rendered as ${item.size}.`
  }));
  const fallback: TeacherTrace = {
    version: 'teacher-trace.0.1',
    intentSummary: plan.intentSummary || prompt.slice(0, 80),
    subIntents: plan.items.map((item, index) => ({
      id: `intent.${index + 1}`,
      summary: `${item.prefabId} via ${item.selectedTool}`,
      evidence: prompt.slice(0, 80)
    })),
    candidatePrefabs: candidates.slice(0, 5).map((candidate) => ({
      prefabId: candidate.prefabId,
      reason: `retriever score ${candidate.score}`,
      score: candidate.score
    })),
    selectedElements,
    compositionDecision: {
      layoutMode: plan.composition.layoutMode,
      reason: plan.composition.reason
    },
    toolBindingDecision: plan.items.map((item) => ({
      prefabId: item.prefabId,
      toolName: item.selectedTool,
      reason: `Allowed tool for ${item.prefabId}.`
    })),
    riskDecision: plan.items.map((item) => ({
      prefabId: item.prefabId,
      risk: item.requiresConfirmation ? 'confirmation_required' : 'low',
      requiresConfirmation: item.requiresConfirmation,
      reason: item.requiresConfirmation ? 'Local policy requires user confirmation.' : 'Read-only or mock-only tool.'
    })),
    trainingTarget: { orchestrationPlan: plan }
  };
  if (!input) return fallback;
  return {
    ...fallback,
    ...input,
    version: 'teacher-trace.0.1',
    trainingTarget: { orchestrationPlan: plan }
  };
}

async function appendTeacherTrace(row: Record<string, unknown>): Promise<void> {
  const dir = path.resolve(process.cwd(), 'data', 'teacher-traces');
  await mkdir(dir, { recursive: true });
  await appendFile(path.join(dir, 'glm-prefab-teacher.jsonl'), `${JSON.stringify(row)}\n`, 'utf8');
}

/**
 * Append a per-run training trace to data/run-traces/<fileName>.
 * Fire-and-forget: caller should use `void appendRunTrace(...)` so failures never break the main flow.
 */
export async function appendRunTrace(fileName: string, row: Record<string, unknown>): Promise<void> {
  const dir = path.resolve(process.cwd(), 'data', 'run-traces');
  await mkdir(dir, { recursive: true });
  await appendFile(path.join(dir, fileName), `${JSON.stringify(row)}\n`, 'utf8');
}

function orchestratorForProfile(profileName: string): OrchestratorMode {
  if (profileName === 'glm51_orchestrator') return 'glm51';
  if (profileName === 'glm4_flash_orchestrator') return 'glm4-flash';
  return 'local-0.5b';
}

function profileNameForOrchestrator(profileName: string, orchestrator: OrchestratorMode): string {
  if (orchestrator === 'glm51') return 'glm51_api';
  if (orchestrator === 'glm4-flash') return 'glm_api';
  return profileName;
}

function orchestrationFromPrefabPlan(input: PrefabRenderPlan, prompt: string): OrchestrationPlan {
  const definition = registry.find((item) => item.prefabId === input.prefabId) ?? registry[registry.length - 1];
  const selectedTool = defaultToolForPrefab(definition.prefabId);
  const slots = normalizeSlots(input.slots ?? {}, prompt, definition);
  return {
    version: 'orchestration.0.1',
    intentSummary: prompt.slice(0, 80),
    items: [
      {
        prefabId: definition.prefabId,
        intentId: definition.intentId,
        role: 'primary',
        size: 'large',
        displayPriority: 1,
        layoutArea: 'main',
        slots,
        selectedTool,
        toolArgs: normalizeToolArgs({}, slots, selectedTool),
        confidence: input.confidence,
        requiresConfirmation: definition.riskLevel !== 'low'
      }
    ],
    composition: { mode: 'single', layoutMode: 'single', reason: 'retriever fast path' },
    needsCloudFallback: false
  };
}

// Lazily-built content-planning registry. The local product provider is the
// only provider in v1; future providers register here without touching
// generatePrefab. Kept module-level so repeated generations reuse one registry.
let contentRegistryCache: ReturnType<typeof createAppFunctionRegistry> | null = null;
function getContentRegistry() {
  if (!contentRegistryCache) {
    contentRegistryCache = createAppFunctionRegistry([createLocalProductProvider()]);
  }
  return contentRegistryCache;
}

/**
 * Capability-aware content planning. For each orchestration item whose prefab
 * declares a contentContract, extract an IntentFrame from the prompt + item
 * slots, run the deterministic Content Planner, and collect the plan/dataset/
 * trace. Items without a contract are skipped (legacy behavior preserved).
 *
 * Never throws: a content-planning failure for one item must not break the main
 * generation — it is logged into the trace and the item simply renders without
 * a content plan.
 */
async function planContentForOrchestration(
  orchestrationPlan: OrchestrationPlan,
  prompt: string
): Promise<{ contentPlans: unknown[]; contentData: unknown[]; contentPlannerTrace: unknown[] }> {
  const contentPlans: unknown[] = [];
  const contentData: unknown[] = [];
  const contentPlannerTrace: unknown[] = [];
  const registry = getContentRegistry();

  for (const item of orchestrationPlan.items) {
    const definition = registry_find(item.prefabId);
    if (!definition?.contentContract) continue;

    // Build an IntentFrame from the model/orchestration slots + prompt. The
    // normalizer re-derives product mentions and explicit dimensions from the
    // prompt so a model that omits them still gets the right entities.
    const subjectSlotValue = item.slots.subjects || item.slots.product || '';
    const entityMentions = subjectSlotValue
      ? String(subjectSlotValue).split(/[、,，和与\/]+/).map((s) => s.trim()).filter(Boolean)
      : [];
    const rawFrame = {
      taskId: definition.contentContract.subjectRole.includes('product') ? 'product.compare' : 'generic.query',
      entities: entityMentions,
      userGoals: [] as string[],
      explicitDimensions: String(item.slots.criteria || '').split(/[、,，和与]+/).map((s) => s.trim()).filter(Boolean),
      constraints: {}
    };

    try {
      const intentFrame = normalizeIntentFrame(rawFrame, prompt);
      // Pass undefined selectedFieldIds so the planner uses its deterministic
      // ranked defaults; the contentContract.defaultFieldRoles only guide the
      // provider/manifest, the ranker already encodes per-task importance.
      const result = await planPrefabContent({
        prefabId: item.prefabId,
        intentFrame,
        registry,
        selectedFieldIds: undefined
      });
      contentPlans.push(result.plan);
      contentData.push(result.dataset);
      contentPlannerTrace.push(result.trace);
    } catch (error) {
      contentPlannerTrace.push({
        prefabId: item.prefabId,
        error: error instanceof Error ? error.message : String(error),
        planner: 'local-rules'
      });
    }
  }

  return { contentPlans, contentData, contentPlannerTrace };
}

// Local lookup that mirrors the module-level `registry` array. Defined as a
// closure-free helper so content planning can resolve a prefab by id without
// importing the full registry export surface.
function registry_find(prefabId: string): PrefabDefinition | undefined {
  return registry.find((entry) => entry.prefabId === prefabId);
}

function planFromOrchestration(plan: OrchestrationPlan): PrefabRenderPlan {
  const item = plan.items[0];
  const definition = registry.find((entry) => entry.prefabId === item?.prefabId) ?? registry[registry.length - 1];
  return {
    version: 'prefab.0.1',
    intentId: definition.intentId,
    prefabId: definition.prefabId,
    bundleId: definition.bundleId,
    confidence: item?.confidence ?? 0.3,
    slots: item?.slots ?? {},
    dataHints: {
      dataSource: 'user_context',
      riskLevel: definition.riskLevel,
      selectedTool: item?.selectedTool ?? defaultToolForPrefab(definition.prefabId),
      compositionMode: plan.composition.mode
    }
  };
}

export function allowedToolsForPrefab(prefabId: string): ToolName[] {
  const map: Record<string, ToolName[]> = {
    'weather.action_advice': ['weather.getForecast', 'message.composeGreeting'],
    'care.proactive_message': ['message.composeGreeting', 'communication.prepareSendConfirmation'],
    'focus.dnd_session': ['focus.prepareDndSession'],
    'sports.watch_countdown': ['time.resolveCountdownTarget', 'sports.getLiveContext'],
    'time.countdown_card': ['time.resolveCountdownTarget'],
    'event.countdown_card': ['time.resolveCountdownTarget'],
    'shopping.price_decision': ['shopping.prepareDecision'],
    'finance.bill_reminder': ['finance.prepareBillReminder'],
    'home.iot_control': ['iot.prepareDeviceCommand'],
    'mobility.ride_hailing': ['mobility.prepareRideRequest'],
    'device.system_governance': ['device.prepareSystemAction'],
    'sports.live_companion': ['sports.getLiveContext'],
    'media.headphone_music': ['media.preparePlayback'],
    'health.sleep_nudge': ['health.prepareSleepNudge'],
    'communication.reply_draft': ['communication.prepareReplyDraft'],
    'security.privacy_alert': ['security.prepareSafetyChecklist'],
    'checklist.preparation': ['checklist.prepareItems'],
    'time.alarm_set': ['time.prepareAlarm'],
    'time.timer_quick': ['time.startTimer'],
    'time.world_clock': ['time.lookupWorldClock'],
    'health.medication_reminder': ['health.prepareMedicationReminder'],
    'health.water_log': ['health.logWaterIntake'],
    'health.workout_log': ['health.logWorkout'],
    'comm.quick_reply_template': ['communication.prepareQuickReply'],
    'comm.share_card': ['communication.prepareShareCard'],
    'util.aa_split': ['util.calculateAaSplit'],
    'util.unit_convert': ['util.convertUnit'],
    'util.qr_action': ['util.prepareQrAction']
  };
  if (prefabId.startsWith('generic.')) return ['generic.prepareCard'];
  return map[prefabId] ?? ['generic.prepareCard'];
}

function defaultToolForPrefab(prefabId: string): ToolName {
  return allowedToolsForPrefab(prefabId)[0] ?? 'generic.prepareCard';
}

export function renderConfigForPrefab(prefabId: string): RenderConfig | undefined {
  return registry.find((entry) => entry.prefabId === prefabId)?.renderConfig;
}

export function titleForPrefab(prefabId: string): string | undefined {
  return registry.find((entry) => entry.prefabId === prefabId)?.title;
}

function normalizeToolArgs(input: Record<string, string>, slots: Record<string, string>, toolName: ToolName): Record<string, string> {
  const definition = toolRegistry.find((item) => item.name === toolName) ?? toolRegistry[toolRegistry.length - 1];
  const output: Record<string, string> = {};
  for (const key of definition.requiredArgs) {
    output[key] = input[key] || slots[key] || '';
  }
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' && value) output[key] = value;
  }
  return Object.fromEntries(Object.entries(output).filter(([, value]) => value));
}

function mockToolData(toolName: ToolName, args: Record<string, string>, status: ToolCallResult['status']): Record<string, unknown> {
  const data: Record<string, unknown> = {
    summary: mockSummary(toolName, args, status),
    args,
    mode: status === 'provider_missing' && (toolName === 'util.convertUnit') ? 'unsupported' : 'mock',
    factPolicy:
      status === 'provider_missing'
        ? 'No real provider is connected; factual live data is intentionally not generated.'
        : 'Uses only user-provided slots and deterministic placeholders.'
  };
  if (toolName === 'util.calculateAaSplit') {
    const split = computeAaSplit(args.totalAmount, args.peopleCount);
    if (split !== null) data.result = { perPerson: split, currency: '元' };
  }
  if (toolName === 'util.convertUnit') {
    const converted = convertUnit(args.expression);
    if (converted !== null) data.result = { converted };
  }
  return data;
}

function mockSummary(toolName: ToolName, args: Record<string, string>, status: ToolCallResult['status']): string {
  if (status === 'provider_missing') return `${toolName} needs a real provider before live data can be shown.`;
  if (status === 'needs_input') return `${toolName} needs more user input.`;
  if (toolName === 'message.composeGreeting') return `已准备给${args.target || args.recipient || '对方'}的问候草稿，等待确认。`;
  if (toolName === 'focus.prepareDndSession') return `已准备${args.eventName || '当前日程'}的免打扰配置，等待确认。`;
  if (toolName === 'time.resolveCountdownTarget') return `已准备${args.eventName || '事件'}倒计时卡片；缺失时间时不计算虚假倒计时。`;
  if (toolName === 'time.prepareAlarm') return `已准备 ${args.alarmTime || '闹钟'} 的闹钟确认卡；交由系统闹钟应用设置，不会静默修改。`;
  if (toolName === 'time.startTimer') return `已准备 ${args.duration || ''} 本地计时器，到点后交系统提醒。`;
  if (toolName === 'time.lookupWorldClock') return `已准备 ${args.city || '城市'} 世界时钟卡；需联网获取准确时区时间。`;
  if (toolName === 'health.prepareMedicationReminder') return `已准备 ${args.medicationName || '药品'} 服药提醒；仅提醒，不提供医疗建议。`;
  if (toolName === 'health.logWaterIntake') return `已记录本次饮水 ${args.amount || ''}${args.unit || ''}；本地计数，可在健康卡片查看累计。`;
  if (toolName === 'health.logWorkout') return `已记录运动 ${args.activity || ''}${args.duration ? `（${args.duration}）` : ''}；本地打卡。`;
  if (toolName === 'communication.prepareQuickReply') return `已准备给 ${args.recipient || '对方'} 的快捷回复草稿，等待确认后发送。`;
  if (toolName === 'communication.prepareShareCard') return `已准备分享给 ${args.recipient || '对方'} 的确认卡，系统不会自动转发。`;
  if (toolName === 'util.calculateAaSplit') {
    const split = computeAaSplit(args.totalAmount, args.peopleCount);
    return split !== null
      ? `${args.totalAmount} 元 ${args.peopleCount || ''} 人均 ${split} 元（本地计算，无需联网）。`
      : `已准备 AA 分账卡：总金额 ${args.totalAmount || '未知'}${args.peopleCount ? `、${args.peopleCount} 人` : ''}；请补充金额和人数后计算。`;
  }
  if (toolName === 'util.convertUnit') {
    const converted = convertUnit(args.expression);
    return converted !== null ? `${args.expression} = ${converted}（本地换算）。` : `已准备单位换算卡：${args.expression || '表达式'}；该换算暂不支持，或汇率需联网。`;
  }
  if (toolName === 'util.prepareQrAction') return `已识别扫码意图（${args.qrTarget || '二维码'}）；需用户确认后再跳转或执行，不自动支付。`;
  return `${toolName} prepared locally.`;
}

function computeAaSplit(totalAmount: string | undefined, peopleCount: string | undefined): number | null {
  const total = parseFloat((totalAmount ?? '').replace(/[^\d.]/g, ''));
  const people = parseInt((peopleCount ?? '').replace(/[^\d]/g, ''), 10);
  if (!Number.isFinite(total) || total <= 0) return null;
  if (!Number.isFinite(people) || people <= 0) return null;
  return Math.round((total / people) * 100) / 100;
}

const UNIT_FACTORS: Record<string, { to: string; factor: number }> = {
  '公里->英里': { to: '英里', factor: 0.621371 },
  '英里->公里': { to: '公里', factor: 1.60934 },
  '公里->米': { to: '米', factor: 1000 },
  '米->公里': { to: '公里', factor: 0.001 },
  '千米->英里': { to: '英里', factor: 0.621371 },
  '千克->磅': { to: '磅', factor: 2.20462 },
  '磅->千克': { to: '千克', factor: 0.453592 },
  '斤->磅': { to: '磅', factor: 1.10231 },
  '磅->斤': { to: '斤', factor: 0.907185 }
};

function canConvertUnit(expression: string | undefined): boolean {
  return convertUnit(expression) !== null;
}

function convertUnit(expression: string | undefined): string | null {
  if (!expression) return null;
  const value = parseFloat(expression);
  if (!Number.isFinite(value)) return null;
  for (const [key, spec] of Object.entries(UNIT_FACTORS)) {
    const [from, to] = key.split('->');
    const re = new RegExp(`${value}.*${from}.*${to}|${value}\\s*${from}.*${to}`);
    if (re.test(expression)) {
      return `${Math.round(value * spec.factor * 100000) / 100000} ${spec.to}`;
    }
  }
  // Celsius <-> Fahrenheit
  const c2f = expression.match(/(\d+(?:\.\d+)?)\s*摄氏.*华氏/);
  if (c2f) return `${Math.round((parseFloat(c2f[1]) * 9) / 5 + 32)} 华氏度`;
  const f2c = expression.match(/(\d+(?:\.\d+)?)\s*华氏.*摄氏/);
  if (f2c) return `${Math.round(((parseFloat(f2c[1]) - 32) * 5) / 9)} 摄氏度`;
  return null;
}

function isToolName(value: string): value is ToolName {
  return toolRegistry.some((item) => item.name === value);
}

function normalizeRole(value: unknown, index: number): OrchestrationItem['role'] {
  return value === 'supporting' || value === 'confirm' || value === 'clarify' || value === 'primary' ? value : index === 0 ? 'primary' : 'supporting';
}

function mentionsMultipleIntents(prompt: string): boolean {
  return /(并|同时|然后|顺便|以及|和).*(短信|微信|提醒|倒计时|天气|免打扰|打开|关闭)/.test(prompt);
}

function isOpenEndedPrompt(prompt: string): boolean {
  return /(工作台|dashboard|运营|销售主管|动态|上午计划|安排.*计划|设计一个|自由|开放)/i.test(prompt);
}

function shouldUseSafetyDeterministic(prompt: string): boolean {
  return /(付款|支付|转账|扣款|改密码|冻结|发短信|发送短信|发微信|控制空调|打开空调|关闭灯|打开灯)/.test(prompt);
}

function prefab(
  intentId: string,
  prefabId: string,
  title: string,
  description: string,
  bundleId: BundleId,
  requiredSlots: string[],
  optionalSlots: string[],
  examples: string[],
  keywords: string[],
  riskLevel: PrefabDefinition['riskLevel'],
  tags: Partial<Pick<PrefabDefinition, 'domainTags' | 'taskTags' | 'uiIntentTags' | 'dataNeeds'>> = {}
): PrefabDefinition {
  const inferred = inferDefinitionTags(intentId, prefabId, keywords);
  return {
    intentId,
    prefabId,
    title,
    description,
    bundleId,
    requiredSlots,
    optionalSlots,
    examples,
    keywords,
    domainTags: tags.domainTags ?? inferred.domainTags,
    taskTags: tags.taskTags ?? inferred.taskTags,
    uiIntentTags: tags.uiIntentTags ?? inferred.uiIntentTags,
    dataNeeds: tags.dataNeeds ?? ['user_context'],
    riskLevel
  };
}

function inferDefinitionTags(
  intentId: string,
  prefabId: string,
  keywords: string[]
): Pick<PrefabDefinition, 'domainTags' | 'taskTags' | 'uiIntentTags'> {
  const source = `${intentId} ${prefabId} ${keywords.join(' ')}`;
  const domainTags = new Set<string>();
  const taskTags = new Set<string>();
  const uiIntentTags = new Set<string>();

  if (/(care|关怀|家人|妈妈|朋友)/.test(source)) domainTags.add('care');
  if (/(mobility|打车|叫车|机场|目的地)/.test(source)) domainTags.add('mobility');
  if (/(device|系统|电量|存储|设备)/.test(source)) domainTags.add('device');
  if (/(sports|比赛|比分|NBA|足球|篮球|赛程)/i.test(source)) domainTags.add('sports');
  if (/(media|音乐|耳机|播放|歌曲)/.test(source)) domainTags.add('media');
  if (/(health|睡眠|健康|助眠)/.test(source)) domainTags.add('health');
  if (/(focus|免打扰|会议|专注)/.test(source)) domainTags.add('focus');
  if (/(weather|天气|温度|降雨)/.test(source)) domainTags.add('weather');
  if (/(home|iot|空调|灯|窗帘)/i.test(source)) domainTags.add('home');
  if (/(shopping|购物|商品|比价|价格)/.test(source)) domainTags.add('shopping');
  if (/(finance|账单|信用卡|还款)/.test(source)) domainTags.add('finance');
  if (/(communication|回复|消息|草稿)/.test(source)) domainTags.add('communication');
  if (/(security|安全|隐私|登录|权限)/.test(source)) domainTags.add('security');
  if (/(checklist|清单|准备|待办)/.test(source)) domainTags.add('event');
  if (domainTags.size === 0 && prefabId.startsWith('generic.')) domainTags.add('generic');

  if (/(countdown|倒计时|计时)/.test(source)) taskTags.add('countdown');
  if (/(reminder|提醒|通知)/.test(source)) taskTags.add('reminder');
  if (/(action|操作|一键|处理|打开|关闭|播放|发送)/.test(source)) taskTags.add('action');
  if (/(compare|comparison|对比|比较)/.test(source)) taskTags.add('compare');
  if (/(form|表单|登记|收集|填写)/.test(source)) taskTags.add('form');
  if (/(dashboard|仪表盘|面板|概览)/.test(source)) taskTags.add('dashboard');
  if (/(timeline|时间线|计划|流程|清单)/.test(source)) taskTags.add('checklist');

  if (/(single_card|status|状态)/.test(source)) uiIntentTags.add('single_card');
  if (/(confirm|确认|高风险|card_with_confirm)/.test(source)) uiIntentTags.add('confirm');
  if (/(dashboard|仪表盘|面板|概览)/.test(source)) uiIntentTags.add('dashboard');
  if (/(timeline|时间线|流程|清单|计划)/.test(source)) uiIntentTags.add('timeline');
  if (/(form|表单|填写|登记)/.test(source)) uiIntentTags.add('form');
  if (/(countdown|倒计时)/.test(source)) uiIntentTags.add('countdown');
  if (uiIntentTags.size === 0) uiIntentTags.add('card');

  return {
    domainTags: [...domainTags],
    taskTags: [...taskTags],
    uiIntentTags: [...uiIntentTags]
  };
}

function buildPrefabSystemPrompt(): string {
  return [
    'You are a tiny local semantic matcher for Prefab GenUI.',
    'Return exactly one JSON object. No markdown, no prose, no HTML, no CSS, no React.',
    'Choose only one candidate prefabId from the candidate list.',
    'Prefer the candidate with matching domainTags and taskTags. Do not choose generic prefab only because the user says generate, card, UI, or page.',
    'Use generic.clarify_card only when none of the candidates match the concrete task.',
    'Fill slots only with values explicitly present in the user request. Do not invent weather, price, score, ETA, or other factual data.',
    'Output shape:',
    '{"version":"prefab.0.1","intentId":"focus.dnd.start","prefabId":"focus.dnd_session","bundleId":"single_card","confidence":0.82,"slots":{"eventName":"架构评审会"},"dataHints":{"dataSource":"user_context"}}'
  ].join('\n');
}

function buildPrefabUserPrompt(prompt: string, candidates: PrefabCandidate[]): string {
  return [
    `User:${prompt}`,
    'Candidates: index|prefabId|intentId|bundleId|domainTags|taskTags|uiIntentTags|requiredSlots|score',
    ...candidates.map((candidate, index) => {
      const definition = registry.find((item) => item.prefabId === candidate.prefabId);
      return [
        index + 1,
        candidate.prefabId,
        candidate.intentId,
        definition?.bundleId ?? 'single_card',
        `D=${candidate.domainTags.join(',') || '-'}`,
        `T=${candidate.taskTags.join(',') || '-'}`,
        `U=${candidate.uiIntentTags.join(',') || '-'}`,
        `S=${candidate.requiredSlots.join(',') || '-'}`,
        candidate.score.toFixed(2)
      ].join('|');
    }),
    'Return JSON only. Use one prefabId above. Fill only explicit slots.'
  ].join('\n');
}

export function retrievePrefabs(prompt: string, limit = 5, queryFacets = analyzeQueryFacets(prompt)): PrefabCandidate[] {
  const clarify = registry.find((item) => item.prefabId === 'generic.clarify_card');
  const scored = registry
    .filter((item) => item.prefabId !== 'generic.clarify_card')
    .map((definition) => ({
      definition,
      score: scorePrefab(prompt, definition, queryFacets)
    }))
    .sort((a, b) => b.score.finalScore - a.score.finalScore)
    .map(({ definition, score }) => toCandidate(definition, score));

  if (clarify && (!scored[0] || scored[0].score < 0.18)) {
    const clarifyScore = scorePrefab(prompt, clarify, queryFacets);
    return [toCandidate(clarify, { ...clarifyScore, finalScore: Math.max(0.19, clarifyScore.finalScore) }), ...scored].slice(0, limit);
  }
  return scored.slice(0, limit);
}

export async function retrievePrefabsWithEmbeddings(
  prompt: string,
  limit = 5,
  queryFacets = analyzeQueryFacets(prompt)
): Promise<{
  candidates: PrefabCandidate[];
  embeddingStatus: PrefabGenerationResult['debug']['embeddingStatus'];
  embeddingModel?: string;
  embeddingError?: string;
}> {
  if (process.env.PREFAB_EMBEDDING_DISABLED === '1') {
    return { candidates: retrievePrefabs(prompt, limit, queryFacets), embeddingStatus: 'disabled' };
  }
  try {
    const candidates = await retrievePrefabsWithEmbeddingScores(prompt, limit, queryFacets);
    return { candidates, embeddingStatus: 'enabled', embeddingModel: embeddingModelName() };
  } catch (error) {
    return {
      candidates: retrievePrefabs(prompt, limit, queryFacets),
      embeddingStatus: 'failed',
      embeddingModel: embeddingModelName(),
      embeddingError: (error as Error).message
    };
  }
}

function normalizePrefabPlan(input: unknown, prompt: string, candidates: PrefabCandidate[]): PrefabRenderPlan {
  const record = toRecord(input) ?? {};
  const candidateIds = new Set(candidates.map((item) => item.prefabId));
  const rawPrefabId = typeof record.prefabId === 'string' ? record.prefabId : '';
  const top = candidates[0] ?? retrievePrefabs(prompt, 1)[0];
  const modelCandidate = candidates.find((item) => item.prefabId === rawPrefabId);
  const shouldTrustRetriever =
    top &&
    top.prefabId !== modelCandidate?.prefabId &&
    (!modelCandidate ||
      top.score - modelCandidate.score >= 0.08 ||
      top.facetScore - modelCandidate.facetScore >= 0.3 ||
      (modelCandidate.prefabId.startsWith('generic.') && (top.score >= 0.24 || top.facetScore >= 0.55 || top.score - modelCandidate.score >= 0.12)));
  const prefabId = shouldTrustRetriever ? top.prefabId : candidateIds.has(rawPrefabId) ? rawPrefabId : top.prefabId;
  const definition = registry.find((item) => item.prefabId === prefabId) ?? registry[registry.length - 1];
  const slots = normalizeSlots(toRecord(record.slots) ?? {}, prompt, definition);
  const confidence = clamp(typeof record.confidence === 'number' ? record.confidence : top.score, 0, 1);
  return {
    version: 'prefab.0.1',
    intentId: definition.intentId,
    prefabId: definition.prefabId,
    bundleId: definition.bundleId,
    confidence,
    slots,
    dataHints: {
      dataSource: 'user_context',
      riskLevel: definition.riskLevel,
      ...(shouldTrustRetriever ? { selectionRepair: 'retriever_overrode_generic_model_choice' } : {}),
      ...(toRecord(record.dataHints) ? normalizeFlat(toRecord(record.dataHints) ?? {}) : {})
    }
  };
}

function decideFastPath(candidates: PrefabCandidate[], prompt: string): { skip: boolean; reason?: string } {
  const top = candidates[0];
  const second = candidates[1];
  if (!top) return { skip: false };
  if (top.prefabId === 'generic.clarify_card') return { skip: false };
  // Multi-intent prompts must always run the model — composition requires model judgment.
  if (detectMultiIntent(prompt, candidates)) return { skip: false, reason: 'multi_intent_needs_model' };
  const hasTaskFacet = top.matchedFacets.some((facet) => facet.startsWith('task:'));
  const hasDomainFacet = top.matchedFacets.some((facet) => facet.startsWith('domain:'));
  const margin = second ? top.score - second.score : top.score;
  // Tightened: only skip when the top candidate is a strong, unambiguous winner.
  if (top.score >= 0.72 && margin >= 0.15) return { skip: true, reason: 'top_score_strong_margin' };
  if (top.facetScore >= 0.75 && top.score >= 0.65 && margin >= 0.15) return { skip: true, reason: 'strong_facet_margin' };
  if (!top.prefabId.startsWith('generic.') && hasTaskFacet && hasDomainFacet && top.score >= 0.65 && margin >= 0.12) {
    return { skip: true, reason: 'specific_prefab_task_domain_match' };
  }
  return { skip: false };
}

function fastPathPlan(candidate: PrefabCandidate, prompt: string): PrefabRenderPlan {
  const definition = registry.find((item) => item.prefabId === candidate.prefabId) ?? registry[registry.length - 1];
  return {
    version: 'prefab.0.1',
    intentId: definition.intentId,
    prefabId: definition.prefabId,
    bundleId: definition.bundleId,
    confidence: candidate.score,
    slots: normalizeSlots({}, prompt, definition),
    dataHints: {
      dataSource: 'user_context',
      riskLevel: definition.riskLevel,
      selectionRepair: 'retriever_fast_path'
    }
  };
}

function normalizeSlots(input: Record<string, unknown>, prompt: string, definition: PrefabDefinition): Record<string, string> {
  const allowed = new Set([...definition.requiredSlots, ...definition.optionalSlots]);
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(normalizeFlat(input))) {
    if (allowed.has(key) && value && isSupportedByPrompt(value, prompt)) output[key] = cleanSlotValue(key, value);
  }
  for (const key of allowed) {
    output[key] = output[key] || cleanSlotValue(key, inferSlot(key, prompt, definition.prefabId));
  }
  return Object.fromEntries(Object.entries(output).filter(([, value]) => value));
}

function buildPrefabProps(plan: PrefabRenderPlan): Record<string, unknown> {
  return {
    prefabId: plan.prefabId,
    intentId: plan.intentId,
    bundleId: plan.bundleId,
    confidence: plan.confidence,
    slots: plan.slots,
    dataHints: plan.dataHints,
    missingData: missingDataForPlan(plan)
  };
}

function missingDataForPlan(plan: PrefabRenderPlan): string[] {
  const definition = registry.find((item) => item.prefabId === plan.prefabId);
  if (!definition) return ['prefab definition'];
  const missing = definition.requiredSlots.filter((slot) => !plan.slots[slot]);
  if (['time.countdown_card', 'event.countdown_card', 'sports.watch_countdown'].includes(plan.prefabId) && !plan.slots.targetDate) {
    missing.push('targetDate');
  }
  if (['weather.action_advice', 'mobility.ride_hailing', 'sports.live_companion', 'shopping.price_decision'].includes(plan.prefabId)) {
    missing.push('real-time data provider');
  }
  return [...new Set(missing)];
}

function routeMarkdown(): string {
  return [
    'Prompt',
    '  -> 0.5B Orchestrator',
    '  -> Validator',
    '  -> Hybrid Rerank',
    '  -> GLM Fallback(optional)',
    '  -> Tool Binding',
    '  -> Tool Executor',
    '  -> Prefab Stack Renderer'
  ].join('\n');
}

interface ScoreBreakdown {
  finalScore: number;
  facetScore: number;
  lexicalScore: number;
  embeddingScore: number;
  slotCoveragePrior: number;
  matchedFacets: string[];
}

function scorePrefab(prompt: string, definition: PrefabDefinition, queryFacets = analyzeQueryFacets(prompt)): ScoreBreakdown {
  const text = normalizeText(prompt);
  const haystacks = [...definition.examples, ...definition.keywords, definition.title, definition.description].map(normalizeText);
  let keywordHits = 0;
  for (const keyword of definition.keywords) {
    if (text.includes(normalizeText(keyword))) keywordHits += 1;
  }
  const bestJaccard = Math.max(...haystacks.map((item) => jaccard(charGrams(text), charGrams(item))));
  const lexicalScore = Math.min(1, keywordHits * 0.14 + bestJaccard * 0.72);
  const { facetScore, matchedFacets } = scoreFacets(queryFacets, definition);
  const slotCoveragePrior = scoreSlotCoverage(queryFacets, definition);
  const embeddingScore = 0;
  const enabledWeight = 0.35 + 0.25 + 0.1;
  const finalScore = (0.35 * facetScore + 0.25 * lexicalScore + 0.1 * slotCoveragePrior) / enabledWeight;
  return {
    finalScore: clamp(finalScore, 0, 1),
    facetScore,
    lexicalScore,
    embeddingScore,
    slotCoveragePrior,
    matchedFacets
  };
}

function toCandidate(definition: PrefabDefinition, score: ScoreBreakdown): PrefabCandidate {
  return {
    prefabId: definition.prefabId,
    intentId: definition.intentId,
    title: definition.title,
    description: definition.description,
    score: Number(score.finalScore.toFixed(4)),
    facetScore: Number(score.facetScore.toFixed(4)),
    lexicalScore: Number(score.lexicalScore.toFixed(4)),
    embeddingScore: Number(score.embeddingScore.toFixed(4)),
    slotCoveragePrior: Number(score.slotCoveragePrior.toFixed(4)),
    matchedFacets: score.matchedFacets,
    domainTags: definition.domainTags,
    taskTags: definition.taskTags,
    uiIntentTags: definition.uiIntentTags,
    dataNeeds: definition.dataNeeds,
    requiredSlots: definition.requiredSlots,
    optionalSlots: definition.optionalSlots
  };
}

async function retrievePrefabsWithEmbeddingScores(
  prompt: string,
  limit: number,
  queryFacets: QueryFacets
): Promise<PrefabCandidate[]> {
  const queryEmbedding = await embedText(prompt);
  const clarify = registry.find((item) => item.prefabId === 'generic.clarify_card');
  const scored = await Promise.all(
    registry
      .filter((item) => item.prefabId !== 'generic.clarify_card')
      .map(async (definition) => {
        const base = scorePrefab(prompt, definition, queryFacets);
        const definitionEmbedding = await getDefinitionEmbedding(definition);
        const embeddingScore = cosine(queryEmbedding, definitionEmbedding);
        const score = combineScoreWithEmbedding(base, embeddingScore);
        return { definition, score };
      })
  );
  const sorted = scored.sort((a, b) => b.score.finalScore - a.score.finalScore).map(({ definition, score }) => toCandidate(definition, score));

  if (clarify && (!sorted[0] || sorted[0].score < 0.18)) {
    const base = scorePrefab(prompt, clarify, queryFacets);
    const embeddingScore = cosine(queryEmbedding, await getDefinitionEmbedding(clarify));
    const clarifyScore = combineScoreWithEmbedding(base, embeddingScore);
    return [toCandidate(clarify, { ...clarifyScore, finalScore: Math.max(0.19, clarifyScore.finalScore) }), ...sorted].slice(0, limit);
  }
  return sorted.slice(0, limit);
}

function combineScoreWithEmbedding(base: ScoreBreakdown, embeddingScore: number): ScoreBreakdown {
  const finalScore =
    0.35 * base.facetScore + 0.25 * base.lexicalScore + 0.3 * embeddingScore + 0.1 * base.slotCoveragePrior;
  return {
    ...base,
    embeddingScore: clamp(embeddingScore, 0, 1),
    finalScore: clamp(finalScore, 0, 1)
  };
}

const definitionEmbeddingCache = new Map<string, Promise<number[]>>();
const queryEmbeddingCache = new Map<string, Promise<number[]>>();
let extractorPromise: Promise<unknown> | undefined;

function embeddingModelName(): string {
  return process.env.PREFAB_EMBEDDING_MODEL || 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
}

async function getDefinitionEmbedding(definition: PrefabDefinition): Promise<number[]> {
  const cached = definitionEmbeddingCache.get(definition.prefabId);
  if (cached) return cached;
  const embedding = embedText(embeddingCorpus(definition));
  definitionEmbeddingCache.set(definition.prefabId, embedding);
  return embedding;
}

async function embedText(text: string): Promise<number[]> {
  const key = normalizeText(text).slice(0, 500);
  const cached = queryEmbeddingCache.get(key);
  if (cached) return cached;
  const embedding = embedTextUncached(text);
  queryEmbeddingCache.set(key, embedding);
  return embedding;
}

async function embedTextUncached(text: string): Promise<number[]> {
  const extractor = (await getEmbeddingExtractor()) as (input: string, options: Record<string, unknown>) => Promise<{ data: Float32Array | number[] }>;
  const output = await extractor(text, { pooling: 'mean', normalize: true });
  return Array.from(output.data);
}

async function getEmbeddingExtractor(): Promise<unknown> {
  if (extractorPromise) return extractorPromise;
  extractorPromise = (async () => {
    const transformers = await import('@xenova/transformers');
    transformers.env.cacheDir = path.resolve(process.cwd(), 'models', 'embeddings-cache');
    transformers.env.allowRemoteModels = true;
    transformers.env.allowLocalModels = true;
    return transformers.pipeline('feature-extraction', embeddingModelName(), { quantized: true });
  })();
  return extractorPromise;
}

function embeddingCorpus(definition: PrefabDefinition): string {
  return [
    definition.title,
    definition.description,
    ...definition.examples,
    ...definition.keywords,
    ...definition.domainTags,
    ...definition.taskTags,
    ...definition.uiIntentTags
  ].join(' ');
}

function cosine(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let aNorm = 0;
  let bNorm = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    aNorm += a[i] * a[i];
    bNorm += b[i] * b[i];
  }
  if (aNorm === 0 || bNorm === 0) return 0;
  return clamp((dot / Math.sqrt(aNorm * bNorm) + 1) / 2, 0, 1);
}

export function analyzeQueryFacets(prompt: string): QueryFacets {
  const domainTags = new Set<string>();
  const taskTags = new Set<string>();
  const uiIntentTags = new Set<string>();
  const entities: string[] = [];
  const text = normalizeText(prompt);

  if (facetRegexBank.length > 0) {
    for (const entry of facetRegexBank) {
      if (entry.re.test(prompt)) {
        if (entry.kind === 'domain') domainTags.add(entry.tag);
        else if (entry.kind === 'task') taskTags.add(entry.tag);
        else uiIntentTags.add(entry.tag);
      }
    }
    if (/(观赛|看球|苏超|英超|中超|世界杯|NBA|比赛|联赛|开赛|球队|足球|篮球)/i.test(prompt)) domainTags.add('event');
  } else {
    if (/(倒计时|计时|还有多久|距离)/.test(prompt)) {
      taskTags.add('countdown');
      uiIntentTags.add('countdown');
      uiIntentTags.add('single_card');
      domainTags.add('time');
    }
    if (/(观赛|看球|苏超|英超|中超|世界杯|NBA|比赛|联赛|开赛|球队|足球|篮球)/i.test(prompt)) {
      domainTags.add('sports');
      domainTags.add('event');
    }
    if (/(演唱会|活动|发布会|会议|考试|马拉松|旅行|出差)/.test(prompt)) {
      domainTags.add('event');
    }
    if (/(天气|温度|降雨|带伞|气温)/.test(prompt)) domainTags.add('weather');
    if (/(打车|叫车|网约车|出租车)/.test(prompt)) domainTags.add('mobility');
    if (/(耳机|音乐|播放|歌曲|AirPods)/i.test(prompt)) domainTags.add('media');
    if (/(免打扰|会议|专注|勿扰|通知)/.test(prompt)) domainTags.add('focus');
    if (/(账单|信用卡|还款|金额|房租)/.test(prompt)) domainTags.add('finance');
    if (/(购物|商品|比价|买|价格|优惠)/.test(prompt)) domainTags.add('shopping');
    if (/(清单|准备|待办)/.test(prompt)) taskTags.add('checklist');
    if (/(提醒|通知|闹钟)/.test(prompt)) taskTags.add('reminder');
    if (/(打开|关闭|开启|调高|调低|播放|发送|清理|冻结|改密)/.test(prompt)) taskTags.add('action');
    if (/(表单|登记|收集|填写|报名)/.test(prompt)) uiIntentTags.add('form');
    if (/(仪表盘|面板|概览|dashboard)/i.test(prompt)) uiIntentTags.add('dashboard');
    if (/(时间线|流程|计划)/.test(prompt)) uiIntentTags.add('timeline');
  }

  const entityPatterns = [
    /(苏超|英超|中超|世界杯|NBA)/i,
    /生成一场([^，。,?？]+?)(?:倒计时|卡片|界面|$)/,
    /(?:为|给)([^，。,?？]+?)(?:做|生成)?(?:倒计时|清单|卡片)/
  ];
  for (const pattern of entityPatterns) {
    const value = prompt.match(pattern)?.[1];
    if (value && !entities.includes(value)) entities.push(value);
  }

  const time = prompt.match(/(今天|明天|后天|\d{1,2}月\d{1,2}日|\d{4}-\d{1,2}-\d{1,2})/)?.[1];
  const action = prompt.match(/(打开|关闭|开启|调高|调低|播放|发送|提醒|清理|冻结|改密|观赛)/)?.[1];

  if (text.includes('生成') || text.includes('卡片') || text.includes('界面')) {
    uiIntentTags.add('card');
  }

  return {
    domainTags: [...domainTags],
    taskTags: [...taskTags],
    uiIntentTags: [...uiIntentTags],
    entities,
    time,
    action
  };
}

function scoreFacets(query: QueryFacets, definition: PrefabDefinition): { facetScore: number; matchedFacets: string[] } {
  const matched: string[] = [];
  const domain = overlap(query.domainTags, definition.domainTags);
  const task = overlap(query.taskTags, definition.taskTags);
  const ui = overlap(query.uiIntentTags, definition.uiIntentTags);
  for (const item of domain) matched.push(`domain:${item}`);
  for (const item of task) matched.push(`task:${item}`);
  for (const item of ui) matched.push(`ui:${item}`);
  const domainScore = query.domainTags.length ? domain.length / query.domainTags.length : 0;
  const taskScore = query.taskTags.length ? task.length / query.taskTags.length : 0;
  const uiScore = query.uiIntentTags.length ? ui.length / query.uiIntentTags.length : 0;
  return {
    facetScore: clamp(0.42 * domainScore + 0.42 * taskScore + 0.16 * uiScore, 0, 1),
    matchedFacets: matched
  };
}

function scoreSlotCoverage(query: QueryFacets, definition: PrefabDefinition): number {
  let score = 0;
  if (query.entities.length > 0 && definition.requiredSlots.some((slot) => ['eventName', 'matchName', 'topic'].includes(slot))) score += 0.45;
  if (query.time && [...definition.requiredSlots, ...definition.optionalSlots].some((slot) => ['targetDate', 'date', 'dueDate'].includes(slot))) score += 0.25;
  if (query.action && [...definition.requiredSlots, ...definition.optionalSlots].includes('action')) score += 0.2;
  if (definition.prefabId.startsWith('generic.')) score *= 0.45;
  return clamp(score, 0, 1);
}

function overlap(a: string[], b: string[]): string[] {
  const bSet = new Set(b);
  return a.filter((item) => bSet.has(item));
}

function inferSlot(key: string, prompt: string, prefabId: string): string {
  if (key === 'target') return prompt.match(/(?:提醒|关心|告诉|发给)([^，。,?？\s]+)/)?.[1] ?? prompt.match(/(父母|爸妈|妈妈|老妈|爸爸|朋友|客户|老板|家人)/)?.[1] ?? '';
  if (key === 'reason') return prompt.match(/因为([^，。,?？]+)/)?.[1] ?? prompt.match(/(暴雨|降温|下雨|高温|天气异常|睡眠不足)/)?.[1] ?? '';
  if (key === 'destination') return prompt.match(/去([^，。,?？\s]+)/)?.[1] ?? prompt.match(/到([^，。,?？\s]+)/)?.[1] ?? '';
  if (key === 'origin') return prompt.match(/从([^到，。,?？\s]+)/)?.[1] ?? '';
  if (key === 'issue') return prompt.match(/(电量低|存储空间不足|屏幕使用太久|异地登录|权限异常|账号风险|网络异常)/)?.[1] ?? '';
  if (key === 'matchName') return prompt.match(/([\u4e00-\u9fa5A-Za-z0-9]+(?:vs|VS|对阵)[\u4e00-\u9fa5A-Za-z0-9]+)/)?.[1] ?? prompt.match(/(NBA|世界杯|比赛|赛程)/)?.[1] ?? '';
  if (key === 'deviceName') return prompt.match(/(AirPods Pro|AirPods|耳机|空调|灯|窗帘|音箱)/i)?.[1] ?? '';
  if (key === 'songName') return prompt.match(/(?:播放|放一首|歌曲)([^，。,?？]+)/)?.[1]?.trim() ?? '';
  if (key === 'artist') return prompt.match(/(?:歌手|artist|by)\s*([^，。,?？]+)/i)?.[1]?.trim() ?? '';
  if (key === 'sleepHours') return prompt.match(/(\d+(?:\.\d+)?)\s*(?:小时|h)/i)?.[1] ?? '';
  if (key === 'eventName') {
    return (
      prompt.match(/生成一场([^，。,?？]+?)(?:倒计时|卡片|界面|$)/)?.[1]?.trim() ??
      prompt.match(/(?:为|给)([^，。,?？]+?)(?:做|生成)?(?:倒计时|清单|卡片)/)?.[1]?.trim() ??
      prompt.match(/([^，。,?？]*(?:会议|评审会|考试|马拉松|出差|旅行|发布会|项目|观赛|比赛|联赛|苏超|演唱会))/)?.[1]?.trim() ??
      ''
    );
  }
  if (key === 'duration') return prompt.match(/(\d+(?:\.\d+)?\s*(?:小时|分钟|h|min))/i)?.[1] ?? '';
  if (key === 'city') return prompt.match(/(上海|北京|深圳|广州|杭州|成都|南京|武汉|西安|重庆)/)?.[1] ?? '';
  if (key === 'date' || key === 'targetDate' || key === 'dueDate') return prompt.match(/(今天|明天|后天|周末|本周末|下周|\d{1,2}月\d{1,2}日|\d{4}-\d{1,2}-\d{1,2})/)?.[1] ?? '';
  if (key === 'action') return prompt.match(/(打开|关闭|调高|调低|开启|播放|发送|提醒|清理|冻结|改密)/)?.[1] ?? '';
  if (key === 'room') return prompt.match(/(客厅|卧室|书房|厨房|办公室)/)?.[1] ?? '';
  if (key === 'product') return prompt.match(/(?:买|对比|商品|这个)([^，。,?？]+?)(?:值得|吗|$)/)?.[1]?.trim() ?? prompt.match(/(耳机|手机|电脑|相机|平板)/)?.[1] ?? '';
  if (key === 'budget' || key === 'amount') return prompt.match(/(\d+(?:\.\d+)?\s*(?:元|块|美元|¥))/)?.[1] ?? '';
  if (key === 'billName') return prompt.match(/(信用卡|花呗|房租|水电费|账单)/)?.[1] ?? '';
  if (key === 'recipient') return prompt.match(/(?:回复|发给|告诉)(老板|客户|朋友|同事|妈妈|爸爸|家人)/)?.[1] ?? '';
  if (key === 'topic') return prompt.replace(/[，。,?？].*$/, '').slice(0, 36);
  if (key === 'status') return prompt.match(/(完成|进行中|异常|待处理|成功|失败)/)?.[1] ?? '';
  if (key === 'field') return prompt.match(/(?:包含|收集)([^，。,?？]+)/)?.[1] ?? '';
  if (key === 'criteria') return prompt.match(/(?:按|根据|比较)([^，。,?？]+)/)?.[1] ?? '';
  if (key === 'metric') return prompt.match(/(?:指标|展示)([^，。,?？]+)/)?.[1] ?? '';
  if (key === 'leagueName') return prompt.match(/(苏超|英超|中超|世界杯|NBA)/i)?.[1] ?? '';
  if (key === 'venue') return prompt.match(/(?:在|地点)([^，。,?？\s]+)/)?.[1] ?? '';
  if (key === 'alarmTime') {
    return (
      prompt.match(/(?:明天|明早|今晚|今天)?\s*(?:早上|早晨|上午|下午|晚上)?\s*(\d{1,2})[:点时](\d{1,2})?/)?.[0]?.trim() ??
      prompt.match(/(\d{1,2})\s*(?:点半|点)/)?.[0] ??
      ''
    );
  }
  if (key === 'alarmLabel') return prompt.match(/(?:叫醒|起床|开会|吃药).{0,8}/)?.[0]?.trim() ?? '';
  if (key === 'repeatMode') return /(工作日|每天|工作日每天)/.test(prompt) ? prompt.match(/(工作日|每天)/)?.[1] ?? '' : '';
  if (key === 'timerLabel') return prompt.match(/(?:番茄钟|计时|倒计时)([^，。,?？]+)/)?.[1]?.trim() ?? '';
  if (key === 'medicationName') return prompt.match(/(?:吃|服|用)([^，。,?？\s]{2,8}药)/)?.[1] ?? prompt.match(/(降压药|维生素|感冒药|止痛药|消炎药)/)?.[1] ?? '';
  if (key === 'doseTime') return prompt.match(/(早上|早晨|中午|晚上|睡前|饭后|饭前)/)?.[1] ?? '';
  if (key === 'doseAmount') return prompt.match(/(\d+\s*(?:片|粒|袋|毫升|mg))/i)?.[1] ?? '';
  if (key === 'amount') {
    return (
      prompt.match(/(\d+(?:\.\d+)?)\s*(杯|ml|毫升|瓶|杯水)/i)?.[0] ??
      prompt.match(/(\d+(?:\.\d+)?)\s*(元|块|¥)/)?.[0] ??
      prompt.match(/(\d+(?:\.\d+)?)/)?.[1] ?? ''
    );
  }
  if (key === 'unit') return prompt.match(/(杯|ml|毫升|瓶|升|L)/i)?.[1] ?? '';
  if (key === 'goal') return prompt.match(/(?:目标|每天.*?)(\d+\s*(?:杯|ml|毫升))/i)?.[1] ?? '';
  if (key === 'activity') return prompt.match(/(跑步|跑步机|健身|走路|散步|骑行|瑜伽|游泳|锻炼)/)?.[1] ?? '';
  if (key === 'steps') return prompt.match(/(\d{3,6})\s*步/)?.[1] ?? '';
  if (key === 'calories') return prompt.match(/(\d+)\s*(?:大卡|卡路里|kcal|千卡)/i)?.[1] ?? '';
  if (key === 'template') return prompt.match(/(?:回复|说)(稍后联系|收到|好的|没问题|马上处理)/)?.[1] ?? '';
  if (key === 'shareContent') return prompt.replace(/^.*?(?:把|将|这段|这个)/, '').slice(0, 60).trim() ?? '';
  if (key === 'channel') return prompt.match(/(微信|短信|邮件|QQ|钉钉)/)?.[1] ?? '';
  if (key === 'totalAmount') return prompt.match(/(\d+(?:\.\d+)?)\s*(元|块|¥|人民币)/)?.[1] ?? prompt.match(/(\d+(?:\.\d+)?)/)?.[1] ?? '';
  if (key === 'peopleCount') return prompt.match(/(\d+)\s*(?:个人|人)/)?.[1] ?? '';
  if (key === 'expression') return prompt.replace(/.*(换算|等于|转成|转换)/, '').slice(0, 40).trim() ?? prompt.slice(0, 40);
  if (key === 'fromUnit') return prompt.match(/(公里|英里|千米|米|厘米|英寸|斤|磅|千克|克|摄氏|华氏|度)/)?.[1] ?? '';
  if (key === 'toUnit') {
    const afterTo = prompt.match(/(?:转|换算|等于)\s*(?:多少)?\s*(公里|英里|千米|米|厘米|英寸|斤|磅|千克|克|摄氏|华氏|度)/)?.[1];
    return afterTo ?? '';
  }
  if (key === 'qrTarget') return prompt.match(/(扫码|二维码|扫一扫)/)?.[1] ?? '';
  if (key === 'timezone') return prompt.match(/(UTC|GMT|[亚太美欧]+(?:标准|东部|西部)?时间?)/)?.[1] ?? '';
  if (prefabId.startsWith('generic.')) return prompt.slice(0, 40);
  return '';
}

function isSupportedByPrompt(value: string, prompt: string): boolean {
  const normalizedValue = normalizeText(value).replace(/[^\p{L}\p{N}.]/gu, '');
  const normalizedPrompt = normalizeText(prompt).replace(/[^\p{L}\p{N}.]/gu, '');
  if (!normalizedValue) return false;
  if (normalizedPrompt.includes(normalizedValue)) return true;
  if (/^\d+(?:\.\d+)?$/.test(normalizedValue) && normalizedPrompt.includes(normalizedValue)) return true;
  return normalizedValue.length <= 2 && normalizedPrompt.includes(normalizedValue);
}

function cleanSlotValue(key: string, value: string): string {
  if (!value) return '';
  let output = value.trim();
  if (['eventName', 'matchName', 'topic'].includes(key)) {
    output = output.replace(/(?:倒计时|卡片|界面|页面)$/g, '').trim();
    output = output.replace(/^(?:帮我|请|生成|做|一个|一场)+/g, '').trim();
    output = output.replace(/^(?:今天|明天|后天)/g, '').trim();
  }
  return output;
}

function createRuntime(profile: ModelProfile): InferenceRuntime {
  if (profile.runtime === 'ollama') return new OllamaRuntime();
  if (profile.runtime === 'openai-compatible') return new OpenAICompatibleRuntime();
  return new LlamaCppRuntime();
}

export function estimateUsage(
  usage: RuntimeUsage | undefined,
  systemPrompt: string,
  userPrompt: string,
  output: string
): RuntimeUsage {
  if (usage?.totalTokens !== undefined || usage?.promptTokens !== undefined || usage?.completionTokens !== undefined) {
    return {
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens ?? sumUsage(usage.promptTokens, usage.completionTokens),
      estimated: usage.estimated ?? false
    };
  }
  const promptTokens = estimateTokens(`${systemPrompt}\n${userPrompt}`);
  const completionTokens = estimateTokens(output);
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    estimated: true
  };
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function sumUsage(a?: number, b?: number): number | undefined {
  if (a === undefined || b === undefined) return undefined;
  return a + b;
}

function toRecord(input: unknown): Record<string, unknown> | undefined {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;
}

function normalizeFlat(input: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(input)
      .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
      .map(([key, value]) => [key, String(value)])
  );
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeText(input: string): string {
  return input.toLowerCase().replace(/\s+/g, '');
}

function charGrams(input: string): Set<string> {
  const text = normalizeText(input);
  const grams = new Set<string>();
  for (let i = 0; i < text.length - 1; i += 1) grams.add(text.slice(i, i + 2));
  if (grams.size === 0 && text) grams.add(text);
  return grams;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  return intersection / (a.size + b.size - intersection);
}
