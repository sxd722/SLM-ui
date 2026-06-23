import { Scale, ShoppingBag } from 'lucide-react';
import type { ReactPrefabProps } from '../types';
import { ActionButton, WidgetShell } from '../components/shared/WidgetShell';
import styles from './ShoppingDecisionCard.module.css';

export function ShoppingDecisionCard(props: ReactPrefabProps) {
  const run = () => props.onAction({ actionId: 'prepare-decision', toolName: props.toolBinding.selectedTool, slots: props.slots, toolArgs: props.toolBinding.toolArgs });
  const hasData = Boolean(props.toolResult?.data?.summary);

  // When a capability-aware ContentPlan is attached, derive the product label
  // and decision dimensions from the plan instead of a fixed 性能/预算/口碑
  // list. Without a plan we keep the explicit unassessed skeleton.
  const plan = props.contentPlan;
  const data = props.contentData;
  const planSubject = plan?.subjects[0];
  const product = planSubject?.label || props.slots.product || '购物决策';
  const budget = props.slots.budget ? `预算 ${props.slots.budget}` : '价格数据待接入';
  const headline = hasData ? '已生成决策建议' : '等待决策数据';
  const detail = hasData ? String(props.toolResult!.data!.summary) : (props.slots.criteria || '补充预算与关注维度');

  const dimensions = plan && plan.selectedFields.length > 0
    ? plan.selectedFields.map((field) => {
        const row = data?.rows.find((item) => item.subjectId === planSubject?.id);
        const raw = row?.values[field.fieldId];
        const value = raw === undefined || raw === null ? null : raw;
        return { label: field.displayLabel, value };
      })
    : ['性能', '预算匹配', '口碑'].map((label) => ({ label, value: null as number | string | null }));

  return (
    <WidgetShell
      {...props}
      className={styles.card}
      header={
        <div className={styles.head}>
          <div className={styles.bag}><ShoppingBag size={props.size === 'tiny' ? 17 : 21} /></div>
          <div>
            <strong>{product}</strong>
            <span>{budget}</span>
          </div>
        </div>
      }
      footer={props.size === 'large' ? <ActionButton onClick={run} disabled={props.busy}>生成决策预览</ActionButton> : undefined}
    >
      <div className={styles.verdict}>
        <div className={styles.verdictIcon}><Scale size={props.size === 'tiny' ? 18 : 26} /></div>
        <div>
          <b>{headline}</b>
          <p>{detail}</p>
        </div>
      </div>
      {props.size !== 'tiny' ? (
        <div className={styles.dimensions}>
          {dimensions.map((item) => (
            <div key={item.label} className={styles.dimension}>
              <label>
                <span>{item.label}</span>
                <span className={styles.tag}>{item.value === null ? '未评估' : String(item.value)}</span>
              </label>
              <span className={styles.track} />
            </div>
          ))}
        </div>
      ) : null}
    </WidgetShell>
  );
}
