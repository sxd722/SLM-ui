import type { A2UIAction, A2UICard, A2UIField, A2UISpec } from '../shared/a2ui-types';
import { extractFirstJsonObject, safeJsonParse } from './json-extractor';
import type { GenerationRequest } from './types';

export type TaskId =
  | 'countdown.timer'
  | 'weather.query'
  | 'transport.booking'
  | 'shopping.compare'
  | 'restaurant.reservation'
  | 'calendar.reminder'
  | 'finance.quote'
  | 'generic.form'
  | 'generic.query'
  | 'unknown';

export type RecipeId =
  | 'time.countdown_card'
  | 'weather.basic_forecast'
  | 'transport.ticket_booking'
  | 'shopping.compare_products'
  | 'restaurant.reserve_table'
  | 'calendar.reminder_card'
  | 'finance.quote_card'
  | 'generic.collect_form'
  | 'generic.query_result'
  | 'generic.intent_clarify';

export interface TaskCardPlan {
  version: 'task-card.0.1';
  taskId: TaskId;
  recipeId: RecipeId;
  confidence: number;
  slots: Record<string, string>;
  dataHints: Record<string, string>;
}

export interface TaskCardFewshot {
  id: string;
  prompt: string;
  plan: TaskCardPlan;
}

export interface RecipeDefinition {
  taskId: TaskId;
  recipeId: RecipeId;
  title: string;
  requiredSlots: string[];
  optionalSlots: string[];
  slotLabels: Record<string, string>;
  slotWidgets: Record<string, A2UIField['widget']>;
}

export interface TaskCardCompileResult {
  spec: A2UISpec;
  taskId: TaskId;
  recipeId: RecipeId;
  confidence: number;
  policyRepairs: string[];
  compileSuccess: boolean;
}

const recipes: Record<RecipeId, RecipeDefinition> = {
  'time.countdown_card': {
    taskId: 'countdown.timer',
    recipeId: 'time.countdown_card',
    title: '倒计时',
    requiredSlots: ['eventName', 'targetDate'],
    optionalSlots: ['targetTime'],
    slotLabels: { eventName: '事件', targetDate: '日期', targetTime: '时间' },
    slotWidgets: { eventName: 'text', targetDate: 'date', targetTime: 'text' }
  },
  'weather.basic_forecast': {
    taskId: 'weather.query',
    recipeId: 'weather.basic_forecast',
    title: '天气预报',
    requiredSlots: ['city'],
    optionalSlots: ['date', 'unit'],
    slotLabels: { city: '城市', date: '日期', unit: '单位' },
    slotWidgets: { city: 'select', date: 'date', unit: 'select' }
  },
  'transport.ticket_booking': {
    taskId: 'transport.booking',
    recipeId: 'transport.ticket_booking',
    title: '车票预订',
    requiredSlots: ['from', 'to', 'date'],
    optionalSlots: ['seat', 'passenger'],
    slotLabels: { from: '出发地', to: '到达地', date: '日期', seat: '席别', passenger: '乘车人' },
    slotWidgets: { from: 'text', to: 'text', date: 'date', seat: 'select', passenger: 'text' }
  },
  'shopping.compare_products': {
    taskId: 'shopping.compare',
    recipeId: 'shopping.compare_products',
    title: '商品对比',
    requiredSlots: ['keyword'],
    optionalSlots: ['budget', 'sort'],
    slotLabels: { keyword: '商品', budget: '预算', sort: '排序' },
    slotWidgets: { keyword: 'text', budget: 'number', sort: 'select' }
  },
  'restaurant.reserve_table': {
    taskId: 'restaurant.reservation',
    recipeId: 'restaurant.reserve_table',
    title: '餐厅预约',
    requiredSlots: ['partySize', 'date'],
    optionalSlots: ['restaurant', 'time'],
    slotLabels: { restaurant: '餐厅', partySize: '人数', date: '日期', time: '时间' },
    slotWidgets: { restaurant: 'text', partySize: 'number', date: 'date', time: 'text' }
  },
  'calendar.reminder_card': {
    taskId: 'calendar.reminder',
    recipeId: 'calendar.reminder_card',
    title: '日程提醒',
    requiredSlots: ['eventName', 'targetDate'],
    optionalSlots: ['targetTime'],
    slotLabels: { eventName: '事项', targetDate: '日期', targetTime: '提醒时间' },
    slotWidgets: { eventName: 'text', targetDate: 'date', targetTime: 'text' }
  },
  'finance.quote_card': {
    taskId: 'finance.quote',
    recipeId: 'finance.quote_card',
    title: '行情查询',
    requiredSlots: ['asset'],
    optionalSlots: ['date'],
    slotLabels: { asset: '标的', date: '日期' },
    slotWidgets: { asset: 'text', date: 'date' }
  },
  'generic.collect_form': {
    taskId: 'generic.form',
    recipeId: 'generic.collect_form',
    title: '信息收集',
    requiredSlots: ['name', 'contact'],
    optionalSlots: ['note'],
    slotLabels: { name: '姓名', contact: '联系方式', note: '备注' },
    slotWidgets: { name: 'text', contact: 'text', note: 'text' }
  },
  'generic.query_result': {
    taskId: 'generic.query',
    recipeId: 'generic.query_result',
    title: '查询',
    requiredSlots: ['keyword'],
    optionalSlots: [],
    slotLabels: { keyword: '查询内容' },
    slotWidgets: { keyword: 'text' }
  },
  'generic.intent_clarify': {
    taskId: 'unknown',
    recipeId: 'generic.intent_clarify',
    title: '确认需求',
    requiredSlots: ['keyword'],
    optionalSlots: [],
    slotLabels: { keyword: '需求描述' },
    slotWidgets: { keyword: 'text' }
  }
};

