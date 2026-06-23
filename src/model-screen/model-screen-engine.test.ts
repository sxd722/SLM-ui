import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { generateModelScreen } from './model-screen-engine';
import { modelScreenRecordSchema } from './model-screen-types';

/**
 * Engine-level tests for the dual-model screen subsystem.
 *
 * Run against the real project cwd (so the 0.5B model + registry resolve).
 * Uses the fast 0.5B profile (~20s). GLM has no key in CI, which exercises the
 * graceful provider-error path (the key acceptance criterion).
 *
 * NOTE: these tests invoke the real local model and take ~20s each. They are
 * skipped when DISABLE_MODEL_TESTS is set so CI without the GGUF can still pass.
 */
const RUN_MODEL_TESTS = !process.env.DISABLE_MODEL_TESTS;
const describeOrSkip = RUN_MODEL_TESTS ? describe : describe.skip;

describeOrSkip('generateModelScreen', () => {
  it('returns a valid record when Qwen succeeds; GLM degrades to provider_error when no key', async () => {
    const response = await generateModelScreen(
      { id: 'test-screen-nokey', prompt: '上海今天需要带伞吗', qwenProfile: 'qwen05b_orchestrator' },
      { persist: false }
    );

    // Record is schema-valid.
    expect(() => modelScreenRecordSchema.parse(response.record)).not.toThrow();
    expect(response.record.qwenScreen.status).toBe('success');
    // GLM may succeed, provider_error (no key), parse_error, or
    // validator_fallback (model ran but tripped the validator). Any of these is
    // acceptable — the contract is that the API did not throw and Qwen is preserved.
    expect(['success', 'provider_error', 'parse_error', 'validator_fallback']).toContain(response.record.glmScreen.status);
    expect(response.record.comparison).toBeDefined();
    expect(response.record.templateGap).toBeDefined();
    expect(response.record.trainingTarget).toBeDefined();
    // persist=false -> nothing written.
    expect(response.persistedPaths).toEqual([]);
  }, 90000);

  it('persists JSONL lines (independently parseable, no secrets) when persist=true', async () => {
    const response = await generateModelScreen(
      { id: 'persist-screen-nokey', prompt: '明早7点叫我', qwenProfile: 'qwen05b_orchestrator' },
      { persist: true }
    );

    expect(response.persistedPaths.length).toBe(2);
    const recordsFile = path.resolve(process.cwd(), 'data/model-screens/model-screen-records.jsonl');
    const targetsFile = path.resolve(process.cwd(), 'data/model-screens/training-targets.jsonl');
    expect(existsSync(recordsFile)).toBe(true);
    expect(existsSync(targetsFile)).toBe(true);

    // Every line must be independently parseable JSON.
    const recordLines = readFileSync(recordsFile, 'utf8').split('\n').filter((l) => l.trim());
    for (const line of recordLines) expect(() => JSON.parse(line)).not.toThrow();
    const targetLines = readFileSync(targetsFile, 'utf8').split('\n').filter((l) => l.trim());
    for (const line of targetLines) expect(() => JSON.parse(line)).not.toThrow();

    // No API-key-like string leaked into either file.
    const allContent = readFileSync(recordsFile, 'utf8') + readFileSync(targetsFile, 'utf8');
    expect(allContent).not.toMatch(/sk-[A-Za-z0-9]{16,}/);
    expect(allContent).not.toMatch(/GLM_API_KEY=/);
    expect(allContent).not.toMatch(/Authorization/i);
  }, 90000);

  it('runGlm=false skips the GLM screen (provider_error) without invoking cloud or erroring', async () => {
    const response = await generateModelScreen(
      { id: 'qwen-only-screen', prompt: '上海今天需要带伞吗', qwenProfile: 'qwen05b_orchestrator' },
      { persist: false, runGlm: false }
    );
    // Qwen still ran and succeeded.
    expect(response.record.qwenScreen.status).toBe('success');
    // GLM screen is a synthesized provider_error (skipped), NOT a real error.
    expect(response.record.glmScreen.status).toBe('provider_error');
    // No errors surfaced (skip is not a failure).
    expect(response.errors).toEqual([]);
  }, 90000);

  it('runQwen=false skips the Qwen screen without invoking the local model', async () => {
    const response = await generateModelScreen(
      { id: 'glm-only-screen', prompt: '上海今天需要带伞吗' },
      { persist: false, runQwen: false }
    );
    expect(response.record.qwenScreen.status).toBe('provider_error');
    expect(response.errors).toEqual([]);
    // A record is still produced (the engine never throws on a skip).
    expect(response.record.version).toBe('model-screen.0.1');
  }, 90000);
});

