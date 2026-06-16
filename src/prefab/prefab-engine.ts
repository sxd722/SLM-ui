import { z } from 'zod';
import path from 'node:path';
import { mkdir, appendFile } from 'node:fs/promises';
import { loadModelConfig } from '../inference/config';
import { extractFirstJsonObject, safeJsonParse } from '../inference/json-extractor';
import { LlamaCppRuntime } from '../inference/llama-cpp-runtime';
import { OllamaRuntime } from '../inference/ollama-runtime';
import { OpenAICompatibleRuntime } from '../inference/openai-compatible-runtime';
import type { InferenceRuntime } from '../inference/runtime';
import type { GenerationRequest, ModelProfile, RuntimeUsage } from '../inference/types';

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
  | 'weather.getForecast'
  | 'message.composeGreeting'
  | 'communication.prepareSendConfirmation'
  | 'mobility.prepareRideRequest'
  | 'device.prepareSystemAction'
  | 'sports.getLiveContext'
  | 'media.preparePlayback'
  | 'health.prepareSleepNudge'
  | 'focus.prepareDndSession'
  | 'iot.prepareDeviceCommand'
  | 'shopping.prepareDecision'
  | 'finance.prepareBillReminder'
  | 'communication.prepareReplyDraft'
  | 'security.prepareSafetyChecklist'
  | 'checklist.prepareItems'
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
  tool('generic.prepareCard', 'Prepare generic card placeholder data.', ['topic'], 'low', false)
];

export const registry: PrefabDefinition[] = [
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
];

