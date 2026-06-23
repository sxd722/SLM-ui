/**
 * Engine-level unit tests for the template upgrade (review test plan #2, #3, #5).
 *   #2 Registry loading     — registry length, P0 prefab ids, renderConfig.fields,
 *                              intent-rule targets, allowed tools, registrySource=json
 *   #3 Router unit          — resolveIntentPrefabIds + retrievePrefabs regression prompts
 *   #5 Tool executor        — executePrefabTool status policy + deterministic util calc
 *
 * Run: npm run prefab-engine-tests
 * Exit code 0 = all pass; 1 = at least one failure.
 */
import {
  registry,
  toolRegistry,
  allowedToolsForPrefab,
  registryHealth,
  resolveIntentPrefabIds,
  retrievePrefabs,
  executePrefabTool,
  repairSpecializedSiblingChoice
} from '../src/prefab/prefab-engine';
import type { ToolName, OrchestrationItem, PrefabCandidate } from '../src/prefab/prefab-engine';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(condition: boolean, message: string): void {
  if (condition) {
    passed += 1;
  } else {
    failed += 1;
    failures.push(message);
    console.error(`  ✗ ${message}`);
  }
}

function approxEqual(actual: number, expected: number, message: string): void {
  assert(Math.abs(actual - expected) < 0.01, `${message} (got ${actual})`);
}

// ── #2 Registry Loading ──────────────────────────────────────────────────────
console.log('\n[#2] Registry loading');

const health = registryHealth();
assert(health.registrySource === 'json', `registrySource should be 'json' (got ${health.registrySource})`);
assert(health.files.every((file) => file.source === 'json'), 'all prefab JSON files should load');

assert(registry.length === 36, `registry should have 36 prefabs (got ${registry.length})`);

const requiredP0Ids = [
  'time.alarm_set', 'time.timer_quick', 'time.world_clock',
  'health.medication_reminder', 'health.water_log', 'health.workout_log',
  'comm.quick_reply_template', 'comm.share_card',
  'util.aa_split', 'util.unit_convert', 'util.qr_action'
];
const registryIds = new Set(registry.map((entry) => entry.prefabId));
for (const id of requiredP0Ids) {
  assert(registryIds.has(id), `registry should contain P0 prefabId ${id}`);
}

// renderConfig.fields must reference declared slots (or be display-only for generic.*)
const knownDisplayOnly = new Set(['topic', 'status', 'action', 'target', 'field', 'criteria', 'metric']);
for (const entry of registry) {
  const fields = entry.renderConfig?.fields ?? [];
  for (const field of fields) {
    const declared = entry.requiredSlots.includes(field) || entry.optionalSlots.includes(field);
    const displayOnly = entry.prefabId.startsWith('generic.') && knownDisplayOnly.has(field);
    assert(declared || displayOnly, `${entry.prefabId} renderConfig.field '${field}' is not a declared slot`);
  }
}

// intent-rule targets must exist
for (const entry of registry) {
  if (entry.intentId) {
    const tools = allowedToolsForPrefab(entry.prefabId);
    assert(tools.length > 0, `${entry.prefabId} should have >=1 allowed tool`);
    for (const tool of tools) {
      assert(toolRegistry.some((item) => item.name === tool), `${entry.prefabId} tool '${tool}' must exist in toolRegistry`);
    }
  }
}

// ── #3 Router Unit ───────────────────────────────────────────────────────────
console.log('\n[#3] Router unit');

interface RouterCase {
  prompt: string;
  expected: string;
  ambiguous?: boolean;
}
const routerCases: RouterCase[] = [
  { prompt: '生成一个世界杯观赛卡片', expected: 'sports.watch_countdown' },
  { prompt: '会议期间帮我开启1.5小时免打扰，只允许家人来电', expected: 'focus.dnd_session' },
  { prompt: '上海今天带伞吗', expected: 'weather.action_advice' },
  { prompt: '定个25分钟番茄钟', expected: 'time.timer_quick' },
  { prompt: '明早7点叫我', expected: 'time.alarm_set' },
  { prompt: '现在伦敦几点', expected: 'time.world_clock' },
  { prompt: '提醒我吃降压药', expected: 'health.medication_reminder' },
  { prompt: '记一下今天喝了3杯水', expected: 'health.water_log' },
  { prompt: '跑步5公里打卡', expected: 'health.workout_log' },
  { prompt: '180元3个人AA', expected: 'util.aa_split' },
  { prompt: '10公里换算成英里', expected: 'util.unit_convert' },
  { prompt: '扫这个二维码', expected: 'util.qr_action' },
  { prompt: 'AirPods连接后播放音乐', expected: 'media.headphone_music' },
  { prompt: '耳机音乐控制', expected: 'media.headphone_music' },
  { prompt: '放一首歌', expected: 'media.headphone_music' },
  { prompt: '继续听播客', expected: 'media.headphone_music' },
  { prompt: '湖人勇士比分', expected: 'sports.live_companion' }
];

