import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { getReactPrefabComponent } from './registry';
import type { ReactPrefabDescriptor, ReactPrefabProps } from './types';

const pending = new Map<string, ReactPrefabDescriptor>();
const mounted = new Map<string, Root>();
let hostSequence = 0;

export function resetReactPrefabFrame(): void {
  pending.clear();
  hostSequence = 0;
}

export function enqueueReactPrefab(props: ReactPrefabProps): string {
  const hostId = `react-prefab-host-${hostSequence++}`;
  pending.set(hostId, { ...props, hostId });
  return `<div id="${hostId}" class="react-prefab-host" data-react-prefab-host="${props.prefabId}"></div>`;
}

export function mountReactPrefabIslands(scope: ParentNode = document): void {
  for (const [hostId, descriptor] of pending) {
    const host = scope.querySelector<HTMLElement>(`#${hostId}`);
    const Component = getReactPrefabComponent(descriptor.prefabId);
    if (!host || !Component) continue;
    const root = createRoot(host);
    mounted.set(hostId, root);
    flushSync(() => root.render(createElement(Component, descriptor)));
  }
}

export function unmountReactPrefabIslands(): void {
  for (const root of mounted.values()) root.unmount();
  mounted.clear();
  pending.clear();
}

