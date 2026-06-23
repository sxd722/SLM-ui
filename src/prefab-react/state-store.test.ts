import { describe, expect, it } from 'vitest';
import { prefabUiStateStore } from './state-store';

describe('prefab UI state store', () => {
  it('retains island state across remounts using the instance key', () => {
    const key = 'result-1:0:focus.dnd_session';
    prefabUiStateStore.clear();
    prefabUiStateStore.patch(key, { active: true, durationHours: 1.5 });
    expect(prefabUiStateStore.get(key)).toMatchObject({ active: true, durationHours: 1.5 });
  });

  it('keeps different generated results isolated', () => {
    prefabUiStateStore.clear();
    prefabUiStateStore.patch('result-1:0:time.alarm_set', { enabled: true });
    expect(prefabUiStateStore.get('result-2:0:time.alarm_set')).toEqual({});
  });
});
