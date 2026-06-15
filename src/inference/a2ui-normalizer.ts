import type { A2UIAction, A2UICard, A2UIField, A2UISpec } from '../shared/a2ui-types';

export interface NormalizationRequest {
  intent: string;
  domainHint?: string;
  complexity?: 'simple' | 'medium' | 'complex';
  styleHint?: string;
}

export function normalizeA2UI(input: unknown, request: NormalizationRequest): A2UISpec {
  const candidate = toRecord(input);
  if (candidate) {
    const normalized = normalizeCandidate(candidate, request);
    if (normalized) {
      return normalized;
    }
  }

  return buildFallbackSpec(request);
}

function normalizeCandidate(candidate: Record<string, unknown>, request: NormalizationRequest): A2UISpec | null {
  const rawCards = Array.isArray(candidate.cards) ? candidate.cards : [];
  if (rawCards.length === 0) {
    return null;
  }

  const cards: A2UICard[] = [];
  for (const [index, rawCard] of rawCards.entries()) {
    const card = normalizeCard(rawCard, index, request);
    if (!card) {
      return null;
    }
    cards.push(card);
  }

  const state = toRecord(candidate.state) ?? {};
  const screen = normalizeScreen(candidate.screen, request);
  const startCard = normalizeStartCard(candidate.startCard, cards);
  const spec: A2UISpec = {
    version: '0.1',
    screen,
    startCard,
    state,
    cards
  };

  return ensureFlowIntegrity(spec, request);
}

function normalizeCard(raw: unknown, index: number, request: NormalizationRequest): A2UICard | null {
  const record = toRecord(raw);
  if (!record) {
    return null;
  }

  const looksActionOnly =
    !record.type &&
    !record.title &&
    !record.fields &&
    !record.items &&
    !record.actions &&
    (record.kind || record.target || record.state || record.label);

  if (looksActionOnly) {
    return buildTemplateCard(request, index);
  }

  const type = normalizeCardType(record, request);
  const title = pickString(record.title, record.label, record.name) ?? inferCardTitle(type, request.intent, index);
  const description = pickString(record.description, record.summary, record.text);

  const fields = normalizeFields(record.fields, request, type);
  const items = normalizeItems(record.items);
  const actions = normalizeActions(record.actions, request, type);

  const extraAction = normalizeInlineAction(record, request, type);
  if (extraAction) {
    actions.push(extraAction);
  }

  if (type === 'form' && fields.length === 0) {
    fields.push(...buildTemplateFields(request));
  }

  if (type === 'list' && items.length === 0) {
    items.push(...buildTemplateItems(request));
  }

  if (actions.length === 0) {
    actions.push(...buildDefaultActions(type, request));
  }

  const id = normalizeId(record.id, record.key, record.name, `${type}_${index + 1}`);
  const card: A2UICard = { id, type, title, description };
  if (fields.length > 0) card.fields = fields;
  if (items.length > 0) card.items = items;
  if (actions.length > 0) card.actions = actions;
  return card;
}

function normalizeCardType(record: Record<string, unknown>, request: NormalizationRequest): A2UICard['type'] {
  const rawType = pickString(record.type, record.kind, record.cardType, record.role)?.toLowerCase();
  if (rawType === 'form' || rawType === 'summary' || rawType === 'list' || rawType === 'detail' || rawType === 'confirm' || rawType === 'success') {
    return rawType;
  }

  if (Array.isArray(record.fields) && record.fields.length > 0) {
    return 'form';
  }
  if (Array.isArray(record.items) && record.items.length > 0) {
    return 'list';
  }
  if (pickString(record.label, record.title)?.match(/确认|提交|保存|预订|下单|购买|预约/)) {
    return 'confirm';
  }

  return inferFlow(request.intent).primaryType;
}

function normalizeFields(input: unknown, request: NormalizationRequest, cardType: A2UICard['type']): A2UIField[] {
  const rawFields = Array.isArray(input) ? input : [];
  const fields: A2UIField[] = [];

  for (const rawField of rawFields) {
    const record = toRecord(rawField);
    if (!record) continue;
    if (looksLikeAction(record)) continue;

    const label = pickString(record.label, record.title, record.name) ?? humanizeKey(record.key ?? record.id ?? 'field');
    const key = normalizeId(record.key, record.id, record.name, label);
    const widget = normalizeFieldWidget(record, request, label, key);
    const field: A2UIField = { key, label, widget };
    const required = pickBool(record.required);
    if (required !== undefined) field.required = required;
    const options = normalizeStringArray(record.options ?? record.values ?? record.choices);
    if (options.length > 0) field.options = options;
    fields.push(field);
  }

  if (fields.length === 0 && cardType === 'form') {
    fields.push(...buildTemplateFields(request));
  }

  return fields;
}

