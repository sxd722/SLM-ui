import { runEvaluation } from '../src/evaluation/run-evaluation';

const input = process.argv[2] ?? 'data/examples.jsonl';
const outDir = process.argv[3] ?? 'reports';
const modelScore = process.argv.includes('--model-score') || process.env.A2UI_MODEL_SCORE === '1';

await runEvaluation({ input, outDir, modelScore });

