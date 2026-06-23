import { intentFrameSchema, type IntentFrame, type KnownCapabilityFieldId } from './types';

type InputIntentFrame = Partial<
  Omit<IntentFrame, 'version' | 'entities' | 'explicitDimensions'> & {
    entities: Array<string | Partial<IntentFrame['entities'][number]>>;
    explicitDimensions: string[];
  }
>;

const dimensionMatchers: Array<{ fieldId: KnownCapabilityFieldId; regex: RegExp }> = [
  { fieldId: 'price', regex: /(价格|价钱|预算)/i },
  { fieldId: 'memory', regex: /(内存|显存)/i },
  { fieldId: 'power', regex: /(功耗|耗电)/i },
  { fieldId: 'compute', regex: /(算力|性能|吞吐)/i },
  { fieldId: 'memory_bandwidth', regex: /(带宽|内存带宽)/i },
  { fieldId: 'portability', regex: /(便携|便携性|移动性)/i }
];

const knownProductMentions = ['Mac Studio', 'DGX Spark', 'AI Max'];

export function normalizeIntentFrame(input: InputIntentFrame, prompt: string): IntentFrame {
  const taskId = normalizeTaskId(input.taskId, prompt);
  const entities = normalizeEntities(input.entities ?? [], prompt);
  const explicitDimensions = normalizeExplicitDimensions(input.explicitDimensions ?? [], prompt);

  return intentFrameSchema.parse({
    version: 'intent-frame.0.1',
    taskId,
    entities,
    userGoals: Array.isArray(input.userGoals) ? input.userGoals.filter(isNonEmptyString) : [],
    explicitDimensions,
    constraints: isRecord(input.constraints) ? stringRecord(input.constraints) : {}
  });
}

function normalizeTaskId(taskId: unknown, prompt: string): string {
  if (typeof taskId === 'string' && taskId.trim()) {
    return taskId;
  }

  if (/(播放|音乐|歌曲|试听)/.test(prompt)) return 'media.playback';
  if (/(比较|对比|哪台|哪款)/.test(prompt)) return 'product.compare';
  return 'generic.query';
}

function normalizeEntities(inputEntities: Array<string | Partial<IntentFrame['entities'][number]>>, prompt: string) {
  const entities = new Map<string, IntentFrame['entities'][number]>();

  for (const item of inputEntities) {
    if (typeof item === 'string' && item.trim()) {
      entities.set(item.trim(), { mention: item.trim(), confidence: 0.9 });
      continue;
    }

    if (item && typeof item === 'object' && typeof item.mention === 'string' && item.mention.trim()) {
      entities.set(item.mention.trim(), {
        mention: item.mention.trim(),
        canonicalId: typeof item.canonicalId === 'string' ? item.canonicalId : undefined,
        entityType: typeof item.entityType === 'string' ? item.entityType : undefined,
        confidence: typeof item.confidence === 'number' ? item.confidence : 0.9
      });
    }
  }

  for (const mention of knownProductMentions) {
    if (prompt.includes(mention) && !entities.has(mention)) {
      entities.set(mention, { mention, confidence: 0.88 });
    }
  }

  return [...entities.values()];
}

function normalizeExplicitDimensions(inputDimensions: string[], prompt: string): KnownCapabilityFieldId[] {
  const selected = new Set<KnownCapabilityFieldId>();

  for (const item of inputDimensions) {
    const normalized = normalizeDimension(item);
    if (normalized) selected.add(normalized);
  }

  for (const matcher of dimensionMatchers) {
    if (matcher.regex.test(prompt)) selected.add(matcher.fieldId);
  }

  return [...selected];
}

function normalizeDimension(input: string): KnownCapabilityFieldId | undefined {
  const hit = dimensionMatchers.find((item) => item.regex.test(input));
  return hit?.fieldId;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return Boolean(input) && typeof input === 'object' && !Array.isArray(input);
}

function stringRecord(input: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(input).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0)
  );
}

function isNonEmptyString(input: unknown): input is string {
  return typeof input === 'string' && input.trim().length > 0;
}