for (const item of routerCases) {
  const routed = resolveIntentPrefabIds(item.prompt);
  const retrieved = retrievePrefabs(item.prompt, 3).map((candidate) => candidate.prefabId);
  const primary = routed[0] ?? retrieved[0] ?? '<none>';
  const inTop3 = routed.includes(item.expected) || retrieved.includes(item.expected);
  if (item.ambiguous) {
    assert(inTop3, `[ambiguous] '${item.prompt}' expected ${item.expected} in top-3 (got routed=[${routed.join(',')}] retrieved=[${retrieved.join(',')}])`);
  } else {
    assert(primary === item.expected, `[primary] '${item.prompt}' expected ${item.expected} got ${primary}`);
  }
}

// ── #4 Specialized-sibling override (P0: sports normalization) ───────────────
console.log('\n[#4] Specialized-sibling override');

function makeCandidate(prefabId: string, score: number): PrefabCandidate {
  const def = registry.find((entry) => entry.prefabId === prefabId) ?? registry[registry.length - 1];
  return {
    prefabId: def.prefabId,
    intentId: def.intentId,
    title: def.title,
    description: def.description,
    score,
    facetScore: score,
    lexicalScore: score,
    embeddingScore: score,
    slotCoveragePrior: 0,
    matchedFacets: ['domain:sports', 'task:countdown'],
    domainTags: def.domainTags,
    taskTags: def.taskTags,
    uiIntentTags: def.uiIntentTags,
    dataNeeds: def.dataNeeds,
    requiredSlots: def.requiredSlots,
    optionalSlots: def.optionalSlots
  };
}

function makeItem(prefabId: string, selectedTool: ToolName, confidence: number): OrchestrationItem {
  const def = registry.find((entry) => entry.prefabId === prefabId) ?? registry[registry.length - 1];
  return {
    prefabId,
    intentId: def.intentId,
    role: 'primary',
    size: 'large',
    displayPriority: 1,
    layoutArea: 'main',
    slots: {},
    selectedTool,
    toolArgs: {},
    confidence,
    requiresConfirmation: false
  };
}

// Sports P0: model picked event.countdown_card, retriever top-1 is sports.watch_countdown.
{
  const candidates = [
    makeCandidate('sports.watch_countdown', 0.493),
    makeCandidate('event.countdown_card', 0.285),
    makeCandidate('time.countdown_card', 0.229)
  ];
  const result = repairSpecializedSiblingChoice(
    [makeItem('event.countdown_card', 'time.resolveCountdownTarget', 0.5)],
    candidates,
    '生成一个世界杯观赛卡片'
  );
  assert(result.repaired, 'sports prompt should promote sports.watch_countdown over event.countdown_card');
  assert(result.items[0].prefabId === 'sports.watch_countdown', `promoted primary should be sports.watch_countdown (got ${result.items[0].prefabId})`);
  assert(result.items[0].selectedTool === 'time.resolveCountdownTarget', `promoted tool should stay time.resolveCountdownTarget (got ${result.items[0].selectedTool})`);
}

// Negative: no domain facet in prompt -> no override (preserve model choice).
{
  const candidates = [
    makeCandidate('sports.watch_countdown', 0.493),
    makeCandidate('event.countdown_card', 0.285)
  ];
  const result = repairSpecializedSiblingChoice(
    [makeItem('event.countdown_card', 'time.resolveCountdownTarget', 0.5)],
    candidates,
    '生成一个通用倒计时卡片'
  );
  assert(!result.repaired, 'non-sports prompt should NOT trigger the sports override');
  assert(result.items[0].prefabId === 'event.countdown_card', 'primary should stay event.countdown_card without domain facet');
}

// Negative: model already picked the specialized top-1 -> no change.
{
  const candidates = [
    makeCandidate('sports.watch_countdown', 0.493),
    makeCandidate('event.countdown_card', 0.285)
  ];
  const result = repairSpecializedSiblingChoice(
    [makeItem('sports.watch_countdown', 'time.resolveCountdownTarget', 0.6)],
    candidates,
    '生成一个世界杯观赛卡片'
  );
  assert(!result.repaired, 'no override needed when model already chose specialized top-1');
}

// Negative: top-1 score below specialized threshold -> no override.
{
  const candidates = [
    makeCandidate('sports.watch_countdown', 0.20),
    makeCandidate('event.countdown_card', 0.19)
  ];
  const result = repairSpecializedSiblingChoice(
    [makeItem('event.countdown_card', 'time.resolveCountdownTarget', 0.4)],
    candidates,
    '生成一个世界杯观赛卡片'
  );
  assert(!result.repaired, 'low top-1 score should NOT trigger the sports override');
}