function normalizeItems(input: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(input)) return [];
  return input.filter((item): item is Record<string, unknown> => !!toRecord(item));
}

function normalizeActions(input: unknown, request: NormalizationRequest, cardType: A2UICard['type']): A2UIAction[] {
  const rawActions = Array.isArray(input) ? input : [];
  const actions: A2UIAction[] = [];

  for (const rawAction of rawActions) {
    const action = normalizeAction(rawAction, request);
    if (action) {
      actions.push(action);
    }
  }

  if (actions.length === 0) {
    actions.push(...buildDefaultActions(cardType, request));
  }

  return actions;
}

function normalizeInlineAction(record: Record<string, unknown>, request: NormalizationRequest, cardType: A2UICard['type']): A2UIAction | null {
  if (!looksLikeAction(record)) return null;
  return normalizeAction(record, request, cardType);
}

function normalizeAction(raw: unknown, request: NormalizationRequest, cardType?: A2UICard['type']): A2UIAction | null {
  const record = toRecord(raw);
  if (!record) return null;

  const label = pickString(record.label, record.title, record.name) ?? humanizeKey(record.id ?? record.key ?? 'action');
  const id = normalizeId(record.id, record.key, record.name, label);
  const kind = normalizeActionKind(record, label, request, cardType);
  const action: A2UIAction = { id, label, kind };

  const target = pickString(record.target, record.next, record.to);
  if (target) action.target = normalizeId(target);

  const state = toRecord(record.state);
  if (state) action.state = state;

  return action;
}

function normalizeActionKind(
  record: Record<string, unknown>,
  label: string,
  request: NormalizationRequest,
  cardType?: A2UICard['type']
): A2UIAction['kind'] {
  const rawKind = pickString(record.kind, record.type, record.actionKind)?.toLowerCase();
  if (rawKind === 'navigate' || rawKind === 'update_state' || rawKind === 'select_item' || rawKind === 'submit' || rawKind === 'reset') {
    return rawKind;
  }

  if (rawKind === 'button' || rawKind === 'action') {
    return inferActionKind(label, request, cardType);
  }

  return inferActionKind(label, request, cardType);
}

function normalizeFieldWidget(record: Record<string, unknown>, request: NormalizationRequest, label: string, key: string): A2UIField['widget'] {
  const rawWidget = pickString(record.widget, record.type, record.kind)?.toLowerCase();
  if (rawWidget === 'text' || rawWidget === 'number' || rawWidget === 'date' || rawWidget === 'select') {
    return rawWidget;
  }

  if (rawWidget === 'button' || rawWidget === 'action') {
    return inferFieldWidget(label, key, request);
  }

  return inferFieldWidget(label, key, request);
}

function ensureFlowIntegrity(spec: A2UISpec, request: NormalizationRequest): A2UISpec {
  const cards = spec.cards.map((card) => ({ ...card, actions: [...(card.actions ?? [])] }));
  const ids = new Set(cards.map((card) => card.id));
  const startCard = ids.has(spec.startCard) ? spec.startCard : cards[0]?.id ?? 'start';
  const flow = inferFlow(request.intent);
  const successCardId = findCardId(cards, 'success') ?? `${startCard}_success`;

  if (!findCard(cards, successCardId) && hasSubmitAction(cards)) {
    cards.push({
      id: successCardId,
      type: 'success',
      title: inferSuccessTitle(request.intent),
      description: inferSuccessDescription(request.intent),
      actions: [{ id: 'reset', label: '返回', kind: 'reset', target: startCard }]
    });
  }

  const resolvedIds = new Set(cards.map((card) => card.id));
  for (const card of cards) {
    card.actions = (card.actions ?? []).map((action) => {
      if (action.target && !resolvedIds.has(action.target)) {
        if (action.kind === 'submit' && resolvedIds.has(successCardId)) {
          return { ...action, target: successCardId };
        }
        return { ...action, target: startCard };
      }
      return action;
    });

    if (card.type === 'form' && !(card.actions?.some((action) => action.kind === 'submit'))) {
      card.actions.push({ id: 'submit', label: flow.submitLabel, kind: 'submit', target: successCardId });
    }

    if (card.type === 'success' && !(card.actions?.length ?? 0)) {
      card.actions.push({ id: 'reset', label: '重新开始', kind: 'reset', target: startCard });
    }

    if (card.type === 'summary' && !(card.actions?.length ?? 0)) {
      card.actions.push({ id: 'reset', label: '返回', kind: 'reset', target: startCard });
    }
  }

  const normalized: A2UISpec = {
    version: '0.1',
    screen: spec.screen || inferScreen(request.intent, flow),
    startCard,
    state: spec.state,
    cards
  };

  return normalized;
}

