import path from 'node:path';
import fs from 'node:fs';
import { registry, toolRegistry, allowedToolsForPrefab, registryHealth } from '../src/prefab/prefab-engine';

interface Rule {
  id: string;
  regex: string;
  prefabId?: string;
  disambiguator?: { sportsRegex: string; sportsPrefabId: string; defaultPrefabId: string };
}

interface VocabEntry {
  tag: string;
  regex: string;
}

function readJson<T>(relativePath: string): T | undefined {
  const filePath = path.resolve(process.cwd(), relativePath);
  if (!fs.existsSync(filePath)) return undefined;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

let errors = 0;
let warnings = 0;

function fail(message: string): void {
  errors += 1;
  console.error(`  ✗ ${message}`);
}

function warn(message: string): void {
  warnings += 1;
  console.warn(`  ⚠ ${message}`);
}

console.log('prefab-lint: validating registry, tools, and intent rules\n');

const toolNames = new Set(toolRegistry.map((tool) => tool.name));
const validBundleIds = new Set(['single_card', 'card_with_confirm', 'dashboard_stack', 'timeline_flow', 'form_then_result']);

const health = registryHealth();
console.log(`[0/5] registry health: source=${health.registrySource} prefabs=${health.prefabCount} (${health.baseCount} base + ${health.additionsCount} additions) rules=${health.intentRuleCount} domains=${health.domainCount}`);
if (health.registrySource !== 'json') fail('registry is using hardcoded fallback — JSON registry files are missing or malformed');
for (const file of health.files) {
  if (file.source === 'missing') fail(`missing prefab data file: ${file.name}`);
  else if (file.source === 'error') fail(`failed to load ${file.name}: ${file.error}`);
}

console.log(`[1/5] registry: ${registry.length} prefabs`);

const seenPrefabIds = new Map<string, number>();
const seenIntentIds = new Map<string, number>();
registry.forEach((definition, index) => {
  const count = (seenPrefabIds.get(definition.prefabId) ?? 0) + 1;
  seenPrefabIds.set(definition.prefabId, count);
  if (count > 1) fail(`duplicate prefabId: ${definition.prefabId} (entry ${index})`);

  const intentCount = (seenIntentIds.get(definition.intentId) ?? 0) + 1;
  seenIntentIds.set(definition.intentId, intentCount);

  if (!definition.title) fail(`missing title: ${definition.prefabId}`);
  if (!definition.description) fail(`missing description: ${definition.prefabId}`);
  if (!validBundleIds.has(definition.bundleId)) fail(`invalid bundleId '${definition.bundleId}': ${definition.prefabId}`);
  if (definition.requiredSlots.length === 0 && !definition.prefabId.startsWith('generic.')) {
    warn(`no requiredSlots: ${definition.prefabId}`);
  }
  if (definition.examples.length === 0) warn(`no examples: ${definition.prefabId}`);
  if (definition.keywords.length === 0) warn(`no keywords: ${definition.prefabId}`);

  const allowedTools = allowedToolsForPrefab(definition.prefabId);
  if (allowedTools.length === 0) fail(`no allowed tools: ${definition.prefabId}`);
  for (const tool of allowedTools) {
    if (!toolNames.has(tool)) fail(`illegal tool '${tool}' for ${definition.prefabId}`);
  }

  if (definition.riskLevel === 'high') {
    const confirmTool = allowedTools.some((toolName: string) => {
      const tool = toolRegistry.find((item) => item.name === toolName);
      return tool?.requiresConfirmation;
    });
    if (!confirmTool) fail(`high-risk prefab without confirmation tool: ${definition.prefabId}`);
  }
});

console.log(`[2/5] tools: ${toolRegistry.length} registered`);
const seenToolNames = new Set<string>();
toolRegistry.forEach((tool) => {
  if (seenToolNames.has(tool.name)) fail(`duplicate tool: ${tool.name}`);
  seenToolNames.add(tool.name);
  if (tool.riskLevel === 'high' && !tool.requiresConfirmation) {
    fail(`high-risk tool without requiresConfirmation: ${tool.name}`);
  }
});

const rulesFile = readJson<{ rules: Rule[] }>('data/prefabs/intent-rules.json');
console.log(`[3/5] intent rules: ${rulesFile?.rules.length ?? 0} rules`);
if (rulesFile?.rules) {
  const registryIds = new Set(registry.map((definition) => definition.prefabId));
  const seenRuleIds = new Set<string>();
  rulesFile.rules.forEach((rule) => {
    if (seenRuleIds.has(rule.id)) fail(`duplicate intent rule id: ${rule.id}`);
    seenRuleIds.add(rule.id);
    try {
      new RegExp(rule.regex);
    } catch (error) {
      fail(`invalid regex in rule ${rule.id}: ${(error as Error).message}`);
    }
    const targetIds = rule.prefabId ? [rule.prefabId] : rule.disambiguator ? [rule.disambiguator.sportsPrefabId, rule.disambiguator.defaultPrefabId] : [];
    for (const targetId of targetIds) {
      if (!registryIds.has(targetId)) fail(`intent rule ${rule.id} references unknown prefabId: ${targetId}`);
    }
  });
} else {
  warn('data/prefabs/intent-rules.json not found; skipping rule validation');
}

const vocabFile = readJson<{ domains: VocabEntry[]; tasks: VocabEntry[]; uiIntents: VocabEntry[] }>('data/prefabs/domain-vocab.json');
console.log(`[4/5] domain vocab: ${vocabFile?.domains.length ?? 0} domains, ${vocabFile?.tasks.length ?? 0} tasks`);
if (vocabFile) {
  const vocabGroups: Record<string, VocabEntry[]> = vocabFile as unknown as Record<string, VocabEntry[]>;
  ['domains', 'tasks', 'uiIntents'].forEach((group) => {
    const entries = vocabGroups[group] ?? [];
    const seenTags = new Set<string>();
    entries.forEach((entry) => {
      if (seenTags.has(entry.tag)) fail(`duplicate ${group} tag: ${entry.tag}`);
      seenTags.add(entry.tag);
      try {
        new RegExp(entry.regex);
      } catch (error) {
        fail(`invalid regex in ${group}.${entry.tag}: ${(error as Error).message}`);
      }
    });
  });
} else {
  warn('data/prefabs/domain-vocab.json not found; skipping vocab validation');
}

const additionsFile = readJson<{ prefabs: Array<{ prefabId: string }> }>('data/prefabs/registry-additions.json');
if (additionsFile?.prefabs) {
  const baseCount = registry.length - additionsFile.prefabs.length;
  console.log(`\n  registry composition: ${baseCount} base + ${additionsFile.prefabs.length} JSON additions`);
}

const registryIds = new Set(registry.map((definition) => definition.prefabId));
const validUiPatternIds = new Set([
  'single_status', 'multi_step_timeline', 'form_collect', 'dashboard_summary',
  'comparison_matrix', 'decision_support', 'draft_confirm', 'monitoring_panel',
  'itinerary_flow', 'mixed_stack'
]);
const patternMap = readJson<{ patternByPrefab: Record<string, string>; patternByBundle: Record<string, string> }>('data/prefabs/prefab-to-pattern.json');
console.log(`\n[5/5] prefab->pattern map: ${patternMap?.patternByPrefab ? Object.keys(patternMap.patternByPrefab).length : 0} entries`);
if (patternMap?.patternByPrefab) {
  for (const [prefabId, patternId] of Object.entries(patternMap.patternByPrefab)) {
    if (!registryIds.has(prefabId)) fail(`patternByPrefab references unknown prefabId: ${prefabId}`);
    if (!validUiPatternIds.has(patternId)) fail(`patternByPrefab[${prefabId}] = unknown UIPatternId: ${patternId}`);
  }
  const missingMapping = registry.filter((definition) => !definition.prefabId.startsWith('generic.') && !patternMap.patternByPrefab[definition.prefabId]);
  missingMapping.forEach((definition) => warn(`no UIPatternId mapping for ${definition.prefabId}`));
} else {
  warn('data/prefabs/prefab-to-pattern.json not found; skipping pattern map validation');
}

const renderCoverage = registry.filter((definition) => definition.renderConfig).length;
console.log(`\n  renderConfig coverage: ${renderCoverage}/${registry.length} prefabs`);
const missingRender = registry.filter((definition) => !definition.renderConfig);
missingRender.forEach((definition) => warn(`no renderConfig: ${definition.prefabId}`));

console.log(`\nprefab-lint: ${errors} error(s), ${warnings} warning(s)`);
if (errors > 0) process.exitCode = 1;
