import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enqueueReactPrefab, mountReactPrefabIslands, resetReactPrefabFrame, unmountReactPrefabIslands } from './island-manager';

afterEach(() => {
  unmountReactPrefabIslands();
  cleanup();
  document.body.innerHTML = '';
});

describe('React prefab island manager', () => {
  it('mounts an enqueued flagship prefab into its stable host', () => {
    resetReactPrefabFrame();
    const hostMarkup = enqueueReactPrefab({
      instanceKey: 'result:0:focus.dnd_session',
      prefabId: 'focus.dnd_session',
      size: 'large',
      intentId: 'focus.dnd.start',
      confidence: 0.9,
      slots: { eventName: '架构评审会' },
      missingData: [],
      toolBinding: {
        prefabId: 'focus.dnd_session', intentId: 'focus.dnd.start', role: 'primary', size: 'large',
        displayPriority: 1, layoutArea: 'main', slots: {}, selectedTool: 'focus.prepareDndSession',
        toolArgs: {}, confidence: 0.9, requiresConfirmation: true
      },
      busy: false,
      onAction: vi.fn(async () => undefined)
    });
    document.body.innerHTML = hostMarkup;
    mountReactPrefabIslands(document);
    expect(document.querySelector('[data-prefab-ready="true"]')).not.toBeNull();
  });
});