function buildFallbackSpec(request: NormalizationRequest): A2UISpec {
  const flow = inferFlow(request.intent);
  const screen = inferScreen(request.intent, flow);
  const state = buildFallbackState(request);

  if (flow.kind === 'booking') {
    const startCard = 'booking_form';
    const successCard = 'booking_success';
    return {
      version: '0.1',
      screen,
      startCard,
      state,
      cards: [
        {
          id: startCard,
          type: 'form',
          title: flow.title,
          description: flow.description,
          fields: buildTemplateFields(request),
          actions: [{ id: 'submit', label: flow.submitLabel, kind: 'submit', target: successCard }]
        },
        {
          id: successCard,
          type: 'success',
          title: inferSuccessTitle(request.intent),
          description: inferSuccessDescription(request.intent),
          actions: [{ id: 'reset', label: '重新开始', kind: 'reset', target: startCard }]
        }
      ]
    };
  }

  if (flow.kind === 'list') {
    const startCard = 'selection_form';
    const summaryCard = 'selection_summary';
    return {
      version: '0.1',
      screen,
      startCard,
      state,
      cards: [
        {
          id: startCard,
          type: 'form',
          title: flow.title,
          description: flow.description,
          fields: buildTemplateFields(request),
          actions: [{ id: 'continue', label: flow.submitLabel, kind: 'navigate', target: summaryCard }]
        },
        {
          id: summaryCard,
          type: 'summary',
          title: inferSummaryTitle(request.intent),
          description: inferSummaryDescription(request.intent),
          actions: [{ id: 'reset', label: '返回', kind: 'reset', target: startCard }]
        }
      ]
    };
  }

  const startCard = 'query_form';
  const summaryCard = 'query_summary';
  return {
    version: '0.1',
    screen,
    startCard,
    state,
    cards: [
      {
        id: startCard,
        type: 'form',
        title: flow.title,
        description: flow.description,
        fields: buildTemplateFields(request),
        actions: [{ id: 'search', label: flow.submitLabel, kind: 'submit', target: summaryCard }]
      },
      {
        id: summaryCard,
        type: 'summary',
        title: inferSummaryTitle(request.intent),
        description: inferSummaryDescription(request.intent),
        actions: [{ id: 'reset', label: '返回', kind: 'reset', target: startCard }]
      }
    ]
  };
}

function buildTemplateCard(request: NormalizationRequest, index: number): A2UICard {
  const flow = inferFlow(request.intent);
  if (flow.kind === 'booking') {
    return {
      id: index === 0 ? 'booking_form' : `booking_card_${index + 1}`,
      type: 'form',
      title: flow.title,
      description: flow.description,
      fields: buildTemplateFields(request),
      actions: [{ id: 'submit', label: flow.submitLabel, kind: 'submit', target: 'booking_success' }]
    };
  }

  if (flow.kind === 'list') {
    return {
      id: index === 0 ? 'selection_form' : `selection_card_${index + 1}`,
      type: 'list',
      title: flow.title,
      description: flow.description,
      items: buildTemplateItems(request),
      actions: [{ id: 'continue', label: flow.submitLabel, kind: 'navigate', target: 'selection_summary' }]
    };
  }

  return {
    id: index === 0 ? 'query_form' : `query_card_${index + 1}`,
    type: 'form',
    title: flow.title,
    description: flow.description,
    fields: buildTemplateFields(request),
    actions: [{ id: 'search', label: flow.submitLabel, kind: 'submit', target: 'query_summary' }]
  };
}

function buildTemplateFields(request: NormalizationRequest): A2UIField[] {
  const flow = inferFlow(request.intent);
  const fields: A2UIField[] = [];
  const route = extractRoute(request.intent);

  if (flow.kind === 'booking') {
    if (route.from || route.to) {
      fields.push({ key: 'from', label: '出发地', widget: 'text', required: true });
      fields.push({ key: 'to', label: '到达地', widget: 'text', required: true });
    }
    fields.push({ key: 'date', label: '出发日期', widget: 'date', required: true });
    fields.push({
      key: 'seat',
      label: '席别',
      widget: 'select',
      required: true,
      options: ['二等座', '一等座', '商务座']
    });
    fields.push({
      key: 'passenger',
      label: '乘车人',
      widget: 'select',
      required: true,
      options: ['张三', '李四', '王五']
    });
    return fields;
  }

  if (flow.kind === 'list') {
    fields.push({ key: 'keyword', label: '关键词', widget: 'text', required: true });
    fields.push({ key: 'filter', label: '筛选条件', widget: 'select', options: ['热门', '最新', '价格优先'] });
    return fields;
  }

  if (route.from || route.to) {
    fields.push({ key: 'from', label: '起点', widget: 'text', required: true });
    fields.push({ key: 'to', label: '终点', widget: 'text', required: true });
  }

  if (mentionsDate(request.intent)) {
    fields.push({ key: 'date', label: '日期', widget: 'date', required: true });
  }

  fields.push({ key: 'keyword', label: '查询内容', widget: 'text', required: true });
  return fields;
}

