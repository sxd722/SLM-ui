import type { PropsWithChildren, ReactNode } from 'react';
import { AlertCircle, FlaskConical } from 'lucide-react';
import type { ReactPrefabProps } from '../../types';
import styles from './WidgetShell.module.css';

interface WidgetShellProps extends Pick<ReactPrefabProps, 'prefabId' | 'size' | 'missingData' | 'toolResult'>, PropsWithChildren {
  className?: string;
  header: ReactNode;
  footer?: ReactNode;
}

export function WidgetShell({ prefabId, size, missingData, toolResult, className = '', header, footer, children }: WidgetShellProps) {
  return (
    <article className={`${styles.shell} ${className}`} data-testid={`prefab-${prefabId}`} data-prefab-ready="true" data-size={size}>
      <div className={styles.header}>{header}</div>
      <div className={styles.body}>{children}</div>
      {missingData.length > 0 ? (
        <div className={styles.notice}><AlertCircle size={14} />需要补充：{missingData.join('、')}</div>
      ) : null}
      {toolResult?.provider === 'local-mock' ? (
        <div className={styles.mock}><FlaskConical size={12} />本地模拟 · {toolResult.status}</div>
      ) : null}
      {footer ? <div className={styles.footer}>{footer}</div> : null}
    </article>
  );
}

export function IconButton({ label, children, onClick, disabled = false }: PropsWithChildren<{ label: string; onClick(): void; disabled?: boolean }>) {
  return <button className={styles.iconButton} type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}>{children}</button>;
}

export function ActionButton({ children, onClick, disabled = false, secondary = false }: PropsWithChildren<{ onClick(): void; disabled?: boolean; secondary?: boolean }>) {
  return <button className={secondary ? styles.secondaryButton : styles.actionButton} type="button" onClick={onClick} disabled={disabled}>{children}</button>;
}

