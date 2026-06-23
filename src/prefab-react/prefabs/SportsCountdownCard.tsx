import { CalendarClock, Flag, Trophy } from 'lucide-react';
import type { ReactPrefabProps } from '../types';
import { ActionButton, WidgetShell } from '../components/shared/WidgetShell';
import styles from './SportsCountdownCard.module.css';

export function SportsCountdownCard(props: ReactPrefabProps) {
  const resolve = () => props.onAction({ actionId: 'resolve-target', toolName: props.toolBinding.selectedTool, slots: props.slots, toolArgs: props.toolBinding.toolArgs });
  const eventName = props.slots.eventName || '观赛倒计时';
  const league = props.slots.leagueName || '赛事时间待确认';
  const home = props.slots.homeTeam || '主队';
  const away = props.slots.awayTeam || '客队';
  const target = props.slots.targetDate;
  const missing = !target;

  return (
    <WidgetShell
      {...props}
      className={styles.card}
      header={
        <div className={styles.head}>
          <div className={styles.trophy}><Trophy size={props.size === 'tiny' ? 17 : 21} /></div>
          <div>
            <strong>{eventName}</strong>
            <span>{league}</span>
          </div>
        </div>
      }
      footer={props.size === 'large' ? <ActionButton onClick={resolve} disabled={props.busy}>确认开赛时间</ActionButton> : undefined}
    >
      {props.size !== 'tiny' ? (
        <div className={styles.score}>
          <span className={styles.team}>{home}</span>
          <b className={styles.vs}>VS</b>
          <span className={styles.team}>{away}</span>
        </div>
      ) : null}
      <div className={`${styles.target} ${missing ? styles.missing : ''}`}>
        <CalendarClock size={14} />
        {missing ? '需要补充开赛时间' : <span className={styles.chip}>{target}<Flag size={12} /></span>}
      </div>
    </WidgetShell>
  );
}
