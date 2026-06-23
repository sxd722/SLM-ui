/**
 * CLI: export training samples from a batch run's records.jsonl.
 *
 * Produces a JSONL of teacher_sft / preference_pair / hard_negative samples
 * suitable for on-device model SFT/DPO. Filters out any sample that fails the
 * clean-content check (no secrets, no UI code, no external facts).
 *
 * Usage:
 *   npm run model-screen:export-training -- --input reports/model-screen-runs/run-X/records.jsonl --out data/training/qwen-orchestrator-sft.jsonl
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { buildTrainingSamples, sampleIsClean } from '../src/model-screen/model-screen-export-training';
import type { ModelScreenRecord } from '../src/model-screen/model-screen-types';

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function main() {
  const input = arg('input');
  if (!input) {
    console.error('[model-screen-export-training] --input <records.jsonl> is required');
    process.exitCode = 1;
    return;
  }
  const out = arg('out') ?? 'data/training/qwen-orchestrator-sft.jsonl';

  const lines = readFileSync(path.resolve(input), 'utf8').split('\n').filter((l) => l.trim());
  const records: ModelScreenRecord[] = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line) as ModelScreenRecord);
    } catch {
      // skip malformed
    }
  }

  const all = buildTrainingSamples(records);
  // Defense-in-depth: drop any sample that fails the clean-content check.
  const clean = all.filter(sampleIsClean);

  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  writeFileSync(path.resolve(out), clean.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8');

  const byType: Record<string, number> = {};
  for (const s of clean) byType[s.type] = (byType[s.type] ?? 0) + 1;
  console.log(`[model-screen-export-training] records=${records.length} samples=${clean.length} dropped=${all.length - clean.length}`);
  console.log(`  by type: ${JSON.stringify(byType)}`);
  console.log(`  written: ${path.resolve(out)}`);
}

main();
