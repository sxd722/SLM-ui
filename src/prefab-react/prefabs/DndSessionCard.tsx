import { useEffect } from 'react';
import { Clock3, Moon, Settings2, Sparkles, Users } from 'lucide-react';
import type { ReactPrefabProps } from '../types';
import { usePrefabState } from '../use-prefab-state';
import { ActionButton, IconButton, WidgetShell } from '../components/shared/WidgetShell';
import styles from './DndSessionCard.module.css';

export function DndSessionCard(props: ReactPrefabProps) {
  const duration = Number.parseFloat(props.slots.duration || '1.5') || 1.5;
  const [state, patch] = usePrefabState(props.instanceKey, { active: false, settings: false, durationHours: duration, allowed: props.slots.allowedContacts || '仅限家人', left: 0 });
  useEffect(() => {
    if (!state.active || state.left <= 0) return;
    const timer = window.setInterval(() => patch({ left: Math.max(0, state.left - 1) }), 1000);
    return () => window.clearInterval(timer);
  }, [state.active, state.left, patch]);
  const activate = async () => {
    patch({ active: !state.active, settings: false, left: state.active ? 0 : Math.round(Number(state.durationHours) * 3600) });
    await props.onAction({ actionId: state.active ? 'stop' : 'start', toolName: props.toolBinding.selectedTool, slots: props.slots, toolArgs: { duration: String(state.durationHours), allowedContacts: String(state.allowed) } });
  };
  const time = `${Math.floor(Number(state.left) / 3600)}时 ${Math.floor((Number(state.left) % 3600) / 60)}分`;
  return <WidgetShell {...props} className={`${styles.card} ${state.active ? styles.active : ''}`} header={<div className={styles.titleRow}><div className={styles.icon}><Moon size={20}/>{state.active ? <Sparkles className={styles.spark} size={11}/> : null}</div><div><strong>{props.slots.eventName || '智能免打扰'}</strong><span>{state.active ? '正在智能拦截通知' : '智能场景辅助'}</span></div><button className={`${styles.switch} ${state.active ? styles.on : ''}`} aria-label="切换免打扰" onClick={activate}><i/></button></div>} footer={props.size === 'tiny' ? undefined : <><ActionButton onClick={activate} disabled={props.busy}>{state.active ? '结束专注' : '开始专注'}</ActionButton><IconButton label="免打扰设置" onClick={() => patch({ settings: !state.settings })}><Settings2 size={16}/></IconButton></>}>
    {props.size === 'tiny' ? <div className={styles.tiny}>{state.active ? time : `${state.durationHours} 小时 · ${state.allowed}`}</div> : state.settings ? <div className={styles.settings}><label>免打扰时长 <b>{state.durationHours} 小时</b></label><input type="range" min="0.5" max="4" step="0.5" value={Number(state.durationHours)} onChange={(e)=>patch({durationHours:Number(e.target.value)})}/><div className={styles.segment}>{['所有人','仅限家人','无'].map((v)=><button key={v} className={state.allowed===v?styles.selected:''} onClick={()=>patch({allowed:v})}>{v}</button>)}</div></div> : <div className={styles.summary}><span><Clock3 size={13}/>{state.durationHours} 小时</span><span><Users size={13}/>{state.allowed}</span>{state.active ? <div className={styles.countdown}><b>{time}</b><i style={{width:`${Math.max(0,Number(state.left))/(Number(state.durationHours)*3600)*100}%`}}/></div>:null}</div>}
  </WidgetShell>;
}