function buildTemplateItems(request: NormalizationRequest): Array<Record<string, unknown>> {
  return [
    { name: inferSummaryTitle(request.intent), summary: inferSummaryDescription(request.intent), selected: true },
    { name: '备选方案', summary: '提供一个更便宜或更快的选项' }
  ];
}

function buildDefaultActions(type: A2UICard['type'], request: NormalizationRequest): A2UIAction[] {
  const flow = inferFlow(request.intent);
  if (type === 'success') {
    return [{ id: 'reset', label: '重新开始', kind: 'reset' }];
  }
  if (type === 'summary' || type === 'confirm') {
    return [
      { id: 'reset', label: '返回', kind: 'reset' },
      { id: 'submit', label: flow.submitLabel, kind: 'submit' }
    ];
  }
  return [{ id: 'submit', label: flow.submitLabel, kind: 'submit' }];
}

function inferFlow(intent: string): {
  kind: 'booking' | 'list' | 'query';
  primaryType: A2UICard['type'];
  title: string;
  description: string;
  submitLabel: string;
} {
  const text = intent.toLowerCase();

  if (/(订|预订|预约|购买|下单|出票|报名|确认|支付|保存|导出)/.test(text)) {
    return {
      kind: 'booking',
      primaryType: 'form',
      title: '预订信息',
      description: '填写关键条件并完成确认',
      submitLabel: '确认预订'
    };
  }

  if (/(列表|筛选|选择|比较|推荐|浏览|查询结果|搜索结果)/.test(text)) {
    return {
      kind: 'list',
      primaryType: 'list',
      title: '选择条件',
      description: '输入关键条件后浏览可选项',
      submitLabel: '继续'
    };
  }

  return {
    kind: 'query',
    primaryType: 'form',
    title: '查询条件',
    description: '输入条件后查看结果',
    submitLabel: '查询'
  };
}

function inferScreen(intent: string, flow: ReturnType<typeof inferFlow>): string {
  if (flow.kind === 'booking') return 'transport.booking';
  if (flow.kind === 'list') return 'catalog.selection';
  if (mentionsWeather(intent)) return 'weather.query';
  if (mentionsTravel(intent)) return 'travel.query';
  return 'intent.flow';
}

function inferCardTitle(type: A2UICard['type'], intent: string, index: number): string {
  if (type === 'form') return inferFlow(intent).title;
  if (type === 'summary') return inferSummaryTitle(intent);
  if (type === 'success') return inferSuccessTitle(intent);
  if (type === 'list') return '可选项';
  if (type === 'detail') return '详情';
  if (type === 'confirm') return '确认';
  return `卡片 ${index + 1}`;
}

function inferSummaryTitle(intent: string): string {
  if (mentionsWeather(intent)) return '天气结果';
  if (mentionsTravel(intent)) return '行程结果';
  if (/(订|预订|预约|购买|下单|出票|报名|确认|支付|保存|导出)/.test(intent)) return '确认信息';
  return '结果概览';
}

function inferSummaryDescription(intent: string): string {
  if (mentionsWeather(intent)) return '展示天气与出行建议';
  if (mentionsTravel(intent)) return '展示路线、时间和价格';
  if (/(订|预订|预约|购买|下单|出票|报名|确认|支付|保存|导出)/.test(intent)) return '核对信息后完成操作';
  return '展示处理后的结果';
}

function inferSuccessTitle(intent: string): string {
  if (/(订|预订|预约|购买|下单|出票|报名|确认|支付|保存|导出)/.test(intent)) return '预订成功';
  return '完成';
}

function inferSuccessDescription(intent: string): string {
  if (/(订|预订|预约|购买|下单|出票|报名|确认|支付|保存|导出)/.test(intent)) return '操作已经完成，可以继续处理下一步';
  return '任务已完成';
}

