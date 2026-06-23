/**
 * Batch dual-model screen runner.
 *
 * Reads a coverage-suite JSONL, runs generateModelScreen() for each prompt,
 * and writes per-run records.jsonl / training-targets.jsonl / errors.jsonl /
 * manifest.json. Supports resume (skip already-completed ids), concurrency
 * (default 1 — local CPU + GLM rate limits), and `--force` to re-run completed
 * ids. GLM provider errors are written to errors.jsonl and do NOT terminate the
 * batch; only a thrown Qwen/engine error aborts the current item (also logged).
 *
 * Usage:
 *   npm run model-screen:batch -- --input data/eval/prefab-coverage-suite.jsonl --limit 10
 *   npm run model-screen:batch -- --input ... --out-dir reports/model-screen-runs/full-001 --concurrency 1 --force
 */
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { generateModelScreen } from '../src/model-screen/model-screen-engine';
import type { ModelScreenRecord } from '../src/model-screen/model-screen-types';

interface CoverageCase {
  id: string;
  prompt: string;
  category?: string;
  expectedPrefabIds?: string[];
}

// ── Resume support: read existing completed ids from records.jsonl ──────────

export function readCompletedIds(recordsPath: string): Set<string> {
  if (!existsSync(recordsPath)) return new Set();
  const lines = readFileSync(recordsPath, 'utf8').split('\n').filter((l) => l.trim());
  const ids = new Set<string>();
  for (const line of lines) {
    try {
      const record = JSON.parse(line) as ModelScreenRecord;
      ids.add(record.id);
    } catch {
      // ignore malformed lines — they should not block resume
    }
  }
  return ids;
}

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}
function numArg(name: string, fallback: number): number {
  const v = arg(name);
  return v ? Number(v) : fallback;
}
function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

// ── Concurrency-limited mapper (preserves order of results) ──────────────────

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor;
      cursor += 1;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

async function main() {
  const input = arg('input') ?? 'data/eval/prefab-coverage-suite.jsonl';
  const outDir = arg('out-dir') ?? path.join('reports/model-screen-runs', `run-${Date.now()}`);
  const limit = numArg('limit', 0);
  const concurrency = Math.max(1, numArg('concurrency', 1));
  const force = flag('force');
  const qwenProfile = arg('qwen-profile');
  const glmProfile = arg('glm-profile');
  const qwenOnly = flag('qwen-only');
  const glmOnly = flag('glm-only');
  // Resolve the actual run flags: --qwen-only disables GLM; --glm-only disables
  // Qwen; both/neither run both. These now flow to the engine, which skips the
  // disabled model entirely (no local/cloud invocation) instead of being a no-op.
  const runQwen = !glmOnly;
  const runGlm = !qwenOnly;

  const cases: CoverageCase[] = readFileSync(path.resolve(input), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as CoverageCase);
  const selected = limit > 0 ? cases.slice(0, limit) : cases;

  mkdirSync(outDir, { recursive: true });
  const recordsPath = path.join(outDir, 'records.jsonl');
  const targetsPath = path.join(outDir, 'training-targets.jsonl');
  const errorsPath = path.join(outDir, 'errors.jsonl');

  const completed = force ? new Set<string>() : readCompletedIds(recordsPath);
  const todo = selected.filter((c) => !completed.has(c.id));
  const skipped = selected.length - todo.length;

  console.log(`[model-screen-batch] input=${input}`);
  console.log(`  total=${selected.length} skipped(already done)=${skipped} toRun=${todo.length} concurrency=${concurrency}`);
  if (todo.length === 0) {
    console.log('[model-screen-batch] nothing to run (all completed). use --force to re-run.');
    return;
  }

  let done = 0;
  let errored = 0;
  await mapWithConcurrency(todo, concurrency, async (testCase) => {
    try {
      const response = await generateModelScreen(
        {
          id: testCase.id,
          prompt: testCase.prompt,
          qwenProfile,
          glmProfile
        },
        // The batch runner writes its own files (records/targets/errors per run
        // dir); tell the engine NOT to also append to the global model-screens dir.
        { persist: false, runQwen, runGlm }
      );
      appendFileSync(recordsPath, `${JSON.stringify(response.record)}\n`, 'utf8');
      appendFileSync(targetsPath, `${JSON.stringify(response.record.trainingTarget)}\n`, 'utf8');
      // Engine-level non-fatal errors (e.g. GLM provider error) are recorded
      // but the record still ships.
      if (response.errors.length > 0) {
        appendFileSync(errorsPath, `${JSON.stringify({ id: testCase.id, prompt: testCase.prompt, errors: response.errors })}\n`, 'utf8');
        errored += 1;
      }
    } catch (error) {
      // A thrown Qwen/engine error aborts only this item; batch continues.
      const message = error instanceof Error ? error.message : String(error);
      appendFileSync(errorsPath, `${JSON.stringify({ id: testCase.id, prompt: testCase.prompt, fatal: true, error: message })}\n`, 'utf8');
      errored += 1;
    } finally {
      done += 1;
      console.log(`  [${done}/${todo.length}] ${testCase.id} ${done === 0 ? '' : 'done'}`);
    }
  });

  const manifest = {
    input,
    generatedAt: new Date().toISOString(),
    total: selected.length,
    skipped,
    ran: todo.length,
    errored,
    qwenProfile: qwenProfile ?? '(default)',
    glmProfile: glmProfile ?? '(default)',
    qwenOnly,
    glmOnly,
    concurrency
  };
  writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`[model-screen-batch] done: ran=${todo.length} errored=${errored}`);
  console.log(`  outputs: ${recordsPath}`);
  console.log(`  manifest: ${path.join(outDir, 'manifest.json')}`);
}

main().catch((error) => {
  console.error('[model-screen-batch] fatal:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
