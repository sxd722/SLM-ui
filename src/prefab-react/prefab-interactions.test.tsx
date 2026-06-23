import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getReactPrefabComponent } from './registry';
import { prefabUiStateStore } from './state-store';
import type { ReactPrefabProps } from './types';

afterEach(() => {
  cleanup();
  prefabUiStateStore.clear();
});

function renderPrefab(
  prefabId: string,
  selectedTool: ReactPrefabProps['toolBinding']['selectedTool'],
  slots: Record<string, string> = {}
) {
  const onAction = vi.fn(async () => undefined);
  const Component = getReactPrefabComponent(prefabId);
  if (!Component) throw new Error(`missing prefab ${prefabId}`);
  render(<Component
    instanceKey={`interaction:${prefabId}`}
    prefabId={prefabId}
    size="large"
    intentId={prefabId}
    confidence={0.92}
    slots={slots}
    missingData={[]}
    toolBinding={{
      prefabId,
      intentId: prefabId,
      role: 'primary',
      size: 'large',
      displayPriority: 1,
      layoutArea: 'main',
      slots,
      selectedTool,
      toolArgs: {},
      confidence: 0.92,
      requiresConfirmation: false
    }}
    busy={false}
    onAction={onAction}
  />);
  return onAction;
}

describe('flagship prefab interactions', () => {
  it('weather refresh requests forecast data', () => {
    const action = renderPrefab('weather.action_advice', 'weather.getForecast', { city: '上海' });
    fireEvent.click(screen.getByRole('button', { name: '获取天气数据' }));
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'refresh', toolName: 'weather.getForecast' }));
  });

  it('sports countdown resolves the event target', () => {
    const action = renderPrefab('sports.watch_countdown', 'time.resolveCountdownTarget', { eventName: '世界杯' });
    fireEvent.click(screen.getByRole('button', { name: '确认开赛时间' }));
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'resolve-target' }));
  });

  it('media player toggles playback', () => {
    const action = renderPrefab('media.headphone_music', 'media.preparePlayback', { songName: 'Blinding Lights' });
    fireEvent.click(screen.getByRole('button', { name: '播放' }));
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'play', toolName: 'media.preparePlayback' }));
  });

  it('ride hailing requires a second confirmation click', () => {
    const action = renderPrefab('mobility.ride_hailing', 'mobility.prepareRideRequest', { destination: '浦东机场' });
    fireEvent.click(screen.getByRole('button', { name: '选择车辆' }));
    expect(action).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认模拟叫车' }));
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'confirm-ride' }));
  });

  it('reply draft requires confirmation and remains draft-only', () => {
    const action = renderPrefab('communication.reply_draft', 'communication.prepareReplyDraft', { recipient: '老板', topic: '今晚会议' });
    fireEvent.click(screen.getByRole('button', { name: /准备回复/ }));
    expect(action).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /确认生成草稿/ }));
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'confirm-draft' }));
  });

  it('shopping decision requests local comparison preparation', () => {
    const action = renderPrefab('shopping.price_decision', 'shopping.prepareDecision', { product: '无线耳机' });
    fireEvent.click(screen.getByRole('button', { name: '生成决策预览' }));
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'prepare-decision' }));
  });

  it('alarm setup requires confirmation before preparing the alarm', () => {
    const action = renderPrefab('time.alarm_set', 'time.prepareAlarm', { alarmTime: '07:00' });
    fireEvent.click(screen.getByRole('button', { name: '设置闹钟' }));
    expect(action).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认模拟设置' }));
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'confirm-alarm' }));
  });
});
