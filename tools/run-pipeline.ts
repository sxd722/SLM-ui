import path from 'node:path';
import { build } from 'vite';
import { generateA2UIBatch, readPromptBatch } from '../src/inference/generator';
import { runEvaluation } from '../src/evaluation/run-evaluation';

const input = readArg('--input') ?? process.argv[2] ?? 'data/annotation-seed-20.jsonl';
const outDir = readArg('--out-dir') ?? process.argv[3] ?? 'reports/generated-runs/default';
const profile = readArg('--profile');
const config = readArg('--config');
const repairAttempts = Number(readArg('--repair-attempts') ?? '1');
const modelScore = process.argv.includes('--model-score') || process.env.A2UI_MODEL_SCORE === '1';

const requests = await readPromptBatch(input);
const generatedPath = path.join(outDir, 'generated.jsonl');
await generateA2UIBatch(
  requests.map((request) => ({
    ...request,
    profile: profile ?? request.profile
  })),
  {
    configPath: config,
    repairAttempts,
    outputPath: generatedPath
  }
);

await build();
await runEvaluation({
  input: generatedPath,
  outDir: path.join(outDir, 'evaluation'),
  modelScore
});

console.log(`pipeline complete: ${outDir}`);

function readArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}
