import { describe, expect, it } from 'vitest';
import { executePrefabTool } from '../prefab/prefab-engine';

describe('local prefab tool simulation metadata', () => {
  it('marks DND configuration as a confirmation simulation', () => {
    const result = executePrefabTool({
      toolName: 'focus.prepareDndSession',
      prefabId: 'focus.dnd_session',
      slots: { eventName: '会议', duration: '1.5小时' }
    });
    expect(result.simulation).toMatchObject({ enabled: true, state: 'confirmation' });
    expect(result.simulation.disclaimer).toContain('模拟');
  });

  it('marks reply generation as a draft simulation', () => {
    const result = executePrefabTool({
      toolName: 'communication.prepareReplyDraft',
      prefabId: 'communication.reply_draft',
      slots: { recipient: '老板', topic: '会议' }
    });
    expect(result.status).toBe('draft_only');
    expect(result.simulation.state).toBe('draft');
  });
});
