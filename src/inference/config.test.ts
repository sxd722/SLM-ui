import { describe, expect, it } from 'vitest';
import { loadModelConfig } from './config';

/**
 * Config schema + profile assertions for the Qwen3.5 2B migration.
 * Validates the new optional fields (modelFamily/role/generationTimeoutMs)
 * parse and that the 2B profiles coexist with the 0.5B rollback profiles.
 */
describe('model config profiles', () => {
  it('parses the default config without error', async () => {
    const config = await loadModelConfig();
    expect(config.defaultProfile).toBe('qwen05b_fast');
  });

  it('declares the Qwen3.5 2B orchestrator profile with migration fields', async () => {
    const config = await loadModelConfig();
    const profile = config.profiles.qwen35_2b_orchestrator;
    expect(profile).toBeDefined();
    expect(profile.modelFamily).toBe('qwen3.5');
    expect(profile.generationTimeoutMs).toBe(75000);
    expect(profile.role).toBe('orchestrator');
    expect(profile.model).toBe('Qwen3.5-2B-Q4_K_M.gguf');
    expect(profile.runtime).toBe('llama.cpp');
  });

  it('keeps the 0.5B profiles as the rollback control group', async () => {
    const config = await loadModelConfig();
    expect(config.profiles.qwen05b_orchestrator).toBeDefined();
    expect(config.profiles.qwen05b_fast).toBeDefined();
    expect(config.profiles.qwen05b_orchestrator.modelFamily).toBe('qwen2.5');
  });

  it('declares all five 2B roles', async () => {
    const config = await loadModelConfig();
    const ids = Object.keys(config.profiles).filter((id) => id.startsWith('qwen35_2b'));
    expect(ids.sort()).toEqual(
      ['qwen35_2b_fast', 'qwen35_2b_orchestrator', 'qwen35_2b_planner', 'qwen35_2b_prefab', 'qwen35_2b_taskcard']
    );
  });

  it('all 2B profiles point at the same Q4_K_M model file', async () => {
    const config = await loadModelConfig();
    for (const id of Object.keys(config.profiles).filter((p) => p.startsWith('qwen35_2b'))) {
      expect(config.profiles[id].modelPath).toBe('models/Qwen3.5-2B-Q4_K_M.gguf');
      expect(config.profiles[id].generationTimeoutMs).toBe(75000);
      expect(config.profiles[id].modelFamily).toBe('qwen3.5');
    }
  });
});
