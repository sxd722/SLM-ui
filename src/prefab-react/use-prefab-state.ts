import { useCallback, useState } from 'react';
import { prefabUiStateStore } from './state-store';

export function usePrefabState<T extends Record<string, unknown>>(instanceKey: string, defaults: T): [T, (patch: Partial<T>) => void] {
  const [state, setState] = useState<T>(() => ({ ...defaults, ...prefabUiStateStore.get(instanceKey) } as T));
  const patchState = useCallback((patch: Partial<T>) => {
    setState((current) => {
      const next = { ...current, ...patch };
      prefabUiStateStore.patch(instanceKey, next);
      return next;
    });
  }, [instanceKey]);
  return [state, patchState];
}