export async function generatePrefab(
  request: GenerationRequest,
  options: { configPath?: string; profileName?: string; orchestrator?: OrchestratorMode; teacherTrace?: boolean } = {}
): Promise<PrefabGenerationResult> {
  const config = await loadModelConfig(options.configPath);
  const requestedProfileName = options.profileName ?? request.profileName ?? request.profile ?? 'qwen05b_prefab';
  const orchestrator = options.orchestrator ?? orchestratorForProfile(requestedProfileName);
  const profileName = profileNameForOrchestrator(requestedProfileName, orchestrator);
  const profile = config.profiles[profileName] ?? config.profiles.qwen05b_prefab;
  if (!profile) throw new Error(`unknown model profile: ${profileName}`);
  const wantsTeacherTrace = options.teacherTrace ?? (orchestrator === 'glm51' || orchestrator === 'glm4-flash');
  const cloudFirst = orchestrator === 'glm51' || orchestrator === 'glm4-flash';

  const startedAt = performance.now();
  const queryFacets = analyzeQueryFacets(request.prompt);
  const retrievalStartedAt = performance.now();
  const retrieval = await retrievePrefabsWithEmbeddings(request.prompt, 8, queryFacets);
  const retrievalElapsedMs = Math.round(performance.now() - retrievalStartedAt);
  const candidates = retrieval.candidates;
  const fastPath = process.env.PREFAB_RETRIEVER_ONLY === '1' ? decideFastPath(candidates) : { skip: false };
  const deterministicOnly = shouldUseSafetyDeterministic(request.prompt) && !cloudFirst;
  const systemPrompt = buildOrchestratorSystemPrompt(candidates, wantsTeacherTrace);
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

  if (!fastPath.skip && validatorTrace.fallbackRequired) {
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
  const profile = config.profiles[profileName] ?? config.profiles.qwen05b_prefab;
  if (!profile) throw new Error(`unknown model profile: ${profileName}`);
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
          input.toolName === 'mobility.prepareRideRequest'
        ? 'provider_missing'
        : definition.requiresConfirmation
          ? input.toolName.includes('compose') || input.toolName.includes('ReplyDraft')
            ? 'draft_only'
            : 'confirmation_required'
          : 'ready';

  return {
    toolName: definition.name,
    prefabId: input.prefabId,
    status,
    provider: 'local-mock',
    data: mockToolData(definition.name, merged, status),
    missing,
    elapsedMs: Math.round(performance.now() - startedAt),
    requiresConfirmation: definition.requiresConfirmation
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

function buildOrchestratorSystemPrompt(candidates: PrefabCandidate[], includeTeacherTrace = false): string {
  const base = [
    'You are a constrained local GenUI orchestrator.',
    'Return exactly one JSON object. No markdown, no prose, no HTML, no CSS, no React.',
    'Choose 1 to 3 prefab items only from the manifest below. Choose only allowed tools for each prefab.',
    'If the user asks for multiple tasks, output multiple items. Do not invent factual data.',
    'For each item, set size to tiny, medium, or large. Use large for one item, medium for two items, and medium/tiny for three items.',
    'Output schema:',
    '{"version":"orchestration.0.1","intentSummary":"short Chinese summary","items":[{"prefabId":"weather.action_advice","role":"primary","size":"medium","displayPriority":1,"layoutArea":"main","slots":{"city":"上海"},"selectedTool":"weather.getForecast","toolArgs":{"city":"上海"},"confidence":0.72}],"composition":{"mode":"stack","layoutMode":"grid","reason":"multi intent"},"needsCloudFallback":false}',
    'Manifest:',
    ...manifestForCandidates(candidates)
  ];
  if (!includeTeacherTrace) return base.join('\n');
  return [
    ...base,
    'When teacherTrace is requested, return this wrapper JSON:',
    '{"orchestrationPlan":<the orchestration object above>,"teacherTrace":{"version":"teacher-trace.0.1","intentSummary":"...","subIntents":[{"id":"intent.weather","summary":"...","evidence":"..."}],"candidatePrefabs":[{"prefabId":"weather.action_advice","reason":"...","score":0.8}],"selectedElements":[{"prefabId":"weather.action_advice","size":"medium","reason":"..."}],"compositionDecision":{"layoutMode":"grid","reason":"..."},"toolBindingDecision":[{"prefabId":"weather.action_advice","toolName":"weather.getForecast","reason":"..."}],"riskDecision":[{"prefabId":"weather.action_advice","risk":"low","requiresConfirmation":false,"reason":"..."}],"trainingTarget":{"orchestrationPlan":<same orchestration object>}}}',
    'Teacher trace must be concise structured rationale, not hidden chain-of-thought.'
  ].join('\n');
}

function buildOrchestratorUserPrompt(prompt: string): string {
  return `User prompt: ${prompt}`;
}

function manifestForCandidates(candidates: PrefabCandidate[]): string[] {
  const seen = new Set<string>();
  const candidateDefinitions = candidates
    .map((candidate) => registry.find((item) => item.prefabId === candidate.prefabId))
    .filter((item): item is PrefabDefinition => Boolean(item));
  for (const definition of candidateDefinitions) seen.add(definition.prefabId);
  for (const prefabId of ['weather.action_advice', 'care.proactive_message', 'focus.dnd_session', 'sports.watch_countdown', 'generic.clarify_card']) {
    seen.add(prefabId);
  }
  return [...seen].slice(0, 12).map((prefabId) => {
    const definition = registry.find((item) => item.prefabId === prefabId);
    if (!definition) return '';
    return [
      definition.prefabId,
      `intent=${definition.intentId}`,
      `slots=${[...definition.requiredSlots, ...definition.optionalSlots].join(',') || '-'}`,
      `tools=${allowedToolsForPrefab(definition.prefabId).join(',')}`,
      `risk=${definition.riskLevel}`
    ].join('|');
  });
}

function validateOrchestrationPlan(input: unknown, prompt: string, candidates: PrefabCandidate[]): OrchestrationPlan {
  const record = toRecord(unwrapOrchestrationPlanInput(input)) ?? {};
  const rawItems = Array.isArray(record.items) ? record.items : [];
  const candidateIds = new Set(candidates.map((item) => item.prefabId));
  const items = rawItems
    .map((item, index) => normalizeOrchestrationItem(item, prompt, candidates, index))
    .filter((item): item is OrchestrationItem => Boolean(item))
    .slice(0, 3);
  const repairedItems = mergeExplicitIntentItems(items.length ? items : inferOrchestrationItems(prompt, candidates), prompt, candidates);
  const mode = repairedItems.length > 1 ? 'stack' : 'single';
  const layoutMode = normalizeLayoutMode(toRecord(record.composition)?.layoutMode, repairedItems.length);
  const itemsWithLayout = applyLayoutDefaults(repairedItems, layoutMode);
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
  if (top && plan.items[0] && top.prefabId !== plan.items[0].prefabId && Math.abs(top.score - plan.items[0].confidence) < 0.05) {
    errors.push('nonblocking: retriever/model conflict with low margin');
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
  const systemPrompt = buildOrchestratorSystemPrompt(candidates, includeTeacherTrace);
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

function inferOrchestrationItems(prompt: string, candidates: PrefabCandidate[]): OrchestrationItem[] {
  const selected = new Map<string, PrefabDefinition>();
  const add = (prefabId: string) => {
    const definition = registry.find((item) => item.prefabId === prefabId);
    if (definition) selected.set(prefabId, definition);
  };
  const hasFocusIntent = /(免打扰|勿扰|专注|会议)/.test(prompt);
  const hasCareIntent = /(短信|微信|问候|关心|告诉|发给|发送).*(父母|爸妈|妈妈|爸爸|家人)|(?:父母|爸妈|妈妈|爸爸|家人).*(短信|微信|问候|关心|告诉|发送)/.test(prompt);
  const hasSportsCountdownIntent = /(倒计时|观赛|比赛|开赛|苏超|世界杯|NBA)/i.test(prompt);
  if (/(天气|带伞|降雨|气温|温度)/.test(prompt)) add('weather.action_advice');
  if (hasFocusIntent) add('focus.dnd_session');
  if (hasCareIntent) add('care.proactive_message');
  if (/(日程|计划|安排|提醒)/.test(prompt)) add('generic.timeline_card');
  if (hasSportsCountdownIntent) add(/(观赛|比赛|苏超|世界杯|NBA)/i.test(prompt) ? 'sports.watch_countdown' : 'time.countdown_card');
  if (/(付款|支付|账单|还款)/.test(prompt)) add('finance.bill_reminder');
  if (/(空调|灯|窗帘|设备|打开|关闭)/.test(prompt)) add('home.iot_control');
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
  const explicitPrefabIds: string[] = [];
  const hasFocusIntent = /(免打扰|勿扰|专注|会议)/.test(prompt);
  const hasCareIntent = /(短信|微信|问候|关心|告诉|发给|发送).*(父母|爸妈|妈妈|爸爸|家人)|(?:父母|爸妈|妈妈|爸爸|家人).*(短信|微信|问候|关心|告诉|发送)/.test(prompt);
  const hasSportsCountdownIntent = /(倒计时|观赛|比赛|开赛|苏超|世界杯|NBA)/i.test(prompt);
  if (/(天气|带伞|降雨|气温|温度)/.test(prompt)) explicitPrefabIds.push('weather.action_advice');
  if (hasFocusIntent) explicitPrefabIds.push('focus.dnd_session');
  if (hasCareIntent) explicitPrefabIds.push('care.proactive_message');
  if (/(日程|计划|安排|提醒)/.test(prompt)) explicitPrefabIds.push('generic.timeline_card');
  if (hasSportsCountdownIntent) explicitPrefabIds.push(/(观赛|比赛|苏超|世界杯|NBA)/i.test(prompt) ? 'sports.watch_countdown' : 'time.countdown_card');
  if (/(付款|支付|账单|还款)/.test(prompt)) explicitPrefabIds.push('finance.bill_reminder');
  if (/(空调|灯|窗帘|设备|打开|关闭)/.test(prompt)) explicitPrefabIds.push('home.iot_control');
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

function allowedToolsForPrefab(prefabId: string): ToolName[] {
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
    'checklist.preparation': ['checklist.prepareItems']
  };
  if (prefabId.startsWith('generic.')) return ['generic.prepareCard'];
  return map[prefabId] ?? ['generic.prepareCard'];
}

function defaultToolForPrefab(prefabId: string): ToolName {
  return allowedToolsForPrefab(prefabId)[0] ?? 'generic.prepareCard';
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
  return {
    summary: mockSummary(toolName, args, status),
    args,
    mode: 'mock',
    factPolicy:
      status === 'provider_missing'
        ? 'No real provider is connected; factual live data is intentionally not generated.'
        : 'Uses only user-provided slots and deterministic placeholders.'
  };
}

function mockSummary(toolName: ToolName, args: Record<string, string>, status: ToolCallResult['status']): string {
  if (status === 'provider_missing') return `${toolName} needs a real provider before live data can be shown.`;
  if (status === 'needs_input') return `${toolName} needs more user input.`;
  if (toolName === 'message.composeGreeting') return `已准备给${args.target || args.recipient || '对方'}的问候草稿，等待确认。`;
  if (toolName === 'focus.prepareDndSession') return `已准备${args.eventName || '当前日程'}的免打扰配置，等待确认。`;
  if (toolName === 'time.resolveCountdownTarget') return `已准备${args.eventName || '事件'}倒计时卡片；缺失时间时不计算虚假倒计时。`;
  return `${toolName} prepared locally.`;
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

function decideFastPath(candidates: PrefabCandidate[]): { skip: boolean; reason?: string } {
  const top = candidates[0];
  const second = candidates[1];
  if (!top) return { skip: false };
  if (top.prefabId === 'generic.clarify_card') return { skip: false };
  const hasTaskFacet = top.matchedFacets.some((facet) => facet.startsWith('task:'));
  const hasDomainFacet = top.matchedFacets.some((facet) => facet.startsWith('domain:'));
  const margin = second ? top.score - second.score : top.score;
  if (top.score >= 0.72) return { skip: true, reason: 'top_score_ge_0.72' };
  if (top.facetScore >= 0.75 && margin >= 0.12) return { skip: true, reason: 'strong_facet_margin' };
  if (!top.prefabId.startsWith('generic.') && hasTaskFacet && hasDomainFacet && top.score >= 0.55) {
    return { skip: true, reason: 'specific_prefab_task_domain_match' };
  }
  if (!top.prefabId.startsWith('generic.') && (hasTaskFacet || hasDomainFacet) && top.score >= 0.38 && margin >= 0.08) {
    return { skip: true, reason: 'specific_prefab_clear_margin' };
  }
  if (
    !top.prefabId.startsWith('generic.') &&
    (hasTaskFacet || hasDomainFacet) &&
    top.score >= 0.4 &&
    top.embeddingScore >= 0.75 &&
    margin >= 0.04
  ) {
    return { skip: true, reason: 'specific_prefab_semantic_margin' };
  }
  if (top.prefabId.startsWith('generic.') && top.score >= 0.34 && margin >= 0.06) {
    return { skip: true, reason: 'generic_high_confidence' };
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
