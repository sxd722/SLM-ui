import { Columns3, FlaskConical, Layers } from 'lucide-react';
import type { ReactPrefabProps } from '../types';
import { usePrefabState } from '../use-prefab-state';
import { WidgetShell } from '../components/shared/WidgetShell';
import styles from './ProductComparisonCard.module.css';

/**
 * Capability-aware product comparison matrix. Consumes a PrefabContentPlan +
 * ContentDataset from the deterministic Content Planner. Default comparison
 * dimensions are decided by entity type + AppFunction manifest (never a fixed
 * 性能/预算/口碑 list). The user can toggle dimension visibility from the
 * manifest's declared field set — this is a pure UI state change, it never
 * re-invokes the model.
 *
 * Without a contentPlan the card renders an explicit missing/preview state and
 * never fabricates product specs.
 */
export function ProductComparisonCard(props: ReactPrefabProps) {
  const plan = props.contentPlan;
  const data = props.contentData;

  // All field ids declared by the plan's manifest; the editor may only show
  // these. Hidden-set persists in prefabUiStateStore across regenerations.
  const manifestFieldIds = plan?.selectedFields.map((field) => field.fieldId) ?? [];
  const [hidden, patch] = usePrefabState<Record<string, boolean>>(props.instanceKey, {});
  const visibleFieldIds = manifestFieldIds.filter((id) => !hidden[id]);
  const fields = plan?.selectedFields.filter((field) => visibleFieldIds.includes(field.fieldId)) ?? [];
  const subjects = plan?.subjects ?? [];

  // Look up a subject's value for a field from the dataset (or null = missing).
  function value(subjectId: string, fieldId: string): number | string | null {
    const row = data?.rows.find((item) => item.subjectId === subjectId);
    const raw = row?.values[fieldId];
    if (raw === undefined || raw === null) return null;
    return raw;
  }

  const toggleField = (fieldId: string) => patch({ [fieldId]: !hidden[fieldId] });

  return (
    <WidgetShell
      {...props}
      className={styles.card}
      header={
        <div className={styles.head}>
          <div className={styles.matrixIcon}><Layers size={props.size === 'tiny' ? 17 : 21} /></div>
          <div>
            <strong>产品规格对比</strong>
            <span>{subjects.length} 个产品 · {fields.length} 个维度</span>
          </div>
        </div>
      }
    >
      {plan && subjects.length > 0 ? (
        props.size === 'tiny' ? (
          <div className={styles.summary}>
            <div>
              <b>{subjects.length}</b>
              <p>产品</p>
            </div>
            <div>
              <b>{fields.slice(0, 2).map((field) => field.displayLabel).join(' · ')}</b>
              <p>主要维度{fields.length > 2 ? ` · +${fields.length - 2}` : ''}</p>
            </div>
          </div>
        ) : (
          <div className={styles.matrixWrap}>
            <table className={styles.matrix}>
              <thead>
                <tr>
                  <th>产品</th>
                  {fields.map((field) => <th key={field.fieldId}>{field.displayLabel}</th>)}
                </tr>
              </thead>
              <tbody>
                {subjects.map((subject) => (
                  <tr key={subject.id}>
                    <th scope="row">{subject.label}</th>
                    {fields.map((field) => {
                      const v = value(subject.id, field.fieldId);
                      return (
                        <td key={field.fieldId} className={v === null ? styles.missing : typeof v === 'number' ? styles.num : ''}>
                          {v === null ? '数据缺失' : String(v)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className={styles.summary}>
          <div>
            <b>—</b>
            <p>未解析到对比产品；请补充产品名称</p>
          </div>
        </div>
      )}

      {props.size === 'large' && manifestFieldIds.length > 0 ? (
        <div className={styles.editor}>
          <span className={styles.editorLabel}><Columns3 size={12} /> 维度</span>
          {plan!.selectedFields.map((field) => (
            <button
              key={field.fieldId}
              type="button"
              className={!hidden[field.fieldId] ? styles.on : ''}
              onClick={() => toggleField(field.fieldId)}
            >
              {field.displayLabel}
            </button>
          ))}
        </div>
      ) : null}

      {data?.simulation ? (
        <span className={styles.provenance}><FlaskConical size={11} />simulation · {data.providerId}</span>
      ) : null}
    </WidgetShell>
  );
}
