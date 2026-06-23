import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getReactPrefabComponent, reactPrefabIds } from './registry';
import type { ReactPrefabProps } from './types';

const expectedIds = [
  'focus.dnd_session',
  'weather.action_advice',
  'sports.watch_countdown',
  'media.headphone_music',
  'mobility.ride_hailing',
  'communication.reply_draft',
  'shopping.price_decision',
  'time.alarm_set',
  'product.comparison_matrix'
];
const sizes: ReactPrefabProps['size'][] = ['tiny', 'medium', 'large'];

afterEach(cleanup);

function props(prefabId: string, size: ReactPrefabProps['size']): ReactPrefabProps {
  return {
    instanceKey: `result:0:${prefabId}`,
    prefabId,
    size,
    intentId: prefabId,
    confidence: 0.9,
    slots: {},
    missingData: [],
    toolBinding: {
      prefabId,
      intentId: prefabId,
      role: 'primary',
      size,
      displayPriority: 1,
      layoutArea: 'main',
      slots: {},
      selectedTool: 'generic.prepareCard',
      toolArgs: {},
      confidence: 0.9,
      requiresConfirmation: false
    },
    busy: false,
    onAction: vi.fn(async () => undefined)
  };
}

describe('React prefab registry', () => {
  it('registers exactly the flagship prefabs', () => {
    expect([...reactPrefabIds].sort()).toEqual([...expectedIds].sort());
    expect(getReactPrefabComponent('generic.status_card')).toBeUndefined();
  });

  it.each(expectedIds.flatMap((id) => sizes.map((size) => [id, size] as const)))(
    'renders %s in %s size with a stable ready marker',
    (id, size) => {
      const Component = getReactPrefabComponent(id);
      if (!Component) throw new Error(`missing React prefab: ${id}`);
      render(<Component {...props(id, size)} />);
      expect(screen.getByTestId(`prefab-${id}`)).toHaveAttribute('data-prefab-ready', 'true');
      expect(screen.getByTestId(`prefab-${id}`)).toHaveAttribute('data-size', size);
    }
  );
});
