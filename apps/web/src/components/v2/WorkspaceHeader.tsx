import type { ReactNode } from 'react';
import './workspace-header.css';

interface WorkspaceHeaderProps {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  back?: ReactNode;
  children?: ReactNode;
}

export function WorkspaceHeaderV2({ title, description, icon, actions, back, children }: WorkspaceHeaderProps) {
  return (
    <header className="rf2-workspace-head">
      <div className="rf2-workspace-head__body">
        {back ? <div className="rf2-workspace-head__back">{back}</div> : null}
        <div className="rf2-workspace-head__row">
          <div className="rf2-workspace-head__identity">
            {icon ? <span className="rf2-workspace-head__icon" aria-hidden="true">{icon}</span> : null}
            <div className="rf2-workspace-head__copy">
              <h1>{title}</h1>
              {description ? <p>{description}</p> : null}
            </div>
          </div>
          {actions ? <div className="rf2-workspace-head__actions">{actions}</div> : null}
        </div>
      </div>
      {children ? <div className="rf2-workspace-head__bar">{children}</div> : null}
    </header>
  );
}
