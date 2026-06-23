export const DEFAULT_LOCAL_ORCHESTRATOR_PROFILE = 'qwen35_2b_orchestrator';

export function resolveLocalOrchestratorProfile(requested?: string): string {
  return requested?.trim() || DEFAULT_LOCAL_ORCHESTRATOR_PROFILE;
}