const taskToRecipe: Record<TaskId, RecipeId> = {
  'countdown.timer': 'time.countdown_card',
  'weather.query': 'weather.basic_forecast',
  'transport.booking': 'transport.ticket_booking',
  'shopping.compare': 'shopping.compare_products',
  'restaurant.reservation': 'restaurant.reserve_table',
  'calendar.reminder': 'calendar.reminder_card',
  'finance.quote': 'finance.quote_card',
  'generic.form': 'generic.collect_form',
  'generic.query': 'generic.query_result',
  unknown: 'generic.intent_clarify'
};

const taskIds = Object.keys(taskToRecipe) as TaskId[];
const recipeIds = Object.keys(recipes) as RecipeId[];

export function buildTaskCardSystemPrompt(): string {
  return [
    'You are a tiny local task matcher for A2UI.',
    'Return JSON only. Do not output markdown, prose, cards, layout, fields schema, actions, targets, HTML, CSS, or React.',
    'Only choose a taskId and recipeId, then fill slots from the user request.',
    `Allowed taskId: ${taskIds.join(', ')}.`,
    `Allowed recipeId: ${recipeIds.join(', ')}.`,
    'Output shape:',
    '{"version":"task-card.0.1","taskId":"weather.query","recipeId":"weather.basic_forecast","confidence":0.8,"slots":{"city":"上海"},"dataHints":{"range":"7d"}}'
  ].join('\n');
}

export function buildTaskCardUserPrompt(request: GenerationRequest, fewshots: TaskCardFewshot[]): string {
  return [
    'Examples:',
    ...fewshots.map((shot) => `User: ${shot.prompt}\nOutput: ${JSON.stringify(shot.plan)}`),
    '',
    `User: ${request.prompt}`,
    'Output exactly one TaskCardPlan JSON object.'
  ].join('\n');
}

