import type { HTMLAttributes, ReactNode } from 'react';

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  interactive?: boolean;
}

export function Card({ children, className = '', interactive = false, ...props }: CardProps) {
  return (
    <div
      {...props}
      className={[
        'rounded-[20px] border border-[var(--glass-line)] bg-[var(--glass)] p-4 shadow-[var(--depth)] backdrop-blur-[22px] backdrop-saturate-[1.6]',
        'transition-[border-color,box-shadow,background-color,transform] duration-200 ease-[var(--ease-soft)]',
        interactive ? 'hover:-translate-y-0.5 hover:bg-[var(--glass-strong)] hover:shadow-[var(--depth-hover)]' : '',
        className,
      ].filter(Boolean).join(' ')}
    >
      {children}
    </div>
  );
}
