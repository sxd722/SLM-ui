import { z } from 'zod';

export const knownCapabilityFieldIds = [
  'price',
  'compute',
  'memory',
  'memory_bandwidth',
  'power',
  'portability',
  'precipitation',
  'wind',
  'feels_like',
  'event',
  'target_time',
  'participants',
  'reminder_status',
  'duration',
  'allowed_callers',
  'confirmation_status'
] as const;

export type KnownCapabilityFieldId = (typeof knownCapabilityFieldIds)[number];

const knownCapabilityFieldIdSchema = z.enum(knownCapabilityFieldIds);
const confidenceSchema = z.number().min(0).max(1);

export const intentEntitySchema = z.object({
  mention: z.string().min(1),
  canonicalId: z.string().min(1).optional(),
  entityType: z.string().min(1).optional(),
  confidence: confidenceSchema
});

export const intentFrameSchema = z.object({
  version: z.literal('intent-frame.0.1'),
  taskId: z.string().min(1),
  entities: z.array(intentEntitySchema),
  userGoals: z.array(z.string().min(1)),
  explicitDimensions: z.array(knownCapabilityFieldIdSchema),
  constraints: z.record(z.string(), z.string())
});

export const capabilityFieldSchema = z.object({
  fieldId: knownCapabilityFieldIdSchema,
  label: z.string().min(1),
  aliases: z.array(z.string().min(1)).min(1),
  valueType: z.enum(['number', 'text', 'enum']),
  unit: z.string().min(1).optional(),
  semanticTags: z.array(z.string().min(1)).min(1),
  importance: z.record(z.string(), z.number().min(0).max(1)),
  availability: z.enum(['available', 'partial', 'missing'])
});

const contentPlanSubjectSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  providerId: z.string().min(1)
});

const selectedFieldSchema = z.object({
  fieldId: knownCapabilityFieldIdSchema,
  displayLabel: z.string().min(1),
  role: z.enum(['identity', 'primary', 'secondary', 'constraint', 'status']),
  reasonCode: z.string().min(1)
});

const dataRequestSchema = z.object({
  providerId: z.string().min(1),
  subjectIds: z.array(z.string().min(1)).min(1),
  fieldIds: z.array(knownCapabilityFieldIdSchema).min(1)
});

export const contentPlanSchema = z
  .object({
    version: z.literal('prefab-content.0.1'),
    prefabId: z.string().min(1),
    taskId: z.string().min(1),
    subjects: z.array(contentPlanSubjectSchema).min(1),
    selectedFields: z.array(selectedFieldSchema).min(1),
    dataRequests: z.array(dataRequestSchema).min(1),
    confidence: confidenceSchema,
    planner: z.enum(['local-rules', 'glm-fallback']),
    missing: z.array(z.string().min(1))
  })
  .superRefine((value, ctx) => {
    const fieldIds = value.selectedFields.map((item) => item.fieldId);
    if (new Set(fieldIds).size !== fieldIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'selectedFields must not contain duplicate field IDs',
        path: ['selectedFields']
      });
    }
  });

export const entityResolutionSchema = z.object({
  mention: z.string().min(1),
  canonicalId: z.string().min(1),
  providerId: z.string().min(1),
  entityType: z.string().min(1),
  confidence: confidenceSchema
});

export const contentDataRequestSchema = z.object({
  providerId: z.string().min(1),
  subjectIds: z.array(z.string().min(1)).min(1),
  fieldIds: z.array(knownCapabilityFieldIdSchema).min(1)
});

export const contentDatasetSchema = z.object({
  providerId: z.string().min(1),
  simulation: z.literal(true),
  sourceTimestamp: z.string().datetime(),
  rows: z.array(
    z.object({
      subjectId: z.string().min(1),
      values: z.record(knownCapabilityFieldIdSchema, z.union([z.number(), z.string(), z.null()]))
    })
  )
});

export type IntentFrame = z.infer<typeof intentFrameSchema>;
export type CapabilityField = z.infer<typeof capabilityFieldSchema>;
export type PrefabContentPlan = z.infer<typeof contentPlanSchema>;
export type EntityResolution = z.infer<typeof entityResolutionSchema>;
export type ContentDataRequest = z.infer<typeof contentDataRequestSchema>;
export type ContentDataset = z.infer<typeof contentDatasetSchema>;

export interface AppFunctionProvider {
  providerId: string;
  supports(entityType: string, taskId: string): boolean;
  resolveEntities(mentions: string[]): Promise<EntityResolution[]>;
  getCapabilities(entityType: string, taskId: string): Promise<CapabilityField[]>;
  fetchData(request: ContentDataRequest): Promise<ContentDataset>;
}
