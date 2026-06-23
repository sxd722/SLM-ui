import { describe, expect, it } from 'vitest';
import { generatePrefab } from './prefab-engine';

describe('prefab profile selection', () => {
  it('rejects an unknown profile instead of falling back to Qwen 0.5B', async () => {
    await expect(
      generatePrefab({ id: 'unknown-profile', prompt: '测试', profile: 'missing_local_profile' })
    ).rejects.toThrow('Unknown model profile: missing_local_profile');
  });
});
