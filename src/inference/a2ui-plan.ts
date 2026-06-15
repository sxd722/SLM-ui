import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { A2UICard, A2UIField, A2UISpec } from '../shared/a2ui-types';
import { extractFirstJsonObject, safeJsonParse } from './json-extractor';
import type { GenerationRequest } from './types';

export type PlanDomain =
  | 'weather'
  | 'transport'
  | 'travel'
  | 'shopping'
  | 'restaurant'
  | 'calendar'
  | 'finance'
  | 'catalog'
  | 'form'
  | 'dashboard'
  | 'generic';

export type PlanTaskKind =
  | 'query'
  | 'booking'
  | 'search'
  | 'order'
  | 'reservation'
  | 'reminder'
  | 'selection'
  | 'collect'
  | 'summary';

export interface A2UIPlanSlot {
  key: string;
  label: string;
  widget: A2UIField['widget'];
  required?: boolean;
  options?: string[];
}

export interface A2UIPlan {
  version: 'plan.0.1';
  domain: PlanDomain;
  taskKind: PlanTaskKind;
  complexity: 'simple' | 'medium' | 'complex';
  slots: A2UIPlanSlot[];
  flow: A2UICard['type'][];
  primaryActions: string[];
  styleTags: string[];
}

export interface A2UIPlanFewshot {
  id: string;
  intent: string;
  plan: A2UIPlan;
  score: number;
}

export interface A2UIPlanCompileResult {
  spec: A2UISpec;
  template: string;
}

const domains: PlanDomain[] = [
  'weather',
  'transport',
  'travel',
  'shopping',
  'restaurant',
  'calendar',
  'finance',
  'catalog',
  'form',
  'dashboard',
  'generic'
];

const taskKinds: PlanTaskKind[] = ['query', 'booking', 'search', 'order', 'reservation', 'reminder', 'selection', 'collect', 'summary'];
const cardTypes: A2UICard['type'][] = ['form', 'summary', 'list', 'detail', 'confirm', 'success'];
const widgets: A2UIField['widget'][] = ['text', 'number', 'date', 'select'];

export function parsePlanFromOutput(output: string, request: GenerationRequest): A2UIPlan {
  const extracted = extractFirstJsonObject(output);
  const parsed = safeJsonParse<unknown>(extracted);
  return normalizePlan(parsed, request);
}

export function normalizePlan(input: unknown, request: GenerationRequest): A2UIPlan {
  const record = toRecord(input) ?? {};
  const inferred = inferPlanFromIntent(request.prompt, request);
  const domain = coerceDomain(normalizeEnum(record.domain, domains), inferred.domain);
  const taskKind = normalizeEnum(record.taskKind, taskKinds) ?? inferred.taskKind;
  const complexity = normalizeEnum(record.complexity, ['simple', 'medium', 'complex'] as const) ?? inferred.complexity;
  const slots = normalizeSlots(record.slots, inferred.slots);
  const flow = normalizeFlow(record.flow, inferred.flow, complexity);
  const primaryActions = normalizeStringArray(record.primaryActions).slice(0, 5);
  const styleTags = normalizeStringArray(record.styleTags).slice(0, 5);

  return {
    version: 'plan.0.1',
    domain,
    taskKind,
    complexity,
    slots,
    flow,
    primaryActions: primaryActions.length > 0 ? primaryActions : defaultActionsFor(taskKind, flow),
    styleTags: styleTags.length > 0 ? styleTags : [domain, complexity]
  };
}

export function compilePlanToA2UI(plan: A2UIPlan, request: GenerationRequest): A2UIPlanCompileResult {
  const flow = ensureUsefulFlow(plan);
  const template = `${plan.domain}.${plan.taskKind}`;
  const screen = template === 'generic.query' ? 'intent.flow' : template;
  const state = buildState(plan, request.prompt);
  const cards: A2UICard[] = [];

  for (const [index, type] of flow.entries()) {
    const id = cardId(type, index);
    const next = flow[index + 1] ? cardId(flow[index + 1], index + 1) : undefined;
    const previous = index > 0 ? cardId(flow[index - 1], index - 1) : undefined;
    cards.push(buildCard(plan, type, id, next, previous, request.prompt, index));
  }

  return {
    template,
    spec: {
      version: '0.1',
      screen,
      startCard: cards[0]?.id ?? 'start',
      state,
      cards
    }
  };
}

