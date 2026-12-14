import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { CandidatesV2 } from '../../v2/pages/CandidatesV2';
import { OpenJobsV2 } from '../../v2/pages/OpenJobsV2';
import { JobAnalyticsV2 } from '../../v2/pages/JobAnalyticsV2';
import { downloadApi, fetchApi, getApi } from '../../api/client';
import { clearViewCache } from '../../v2/api/viewCache';

vi.mock('../../api/client', () => ({
  fetchApi: vi.fn(),
  getApi: vi.fn(),
  postApi: vi.fn(),
  downloadApi: vi.fn(),
}));

vi.mock('../../auth/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'usr-1',
      displayName: 'System Admin',
      email: 'admin@hospital.sa',
      roles: [{ id: 'r1', name: 'ADMIN', code: 'ADMIN' }],
      permissions: [
        'CANDIDATE_CREATE',
        'CANDIDATE_VIEW',
        'VACANCY_VIEW',
        'VACANCY_REQUEST_CREATE',
      ],
    },
  }),
}));

describe('No Excel export actions in the V2 workspace', () => {
  beforeEach(() => {
    clearViewCache();
    vi.clearAllMocks();
  });

  it('does not advertise or invoke Excel export from CandidatesV2', async () => {
    vi.mocked(getApi).mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20 });
    render(<MemoryRouter><CandidatesV2 /></MemoryRouter>);
    await waitFor(() => expect(getApi).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /export candidates to excel|export xlsx/i })).not.toBeInTheDocument();
    expect(downloadApi).not.toHaveBeenCalled();
  });

  it('does not offer Export XLSX on OpenJobsV2', async () => {
    vi.mocked(getApi).mockResolvedValue({ data: [], redacted: [] });
    render(<MemoryRouter><OpenJobsV2 /></MemoryRouter>);
    await waitFor(() => expect(getApi).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /export xlsx|export.*excel/i })).not.toBeInTheDocument();
    expect(downloadApi).not.toHaveBeenCalled();
  });

  it('does not offer CSV or Excel export on JobAnalyticsV2', async () => {
    vi.mocked(fetchApi).mockResolvedValue({ id: 'v1', title: 'ICU Nurse', status: 'Open' });
    vi.mocked(getApi).mockResolvedValue({ data: [], total: 0 });
    render(
      <MemoryRouter initialEntries={['/vacancies/v1/analytics']}>
        <Routes>
          <Route path="/vacancies/:id/analytics" element={<JobAnalyticsV2 />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'ICU Nurse' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /export/i })).not.toBeInTheDocument();
  });
});
