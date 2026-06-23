/**
 * Dual-model migration evaluator.
 *
 * Runs each prompt from data/eval/qwen35-2b-orchestrator.jsonl through BOTH the
 * 0.5B orchestrator (rollback control) and the 2B orchestrator (migration
 * candidate) via the isolated `generatePrefab` code path — bypassing the
 * long-lived serve-inference process so node-llama-cpp gets an uncontended
 * event loop and a fair wall-clock measurement.
 *
 * For each prompt records, per profile:
 *   - prefab hit / miss vs expectedPrefabId (and combo secondary)
 *   - JSON parse success (normalizedFrom === 'model')
 *   - selected tool
 *   - model elapsed ms (prefill + generation)
 *   - gate pass / fail + reason
 *
 * Outputs a JSON report to data/eval/results/ and a compact console summary.
 *
 * Usage:
 *   npm run eval:compare-models            # full 30-case dual run
 *   npm run eval:compare-models -- --limit 3   # quick smoke
 *
 * Note: each 2B case takes ~75s; a full 30-case run × 2 models is ~1 hour.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { generatePrefab } from '../src/prefab/prefab-engine';
import { decideGate } from '../src/orchestrator/qwen-orchestrator';

interface EvalCase {
  prompt: string;
  expectedPrefabId: string;
  category: string;
  note?: string;
  secondaryPrefabId?: string;
}

const PROFILES = ['qwen05b_orchestrator', 'qwen35_2b_orchestrator'] as const;
const EVAL_PATH = path.resolve('data/eval/qwen35-2b-orchestrator.jsonl');
const RESULTS_DIR = path.resolve('data/eval/results');

async function runCase(prompt: string, profile: string) {
  const startedAt = performance.now();
  try {
    const result = await generatePrefab(
      { id: `eval-${profile}-${Date.now()}`, prompt },
      { profileName: profile, orchestrator: 'local-0.5b', allowCloudFallback: false }
    );
    const totalMs = Math.round(performance.now() - startedAt);
    const dbg = result.debug;
    const primary = result.orchestrationPlan?.items?.[0];
    const items = (result.orchestrationPlan?.items ?? []).map((item) => item.prefabId);
    // decideGate needs the full generation result shape; wrap minimally.
    const gate = decideGate(result, prompt);
    return {
      ok: true,
      primaryPrefabId: primary?.prefabId ?? null,
      selectedTool: primary?.selectedTool ?? null,
      items,
      normalizedFrom: dbg.normalizedFrom,
      backend: dbg.backend,
      jsonParsed: dbg.normalizedFrom === 'model',
      modelElapsedMs: dbg.modelElapsedMs ?? totalMs,
      totalMs,
      rawOutputLen: String(dbg.rawOutput ?? '').length,
      parseError: result.localOrchestratorTrace?.parseError,
      gatePassed: gate.passed,
      gateReason: gate.reason,
      slots: primary?.slots ?? {}
    };
  } catch (error) {
    const totalMs = Math.round(performance.now() - startedAt);
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      totalMs,
      modelElapsedMs: totalMs
    };
  }
}

async function main() {
  const args = process.argv.slice(2);
  const limitIdx = args.indexOf('--limit');
  const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : undefined;

  const cases: EvalCase[] = readFileSync(EVAL_PATH, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as EvalCase);
  const selected = limit ? cases.slice(0, limit) : cases;
  console.log(`[compare-local-models] running ${selected.length}/${cases.length} cases × ${PROFILES.length} profiles`);

  const report: Record<string, unknown>[] = [];
  for (let i = 0; i < selected.length; i += 1) {
    const evalCase = selected[i];
    console.log(`\n[${i + 1}/${selected.length}] ${evalCase.category}: "${evalCase.prompt.slice(0, 30)}..."`);
    for (const profile of PROFILES) {
      process.stdout.write(`  ${profile} ... `);
      const result = await runCase(evalCase.prompt, profile);
      const primary = (result as { primaryPrefabId?: string }).primaryPrefabId;
      const hit = primary === evalCase.expectedPrefabId || (evalCase.secondaryPrefabId && (result as { items?: string[] }).items?.includes(evalCase.secondaryPrefabId));
      const summary = result.ok
        ? `${hit ? 'HIT' : 'MISS'} prefab=${primary} json=${result.jsonParsed ? 'Y' : 'N'} gate=${result.gatePassed ? 'P' : 'F'}/${result.gateReason} ${result.modelElapsedMs}ms`
        : `ERROR ${(result as { error: string }).error.slice(0, 60)}`;
      console.log(summary);
      report.push({
        index: i,
        category: evalCase.category,
        prompt: evalCase.prompt,
        expected: evalCase.expectedPrefabId,
        secondary: evalCase.secondaryPrefabId ?? null,
        profile,
        ...(result as Record<string, unknown>),
        hit
      });
    }
  }

  // Aggregate summary per profile.
  const summary: Record<string, unknown> = {};
  for (const profile of PROFILES) {
    const rows = report.filter((row) => row.profile === profile);
    const hits = rows.filter((row) => row.hit).length;
    const jsonParsed = rows.filter((row) => row.jsonParsed).length;
    const gatePassed = rows.filter((row) => row.gatePassed).length;
    const elapsed = rows.map((row) => Number(row.modelElapsedMs ?? 0)).filter((n) => n > 0);
    const elapsedSorted = [...elapsed].sort((a, b) => a - b);
    const median = elapsedSorted.length ? elapsedSorted[Math.floor(elapsedSorted.length / 2)] : 0;
    summary[profile] = {
      cases: rows.length,
      prefabHit: hits,
      prefabHitRate: rows.length ? hits / rows.length : 0,
      jsonParseRate: rows.length ? jsonParsed / rows.length : 0,
      gatePassRate: rows.length ? gatePassed / rows.length : 0,
      medianModelMs: median
    };
  }

  const finalReport = {
    generatedAt: new Date().toISOString(),
    evalFile: EVAL_PATH,
    summary,
    cases: report
  };

  mkdirSync(RESULTS_DIR, { recursive: true });
  const outPath = path.join(RESULTS_DIR, `compare-${Date.now()}.json`);
  writeFileSync(outPath, JSON.stringify(finalReport, null, 2));
  console.log(`\n[compare-local-models] report written: ${outPath}`);
  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error('[compare-local-models] fatal:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
