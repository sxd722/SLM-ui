import type {
  AppFunctionProvider,
  CapabilityField,
  ContentDataRequest,
  ContentDataset,
  EntityResolution,
  KnownCapabilityFieldId
} from './types';

type ProductRecord = {
  canonicalId: string;
  label: string;
  aliases: string[];
  entityType: 'ai_workstation';
  values: Record<KnownCapabilityFieldId, number | string | null>;
};

const PRODUCTS: ProductRecord[] = [
  {
    canonicalId: 'local-product:mac-studio',
    label: 'Mac Studio',
    aliases: ['mac studio', 'Mac Studio'],
    entityType: 'ai_workstation',
    values: {
      price: 19999,
      compute: 'SIM-M3-ULTRA',
      memory: 128,
      memory_bandwidth: 800,
      power: 370,
      portability: 'desktop_only',
      precipitation: null,
      wind: null,
      feels_like: null,
      event: null,
      target_time: null,
      participants: null,
      reminder_status: null,
      duration: null,
      allowed_callers: null,
      confirmation_status: null
    }
  },
  {
    canonicalId: 'local-product:dgx-spark',
    label: 'DGX Spark',
    aliases: ['dgx spark', 'DGX Spark'],
    entityType: 'ai_workstation',
    values: {
      price: 29999,
      compute: 'SIM-BLACKWELL-SPARK',
      memory: 128,
      memory_bandwidth: 1024,
      power: 450,
      portability: 'desktop_only',
      precipitation: null,
      wind: null,
      feels_like: null,
      event: null,
      target_time: null,
      participants: null,
      reminder_status: null,
      duration: null,
      allowed_callers: null,
      confirmation_status: null
    }
  },
  {
    canonicalId: 'local-product:ai-max',
    label: 'AI Max',
    aliases: ['ai max', 'AI Max'],
    entityType: 'ai_workstation',
    values: {
      price: 25999,
      compute: 'SIM-AI-MAX',
      memory: 96,
      memory_bandwidth: 768,
      power: 320,
      portability: 'transportable',
      precipitation: null,
      wind: null,
      feels_like: null,
      event: null,
      target_time: null,
      participants: null,
      reminder_status: null,
      duration: null,
      allowed_callers: null,
      confirmation_status: null
    }
  }
];

const PRODUCT_FIELDS: CapabilityField[] = [
  field('price', '价格', ['价格', '价钱'], 'number', ['cost', 'budget'], { 'product.compare': 1 }, 'available', 'CNY'),
  field('compute', '算力', ['算力', '性能'], 'text', ['compute', 'throughput'], { 'product.compare': 0.95 }, 'available'),
  field('memory', '内存', ['内存', '显存'], 'number', ['memory', 'capacity'], { 'product.compare': 0.92 }, 'available', 'GB'),
  field(
    'memory_bandwidth',
    '内存带宽',
    ['带宽', '内存带宽'],
    'number',
    ['memory', 'bandwidth'],
    { 'product.compare': 0.9 },
    'available',
    'GB/s'
  ),
  field('power', '功耗', ['功耗', '电源'], 'number', ['power', 'energy'], { 'product.compare': 0.75 }, 'available', 'W'),
  field(
    'portability',
    '便携性',
    ['便携', '便携性'],
    'enum',
    ['mobility', 'form_factor'],
    { 'product.compare': 0.7 },
    'available'
  )
];

function field(
  fieldId: CapabilityField['fieldId'],
  label: string,
  aliases: string[],
  valueType: CapabilityField['valueType'],
  semanticTags: string[],
  importance: Record<string, number>,
  availability: CapabilityField['availability'],
  unit?: string
): CapabilityField {
  return { fieldId, label, aliases, valueType, unit, semanticTags, importance, availability };
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

export function createLocalProductProvider(): AppFunctionProvider {
  return {
    providerId: 'local-product-catalog',
    supports(entityType, taskId) {
      return entityType === 'ai_workstation' && taskId === 'product.compare';
    },
    async resolveEntities(mentions) {
      const resolutions: EntityResolution[] = [];

      for (const mention of mentions) {
        const matched = PRODUCTS.find((product) => product.aliases.some((alias) => normalize(alias) === normalize(mention)));
        if (!matched) {
          continue;
        }

        resolutions.push({
          mention,
          canonicalId: matched.canonicalId,
          providerId: 'local-product-catalog',
          entityType: matched.entityType,
          confidence: 0.99
        });
      }

      return resolutions;
    },
    async getCapabilities() {
      return PRODUCT_FIELDS;
    },
    async fetchData(request: ContentDataRequest): Promise<ContentDataset> {
      return {
        providerId: 'local-product-catalog',
        simulation: true,
        sourceTimestamp: new Date().toISOString(),
        rows: request.subjectIds.map((subjectId) => {
          const product = PRODUCTS.find((item) => item.canonicalId === subjectId);
          if (!product) {
            return { subjectId, values: {} };
          }

          const values = Object.fromEntries(
            request.fieldIds.map((fieldId) => [fieldId, product.values[fieldId] ?? null])
          );

          return {
            subjectId,
            values
          };
        })
      };
    }
  };
}
