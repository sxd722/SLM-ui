import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCAL_ORCHESTRATOR_PROFILE, resolveLocalOrchestratorProfile } from './local-profile';

describe('local orchestrator profile resolution', () => {
  it('defaults to the Qwen3.5 2B orchestrator', () => {
    expect(DEFAULT_LOCAL_ORCHESTRATOR_PROFILE).toBe('qwen35_2b_orchestrator');
    expect(resolveLocalOrchestratorProfile()).toBe('qwen35_2b_orchestrator');
  });

  it('preserves an explicitly requested rollback profile', () => {
    expect(resolveLocalOrchestratorProfile(' qwen05b_orchestrator ')).toBe('qwen05b_orchestrator');
  });
});
