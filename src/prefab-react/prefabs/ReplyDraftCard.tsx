import { MessageSquareText, PencilLine, Send } from 'lucide-react';
import type { ReactPrefabProps } from '../types';
import { usePrefabState } from '../use-prefab-state';
import { ActionButton, WidgetShell } from '../components/shared/WidgetShell';
import styles from './ReplyDraftCard.module.css';

export function ReplyDraftCard(props: ReactPrefabProps) {
  const initial = `关于${props.slots.topic || '这件事'}，我已收到，会尽快确认。`;
  const [state, patch] = usePrefabState(props.instanceKey, { tone: props.slots.tone || '礼貌', draft: initial, confirm: false });
  const send = async () => {
    if (!state.confirm) { patch({ confirm: true }); return; }
    patch({ confirm: false });
    await props.onAction({ actionId: 'confirm-draft', toolName: props.toolBinding.selectedTool, slots: props.slots, toolArgs: { draft: String(state.draft), tone: String(state.tone) } });
  };
  const recipient = props.slots.recipient || '联系人';
  const channel = props.slots.channel || '待确认草稿';

  return (
    <WidgetShell
      {...props}
      className={styles.card}
      header={
        <div className={styles.head}>
          <div className={styles.bubble}><MessageSquareText size={props.size === 'tiny' ? 17 : 21} /></div>
          <div>
            <strong>回复 {recipient}</strong>
            <span>{channel}</span>
          </div>
        </div>
      }
      footer={props.size === 'tiny' ? undefined : <ActionButton onClick={send} disabled={props.busy}>{state.confirm ? '确认生成草稿' : '准备回复'} <Send size={13} /></ActionButton>}
    >
      <div className={styles.tone}>
        {['简洁', '礼貌', '温暖'].map((v) => (
          <button key={v} type="button" className={state.tone === v ? styles.selected : ''} onClick={() => patch({ tone: v })}>{v}</button>
        ))}
      </div>
      {props.size !== 'tiny' ? (
        <>
          <textarea aria-label="回复草稿" value={String(state.draft)} onChange={(e) => patch({ draft: e.target.value })} />
          <span className={styles.draftTag}><PencilLine size={11} />draft only · 不自动发送</span>
        </>
      ) : (
        <p className={styles.preview}>{String(state.draft)}</p>
      )}
    </WidgetShell>
  );
}
