import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { A2UICase } from '../shared/a2ui-types';
import type { ValidationResult } from '../shared/a2ui-validation';

export interface ModelScore {
  score: number;
  dimensions: {
    intent_alignment: number;
    task_completeness: number;
    interaction_quality: number;
    information_architecture: number;
    render_readiness: number;
  };
  pass: boolean;
  severity: 'pass' | 'minor' | 'major' | 'blocker';
  rationale: string[];
  fixes: string[];
}

export interface ScoreContext {
  deterministic: ValidationResult & {
    renderSuccess?: boolean;
    renderError?: string;
    deterministicScore?: number;
  };
}

export interface ModelScoringOptions {
  skillPath?: string;
  fewshotsPath?: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  dryRun?: boolean;
}

export async function scoreWithModel(
  item: A2UICase,
  context: ScoreContext,
  options: ModelScoringOptions = {}
): Promise<ModelScore | null> {
  const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY;
  if (options.dryRun || !apiKey) {
    return null;
  }

  const model = options.model ?? process.env.A2UI_SCORING_MODEL ?? process.env.OPENAI_MODEL ?? 'gpt-4.1-mini';
  const baseUrl = options.baseUrl ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1';
  const messages = await buildScoringMessages(item, context, options);

  const response = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages
    })
  });

  if (!response.ok) {
    throw new Error(`model scoring failed: ${response.status} ${await response.text()}`);
  }

  const json = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = json.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('model scoring response did not include content');
  }

  return normalizeModelScore(JSON.parse(content));
}

export async function buildScoringPrompt(
  item: A2UICase,
  context: ScoreContext,
  options: ModelScoringOptions = {}
): Promise<string> {
  const messages = await buildScoringMessages(item, context, options);
  return messages.map((message) => `${message.role.toUpperCase()}:\n${message.content}`).join('\n\n');
}

async function buildScoringMessages(item: A2UICase, context: ScoreContext, options: ModelScoringOptions) {
  const skill = await readFile(options.skillPath ?? path.join('skills', 'a2ui-scoring', 'SKILL.md'), 'utf8');
  const fewshots = await readOptional(options.fewshotsPath ?? path.join('skills', 'a2ui-scoring', 'references', 'fewshots.jsonl'));

  return [
    {
      role: 'system',
      content: `${skill}\n\nReturn strict JSON only.`
    },
    {
      role: 'user',
      content: JSON.stringify(
        {
          fewshots: fewshots
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => JSON.parse(line)),
          case: {
            id: item.id,
            intent: item.intent,
            deterministic: context.deterministic,
            a2ui: item.a2ui
          }
        },
        null,
        2
      )
    }
  ];
}

async function readOptional(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return '';
  }
}

function normalizeModelScore(input: unknown): ModelScore {
  const value = input as Partial<ModelScore>;
  const dimensions = value.dimensions ?? {
    intent_alignment: 0,
    task_completeness: 0,
    interaction_quality: 0,
    information_architecture: 0,
    render_readiness: 0
  };

  const score =
    typeof value.score === 'number'
      ? clamp(value.score, 0, 100)
      : clamp(
          dimensions.intent_alignment +
            dimensions.task_completeness +
            dimensions.interaction_quality +
            dimensions.information_architecture +
            dimensions.render_readiness,
          0,
          100
        );

  return {
    score,
    dimensions: {
      intent_alignment: clamp(dimensions.intent_alignment ?? 0, 0, 25),
      task_completeness: clamp(dimensions.task_completeness ?? 0, 0, 25),
      interaction_quality: clamp(dimensions.interaction_quality ?? 0, 0, 20),
      information_architecture: clamp(dimensions.information_architecture ?? 0, 0, 15),
      render_readiness: clamp(dimensions.render_readiness ?? 0, 0, 15)
    },
    pass: Boolean(value.pass ?? score >= 85),
    severity: value.severity ?? severityFromScore(score),
    rationale: Array.isArray(value.rationale) ? value.rationale.map(String) : [],
    fixes: Array.isArray(value.fixes) ? value.fixes.map(String) : []
  };
}

function severityFromScore(score: number): ModelScore['severity'] {
  if (score >= 85) return 'pass';
  if (score >= 70) return 'minor';
  if (score >= 50) return 'major';
  return 'blocker';
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

