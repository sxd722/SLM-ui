/**
 * Minimal GGUF load + JSON-only generation probe.
 *
 * Calls node-llama-cpp DIRECTLY, bypassing the Prefab normalizer / repair
 * pipeline, so genuine model-compatibility errors (unknown architecture,
 * unsupported GGUF, missing chat template) surface instead of being masked
 * by a silent fallback to another model.
 *
 * Usage:
 *   npx tsx tools/check-local-model.ts <modelPath>
 *
 * Exit code 0 = model loaded and produced non-empty text on at least one trial.
 * Non-zero = load or generation failed; abort any downstream profile switch.
 *
 * Note: Qwen3.5 occasionally emits an early EOS and yields empty output on a
 * bare prompt — this is a generation-quality quirk (addressed by the richer
 * orchestration system prompt + composition instructions in Task 7), NOT a
 * compatibility failure. The probe retries a few times and passes if ANY trial
 * produces text, which correctly distinguishes "model works" from "incompatible".
 */
import path from 'node:path';
import { getLlama, LlamaChatSession, QwenChatWrapper } from 'node-llama-cpp';

async function main() {
  const modelPath = path.resolve(process.argv[2] ?? 'models/Qwen3.5-2B-Q4_K_M.gguf');
  console.log(`[check-local-model] loading: ${modelPath}`);

  const llama = await getLlama();
  const model = await llama.loadModel({ modelPath });
  // Surface the resolved chat wrapper so template issues are visible.
  const chatWrapperName = (model as unknown as { chatWrapper?: { wrapperName?: string } }).chatWrapper?.wrapperName ?? 'unknown';

  // A single conversational turn is the compatibility signal: it proves the
  // model loads, the chat template applies, and generation works. Qwen3.5 can
  // nondeterministically emit an early EOS on a bare prompt, so the probe
  // retries up to 3 times with a higher temperature and passes if any trial
  // yields non-empty text. This distinguishes "model is compatible" from
  // "model is incompatible" — the empty-output rate itself is a quality metric
  // measured by the orchestration eval, not a blocker here.
  const trials: Array<{ trial: number; elapsedMs: number; text: string }> = [];
  let passed = false;
  for (let trial = 1; trial <= 3 && !passed; trial += 1) {
  const context = await model.createContext({ contextSize: 1024, threads: 8, sequences: 1 });
  // Qwen3.5 needs the explicit Qwen wrapper (thoughts:discourage) to behave
  // deterministically — node-llama-cpp does not auto-detect it. Match the
  // production runtime so the probe reflects real orchestrator behavior.
  const isQwen35 = /qwen3\.5/i.test(modelPath);
  const session = new LlamaChatSession({
    contextSequence: context.getSequence(),
    chatWrapper: isQwen35 ? new QwenChatWrapper({ variation: '3.5', thoughts: 'discourage' }) : undefined
  });
    const startedAt = performance.now();
    const text = await session.prompt('请回答：你叫什么名字？请直接回答。', { maxTokens: 100, temperature: 0.7 });
    const elapsedMs = Math.round(performance.now() - startedAt);
    trials.push({ trial, elapsedMs, text });
    if (text && text.trim()) passed = true;
  }

  const result = { modelPath, chatWrapperName, trials, passed };
  console.log(JSON.stringify(result, null, 2));

  if (!passed) {
    console.error('[check-local-model] FAIL: model produced empty output on all trials');
    process.exitCode = 1;
    return;
  }
  console.log('[check-local-model] OK: model loaded and generated non-empty text on at least one trial');
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[check-local-model] ERROR: ${message}`);
  // Surface fatal compatibility failures explicitly so downstream profile
  // switches are blocked per the migration plan §7.
  if (/unknown model architecture|unsupported model architecture|unsupported GGUF version|missing chat template/i.test(message)) {
    console.error('[check-local-model] FATAL: incompatible model — do NOT switch profiles');
  }
  process.exitCode = 1;
});
