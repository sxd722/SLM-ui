import { CarTaxiFront, MapPin } from 'lucide-react';
import type { ReactPrefabProps } from '../types';
import { usePrefabState } from '../use-prefab-state';
import { ActionButton, WidgetShell } from '../components/shared/WidgetShell';
import styles from './RideHailingCard.module.css';

export function RideHailingCard(props: ReactPrefabProps) {
  const [state, patch] = usePrefabState(props.instanceKey, { vehicle: '舒适型', confirm: false });
  const call = async () => {
    if (!state.confirm) { patch({ confirm: true }); return; }
    patch({ confirm: false });
    await props.onAction({ actionId: 'confirm-ride', toolName: props.toolBinding.selectedTool, slots: props.slots, toolArgs: { ...props.toolBinding.toolArgs, vehicle: String(state.vehicle) } });
  };
  const origin = props.slots.origin || '当前位置';
  const destination = props.slots.destination || '请补充目的地';

  return (
    <WidgetShell
      {...props}
      className={styles.card}
      header={
        <div className={styles.head}>
          <div className={styles.taxiIcon}><CarTaxiFront size={props.size === 'tiny' ? 17 : 22} /></div>
          <div>
            <strong>出行确认</strong>
            <span>{state.confirm ? '请确认本地模拟请求' : '运力数据为模拟预览'}</span>
          </div>
          <span className={`${styles.statusBadge} ${state.confirm ? styles.confirm : ''}`}>{state.confirm ? 'confirm' : 'preview'}</span>
        </div>
      }
      footer={props.size === 'tiny' ? undefined : <ActionButton onClick={call} disabled={props.busy}>{state.confirm ? '确认模拟叫车' : '选择车辆'}</ActionButton>}
    >
      <div className={styles.route}>
        <span className={styles.line} />
        <span className={styles.point}><span className={styles.dot} />{origin}</span>
        <span className={styles.point}><span className={`${styles.dot} ${styles.end}`} /><MapPin size={13} />{destination}</span>
      </div>
      {props.size === 'large' ? (
        <div className={styles.vehicles}>
          {['经济型', '舒适型', '商务型'].map((v) => (
            <button key={v} type="button" className={state.vehicle === v ? styles.selected : ''} onClick={() => patch({ vehicle: v })}>{v}</button>
          ))}
        </div>
      ) : null}
    </WidgetShell>
  );
}
