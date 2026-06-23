import { CloudRain, MapPin, RefreshCw, Umbrella } from 'lucide-react';
import type { ReactPrefabProps } from '../types';
import { ActionButton, IconButton, WidgetShell } from '../components/shared/WidgetShell';
import styles from './WeatherActionCard.module.css';

export function WeatherActionCard(props: ReactPrefabProps) {
  const refresh = () => props.onAction({ actionId: 'refresh', toolName: props.toolBinding.selectedTool, slots: props.slots, toolArgs: props.toolBinding.toolArgs });
  const hasData = Boolean(props.toolResult?.data?.summary);
  const summary = hasData ? String(props.toolResult!.data!.summary) : '等待天气数据源';
  const status = props.toolResult?.status;
  const isPending = !hasData || status === 'provider_missing' || status === 'needs_input';
  const city = props.slots.city || '请选择城市';
  const date = props.slots.date || '今日';
  const action = props.slots.action || '获取数据后生成带伞、穿衣和出行建议';

  return (
    <WidgetShell
      {...props}
      className={styles.card}
      header={
        <div className={styles.head}>
          <div>
            <span><MapPin size={12} />{city}</span>
            <strong>{date}天气行动建议</strong>
          </div>
          <IconButton label="刷新天气" onClick={refresh} disabled={props.busy}>
            <RefreshCw size={16} />
          </IconButton>
        </div>
      }
      footer={props.size === 'large' ? <ActionButton onClick={refresh} disabled={props.busy}>获取天气数据</ActionButton> : undefined}
    >
      <div className={styles.hero}>
        <div className={`${styles.heroIcon} ${isPending ? styles.pulse : ''}`}>
          <CloudRain size={props.size === 'tiny' ? 20 : props.size === 'medium' ? 24 : 30} />
        </div>
        <div>
          <b>{hasData ? '模拟预报' : '待接入'}</b>
          <p>{summary}</p>
          <span className={isPending ? styles.pending : styles.ready}>{isPending ? 'provider missing' : 'ready'}</span>
        </div>
      </div>
      {props.size !== 'tiny' ? (
        <div className={styles.advice}>
          <Umbrella size={15} />
          <span>{action}</span>
        </div>
      ) : null}
    </WidgetShell>
  );
}
