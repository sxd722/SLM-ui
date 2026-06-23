/**
 * CLI: analyze a batch model-screen run's records.jsonl.
 *
 * Outputs summary.json, summary.md, template-gap-candidates.jsonl, and
 * finetune-candidates.jsonl alongside the input run dir (or --out-dir).
 *
 * Usage:
 *   npm run model-screen:analyze -- --input reports/model-screen-runs/run-X/records.jsonl
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { analyzeModelScreenRecords, renderAnalysisMarkdown } from '../src/model-screen/model-screen-analyzer';
import type { ModelScreenRecord } from '../src/model-screen/model-screen-types';

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function main() {
  const input = arg('input');
  if (!input) {
    console.error('[model-screen-analyze] --input <records.jsonl> is required');
    process.exitCode = 1;
    return;
  }
  const inputPath = path.resolve(input);
  const inputDir = path.dirname(inputPath);
  const outDir = arg('out-dir') ?? inputDir;

  const lines = readFileSync(inputPath, 'utf8').split('\n').filter((l) => l.trim());
  const records: ModelScreenRecord[] = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line) as ModelScreenRecord);
    } catch {
      // skip malformed lines
    }
  }
  console.log(`[model-screen-analyze] parsed ${records.length} records from ${inputPath}`);

  const summary = analyzeModelScreenRecords(records);

  writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  writeFileSync(path.join(outDir, 'summary.md'), renderAnalysisMarkdown(summary), 'utf8');
  writeFileSync(
    path.join(outDir, 'template-gap-candidates.jsonl'),
    summary.templateGapCandidates.map((c) => JSON.stringify(c)).join('\n') + '\n',
    'utf8'
  );
  writeFileSync(
    path.join(outDir, 'finetune-candidates.jsonl'),
    summary.finetuneCandidates.map((c) => JSON.stringify(c)).join('\n') + '\n',
    'utf8'
  );

  const m = summary.metrics;
  console.log('=== summary ===');
  console.log(`  records=${m.total} qwenOk=${m.qwenSuccess} glmOk=${m.glmSuccess}`);
  console.log(`  primary agreement=${(m.primaryPrefabAgreementRate * 100).toFixed(1)}% tool agreement=${(m.selectedToolAgreementRate * 100).toFixed(1)}%`);
  console.log(`  topK contains GLM primary=${(m.topKContainsGlmPrimaryRate * 100).toFixed(1)}%`);
  console.log(`  qwen generic overuse=${(m.qwenGenericOveruseRate * 100).toFixed(1)}% missing template=${m.missingTemplateCandidateCount} human-needed=${m.humanLabelNeededCount}`);
  console.log(`  suggestions: ${summary.suggestions.length} (templateGap=${summary.templateGapCandidates.length}, finetune=${summary.finetuneCandidates.length})`);
  console.log(`  outputs: ${path.join(outDir, 'summary.json')}, summary.md, template-gap-candidates.jsonl, finetune-candidates.jsonl`);
}

main();