export function selectTaskCardFewshots(prompt: string, limit = 2): TaskCardFewshot[] {
  return builtInFewshots()
    .map((shot) => ({ shot, score: similarity(prompt, shot.prompt) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.shot);
}

export function parseTaskCardPlan(output: string, request: GenerationRequest): TaskCardPlan {
  const extracted = extractFirstJsonObject(output);
  return normalizeTaskCardPlan(safeJsonParse<unknown>(extracted), request);
}

export function normalizeTaskCardPlan(input: unknown, request: GenerationRequest): TaskCardPlan {
  const record = toRecord(input) ?? {};
  const inferred = inferTaskCardPlan(request.prompt);
  const modelTaskId = normalizeEnum(record.taskId, taskIds);
  const modelConfidence = clampNumber(Number(record.confidence), 0, 1);
  const taskId = guardedTaskId(modelTaskId, inferred.taskId, modelConfidence);
  const recipeId = compatibleRecipe(taskId, normalizeEnum(record.recipeId, recipeIds) ?? inferred.recipeId);
  const confidence = taskId === inferred.taskId ? modelConfidence ?? inferred.confidence : Math.min(modelConfidence ?? 0.5, 0.55);
  const slots = normalizeSlotRecord(toRecord(record.slots) ?? {}, request.prompt, recipeId, inferred.slots);
  const dataHints = normalizeFlatRecord(toRecord(record.dataHints) ?? inferred.dataHints);

  return { version: 'task-card.0.1', taskId, recipeId, confidence, slots, dataHints };
}

export function compileTaskCardPlan(plan: TaskCardPlan, request: GenerationRequest): TaskCardCompileResult {
  const policyRepairs: string[] = [];
  let recipeId = compatibleRecipe(plan.taskId, plan.recipeId);
  let taskId = recipes[recipeId].taskId;
  if (plan.confidence < 0.4) {
    recipeId = 'generic.intent_clarify';
    taskId = 'unknown';
    policyRepairs.push('low_confidence_clarify');
  }
  const recipe = recipes[recipeId];
  const missing = recipe.requiredSlots.filter((slot) => !plan.slots[slot]);
  if (plan.confidence >= 0.4 && plan.confidence < 0.65) {
    policyRepairs.push('medium_confidence_confirm_first');
  }
  if (missing.length > 0) {
    policyRepairs.push(`missing_slots:${missing.join(',')}`);
  }

  const slots = normalizeSlotRecord(plan.slots, request.prompt, recipeId, {});
  const spec = specForRecipe(recipe, slots, plan, request.prompt, missing);
  return { spec, taskId, recipeId, confidence: plan.confidence, policyRepairs, compileSuccess: true };
}

export function inferTaskCardPlan(prompt: string): TaskCardPlan {
  const taskId = inferTaskId(prompt);
  const recipeId = taskToRecipe[taskId];
  return {
    version: 'task-card.0.1',
    taskId,
    recipeId,
    confidence: taskId === 'unknown' ? 0.35 : 0.72,
    slots: normalizeSlotRecord({}, prompt, recipeId, {}),
    dataHints: defaultDataHints(taskId, prompt)
  };
}

export function getRecipeDefinition(recipeId: RecipeId): RecipeDefinition {
  return recipes[recipeId];
}

function specForRecipe(
  recipe: RecipeDefinition,
  slots: Record<string, string>,
  plan: TaskCardPlan,
  prompt: string,
  missing: string[]
): A2UISpec {
  if (recipe.recipeId === 'generic.intent_clarify') {
    return clarifySpec(prompt);
  }
  if (recipe.recipeId === 'time.countdown_card') return countdownSpec(recipe, slots);
  if (recipe.recipeId === 'weather.basic_forecast') return weatherSpec(recipe, slots, plan);
  if (recipe.recipeId === 'transport.ticket_booking') return transportSpec(recipe, slots);
  if (recipe.recipeId === 'shopping.compare_products') return shoppingSpec(recipe, slots);
  if (recipe.recipeId === 'restaurant.reserve_table') return restaurantSpec(recipe, slots);
  if (recipe.recipeId === 'calendar.reminder_card') return reminderSpec(recipe, slots);
  if (recipe.recipeId === 'finance.quote_card') return financeSpec(recipe, slots);
  if (recipe.recipeId === 'generic.collect_form') return collectSpec(recipe, slots, missing);
  return querySpec(recipe, slots, missing);
}

function countdownSpec(recipe: RecipeDefinition, slots: Record<string, string>): A2UISpec {
  return spec(recipe.recipeId, { ...slots }, [
    card('countdown', 'summary', 'countdown_clock', slots.eventName || '倒计时', slots.targetDate ? `距离 ${slots.targetDate} 还有一段时间` : '选择目标日期后开始倒计时', [{ id: 'settings', label: '设置时间', kind: 'navigate', target: 'countdown_settings' }], [], [
      item('目标日期', slots.targetDate || '待选择'),
      item('目标时间', slots.targetTime || '全天')
    ]),
    formCard('countdown_settings', recipe, slots, '设置倒计时', '补充事件和目标时间', 'countdown')
  ]);
}

function weatherSpec(recipe: RecipeDefinition, slots: Record<string, string>, plan: TaskCardPlan): A2UISpec {
  const city = slots.city || '上海';
  return spec(recipe.recipeId, { city, date: slots.date || '今天', unit: plan.dataHints.unit || slots.unit || 'celsius' }, [
    formCard('location_selector', recipe, slots, '选择位置', '切换城市、日期和温度单位', 'weather_summary', {
      city: ['上海', '北京', '深圳', '广州', '杭州'],
      unit: ['celsius', 'fahrenheit']
    }),
    card('weather_summary', 'summary', 'weather_summary', `${city}天气`, `${city}${slots.date || '今天'}多云，适合出行`, [{ id: 'next', label: '查看一周', kind: 'navigate', target: 'weekly_table' }], [], [
      item('温度', '24°C'),
      item('体感', '舒适'),
      item('降雨', '20%')
    ]),
    card('weekly_table', 'list', 'weekly_weather_table', '未来一周天气', '展示日期、天气、温度和建议', [{ id: 'reset', label: '重新查询', kind: 'reset', target: 'location_selector' }], [], weeklyWeatherItems())
  ]);
}

function transportSpec(recipe: RecipeDefinition, slots: Record<string, string>): A2UISpec {
  return spec(recipe.recipeId, slots, [
    formCard('ticket_form', recipe, slots, '车票预订', '填写出发地、到达地和日期', 'train_list'),
    card('train_list', 'list', 'ticket_options', '可选车次', '选择合适班次', [{ id: 'choose', label: '选择车次', kind: 'select_item', target: 'confirm_order' }], [], [
      { name: 'G102 二等座', summary: '08:20 出发，余票充足', price: '¥553' },
      { name: 'G118 一等座', summary: '10:15 出发，更舒适', price: '¥933' }
    ]),
    card('confirm_order', 'confirm', 'booking_confirm', '确认订单', '核对乘车信息后提交', [{ id: 'submit', label: '确认预订', kind: 'submit', target: 'success' }]),
    card('success', 'success', 'success_receipt', '预订已提交', '订单已生成，可重新开始', [{ id: 'reset', label: '重新开始', kind: 'reset', target: 'ticket_form' }])
  ]);
}

function shoppingSpec(recipe: RecipeDefinition, slots: Record<string, string>): A2UISpec {
  return spec(recipe.recipeId, slots, [
    formCard('product_filter', recipe, slots, '商品筛选', '输入商品、预算和排序方式', 'comparison_table', { sort: ['推荐', '价格优先', '销量优先'] }),
    card('comparison_table', 'list', 'comparison_table', '商品对比表', '比较价格、评分和配送', [{ id: 'detail', label: '查看详情', kind: 'select_item', target: 'product_detail' }], [], [
      { name: `${slots.keyword || '推荐商品'} A`, price: '¥299', rating: '4.8', delivery: '次日达' },
      { name: `${slots.keyword || '推荐商品'} B`, price: '¥259', rating: '4.6', delivery: '两日达' }
    ]),
    card('product_detail', 'detail', 'product_detail', '商品详情', '展示选中商品的关键参数', [{ id: 'back', label: '返回对比', kind: 'reset', target: 'comparison_table' }], [], [
      { name: '核心参数', summary: '价格、评价、售后和配送综合较优' }
    ])
  ]);
}

function restaurantSpec(recipe: RecipeDefinition, slots: Record<string, string>): A2UISpec {
  return spec(recipe.recipeId, slots, [
    formCard('reservation_form', recipe, slots, '餐厅预约', '选择人数、日期和时间', 'time_slots'),
    card('time_slots', 'list', 'time_slots', '可选时段', '选择可预约时段', [{ id: 'choose', label: '选择时段', kind: 'select_item', target: 'confirm_reservation' }], [], [
      { name: '18:30 靠窗位', summary: '适合 2-4 人' },
      { name: '19:30 安静区', summary: '适合商务用餐' }
    ]),
    card('confirm_reservation', 'confirm', 'reservation_confirm', '确认预约', '确认后提交餐厅预约', [{ id: 'submit', label: '确认预约', kind: 'submit', target: 'reservation_success' }]),
    card('reservation_success', 'success', 'success_receipt', '预约成功', '已保留时段', [{ id: 'reset', label: '重新预约', kind: 'reset', target: 'reservation_form' }])
  ]);
}

function reminderSpec(recipe: RecipeDefinition, slots: Record<string, string>): A2UISpec {
  return spec(recipe.recipeId, slots, [
    formCard('reminder_form', recipe, slots, '创建提醒', '填写事项和提醒时间', 'reminder_confirm'),
    card('reminder_confirm', 'confirm', 'reminder_confirm', '确认提醒', '核对提醒内容', [{ id: 'submit', label: '保存提醒', kind: 'submit', target: 'reminder_success' }]),
    card('reminder_success', 'success', 'success_receipt', '提醒已创建', '到时将提醒你', [{ id: 'reset', label: '新建提醒', kind: 'reset', target: 'reminder_form' }])
  ]);
}

function financeSpec(recipe: RecipeDefinition, slots: Record<string, string>): A2UISpec {
  return spec(recipe.recipeId, slots, [
    formCard('quote_form', recipe, slots, '行情查询', '输入股票、基金或汇率标的', 'quote_summary'),
    card('quote_summary', 'summary', 'metric_card', `${slots.asset || '标的'}行情`, '展示价格、涨跌幅和趋势提示', [{ id: 'next', label: '查看趋势', kind: 'navigate', target: 'trend_table' }], [], [
      item('价格', '128.40'),
      item('涨跌幅', '+1.8%'),
      item('风险', '中')
    ]),
    card('trend_table', 'list', 'comparison_table', '近期趋势', '展示近几日变化', [{ id: 'reset', label: '重新查询', kind: 'reset', target: 'quote_form' }], [], [
      { name: '今日', price: '128.40', change: '+1.8%' },
      { name: '昨日', price: '126.10', change: '-0.4%' }
    ])
  ]);
}

function collectSpec(recipe: RecipeDefinition, slots: Record<string, string>, missing: string[]): A2UISpec {
  return spec(recipe.recipeId, slots, [
    formCard('collect_form', recipe, slots, '信息收集', missing.length ? `请补充：${missing.join('、')}` : '填写信息后提交', 'confirm_collect'),
    card('confirm_collect', 'confirm', 'form_confirm', '确认提交', '核对信息后提交', [{ id: 'submit', label: '提交', kind: 'submit', target: 'collect_success' }]),
    card('collect_success', 'success', 'success_receipt', '提交成功', '信息已保存', [{ id: 'reset', label: '重新填写', kind: 'reset', target: 'collect_form' }])
  ]);
}

function querySpec(recipe: RecipeDefinition, slots: Record<string, string>, missing: string[]): A2UISpec {
  return spec(recipe.recipeId, slots, [
    formCard('query_form', recipe, slots, '查询条件', missing.length ? `请补充：${missing.join('、')}` : '输入查询条件', 'query_result'),
    card('query_result', 'summary', 'query_result', '查询结果', '展示匹配结果和下一步建议', [{ id: 'reset', label: '重新查询', kind: 'reset', target: 'query_form' }], [], [
      item('结果', slots.keyword || '待查询')
    ])
  ]);
}

function clarifySpec(prompt: string): A2UISpec {
  const recipe = recipes['generic.intent_clarify'];
  return spec(recipe.recipeId, { keyword: prompt }, [
    {
      id: 'clarify',
      type: 'form',
      variant: 'intent_clarify',
      title: '确认需求',
      description: '当前请求不够明确，请补充你想生成的卡片类型或目标。',
      fields: [{ key: 'keyword', label: '需求描述', widget: 'text', required: true }],
      actions: [{ id: 'submit', label: '重新生成', kind: 'submit' }]
    }
  ]);
}

function formCard(
  id: string,
  recipe: RecipeDefinition,
  slots: Record<string, string>,
  title: string,
  description: string,
  target: string,
  optionOverrides: Record<string, string[]> = {}
): A2UICard {
  const keys = [...recipe.requiredSlots, ...recipe.optionalSlots];
  return {
    id,
    type: 'form',
    variant: `${recipe.recipeId}.form`,
    title,
    description,
    fields: keys.map((key) => ({
      key,
      label: recipe.slotLabels[key] ?? key,
      widget: recipe.slotWidgets[key] ?? 'text',
      required: recipe.requiredSlots.includes(key),
      options: optionOverrides[key] ?? defaultOptions(key)
    })),
    actions: [{ id: 'next', label: '继续', kind: 'submit', target }],
    metadata: { recipeId: recipe.recipeId, slots }
  };
}

function card(
  id: string,
  type: A2UICard['type'],
  variant: string,
  title: string,
  description: string,
  actions: A2UIAction[] = [],
  fields: A2UIField[] = [],
  items: Array<Record<string, unknown>> = []
): A2UICard {
  const output: A2UICard = { id, type, variant, title, description, actions, metadata: { templateId: variant } };
  if (fields.length) output.fields = fields;
  if (items.length) output.items = items;
  return output;
}

function spec(screen: string, state: Record<string, unknown>, cards: A2UICard[]): A2UISpec {
  return { version: '0.1', screen, startCard: cards[0]?.id ?? 'start', state, cards };
}

function inferTaskId(prompt: string): TaskId {
  if (/(倒计时|计时|距离.+还有|countdown)/i.test(prompt)) return 'countdown.timer';
  if (/(天气|温度|降雨|气温|weather|一周天气)/i.test(prompt)) return 'weather.query';
  if (/(火车|高铁|车票|乘车|席别|出发地|到达地)/i.test(prompt)) return 'transport.booking';
  if (/(商品|比价|对比|购物|价格|购买建议)/i.test(prompt)) return 'shopping.compare';
  if (/(餐厅|饭店|预约|订座|用餐|人数)/i.test(prompt)) return 'restaurant.reservation';
  if (/(提醒|日程|会议|待办|闹钟)/i.test(prompt)) return 'calendar.reminder';
  if (/(股票|基金|汇率|行情|价格走势|财务)/i.test(prompt)) return 'finance.quote';
  if (/(表单|收集|登记|报名|填写)/i.test(prompt)) return 'generic.form';
  if (/(查询|搜索|查一下|检索)/i.test(prompt)) return 'generic.query';
  return 'unknown';
}

function normalizeSlotRecord(input: Record<string, unknown>, prompt: string, recipeId: RecipeId, fallback: Record<string, string>): Record<string, string> {
  const recipe = recipes[recipeId];
  const output = { ...fallback, ...normalizeFlatRecord(input) };
  for (const key of [...recipe.requiredSlots, ...recipe.optionalSlots]) {
    output[key] = output[key] || inferSlotValue(key, prompt) || '';
  }
  const allowed = new Set([...recipe.requiredSlots, ...recipe.optionalSlots]);
  return Object.fromEntries(Object.entries(output).filter(([key, value]) => allowed.has(key) && value !== ''));
}

function inferSlotValue(key: string, prompt: string): string {
  if (key === 'city') return prompt.match(/(上海|北京|深圳|广州|杭州|成都|南京|武汉)/)?.[1] ?? '';
  if (key === 'date' || key === 'targetDate') return prompt.match(/(今天|明天|后天|\d{1,2}月\d{1,2}日|\d{4}-\d{1,2}-\d{1,2})/)?.[1] ?? '';
  if (key === 'from') return prompt.match(/从([^到，。,?？\s]+)/)?.[1] ?? '';
  if (key === 'to') return prompt.match(/到([^的，。,?？\s]+)/)?.[1] ?? '';
  if (key === 'partySize') return prompt.match(/(\d+)\s*(人|位)/)?.[1] ?? '';
  if (key === 'eventName') {
    return (
      prompt.match(/(?:\d{1,2}月\d{1,2}日|\d{4}-\d{1,2}-\d{1,2})([^，。,?？]+?)的?倒计时/)?.[1]?.trim() ??
      prompt.match(/(?:提醒我|提醒|待办)([^，。,?？]+)/)?.[1]?.trim() ??
      ''
    );
  }
  if (key === 'asset') return prompt.match(/(A股|美股|港股|人民币|美元|欧元|黄金|比特币|[\w.-]{2,8})/)?.[1] ?? '';
  if (key === 'keyword') return prompt.replace(/帮我|请|生成|一个|卡片|查询|搜索|比价|对比/g, '').slice(0, 24).trim();
  return '';
}

function compatibleRecipe(taskId: TaskId, recipeId: RecipeId): RecipeId {
  const expected = taskToRecipe[taskId];
  return recipes[recipeId]?.taskId === taskId ? recipeId : expected;
}

function guardedTaskId(modelTaskId: TaskId | undefined, inferredTaskId: TaskId, modelConfidence: number | undefined): TaskId {
  if (inferredTaskId !== 'unknown') return inferredTaskId;
  if (!modelTaskId || modelTaskId === 'unknown') return 'unknown';
  return (modelConfidence ?? 0) >= 0.9 ? modelTaskId : 'unknown';
}

function builtInFewshots(): TaskCardFewshot[] {
  return [
    shot('weather.1', '帮我查上海今天和未来一周天气', 'weather.query', { city: '上海', date: '今天' }, { range: '7d', unit: 'celsius' }),
    shot('countdown.1', '给6月28日马拉松做一个倒计时', 'countdown.timer', { eventName: '马拉松', targetDate: '6月28日' }),
    shot('transport.1', '订明天从上海到深圳的高铁票', 'transport.booking', { from: '上海', to: '深圳', date: '明天' }),
    shot('shopping.1', '帮我对比三款降噪耳机的价格和评分', 'shopping.compare', { keyword: '降噪耳机' }),
    shot('restaurant.1', '预约明晚6点4个人吃饭的餐厅', 'restaurant.reservation', { date: '明天', time: '18:00', partySize: '4' }),
    shot('calendar.1', '明天上午提醒我开项目会', 'calendar.reminder', { eventName: '项目会', targetDate: '明天', targetTime: '上午' })
  ];
}

function shot(id: string, prompt: string, taskId: TaskId, slots: Record<string, string>, dataHints: Record<string, string> = {}): TaskCardFewshot {
  return { id, prompt, plan: { version: 'task-card.0.1', taskId, recipeId: taskToRecipe[taskId], confidence: 0.9, slots, dataHints } };
}

function normalizeFlatRecord(input: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [normalizeKey(key), String(value)]));
}

