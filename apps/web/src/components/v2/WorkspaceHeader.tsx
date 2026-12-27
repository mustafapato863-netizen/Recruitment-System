import type { ReactNode } from 'react';
import './workspace-header.css';

interface WorkspaceHeaderProps {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  back?: ReactNode;
  children?: ReactNode;
  variant?: 'default' | 'hero';
  eyebrow?: string;
  heroAside?: ReactNode;
}

export function WorkspaceHeaderV2({
  title,
  description,
  icon,
  actions,
  back,
  children,
  variant = 'default',
  eyebrow,
  heroAside,
}: WorkspaceHeaderProps) {
  const isHero = variant === 'hero';
  return (
    <header className={`rf2-workspace-head${isHero ? ' rf2-workspace-head--hero' : ''}`}>
      <div className="rf2-workspace-head__body">
        {isHero ? (
          <svg
            className="rf2-workspace-head__wave"
            viewBox="0 0 600 220"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d="M40 220 C 160 120, 260 210, 390 95 C 470 25, 535 110, 620 20" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
            <path d="M70 230 C 190 135, 290 220, 420 110 C 500 40, 560 125, 640 40" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.16" />
            <path d="M100 240 C 220 150, 315 230, 445 125 C 520 55, 580 140, 650 55" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.12" />
            <path d="M10 210 C 140 95, 250 185, 375 75 C 455 5, 520 90, 600 5" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.20" />
            <path d="M-20 205 C 120 80, 240 175, 360 65 C 445 -10, 515 80, 610 -5" fill="none" stroke="currentColor" strokeWidth="0.9" opacity="0.12" />
          </svg>
        ) : null}
        {back ? <div className="rf2-workspace-head__back">{back}</div> : null}
        <div className="rf2-workspace-head__row">
          <div className="rf2-workspace-head__identity">
            {icon && !isHero ? <span className="rf2-workspace-head__icon" aria-hidden="true">{icon}</span> : null}
            <div className="rf2-workspace-head__copy">
              {eyebrow ? <p className="rf2-workspace-head__eyebrow">{eyebrow}</p> : null}
              <h1>{title}</h1>
              {description ? <p>{description}</p> : null}
            </div>
          </div>
          {heroAside ? <div className="rf2-workspace-head__aside">{heroAside}</div> : null}
          {actions ? <div className="rf2-workspace-head__actions">{actions}</div> : null}
        </div>
      </div>
      {children ? <div className="rf2-workspace-head__bar">{children}</div> : null}
    </header>
  );
}
