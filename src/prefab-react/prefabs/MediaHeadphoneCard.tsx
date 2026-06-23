import { Headphones, Pause, Play, SkipForward, Volume2 } from 'lucide-react';
import type { ReactPrefabProps } from '../types';
import { usePrefabState } from '../use-prefab-state';
import { IconButton, WidgetShell } from '../components/shared/WidgetShell';
import styles from './MediaHeadphoneCard.module.css';

export function MediaHeadphoneCard(props: ReactPrefabProps) {
  const [state, patch] = usePrefabState(props.instanceKey, { playing: false, volume: 60 });
  const toggle = async () => {
    patch({ playing: !state.playing });
    await props.onAction({ actionId: state.playing ? 'pause' : 'play', toolName: props.toolBinding.selectedTool, slots: props.slots, toolArgs: { playState: state.playing ? 'paused' : 'playing' } });
  };
  const next = () => void props.onAction({ actionId: 'next', toolName: props.toolBinding.selectedTool, slots: props.slots, toolArgs: { action: 'next' } });
  const song = props.slots.songName || '选择音乐';
  const artist = props.slots.artist || props.slots.deviceName || '耳机未连接';
  const connected = Boolean(props.slots.deviceName);

  return (
    <WidgetShell
      {...props}
      className={styles.card}
      header={
        <div className={styles.head}>
          <div className={styles.art}><Headphones size={props.size === 'tiny' ? 16 : props.size === 'medium' ? 20 : 24} /></div>
          <div>
            <strong>{song}</strong>
            <span>{artist}</span>
            <span className={`${styles.device} ${connected ? styles.on : ''}`}>{connected ? 'device ready' : 'no device'}</span>
          </div>
        </div>
      }
    >
      <div className={styles.controls}>
        <button type="button" className={styles.playMain} aria-label={state.playing ? '暂停' : '播放'} onClick={toggle} disabled={props.busy}>
          {state.playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        {props.size !== 'tiny' ? (
          <>
            <IconButton label="下一首" onClick={next}><SkipForward size={17} /></IconButton>
            <label className={styles.volume}>
              <Volume2 size={14} />
              <input type="range" min="0" max="100" value={Number(state.volume)} onChange={(e) => patch({ volume: Number(e.target.value) })} />
              <b>{state.volume}</b>
            </label>
          </>
        ) : null}
      </div>
    </WidgetShell>
  );
}
