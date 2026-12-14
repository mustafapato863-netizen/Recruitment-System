import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../../../components/v2/__tests__/axe';
import { HiringCaseDetailV2 } from '../HiringCaseDetailV2';

const auth = vi.hoisted(() => ({
  permissions: ['HIRING_VIEW', 'HIRING_MANAGE', 'RECORD_ACTUAL_JOINING'] as string[],
  roles: [{ code: 'RECRUITER', name: 'Recruiter' }],
}));

vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'u-1',
      displayName: 'Mariam Farag',
      email: 'mariam@sgh.local',
      permissions: auth.permissions,
      roles: auth.roles,
    },
  }),
}));

const api = vi.hoisted(() => ({ getApi: vi.fn(), patchApi: vi.fn(), postApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));

const sampleCase = {
  id: 'hc-1',
  applicationId: 'app-1',
  candidateName: 'Sara Mansour',
  positionTitle: 'Senior ICU Nurse',
  branchName: 'Jeddah',
  status: 'Awaiting Joining',
  ownerName: 'Mariam Farag',
  approvedHeadcount: 2,
  joinedHeadcount: 0,
  createdAt: '2026-10-01T08:00:00.000Z',
  updatedAt: '2026-10-02T08:00:00.000Z',
  complianceRequirements: [
    { id: 'c1', name: 'National ID', type: 'Identity', isRequired: true, status: 'Verified', verifiedAt: '2026-10-02T08:00:00.000Z' },
    { id: 'c2', name: 'SCFHS Licence', type: 'License', isRequired: true, status: 'Verified', verifiedAt: '2026-10-02T09:00:00.000Z' },
  ],
  approvals: [
    { id: 'ap1', roleCode: 'HR_DIRECTOR', status: 'Approved', approverName: 'Omar Khalil', decidedAt: '2026-10-02T10:00:00.000Z' },
  ],
};

function renderCase() {
  document.documentElement.setAttribute('data-ui', 'v2');
  return render(
    <MemoryRouter initialEntries={['/hires/hc-1']}>
      <Routes>
        <Route path="/hires/:id" element={<HiringCaseDetailV2 />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('HiringCaseDetailV2', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = ['HIRING_VIEW', 'HIRING_MANAGE', 'RECORD_ACTUAL_JOINING'];
    auth.roles = [{ code: 'RECRUITER', name: 'Recruiter' }];
    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/hiring/hc-1') return sampleCase;
      if (path.startsWith('/notes')) return [];
      return [];
    });
  });

  it('renders native V2 steps, checks readiness, joining controls, and passes axe', async () => {
    const { container } = renderCase();
    expect(await screen.findByRole('heading', { name: 'Sara Mansour', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Compliance checklist progress' })).toHaveAttribute('aria-valuenow', '100');
    expect(screen.getAllByRole('button', { name: 'Record actual joining' }).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Actual joining date')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('restricts LICENSE_CHECK-only users to licence items and hides joining/approval controls', async () => {
    auth.permissions = ['LICENSE_CHECK'];
    renderCase();
    expect(await screen.findByRole('heading', { name: 'Sara Mansour', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('SCFHS Licence')).toBeInTheDocument();
    expect(screen.queryByText('National ID')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record actual joining' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open pre-hire file' })).toBeInTheDocument();
  });
});
