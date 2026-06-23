import fs from 'node:fs';
import path from 'node:path';
import { retrievePrefabs, resolveIntentPrefabIds, analyzeQueryFacets } from '../src/prefab/prefab-engine';

interface RoutingCase {
  prompt: string;
  expectedPrefabId: string;
  category?: string;
  note?: string;
}

const input = process.argv[2] ?? 'data/eval/p0-prefab-routing.jsonl';
const filePath = path.resolve(process.cwd(), input);
if (!fs.existsSync(filePath)) {
  console.error(`eval file not found: ${filePath}`);
  process.exitCode = 1;
}

const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter((line) => line.trim());
const cases: RoutingCase[] = [];
for (const line of lines) {
  try {
    cases.push(JSON.parse(line) as RoutingCase);
  } catch (error) {
    console.error(`skipping malformed line: ${(error as Error).message}`);
  }
}

let top1 = 0;
let top3 = 0;
let inCandidates = 0;
const failures: Array<{ prompt: string; expected: string; got: string; allTop3: string[] }> = [];
const byCategory: Record<string, { total: number; top1: number }> = {};

for (const item of cases) {
  const candidates = retrievePrefabs(item.prompt, 3);
  const retrievedIds = candidates.map((candidate) => candidate.prefabId);
  const routedIds = resolveIntentPrefabIds(item.prompt);
  // Final decision: explicit intent overrides win (they mirror the validator), then retriever top-1.
  const top = routedIds[0] ?? retrievedIds[0] ?? '<none>';
  const mergedTop3 = [...new Set([...routedIds, ...retrievedIds])].slice(0, 3);
  const matchedTop1 = top === item.expectedPrefabId;
  const matchedTop3 = mergedTop3.includes(item.expectedPrefabId);
  const matchedCandidates = matchedTop3;
  if (matchedTop1) top1 += 1;
  if (matchedTop3) top3 += 1;
  if (matchedCandidates) inCandidates += 1;
  if (!matchedTop1) {
    failures.push({ prompt: item.prompt, expected: item.expectedPrefabId, got: top, allTop3: mergedTop3 });
  }
  const category = item.category ?? 'uncategorized';
  byCategory[category] = byCategory[category] ?? { total: 0, top1: 0 };
  byCategory[category].total += 1;
  if (matchedTop1) byCategory[category].top1 += 1;
}

const total = cases.length;
const top1Pct = total ? ((top1 / total) * 100).toFixed(1) : '0.0';
const top3Pct = total ? ((top3 / total) * 100).toFixed(1) : '0.0';
const candPct = total ? ((inCandidates / total) * 100).toFixed(1) : '0.0';

const facetsSample = cases.slice(0, 1).map((item) => {
  const f = analyzeQueryFacets(item.prompt);
  return `${item.prompt} -> D=[${f.domainTags.join(',')}] T=[${f.taskTags.join(',')}]`;
});

console.log(`prefab-routing-eval: ${input}`);
console.log(`cases: ${total}`);
console.log(`top-1 accuracy:   ${top1}/${total} (${top1Pct}%)`);
console.log(`top-3 accuracy:   ${top3}/${total} (${top3Pct}%)`);
console.log(`in top-3 recall:  ${inCandidates}/${total} (${candPct}%)`);
console.log('\nby category:');
for (const [category, stats] of Object.entries(byCategory).sort()) {
  const pct = ((stats.top1 / stats.total) * 100).toFixed(1);
  console.log(`  ${category.padEnd(12)} ${stats.top1}/${stats.total} (${pct}%)`);
}
console.log(`\nfacet sample: ${facetsSample[0] ?? '-'}`);

if (failures.length > 0) {
  console.log(`\n${failures.length} top-1 failure(s):`);
  for (const failure of failures) {
    console.log(`  ✗ ${failure.prompt}`);
    console.log(`    expected=${failure.expected} got=${failure.got} (top3=[${failure.allTop3.join(', ')}])`);
  }
}

console.log(`\nprefab-routing-eval: ${failures.length === 0 ? 'ALL PASS' : `${failures.length} mismatch(es)`}`);
if (top1 / total < 0.8) process.exitCode = 1;
