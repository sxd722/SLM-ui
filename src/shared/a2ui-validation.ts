import { z } from 'zod';
import type { A2UISpec } from './a2ui-types';

export const fieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  widget: z.enum(['text', 'number', 'date', 'select']),
  required: z.boolean().optional(),
  options: z.array(z.string()).optional()
});

export const actionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  kind: z.enum(['navigate', 'update_state', 'select_item', 'submit', 'reset']),
  target: z.string().optional(),
  state: z.record(z.unknown()).optional()
});

export const cardSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['form', 'summary', 'list', 'detail', 'confirm', 'success']),
  variant: z.string().optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  fields: z.array(fieldSchema).optional(),
  items: z.array(z.record(z.unknown())).optional(),
  actions: z.array(actionSchema).optional(),
  metadata: z.record(z.unknown()).optional()
});

export const a2uiSchema = z.object({
  version: z.literal('0.1'),
  screen: z.string().min(1),
  startCard: z.string().min(1),
  state: z.record(z.unknown()),
  cards: z.array(cardSchema).min(1)
});

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  graphReachable: boolean;
  submitReachable: boolean;
}

export function validateA2UI(input: unknown): ValidationResult {
  const parsed = a2uiSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      graphReachable: false,
      submitReachable: false
    };
  }

  const graph = validateGraph(parsed.data);
  return {
    valid: graph.errors.length === 0,
    errors: graph.errors,
    graphReachable: graph.graphReachable,
    submitReachable: graph.submitReachable
  };
}

function validateGraph(spec: A2UISpec): Omit<ValidationResult, 'valid'> {
  const errors: string[] = [];
  const ids = new Set(spec.cards.map((card) => card.id));
  const byId = new Map(spec.cards.map((card) => [card.id, card]));

  if (!ids.has(spec.startCard)) {
    errors.push(`startCard "${spec.startCard}" does not exist`);
  }

  for (const card of spec.cards) {
    for (const action of card.actions ?? []) {
      if (action.target && !ids.has(action.target)) {
        errors.push(`card "${card.id}" action "${action.id}" targets missing card "${action.target}"`);
      }
    }
  }

  const visited = new Set<string>();
  const queue = ids.has(spec.startCard) ? [spec.startCard] : [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const card = byId.get(id);
    for (const action of card?.actions ?? []) {
      if (action.target && ids.has(action.target)) {
        queue.push(action.target);
      }
    }
  }

  const graphReachable = spec.cards.every((card) => visited.has(card.id));
  if (!graphReachable) {
    errors.push('not all cards are reachable from startCard');
  }

  const submitReachable = spec.cards.some(
    (card) => visited.has(card.id) && (card.type === 'success' || card.actions?.some((action) => action.kind === 'submit'))
  );

  return { errors, graphReachable, submitReachable };
}

export function scoreA2UI(spec: unknown): number {
  const result = validateA2UI(spec);
  let score = 0;
  if (result.valid) score += 40;
  if (result.graphReachable) score += 30;
  if (result.submitReachable) score += 15;

  const parsed = a2uiSchema.safeParse(spec);
  if (parsed.success) {
    const hasActions = parsed.data.cards.some((card) => (card.actions?.length ?? 0) > 0);
    const hasInteractiveCard = parsed.data.cards.some((card) => ['form', 'list', 'confirm'].includes(card.type));
    if (hasActions) score += 10;
    if (hasInteractiveCard) score += 5;
  }

  return score;
}
