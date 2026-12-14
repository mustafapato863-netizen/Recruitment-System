import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { axeViolations } from '../../../components/v2/__tests__/axe';
import { JobAnalyticsV2 } from '../JobAnalyticsV2';

const api = vi.hoisted(() => ({ fetchApi: vi.fn(), getApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));

const makeApp = (idx: number, stage = 'Screening', ageDays = 2) => ({
  id: `app-${idx}`,
  vacancyId: 'vac-1',
  candidateId: `cand-${idx}`,
  stage,
  source: idx % 2 === 0 ? 'LinkedIn' : 'Careers Site',
  appliedAt: new Date(Date.now() - ageDays * 86_400_000).toISOString(),
  createdAt: new Date(Date.now() - ageDays * 86_400_000).toISOString(),
  candidate: { firstName: 'Candidate', lastName: `${idx}` },
  primaryRecruiterName: 'Mariam Farag',
});

function renderAt(path = '/vacancies/vac-1/analytics') {
  document.documentElement.setAttribute('data-ui', 'v2');
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/vacancies/:id/analytics" element={<JobAnalyticsV2 />} />
        <Route path="/reports" element={<div>Reports landing</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('JobAnalyticsV2', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetches vacancy-scoped interviews, renders KPIs & paginated action table, and passes axe', async () => {
    const u = userEvent.setup();
    const apps = Array.from({ length: 12 }, (_, idx) => makeApp(idx + 1, idx === 0 ? 'Interview' : 'Screening', idx === 0 ? 10 : 2));
    api.fetchApi.mockResolvedValue({
      id: 'vac-1',
      title: 'Senior ICU Nurse',
      status: 'Open',
      branch: { name: 'Jeddah' },
      approvedHeadcount: 3,
      openedAt: new Date(Date.now() - 12 * 86_400_000).toISOString(),
      createdAt: new Date(Date.now() - 12 * 86_400_000).toISOString(),
      funnelCounts: { applied: 12, interviews: 1, offer: 0, joined: 0 },
    });
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/applications?vacancyId=vac-1')) return { data: apps, total: 12 };
      if (path === '/interviews?vacancyId=vac-1') return [{ id: 'iv-1', applicationId: 'app-1' }];
      if (path === '/users/interviewers') return [{ id: 'u1', displayName: 'Mariam Farag' }];
      throw new ApiError(404, `Unexpected ${path}`);
    });

    const { container } = renderAt();
    expect(await screen.findByRole('heading', { name: 'Senior ICU Nurse', level: 1 })).toBeInTheDocument();
    expect(api.getApi).toHaveBeenCalledWith('/interviews?vacancyId=vac-1');

    const table = screen.getByRole('table', { name: 'Applicants needing action' });
    expect(within(table).getAllByRole('row')).toHaveLength(11); // header + 10 rows
    expect(screen.getByText('Showing 1–10 of 12 applicants')).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Next' }));
    expect(within(table).getAllByRole('row')).toHaveLength(3); // header + 2 rows
    expect(screen.getByText('Showing 11–12 of 12 applicants')).toBeInTheDocument();

    expect(await axeViolations(container)).toEqual([]);
  });

  it('counts total applications from loaded records even when funnelCounts.applied is 0', async () => {
    const apps = [makeApp(1, 'Screening', 2), makeApp(2, 'Interview', 4), makeApp(3, 'Offer', 6)];
    api.fetchApi.mockResolvedValue({
      id: 'vac-2',
      title: 'Web Developer',
      status: 'Open',
      branch: { name: 'Riyadh' },
      approvedHeadcount: 1,
      openedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
      createdAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
      funnelCounts: { applied: 0, interviews: 1, offer: 1, joined: 0 },
    });
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/applications?vacancyId=vac-2')) return { data: apps, total: 3 };
      if (path === '/interviews?vacancyId=vac-2') return [];
      if (path === '/users/interviewers') return [];
      throw new ApiError(404, `Unexpected ${path}`);
    });

    renderAt('/vacancies/vac-2/analytics');
    expect(await screen.findByRole('heading', { name: 'Web Developer', level: 1 })).toBeInTheDocument();
    const kpiList = screen.getByRole('list', { name: 'Key job metrics' });
    expect(within(kpiList).getByText('Applications').closest('li')).toHaveTextContent('3');
  });

  it('renders ForbiddenStateV2 when the vacancy endpoint returns 403', async () => {
    api.fetchApi.mockRejectedValue(new ApiError(403, 'Forbidden'));
    api.getApi.mockResolvedValue([]);

    renderAt();
    expect(await screen.findByRole('heading', { name: 'You do not have access to this job' })).toBeInTheDocument();
  });
});
