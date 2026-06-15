import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readJsonlCases } from './jsonl';

interface HumanLabel {
  caseId: string;
  annotator: string;
  usable: boolean;
  score: number;
  dimensions: Record<string, number>;
  severity: string;
  rationale: string[];
  fixes: string[];
}

const labelsPath = process.argv[2] ?? 'data/annotations/human-labels.example.jsonl';
const casesPath = process.argv[3] ?? 'data/eval-cases.jsonl';
const outPath = process.argv[4] ?? path.join('skills', 'a2ui-scoring', 'references', 'fewshots.jsonl');

const labels = (await readJsonlCases(labelsPath)) as unknown as HumanLabel[];
const cases = await readJsonlCases(casesPath);
const byCase = new Map(cases.map((item) => [item.id, item]));
const selected = labels
  .filter((label) => byCase.has(label.caseId))
  .sort((a, b) => a.score - b.score)
  .map((label) => {
    const item = byCase.get(label.caseId)!;
    return {
      intent: item.intent,
      a2uiSummary: summarizeA2UI(item.a2ui),
      score: label.score,
      dimensions: label.dimensions,
      pass: label.usable && label.score >= 85,
      severity: label.severity,
      rationale: label.rationale,
      fixes: label.fixes
    };
  });

await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, selected.map((item) => JSON.stringify(item)).join('\n') + '\n', 'utf8');
console.log(`wrote ${selected.length} fewshots to ${outPath}`);

function summarizeA2UI(spec: { cards: Array<{ id: string; type: string; actions?: Array<{ target?: string }> }> }): string {
  return spec.cards
    .map((card) => {
      const targets = (card.actions ?? []).map((action) => action.target).filter(Boolean);
      return targets.length > 0 ? `${card.id}:${card.type}->${targets.join('|')}` : `${card.id}:${card.type}`;
    })
    .join(', ');
}

