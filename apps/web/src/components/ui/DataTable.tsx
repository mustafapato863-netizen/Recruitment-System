import type { HTMLAttributes, ReactNode } from 'react';

export const dataTableClasses = {
  table: 'min-w-[920px] w-full border-collapse text-start lg:min-w-full',
  head: 'bg-rf-surface-muted border-b border-[var(--hair)]',
  th: 'px-3 py-2.5 text-start text-[11px] font-semibold uppercase tracking-[0.04em] text-rf-ink-muted whitespace-nowrap',
  td: 'border-b border-[var(--hair)] px-3 py-3 text-start align-middle text-[13px] text-rf-ink',
  row: 'transition-colors hover:bg-rf-info-soft last:[&>td]:border-b-0 data-[selected=true]:bg-rf-action-soft/65 data-[selected=true]:shadow-[inset_2px_0_0_var(--color-action)]',
  primary: 'font-semibold text-rf-ink dark:text-white',
  secondary: 'mt-0.5 text-[11px] text-rf-ink-muted font-medium',
};

interface DataTableProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  tableClassName?: string;
  dense?: boolean;
}

export function DataTable({ children, className = '', tableClassName = '', dense = false, ...props }: DataTableProps) {
  const { 'aria-label': ariaLabel, ...rest } = props;
  return (
    <div
      {...rest}
      aria-label={ariaLabel}
      className={[
        'rf-scrollbar overflow-x-auto rounded-[20px] border border-[var(--glass-line)] bg-[var(--glass)] shadow-[var(--depth)] backdrop-blur-[22px] backdrop-saturate-[1.6]',
        dense ? '[&_th]:py-2 [&_th]:px-2.5 [&_td]:py-2 [&_td]:px-2.5' : '',
        className,
      ].filter(Boolean).join(' ')}
    >
      <table
        className={[dataTableClasses.table, tableClassName].filter(Boolean).join(' ')}
        aria-label={typeof ariaLabel === 'string' ? ariaLabel : undefined}
      >
        {typeof ariaLabel === 'string' ? <caption className="sr-only">{ariaLabel}</caption> : null}
        {children}
      </table>
    </div>
  );
}