export async function selectFewshots(intent: string, limit = 2): Promise<A2UIPlanFewshot[]> {
  const rows = await readFewshotRows();
  return rows
    .map((row) => ({ ...row, score: similarity(intent, row.intent) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export function buildPlannerSystemPrompt(): string {
  return [
    'You are an A2UI planner for a tiny local model.',
    'Return JSON only. Do not return markdown, code fences, comments, or prose.',
    'Your job is NOT to create cards. Your job is to create a short A2UIPlan JSON object.',
    '',
    'Allowed domains: weather, transport, travel, shopping, restaurant, calendar, finance, catalog, form, dashboard, generic.',
    'Allowed taskKind: query, booking, search, order, reservation, reminder, selection, collect, summary.',
    'Allowed complexity: simple, medium, complex.',
    'Allowed slot widgets: text, number, date, select.',
    'Allowed flow card types: form, list, detail, summary, confirm, success.',
    '',
    'Output shape:',
    '{"version":"plan.0.1","domain":"generic","taskKind":"query","complexity":"simple","slots":[],"flow":["form","summary"],"primaryActions":["查询"],"styleTags":[]}',
    '',
    'Keep it short. Use the user request to extract useful slots and choose a flow. The deterministic compiler will create card ids, targets, items, and final A2UI.'
  ].join('\n');
}

export function buildPlannerUserPrompt(request: GenerationRequest, fewshots: A2UIPlanFewshot[]): string {
  return [
    'Fewshot examples:',
    ...fewshots.map((shot) => `Intent: ${shot.intent}\nPlan: ${JSON.stringify(shot.plan)}`),
    '',
    'User request:',
    request.prompt,
    '',
    'Return exactly one A2UIPlan JSON object.'
  ].join('\n');
}

function inferPlanFromIntent(intent: string, request: GenerationRequest): A2UIPlan {
  const text = intent.toLowerCase();
  let domain: PlanDomain = 'generic';
  let taskKind: PlanTaskKind = 'query';

  if (/(天气|weather|温度|降雨|气温)/i.test(intent)) {
    domain = 'weather';
    taskKind = 'query';
  } else if (/(火车|高铁|车票|乘车|席别|出发地|到达地)/i.test(intent)) {
    domain = 'transport';
    taskKind = 'booking';
  } else if (/(机票|航班|酒店|旅行|行程|路线|景点)/i.test(intent)) {
    domain = 'travel';
    taskKind = /(订|预订|购买|下单)/.test(intent) ? 'booking' : 'search';
  } else if (/(商品|购买|下单|购物|比价|订单|支付)/i.test(intent)) {
    domain = 'shopping';
    taskKind = /(购买|下单|支付)/.test(intent) ? 'order' : 'selection';
  } else if (/(餐厅|饭店|预约|订座|用餐|人数)/i.test(intent)) {
    domain = 'restaurant';
    taskKind = 'reservation';
  } else if (/(日程|提醒|会议|待办|闹钟|计划)/i.test(intent)) {
    domain = 'calendar';
    taskKind = 'reminder';
  } else if (/(股票|基金|预算|账单|财务|汇率|价格)/i.test(intent)) {
    domain = 'finance';
    taskKind = 'query';
  } else if (/(列表|筛选|选择|推荐|浏览|比较)/i.test(intent)) {
    domain = 'catalog';
    taskKind = 'selection';
  } else if (/(表单|收集|登记|报名|填写)/i.test(intent)) {
    domain = 'form';
    taskKind = 'collect';
  } else if (/(看板|仪表盘|统计|概览|报表)/i.test(intent)) {
    domain = 'dashboard';
    taskKind = 'summary';
  }

  const complexity = request.complexity ?? (/(复杂|多步骤|确认|支付|下单|预订|预约|比较)/.test(intent) ? 'medium' : 'simple');
  return {
    version: 'plan.0.1',
    domain,
    taskKind,
    complexity,
    slots: defaultSlots(domain, taskKind, intent),
    flow: defaultFlow(domain, taskKind, complexity),
    primaryActions: defaultActionsFor(taskKind, defaultFlow(domain, taskKind, complexity)),
    styleTags: [domain, complexity]
  };
}

function defaultSlots(domain: PlanDomain, taskKind: PlanTaskKind, intent: string): A2UIPlanSlot[] {
  if (domain === 'weather') return compactSlots([{ key: 'city', label: '城市', widget: 'text', required: true }, { key: 'date', label: '日期', widget: 'date', required: true }]);
  if (domain === 'transport') return compactSlots([{ key: 'from', label: '出发地', widget: 'text', required: true }, { key: 'to', label: '到达地', widget: 'text', required: true }, { key: 'date', label: '出发日期', widget: 'date', required: true }, { key: 'seat', label: '席别', widget: 'select', required: true, options: ['二等座', '一等座', '商务座'] }, { key: 'passenger', label: '乘车人', widget: 'text', required: true }]);
  if (domain === 'restaurant') return compactSlots([{ key: 'restaurant', label: '餐厅', widget: 'text', required: true }, { key: 'date', label: '日期', widget: 'date', required: true }, { key: 'time', label: '时间', widget: 'text', required: true }, { key: 'partySize', label: '人数', widget: 'number', required: true }]);
  if (domain === 'shopping') return compactSlots([{ key: 'keyword', label: '商品', widget: 'text', required: true }, { key: 'budget', label: '预算', widget: 'number' }, { key: 'sort', label: '排序', widget: 'select', options: ['推荐', '价格优先', '销量优先'] }]);
  if (domain === 'calendar') return compactSlots([{ key: 'title', label: '事项', widget: 'text', required: true }, { key: 'date', label: '日期', widget: 'date', required: true }, { key: 'remindAt', label: '提醒时间', widget: 'text' }]);
  if (domain === 'finance') return compactSlots([{ key: 'asset', label: '标的', widget: 'text', required: true }, { key: 'date', label: '日期', widget: 'date' }]);
  if (domain === 'dashboard') return compactSlots([{ key: 'period', label: '周期', widget: 'select', options: ['今日', '本周', '本月'] }]);
  if (taskKind === 'collect') return compactSlots([{ key: 'name', label: '姓名', widget: 'text', required: true }, { key: 'phone', label: '联系方式', widget: 'text', required: true }]);
  const slots: A2UIPlanSlot[] = [{ key: 'keyword', label: /(查询|搜索|查)/.test(intent) ? '查询内容' : '关键词', widget: 'text', required: true }];
  if (/(今天|明天|后天|日期|时间)/.test(intent)) slots.push({ key: 'date', label: '日期', widget: 'date' });
  return compactSlots(slots);
}

function defaultFlow(domain: PlanDomain, taskKind: PlanTaskKind, complexity: A2UIPlan['complexity']): A2UICard['type'][] {
  if (taskKind === 'summary' || domain === 'dashboard') return ['summary'];
  if (taskKind === 'booking' || taskKind === 'order' || taskKind === 'reservation') return ['form', 'list', 'confirm', 'success'];
  if (taskKind === 'selection' || taskKind === 'search') return complexity === 'complex' ? ['form', 'list', 'detail', 'confirm'] : ['form', 'list', 'summary'];
  if (taskKind === 'reminder' || taskKind === 'collect') return ['form', 'confirm', 'success'];
  return ['form', 'summary'];
}

function buildCard(plan: A2UIPlan, type: A2UICard['type'], id: string, next: string | undefined, previous: string | undefined, intent: string, index: number): A2UICard {
  const card: A2UICard = {
    id,
    type,
    title: titleFor(plan, type),
    description: descriptionFor(plan, type, intent)
  };
  if (type === 'form') card.fields = plan.slots;
  if (type === 'list') card.items = itemsFor(plan);
  if (type === 'detail') card.items = [itemsFor(plan)[0]];
  card.actions = actionsFor(plan, type, next, previous, index);
  return card;
}

function titleFor(plan: A2UIPlan, type: A2UICard['type']): string {
  const domainTitle: Record<PlanDomain, string> = {
    weather: '天气查询',
    transport: '车票预订',
    travel: '出行方案',
    shopping: '商品选择',
    restaurant: '餐厅预约',
    calendar: '日程提醒',
    finance: '财务查询',
    catalog: '选项筛选',
    form: '信息填写',
    dashboard: '数据概览',
    generic: '任务处理'
  };
  if (type === 'form') return domainTitle[plan.domain];
  if (type === 'list') return `${domainTitle[plan.domain]}列表`;
  if (type === 'detail') return '详情';
  if (type === 'confirm') return '确认信息';
  if (type === 'success') return '已完成';
  return `${domainTitle[plan.domain]}结果`;
}

function descriptionFor(plan: A2UIPlan, type: A2UICard['type'], intent: string): string {
  if (type === 'form') return '填写关键条件后继续';
  if (type === 'list') return '从可选方案中选择一项';
  if (type === 'confirm') return '核对信息后提交';
  if (type === 'success') return '操作已完成，可以重新开始';
  if (type === 'detail') return '查看所选方案的关键详情';
  return plan.domain === 'weather' ? '展示天气和行动建议' : `基于“${intent.slice(0, 28)}”生成结果`;
}

function actionsFor(plan: A2UIPlan, type: A2UICard['type'], next?: string, previous?: string, index = 0) {
  if (type === 'success') return [{ id: 'reset', label: '重新开始', kind: 'reset' as const, target: 'form_1' }];
  if (type === 'summary' && !next) return previous ? [{ id: 'reset', label: '返回', kind: 'reset' as const, target: previous }] : [];
  if (type === 'confirm') return [{ id: 'back', label: '返回', kind: 'reset' as const, target: previous }, { id: 'submit', label: plan.primaryActions[index] ?? '确认提交', kind: 'submit' as const, target: next }].filter((item) => item.target);
  if (type === 'list') return [{ id: 'choose', label: plan.primaryActions[index] ?? '选择', kind: 'select_item' as const, target: next }];
  if (!next) return [{ id: 'submit', label: plan.primaryActions[index] ?? '完成', kind: 'submit' as const }];
  return [{ id: 'next', label: plan.primaryActions[index] ?? (type === 'form' ? '继续' : '下一步'), kind: type === 'form' ? 'submit' as const : 'navigate' as const, target: next }];
}

function itemsFor(plan: A2UIPlan): Array<Record<string, unknown>> {
  const byDomain: Record<PlanDomain, Array<Record<string, unknown>>> = {
    weather: [{ name: '舒适出行', summary: '温度适宜，建议轻装出行' }, { name: '降雨提醒', summary: '可能有阵雨，建议带伞' }],
    transport: [{ name: 'G102 二等座', summary: '08:20 出发，余票充足' }, { name: 'G118 一等座', summary: '10:15 出发，更舒适' }],
    travel: [{ name: '高效方案', summary: '时间更短，换乘少' }, { name: '经济方案', summary: '价格更低，适合预算优先' }],
    shopping: [{ name: '推荐商品', summary: '评分高，配送快' }, { name: '低价商品', summary: '价格更低，库存充足' }],
    restaurant: [{ name: '晚餐时段', summary: '18:30 可预约，靠窗位' }, { name: '午餐时段', summary: '12:00 可预约，安静区' }],
    calendar: [{ name: '默认提醒', summary: '提前 15 分钟提醒' }, { name: '重要提醒', summary: '提前 1 小时提醒' }],
    finance: [{ name: '今日概览', summary: '展示价格、涨跌幅和风险提示' }, { name: '趋势分析', summary: '展示近 7 日变化' }],
    catalog: [{ name: '热门选项', summary: '综合排序靠前' }, { name: '备选方案', summary: '满足更多筛选条件' }],
    form: [{ name: '已收集信息', summary: '等待确认提交' }],
    dashboard: [{ name: '核心指标', summary: '展示关键变化和异常' }],
    generic: [{ name: '推荐方案', summary: '匹配当前请求' }, { name: '备选方案', summary: '可继续调整' }]
  };
  return byDomain[plan.domain];
}

function buildState(plan: A2UIPlan, intent: string): Record<string, unknown> {
  const state: Record<string, unknown> = { domain: plan.domain, taskKind: plan.taskKind };
  for (const slot of plan.slots) {
    const value = inferSlotValue(slot, intent);
    if (value) state[slot.key] = value;
  }
  return state;
}

function inferSlotValue(slot: A2UIPlanSlot, intent: string): string | undefined {
  if (slot.key === 'date') {
    if (/今天/.test(intent)) return '今天';
    if (/明天/.test(intent)) return '明天';
    if (/后天/.test(intent)) return '后天';
  }
  const route = intent.match(/([^\s从帮我，。,?？]+)到([^\s的，。,?？]+)/);
  if (route && !/出发地|到达地|目的地|起点|终点|包含/.test(route[1] + route[2])) {
    if (slot.key === 'from') return route[1].replace(/^从/, '');
    if (slot.key === 'to') return route[2];
  }
  const city = intent.match(/(上海|北京|深圳|广州|杭州|成都|南京|武汉)/);
  if ((slot.key === 'city' || slot.key === 'to') && city) return city[1];
  return undefined;
}

function ensureUsefulFlow(plan: A2UIPlan): A2UICard['type'][] {
  const flow = plan.flow.length > 0 ? plan.flow : defaultFlow(plan.domain, plan.taskKind, plan.complexity);
  if (
    (plan.taskKind === 'booking' || plan.taskKind === 'order' || plan.taskKind === 'reservation') &&
    (!flow.includes('confirm') || !flow.includes('success'))
  ) {
    return defaultFlow(plan.domain, plan.taskKind, 'medium');
  }
  if ((plan.taskKind === 'selection' || plan.taskKind === 'search') && !flow.includes('list')) {
    return defaultFlow(plan.domain, plan.taskKind, plan.complexity);
  }
  if (flow[0] !== 'form' && plan.taskKind !== 'summary') return ['form', ...flow];
  return flow.slice(0, 5);
}

function cardId(type: A2UICard['type'], index: number): string {
  return `${type}_${index + 1}`;
}

function normalizeSlots(input: unknown, fallback: A2UIPlanSlot[]): A2UIPlanSlot[] {
  const raw = Array.isArray(input) ? input : [];
  const slots = raw
    .map((item) => toRecord(item))
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .map((item) => ({
      key: normalizeSlotKey(String(item.key ?? item.id ?? item.label ?? 'field')),
      label: String(item.label ?? item.name ?? item.key ?? '字段').slice(0, 12),
      widget: normalizeEnum(item.widget, widgets) ?? 'text',
      required: typeof item.required === 'boolean' ? item.required : undefined,
      options: normalizeStringArray(item.options ?? item.values ?? item.choices).slice(0, 5)
    }))
    .filter((item) => item.key && item.label);
  return compactSlots(slots.length > 0 ? slots : fallback).slice(0, 8);
}

function compactSlots(slots: A2UIPlanSlot[]): A2UIPlanSlot[] {
  const seen = new Set<string>();
  return slots.filter((slot) => {
    if (seen.has(slot.key)) return false;
    seen.add(slot.key);
    return true;
  });
}

function normalizeFlow(input: unknown, fallback: A2UICard['type'][], complexity: A2UIPlan['complexity']): A2UICard['type'][] {
  const raw = normalizeStringArray(input).map((item) => normalizeEnum(item, cardTypes)).filter((item): item is A2UICard['type'] => Boolean(item));
  const flow = raw.length > 0 ? raw : fallback;
  return complexity === 'simple' ? flow.slice(0, 3) : flow.slice(0, 5);
}

function defaultActionsFor(taskKind: PlanTaskKind, flow: A2UICard['type'][]): string[] {
  if (taskKind === 'booking') return ['搜索车次', '选择方案', '确认预订'];
  if (taskKind === 'order') return ['搜索商品', '选择商品', '提交订单'];
  if (taskKind === 'reservation') return ['查询时段', '选择时段', '确认预约'];
  if (taskKind === 'reminder') return ['保存提醒', '确认创建'];
  if (taskKind === 'selection') return ['筛选', '选择'];
  if (flow.includes('summary')) return ['查询'];
  return ['继续', '确认'];
}

async function readFewshotRows(): Promise<A2UIPlanFewshot[]> {
  const files = ['data/examples.jsonl', 'data/annotation-seed-20.jsonl', ...(await annotationFiles())];
  const rows: A2UIPlanFewshot[] = [];
  for (const file of files) {
    try {
      const raw = await readFile(path.resolve(process.cwd(), file), 'utf8');
      for (const line of raw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
        const parsed = JSON.parse(line) as { id?: string; intent?: string; prompt?: string };
        const intent = parsed.intent ?? parsed.prompt ?? '';
        if (!intent) continue;
        const plan = inferPlanFromIntent(intent, { id: parsed.id ?? intent, prompt: intent });
        rows.push({ id: parsed.id ?? intent.slice(0, 24), intent, plan, score: 0 });
      }
    } catch {
      // Optional fewshot source.
    }
  }
  return rows;
}

async function annotationFiles(): Promise<string[]> {
  try {
    const dir = path.resolve(process.cwd(), 'data/annotations');
    const files = await readdir(dir);
    return files.filter((file) => file.endsWith('.jsonl')).map((file) => path.join('data/annotations', file));
  } catch {
    return [];
  }
}

function similarity(a: string, b: string): number {
  const left = shingles(a);
  const right = shingles(b);
  const intersection = [...left].filter((item) => right.has(item)).length;
  const union = new Set([...left, ...right]).size || 1;
  return intersection / union;
}

function shingles(input: string): Set<string> {
  const text = input.toLowerCase().replace(/\s+/g, '');
  const output = new Set<string>();
  for (let index = 0; index < text.length - 1; index += 1) output.add(text.slice(index, index + 2));
  for (const token of text.split(/[，。,.!?？、]/).filter(Boolean)) output.add(token);
  return output;
}

function normalizeEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (typeof value !== 'string') return undefined;
  return allowed.find((item) => item === value);
}

function normalizeStringArray(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input.map((item) => String(item).trim()).filter(Boolean);
}

function normalizeId(input: string): string {
  return input.replace(/[^\w\u4e00-\u9fa5]+/g, '_').replace(/^_|_$/g, '').toLowerCase() || 'field';
}

function normalizeSlotKey(input: string): string {
  const text = input.toLowerCase();
  if (/出发地|起点|from/.test(text)) return 'from';
  if (/到达地|目的地|终点|to/.test(text)) return 'to';
  if (/日期|时间|date|day/.test(text)) return 'date';
  if (/席别|座位|seat/.test(text)) return 'seat';
  if (/乘车人|乘客|passenger/.test(text)) return 'passenger';
  if (/城市|city/.test(text)) return 'city';
  if (/人数|party|count/.test(text)) return 'partySize';
  if (/商品|关键词|查询|keyword/.test(text)) return 'keyword';
  return normalizeId(input);
}

function coerceDomain(modelDomain: PlanDomain | undefined, inferredDomain: PlanDomain): PlanDomain {
  if (!modelDomain || modelDomain === 'generic') return inferredDomain;
  if (inferredDomain === 'transport' && modelDomain === 'travel') return inferredDomain;
  if (inferredDomain !== 'generic' && modelDomain === 'catalog') return inferredDomain;
  return modelDomain;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
