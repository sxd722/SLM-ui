import { describe, expect, it } from 'vitest';
import { normalizeIntentFrame } from './intent-frame';

describe('normalizeIntentFrame', () => {
  it('normalizes product comparison prompts with three explicit entities', () => {
    const frame = normalizeIntentFrame(
      {
        taskId: 'product.compare',
        entities: ['Mac Studio', 'DGX Spark'],
        userGoals: [],
        explicitDimensions: [],
        constraints: {}
      },
      '比较 Mac Studio、DGX Spark 和 AI Max'
    );

    expect(frame.taskId).toBe('product.compare');
    expect(frame.entities).toHaveLength(3);
    expect(frame.entities.map((item) => item.mention)).toEqual(['Mac Studio', 'DGX Spark', 'AI Max']);
    expect(frame.explicitDimensions).toEqual([]);
  });

  it('extracts explicit comparison dimensions from prompt text', () => {
    const frame = normalizeIntentFrame(
      {
        taskId: 'product.compare',
        entities: ['Mac Studio', 'DGX Spark', 'AI Max'],
        userGoals: [],
        explicitDimensions: [],
        constraints: {}
      },
      '比较三者的价格、内存和功耗'
    );

    expect(frame.explicitDimensions).toEqual(['price', 'memory', 'power']);
  });

  it('does not rewrite hardware playback into comparison', () => {
    const frame = normalizeIntentFrame(
      {
        taskId: 'media.playback',
        entities: ['Mac Studio'],
        userGoals: ['play_music'],
        explicitDimensions: [],
        constraints: {}
      },
      'Mac Studio 播放音乐'
    );

    expect(frame.taskId).toBe('media.playback');
    expect(frame.entities).toHaveLength(1);
    expect(frame.explicitDimensions).toEqual([]);
  });
});
