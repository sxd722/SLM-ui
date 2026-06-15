import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { GenerationRequest, ModelProfile } from './types';

export async function loadPromptTemplates(
  systemPath = 'prompts/a2ui-system-prompt.md',
  repairPath = 'prompts/a2ui-repair-prompt.md'
): Promise<{ systemPrompt: string; repairTemplate: string }> {
  const systemPrompt = await readText(systemPath);
  const repairTemplate = await readText(repairPath);
  return { systemPrompt, repairTemplate };
}

export function buildUserPrompt(request: GenerationRequest, profile: ModelProfile): string {
  return [
    'User request:',
    JSON.stringify(
      {
        id: request.id,
        prompt: request.prompt,
        domainHint: request.domainHint ?? null,
        complexity: request.complexity ?? null,
        styleHint: request.styleHint ?? null,
        profile: request.profile ?? null
      },
      null,
      2
    ),
    '',
    'Return exactly one A2UI v0.1 JSON object with only these top-level keys: version, screen, startCard, state, cards.',
    'Do not include id, prompt, profile, generationProfile, markdown, or any extra keys.',
    'Top-level shape:',
    JSON.stringify(
      {
        version: '0.1',
        screen: 'domain.flow',
        startCard: 'card_id',
        state: {},
        cards: []
      },
      null,
      2
    )
  ].join('\n');
}

export function buildRepairPrompt(template: string, input: { intent: string; errors: string[]; json: string }): string {
  return template
    .replace(/{{intent}}/g, input.intent)
    .replace(/{{errors}}/g, input.errors.join('\n- '))
    .replace(/{{json}}/g, input.json);
}

function readText(filePath: string): Promise<string> {
  return readFile(path.resolve(process.cwd(), filePath), 'utf8');
}
