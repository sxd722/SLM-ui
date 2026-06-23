import { AlarmClock, BellRing, Check, Repeat2 } from 'lucide-react';
import type { ReactPrefabProps } from '../types';
import { usePrefabState } from '../use-prefab-state';
import { ActionButton, WidgetShell } from '../components/shared/WidgetShell';
import styles from './AlarmSetCard.module.css';

export function AlarmSetCard(props: ReactPrefabProps) {
  const [state, patch] = usePrefabState(props.instanceKey, { enabled: false, confirm: false, repeat: props.slots.repeatMode || '仅一次' });
  const apply = async () => {
    if (!state.confirm) { patch({ confirm: true }); return; }
    patch({ enabled: true, confirm: false });
    await props.onAction({ actionId: 'confirm-alarm', toolName: props.toolBinding.selectedTool, slots: props.slots, toolArgs: { repeatMode: String(state.repeat) } });
  };
  const rawTime = props.slots.alarmTime || '--:--';
  const label = props.slots.alarmLabel || '闹钟设置';

  return (
    <WidgetShell
      {...props}
      className={styles.card}
      header={
        <div className={styles.head}>
          <div className={styles.clockIcon}><AlarmClock size={props.size === 'tiny' ? 17 : 21} /></div>
          <div>
            <strong>{label}</strong>
            <span>{state.enabled ? '本地模拟已启用' : '等待确认'}</span>
          </div>
          <BellRing className={state.enabled ? styles.ring : ''} size={18} />
        </div>
      }
      footer={props.size === 'tiny' ? undefined : <ActionButton onClick={apply} disabled={props.busy}>{state.confirm ? '确认模拟设置' : '设置闹钟'}</ActionButton>}
    >
      <div className={styles.face}>
        <span className={styles.time}>{rawTime}</span>
      </div>
      {props.size !== 'tiny' ? (
        <div className={styles.repeat}>
          <Repeat2 size={13} />
          {['仅一次', '工作日', '每天'].map((v) => (
            <button key={v} type="button" className={state.repeat === v ? styles.selected : ''} onClick={() => patch({ repeat: v })}>{v}</button>
          ))}
        </div>
      ) : null}
      {state.enabled ? (
        <span className={styles.enabledTag}><Check size={11} />simulated · 仅本地模拟</span>
      ) : null}
    </WidgetShell>
  );
}
