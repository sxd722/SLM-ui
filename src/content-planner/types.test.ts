import { describe, expect, it } from 'vitest';
import {
  capabilityFieldSchema,
  contentPlanSchema,
  intentFrameSchema,
  knownCapabilityFieldIds
} from './types';

describe('content planner schemas', () => {
  it('accepts a valid intent frame', () => {
    const validIntentFrame = {
      version: 'intent-frame.0.1',
      taskId: 'product.compare',
      entities: [
        {
          mention: 'Mac Studio',
          canonicalId: 'local-product:mac-studio',
          entityType: 'ai_workstation',
          confidence: 0.98
        }
      ],
      userGoals: ['local_ai'],
      explicitDimensions: ['price', 'memory'],
      constraints: { budget: '30000' }
    };

    expect(intentFrameSchema.parse(validIntentFrame)).toEqual(validIntentFrame);
  });

  it('accepts a valid capability field from the known field catalog', () => {
    const validField = {
      fieldId: 'memory_bandwidth',
      label: '内存带宽',
      aliases: ['带宽', '内存带宽'],
      valueType: 'number',
      unit: 'GB/s',
      semanticTags: ['memory', 'bandwidth'],
      importance: { 'product.compare': 0.9 },
      availability: 'available'
    };

    expect(capabilityFieldSchema.parse(validField)).toEqual(validField);
    expect(knownCapabilityFieldIds).toContain('memory_bandwidth');
  });

  it('rejects invalid content plan shapes', () => {
    expect(() =>
      contentPlanSchema.parse({
        version: 'prefab-content.0.1',
        prefabId: 'shopping.price_decision',
        taskId: 'product.compare',
        subjects: [
          { id: 'local-product:mac-studio', label: 'Mac Studio', providerId: 'local-product-catalog' }
        ],
        selectedFields: [{ fieldId: 'invented_field', displayLabel: '编造字段', role: 'primary', reasonCode: 'made_up' }],
        dataRequests: [
          {
            providerId: 'local-product-catalog',
            subjectIds: ['local-product:mac-studio'],
            fieldIds: ['invented_field']
          }
        ],
        confidence: 0.8,
        planner: 'local-rules',
        missing: []
      })
    ).toThrow();

    expect(() =>
      contentPlanSchema.parse({
        version: 'prefab-content.0.1',
        prefabId: 'shopping.price_decision',
        taskId: 'product.compare',
        subjects: [],
        selectedFields: [{ fieldId: 'price', displayLabel: '价格', role: 'primary', reasonCode: 'explicit_dimension' }],
        dataRequests: [
          {
            providerId: 'local-product-catalog',
            subjectIds: [],
            fieldIds: ['price']
          }
        ],
        confidence: 0.8,
        planner: 'local-rules',
        missing: []
      })
    ).toThrow();

    expect(() =>
      contentPlanSchema.parse({
        version: 'prefab-content.0.1',
        prefabId: 'shopping.price_decision',
        taskId: 'product.compare',
        subjects: [
          { id: 'local-product:mac-studio', label: 'Mac Studio', providerId: 'local-product-catalog' }
        ],
        selectedFields: [
          { fieldId: 'price', displayLabel: '价格', role: 'primary', reasonCode: 'explicit_dimension' },
          { fieldId: 'price', displayLabel: '价格', role: 'secondary', reasonCode: 'duplicate' }
        ],
        dataRequests: [
          {
            providerId: 'local-product-catalog',
            subjectIds: ['local-product:mac-studio'],
            fieldIds: ['price']
          }
        ],
        confidence: 0.8,
        planner: 'local-rules',
        missing: []
      })
    ).toThrow();

    expect(() =>
      contentPlanSchema.parse({
        version: 'prefab-content.0.1',
        prefabId: 'shopping.price_decision',
        taskId: 'product.compare',
        subjects: [
          { id: 'local-product:mac-studio', label: 'Mac Studio', providerId: 'local-product-catalog' }
        ],
        selectedFields: [{ fieldId: 'price', displayLabel: '价格', role: 'primary', reasonCode: 'explicit_dimension' }],
        dataRequests: [
          {
            providerId: 'local-product-catalog',
            subjectIds: ['local-product:mac-studio'],
            fieldIds: ['price']
          }
        ],
        confidence: 1.1,
        planner: 'local-rules',
        missing: []
      })
    ).toThrow();
  });
});