function buildFallbackState(request: NormalizationRequest): Record<string, unknown> {
  const route = extractRoute(request.intent);
  const state: Record<string, unknown> = {};
  if (route.from) state.from = route.from;
  if (route.to) state.to = route.to;
  if (mentionsDate(request.intent)) state.date = inferDateValue(request.intent);
  if (request.domainHint) state.domainHint = request.domainHint;
  if (request.styleHint) state.styleHint = request.styleHint;
  return state;
}

function normalizeScreen(input: unknown, request: NormalizationRequest): string {
  const screen = pickString(input);
  if (screen && /^[a-z0-9]+(?:\.[a-z0-9]+)*$/i.test(screen)) {
    return screen;
  }
  return inferScreen(request.intent, inferFlow(request.intent));
}

function normalizeStartCard(input: unknown, cards: A2UICard[]): string {
  const startCard = pickString(input);
  if (startCard && cards.some((card) => card.id === startCard)) {
    return startCard;
  }
  return cards[0]?.id ?? 'start';
}

function hasSubmitAction(cards: A2UICard[]): boolean {
  return cards.some((card) => card.actions?.some((action) => action.kind === 'submit'));
}

function findCard(cards: A2UICard[], cardId: string): A2UICard | undefined {
  return cards.find((card) => card.id === cardId);
}

function findCardId(cards: A2UICard[], type: A2UICard['type']): string | undefined {
  return cards.find((card) => card.type === type)?.id;
}

function looksLikeAction(record: Record<string, unknown>): boolean {
  return Boolean(record.kind || record.target || record.state || isActionKind(record.type));
}

function isActionKind(value: unknown): boolean {
  return value === 'navigate' || value === 'update_state' || value === 'select_item' || value === 'submit' || value === 'reset';
}

function inferActionKind(label: string, request: NormalizationRequest, cardType?: A2UICard['type']): A2UIAction['kind'] {
  const text = `${label} ${request.intent}`.toLowerCase();
  if (/(重置|返回|重新|取消|back|reset)/.test(text)) return 'reset';
  if (/(选择|查看|进入|打开|详情|下一步|继续|browse|open|view)/.test(text)) return 'navigate';
  if (/(切换|选中|选项|prefer|use|use this)/.test(text)) return 'select_item';
  if (/(更新|填写|设置|改成|update|set)/.test(text)) return 'update_state';
  if (/(确认|提交|保存|预订|购买|下单|支付|导出|完成|确认预订|search|submit)/.test(text)) return 'submit';
  if (cardType === 'form') return 'submit';
  return 'submit';
}

function inferFieldWidget(label: string, key: string, request: NormalizationRequest): A2UIField['widget'] {
  const text = `${label} ${key} ${request.intent}`.toLowerCase();
  if (/(日期|时间|出发|返程|day|date|time)/.test(text)) return 'date';
  if (/(席|等级|类型|类别|城市|车次|站点|选项|passenger|乘车人|乘客)/.test(text)) return 'select';
  if (/(数量|人数|天数|次数|num|count|price|金额|票数)/.test(text)) return 'number';
  return 'text';
}

function normalizeStringArray(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input.map((value) => String(value)).filter(Boolean);
}

function pickBool(...values: unknown[]): boolean | undefined {
  for (const value of values) {
    if (typeof value === 'boolean') return value;
  }
  return undefined;
}

function pickString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function normalizeId(...values: unknown[]): string {
  const raw = pickString(...values) ?? 'card';
  return raw
    .normalize('NFKD')
    .replace(/[^\w\u4e00-\u9fa5]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase() || 'card';
}

function humanizeKey(value: unknown): string {
  const text = pickString(value) ?? 'field';
  return text
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function mentionsWeather(intent: string): boolean {
  return /(天气|weather|温度|降雨|气温)/i.test(intent);
}

function mentionsTravel(intent: string): boolean {
  return /(上海|北京|深圳|广州|火车|高铁|航班|机票|车票|行程|旅行|出行|route|trip|travel)/i.test(intent);
}

function mentionsDate(intent: string): boolean {
  return /(今天|明天|后天|日期|时间|date|day|time)/i.test(intent);
}

function extractRoute(intent: string): { from?: string; to?: string } {
  const match = intent.match(/([^\s到]+)到([^\s，。,?？]+)(?:的|车|票|行程|航班)?/);
  if (match) {
    return { from: match[1], to: match[2] };
  }
  return {};
}

function inferDateValue(intent: string): string {
  if (/今天/.test(intent)) return '今天';
  if (/明天/.test(intent)) return '明天';
  if (/后天/.test(intent)) return '后天';
  return '待定';
}
