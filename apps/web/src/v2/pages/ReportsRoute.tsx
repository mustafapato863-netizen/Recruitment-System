import { Link, useSearchParams } from 'react-router-dom';
import { WorkspaceHeaderV2 } from '../../components/v2/WorkspaceHeader';
import { OperationalReportsPanel } from '../components/OperationalReportsPanel';
import { useV2Shell } from '../../components/v2/shell/AppShellV2';
import { TeamResultV2 } from './TeamResultV2';
import { RecruiterReportsV2 } from './RecruiterReportsV2';
import { AdminReportsV2 } from '../admin/AdminReportsV2';

/** /reports: E08 Reports for Recruiter; M4 Team result + Reports for Manager; A4 Admin Reports for Admin. */
export function ReportsRoute() {
  const seat = useV2Shell()?.seat;
  const [params] = useSearchParams();
  if (params.get('source') === 'assistant' && params.get('report') === 'monthly') {
    return (
      <div className="rf2-jobs">
        <WorkspaceHeaderV2
          title="Monthly Manager Report"
          back={<Link className="rf2-link" to="/reports">Back to reports</Link>}
        />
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
      </div>
    );
  }
  if (seat === 'admin') return <AdminReportsV2 />;
  if (seat === 'employee') return <RecruiterReportsV2 />;
  return <TeamResultV2 />;
}
