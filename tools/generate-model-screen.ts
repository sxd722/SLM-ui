/**
 * CLI smoke for the dual-model semantic screen.
 *
 * Runs Qwen3.5 2B (or 0.5B via --qwen-profile) + GLM-5.1 on a single prompt,
 * prints a compact summary, and (by default) appends to
 * data/model-screens/{model-screen-records,training-targets}.jsonl.
 *
 * Usage:
 *   npm run model-screen -- --prompt "上海今天需要带伞吗"
 *   npm run model-screen -- --prompt "..." --id custom --qwen-profile qwen05b_orchestrator --no-persist
 *
 * Defaults:
 *   --id             model-screen-cli-<timestamp>
 *   --qwen-profile   qwen35_2b_orchestrator
 *   --glm-profile    glm51_orchestrator
 *   --persist        true (use --no-persist to skip JSONL writes)
 */
import { generateModelScreen } from '../src/model-screen/model-screen-engine';

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}
function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

async function main() {
  const prompt = arg('prompt');
  if (!prompt) {
    console.error('[model-screen] --prompt is required');
    console.error('  example: npm run model-screen -- --prompt "上海今天需要带伞吗"');
    process.exitCode = 1;
    return;
  }
  const id = arg('id') ?? `model-screen-cli-${Date.now()}`;
  const qwenProfile = arg('qwen-profile');
  const glmProfile = arg('glm-profile');
  const persist = !flag('no-persist');

  console.log(`[model-screen] id=${id}`);
  console.log(`  qwenProfile=${qwenProfile ?? '(default qwen35_2b_orchestrator)'}`);
  console.log(`  glmProfile=${glmProfile ?? '(default glm51_orchestrator)'}`);
  console.log(`  persist=${persist}`);
  console.log(`  prompt=${prompt}`);
  console.log('  running both screens (this can take ~60-120s)...');

  const startedAt = performance.now();
  const response = await generateModelScreen(
    { id, prompt, qwenProfile, glmProfile, persist },
    { persist }
  );
  const totalMs = Math.round(performance.now() - startedAt);

  const r = response.record;
  console.log(`\n[model-screen] done in ${(totalMs / 1000).toFixed(1)}s`);
  console.log('=== Qwen screen ===');
  console.log(`  status=${r.qwenScreen.status} primary=${r.qwenScreen.primaryPrefabId} tools=[${r.qwenScreen.selectedTools.join(',')}] modelMs=${r.qwenScreen.modelElapsedMs}`);
  console.log('=== GLM screen ===');
  console.log(`  status=${r.glmScreen.status} primary=${r.glmScreen.primaryPrefabId} tools=[${r.glmScreen.selectedTools.join(',')}] modelMs=${r.glmScreen.modelElapsedMs}`);
  console.log('=== Comparison ===');
  console.log(`  samePrimary=${r.comparison.samePrimaryPrefab} labels=[${r.comparison.disagreementLabels.join(',') || 'none'}]`);
  console.log('=== Template gap ===');
  console.log(`  gapType=${r.templateGap.gapType} suggested=${r.templateGap.suggestedPrefabId ?? '-'} confidence=${r.templateGap.confidence}`);
  if (r.templateGap.evidence.length) console.log(`  evidence: ${r.templateGap.evidence.join(' | ')}`);
  console.log('=== Training target ===');
  console.log(`  targetSource=${r.trainingTarget.targetSource} labels=[${r.trainingTarget.labels.join(',') || 'none'}]`);
  console.log(`  validatedPrefabIds=[${r.trainingTarget.validatedTarget.selectedPrefabIds.join(',')}]`);
  if (response.persistedPaths.length) console.log(`persisted: ${response.persistedPaths.join(', ')}`);
  if (response.errors.length) console.log(`errors: ${response.errors.join('; ')}`);
}

main().catch((error) => {
  console.error('[model-screen] fatal:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
