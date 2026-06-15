import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { generateA2UI, generateA2UIBatch, readPromptBatch } from '../src/inference/generator';

const input = readArg('--input') ?? process.argv[2] ?? 'data/annotation-seed-20.jsonl';
const output = readArg('--output') ?? process.argv[3] ?? 'data/generated/a2ui.jsonl';
const profile = readArg('--profile');
const config = readArg('--config');
const repairAttempts = Number(readArg('--repair-attempts') ?? '1');
const singlePrompt = readArg('--prompt');

if (singlePrompt) {
  const result = await generateA2UI(
    {
      id: readArg('--id') ?? 'prompt.single',
      prompt: singlePrompt,
      domainHint: readArg('--domain'),
      complexity: parseComplexity(readArg('--complexity')),
      styleHint: readArg('--style'),
      profile
    },
    { configPath: config, repairAttempts }
  );
  if (readArg('--output')) {
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify(result) + '\n', 'utf8');
  }
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

const requests = await readPromptBatch(input);
const results = await generateA2UIBatch(
  requests.map((request) => ({
    ...request,
    profile: profile ?? request.profile
  })),
  { configPath: config, repairAttempts, outputPath: output }
);

await mkdir(path.dirname(output), { recursive: true });
await writeFile(path.join(path.dirname(output), 'generation-summary.json'), JSON.stringify(summarize(results), null, 2), 'utf8');
console.log(`generated ${results.length} cases`);
console.log(`wrote ${output}`);

function summarize(results: Array<{ generationError?: string; validation?: { valid: boolean } }>) {
  const generated = results.length;
  const valid = results.filter((item) => item.validation?.valid).length;
  const failed = results.filter((item) => item.generationError).length;
  return {
    generated,
    valid,
    failed
  };
}

function readArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

function parseComplexity(value?: string): 'simple' | 'medium' | 'complex' | undefined {
  if (value === 'simple' || value === 'medium' || value === 'complex') {
    return value;
  }
  return undefined;
}