function normalizeKey(key: string): string {
  if (/城市|city/.test(key)) return 'city';
  if (/日期|date/.test(key)) return 'date';
  if (/出发|from/.test(key)) return 'from';
  if (/到达|目的|to/.test(key)) return 'to';
  if (/人数|party/.test(key)) return 'partySize';
  if (/事件|事项|event|title/.test(key)) return 'eventName';
  if (/商品|关键词|keyword/.test(key)) return 'keyword';
  return key;
}

function defaultDataHints(taskId: TaskId, prompt: string): Record<string, string> {
  if (taskId === 'weather.query') return { range: /一周|7/.test(prompt) ? '7d' : '1d', unit: 'celsius' };
  return {};
}

function defaultOptions(key: string): string[] | undefined {
  if (key === 'seat') return ['二等座', '一等座', '商务座'];
  if (key === 'city') return ['上海', '北京', '深圳', '广州', '杭州'];
  if (key === 'unit') return ['celsius', 'fahrenheit'];
  if (key === 'sort') return ['推荐', '价格优先', '评分优先'];
  return undefined;
}

function weeklyWeatherItems(): Array<Record<string, unknown>> {
  return [
    { date: '今天', weather: '多云', temp: '24°C', advice: '适合出行' },
    { date: '明天', weather: '小雨', temp: '22°C', advice: '建议带伞' },
    { date: '周三', weather: '晴', temp: '27°C', advice: '注意防晒' },
    { date: '周四', weather: '阴', temp: '25°C', advice: '正常通勤' },
    { date: '周五', weather: '阵雨', temp: '23°C', advice: '备好雨具' }
  ];
}

function item(name: string, summary: string): Record<string, unknown> {
  return { name, summary };
}

function normalizeEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (typeof value !== 'string') return undefined;
  return allowed.find((item) => item === value);
}

function clampNumber(value: number, min: number, max: number): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, value));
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
  return output;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
