type PrefabUiState = Record<string, unknown>;

class PrefabUiStateStore {
  private readonly states = new Map<string, PrefabUiState>();

  get(key: string): PrefabUiState {
    return this.states.get(key) ?? {};
  }

  patch(key: string, patch: PrefabUiState): PrefabUiState {
    const next = { ...this.get(key), ...patch };
    this.states.set(key, next);
    if (this.states.size > 80) this.states.delete(this.states.keys().next().value as string);
    return next;
  }

  delete(key: string): void {
    this.states.delete(key);
  }

  clear(): void {
    this.states.clear();
  }
}

export const prefabUiStateStore = new PrefabUiStateStore();

