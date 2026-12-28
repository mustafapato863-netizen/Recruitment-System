import { lazy, Suspense } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { SkeletonV2 } from '../../components/v2/PageStates';
import { WorkspaceHeaderV2 } from '../../components/v2/WorkspaceHeader';
import { useV2Shell } from '../../components/v2/shell/AppShellV2';

const OperationalReportsPanel = lazy(() =>
  import('../components/OperationalReportsPanel').then((m) => ({ default: m.OperationalReportsPanel })),
);
const TeamResultV2 = lazy(() => import('./TeamResultV2').then((m) => ({ default: m.TeamResultV2 })));
const RecruiterReportsV2 = lazy(() => import('./RecruiterReportsV2').then((m) => ({ default: m.RecruiterReportsV2 })));
const AdminReportsV2 = lazy(() => import('../admin/AdminReportsV2').then((m) => ({ default: m.AdminReportsV2 })));

/** /reports: E08 Reports for Recruiter; M4 Team result + Reports for Manager; A4 Admin Reports for Admin. */
export function ReportsRoute() {
  const seat = useV2Shell()?.seat;
  const [params] = useSearchParams();
  const fallback = <SkeletonV2 lines={8} label="Loading reports…" />;
  if (params.get('source') === 'assistant' && params.get('report') === 'monthly') {
    return (
      <div className="rf2-jobs">
        <WorkspaceHeaderV2
          variant="hero"
          eyebrow="Saudi German Health · Reports"
          title="Monthly Manager Report"
          back={<Link className="rf2-link inline-flex min-h-9 items-center" to="/reports">Back to reports</Link>}
        />
        <Suspense fallback={fallback}>
          <OperationalReportsPanel
            summaryOnly
            initialTab="monthly"
            filters={{
              month: params.get('month'),
              from: params.get('from'),
              to: params.get('to'),
              country: params.get('country'),
              branchId: params.get('site'),
              departmentId: params.get('dept'),
              ownerId: params.get('owner'),
              vacancyId: params.get('job'),
            }}
          />
        </Suspense>
      </div>
    );
  }
  return (
    <Suspense fallback={fallback}>
      {seat === 'admin' ? <AdminReportsV2 /> : seat === 'employee' ? <RecruiterReportsV2 /> : <TeamResultV2 />}
    </Suspense>
  );
}
