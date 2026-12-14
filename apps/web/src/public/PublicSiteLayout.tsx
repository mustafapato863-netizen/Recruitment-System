import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { SghHeartIcon } from '../design-system/brand/sgh-logo';
import '../components/v2/v2-primitives.css';
import './public-v2.css';

export function PublicSiteLayout({
  organizationCode,
  organizationName,
  subtitle = 'Open opportunities',
  headerBadge,
  children,
}: {
  organizationCode?: string;
  organizationName?: string;
  subtitle?: string;
  headerBadge?: string;
  children: ReactNode;
}) {
  return (
    <div className="rf2-pub" data-ui="v2">
      <div className="rf2-pub__accent-bar" aria-hidden="true" />
      <header className="rf2-pub__header">
        <div className="rf2-pub__header-inner">
          <Link
            to={organizationCode ? `/careers/${encodeURIComponent(organizationCode)}/jobs` : '/portal'}
            className="rf2-pub__brand"
          >
            <span className="rf2-pub__brand-plate" aria-hidden="true">
              <SghHeartIcon size={24} />
            </span>
            <span className="rf2-pub__brand-copy">
              <strong className="rf2-pub__brand-name">
                {organizationName || 'Saudi German Health Careers'}
              </strong>
              <span className="rf2-pub__brand-sub">{subtitle}</span>
            </span>
          </Link>
          <span className="rf2-pub__header-meta">
            {headerBadge ? <Lock size={13} aria-hidden="true" /> : null}
            <span>{headerBadge || 'Powered by RecruitFlow'}</span>
          </span>
        </div>
      </header>
      {children}
      <footer className="rf2-pub__footer">
        <div className="rf2-pub__footer-inner">
          <span>RecruitFlow candidate application portal</span>
          <span>Your information is handled securely by the hiring organization.</span>
        </div>
      </footer>
    </div>
  );
}
