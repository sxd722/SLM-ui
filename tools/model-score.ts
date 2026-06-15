import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readJsonlCases } from './jsonl';
import { buildScoringPrompt, scoreWithModel } from '../src/scoring/model-scorer';
import { scoreA2UI, validateA2UI } from '../src/shared/a2ui-validation';

const input = process.argv[2] ?? 'data/examples.jsonl';
const outDir = process.argv[3] ?? 'reports/model-score';
const dryRun = process.argv.includes('--dry-run') || !process.env.OPENAI_API_KEY;
const promptDir = path.join(outDir, 'prompts');
const cases = await readJsonlCases(input);

await mkdir(outDir, { recursive: true });
await mkdir(promptDir, { recursive: true });

const rows = [];
for (const item of cases) {
  const validation = validateA2UI(item.a2ui);
  const context = {
    deterministic: {
      ...validation,
      deterministicScore: scoreA2UI(item.a2ui)
    }
  };

  const prompt = await buildScoringPrompt(item, context);
  await writeFile(path.join(promptDir, `${safeName(item.id)}.txt`), prompt, 'utf8');

  const modelScore = await scoreWithModel(item, context, { dryRun });
  rows.push({
    id: item.id,
    intent: item.intent,
    deterministicScore: context.deterministic.deterministicScore,
    modelScore: modelScore?.score ?? null,
    severity: modelScore?.severity ?? 'dry_run',
    pass: modelScore?.pass ?? null,
    dimensions: modelScore?.dimensions ?? null,
    rationale: modelScore?.rationale ?? [],
    fixes: modelScore?.fixes ?? [],
    prompt: path.join(promptDir, `${safeName(item.id)}.txt`)
  });
}

await writeFile(path.join(outDir, 'model-scores.json'), JSON.stringify(rows, null, 2), 'utf8');
console.log(`processed ${rows.length} cases`);
console.log(dryRun ? 'dry run: wrote prompts only' : 'model scoring complete');
console.log(`wrote ${path.join(outDir, 'model-scores.json')}`);

function safeName(value: string): string {
  return value.replace(/[^a-z0-9._-]/gi, '_');
}