// Intent-rule regression: 生成一个世界杯观赛卡片 now routes explicitly.
{
  const routed = resolveIntentPrefabIds('生成一个世界杯观赛卡片');
  assert(routed[0] === 'sports.watch_countdown', `intent rule should route 世界杯观赛卡片 to sports.watch_countdown (got ${routed.join(',')})`);
}

// Shopping task-first suppression (P1): 耳机 + 值得买 should drop media.
{
  const routed = resolveIntentPrefabIds('帮我判断无线耳机值不值得买，预算1000元');
  assert(routed.includes('shopping.price_decision'), 'shopping should be present for 值得买 prompt');
  assert(!routed.includes('media.headphone_music'), 'media should be suppressed when only 耳机 entity + shopping task (got ' + routed.join(',') + ')');
}
// Legitimate shopping + media combo preserved when action verb present.
{
  const routed = resolveIntentPrefabIds('对比两款无线耳机并播放试听');
  assert(routed.includes('shopping.price_decision'), 'shopping should be present for 对比 prompt');
  assert(routed.includes('media.headphone_music'), 'media should be preserved when 播放试听 action verb present (got ' + routed.join(',') + ')');
}
// Pure media (no shopping) preserved.
{
  const routed = resolveIntentPrefabIds('AirPods连接后播放Blinding Lights');
  assert(routed.includes('media.headphone_music'), 'pure media prompt should keep media.headphone_music');
  assert(!routed.includes('shopping.price_decision'), 'pure media prompt should not pull in shopping');
}

// ── #5 Tool Executor ─────────────────────────────────────────────────────────
console.log('\n[#5] Tool executor');

interface ToolCase {
  tool: ToolName;
  prefabId: string;
  slots: Record<string, string>;
  expectStatus: string;
}
const toolCases: ToolCase[] = [
  { tool: 'weather.getForecast', prefabId: 'weather.action_advice', slots: { city: '上海' }, expectStatus: 'provider_missing' },
  { tool: 'time.prepareAlarm', prefabId: 'time.alarm_set', slots: { alarmTime: '07:00' }, expectStatus: 'confirmation_required' },
  { tool: 'time.startTimer', prefabId: 'time.timer_quick', slots: { duration: '25分钟' }, expectStatus: 'ready' },
  { tool: 'communication.prepareQuickReply', prefabId: 'comm.quick_reply_template', slots: { recipient: '客户' }, expectStatus: 'draft_only' },
  { tool: 'communication.prepareShareCard', prefabId: 'comm.share_card', slots: { recipient: '老婆' }, expectStatus: 'draft_only' },
  { tool: 'util.calculateAaSplit', prefabId: 'util.aa_split', slots: { totalAmount: '180', peopleCount: '3' }, expectStatus: 'ready' },
  { tool: 'util.convertUnit', prefabId: 'util.unit_convert', slots: { expression: '10公里换算成英里' }, expectStatus: 'ready' },
  { tool: 'util.prepareQrAction', prefabId: 'util.qr_action', slots: { qrTarget: '二维码' }, expectStatus: 'confirmation_required' }
];

for (const item of toolCases) {
  const result = executePrefabTool({ toolName: item.tool, prefabId: item.prefabId, slots: item.slots, toolArgs: {} });
  assert(result.status === item.expectStatus, `${item.tool} status expected ${item.expectStatus} got ${result.status}`);
  const summary = String(result.data.summary);
  assert(!summary.endsWith('prepared locally.'), `${item.tool} summary should be human-readable, not the generic fallback`);
}

// Deterministic utility calculations
const aa = executePrefabTool({ toolName: 'util.calculateAaSplit', prefabId: 'util.aa_split', slots: { totalAmount: '180', peopleCount: '3' }, toolArgs: {} });
approxEqual(Number((aa.data.result as { perPerson: number }).perPerson), 60, 'AA split 180/3 should be 60');

const conv = executePrefabTool({ toolName: 'util.convertUnit', prefabId: 'util.unit_convert', slots: { expression: '10公里换算成英里' }, toolArgs: {} });
const converted = (conv.data.result as { converted: string }).converted;
assert(converted?.includes('英里'), `unit convert should produce miles (got ${converted})`);

// ── Summary ──────────────────────────────────────────────────────────────────
console.log(`\nprefab-engine-tests: ${passed} passed, ${failed} failed`);
if (failures.length > 0) {
  console.log('\nFailures:');
  for (const message of failures) console.log(`  - ${message}`);
  process.exitCode = 1;
} else {
  console.log('ALL PASS');
}
