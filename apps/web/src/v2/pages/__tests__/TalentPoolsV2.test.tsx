import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { TalentPoolDetailRoute, TalentPoolsListRoute } from '../TalentPoolsRoute';

const api = vi.hoisted(() => ({ getApi: vi.fn(), postApi: vi.fn(), patchApi: vi.fn(), deleteApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));

const emptyPage = { data: [], total: 0, page: 1, pageSize: 100 };
const detail = {
  pool: {
    id: 'pool-1',
    name: 'ICU nurses',
    description: 'People who can cover ICU',
    tags: ['nursing'],
    status: 'Active',
    updatedAt: '2026-10-01T08:00:00.000Z',
  },
  candidates: [],
  total: 0,
  page: 1,
  pageSize: 100,
};

function renderAt(path: string) {
  document.documentElement.setAttribute('data-ui', 'v2');
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/talent-pools" element={<TalentPoolsListRoute />} />
    <Route path="/talent-pools/:id" element={<TalentPoolDetailRoute />} />
  </Routes></MemoryRouter>);
}

function calledPaths() {
  return [...api.getApi.mock.calls, ...api.postApi.mock.calls, ...api.patchApi.mock.calls, ...api.deleteApi.mock.calls]
    .map((call) => String(call[0]));
}

beforeEach(() => {
  api.getApi.mockReset();
  api.postApi.mockReset();
  api.patchApi.mockReset();
  api.deleteApi.mockReset();
  api.getApi.mockResolvedValue(emptyPage);
});

describe('Talent pools page', () => {
  it('shows an empty list', async () => {
    renderAt('/talent-pools');
    expect(await screen.findByRole('heading', { name: 'No talent pools' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Talent pools' })).not.toBeInTheDocument();
  });

  it('shows a failed load', async () => {
    api.getApi.mockRejectedValue(new ApiError(500, 'Pools are unavailable.'));
    renderAt('/talent-pools');
    expect(await screen.findByRole('alert')).toHaveTextContent('Pools are unavailable.');
    expect(screen.queryByRole('heading', { name: 'No talent pools' })).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Talent pools' })).not.toBeInTheDocument();
  });

  it('shows a forbidden response', async () => {
    api.getApi.mockRejectedValue(new ApiError(403, 'no'));
    renderAt('/talent-pools');
    expect(await screen.findByText('You do not have access to this')).toBeInTheDocument();
    expect(screen.getByText('Your role does not include talent pools.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'No talent pools' })).not.toBeInTheDocument();
  });

  it('adds a member without calling an application stage API', async () => {
    const user = userEvent.setup();
    api.getApi.mockImplementation(async (path: string) => {
      const resource = path.split('?')[0];
      if (resource === '/talent-pools/pool-1') return structuredClone(detail);
      if (resource === '/candidates') {
        return { data: [{ id: 'c1', candidateCode: 'C-1', firstName: 'Heba', lastName: 'Mansour', status: 'Active', email: 'heba@x.test', phone: '+20 100' }], total: 1 };
      }
      throw new ApiError(404, 'not found');
    });
    api.postApi.mockResolvedValue({ id: 'membership-1' });
    renderAt('/talent-pools/pool-1');
    expect(await screen.findByRole('heading', { name: 'ICU nurses' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Person'), 'Heba');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.click(await screen.findByRole('radio', { name: 'Choose Heba Mansour' }));
    expect(screen.queryByText('heba@x.test')).not.toBeInTheDocument();
    expect(screen.queryByText('+20 100')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add to this pool' }));
    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith('/talent-pools/pool-1/candidates', { candidateId: 'c1' }));
    expect(calledPaths().some((path) => path.includes('/applications') || path.includes('stage'))).toBe(false);
  });

  it('renders Open person and Add to job links for active pool members and paginates members beyond page 1', async () => {
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/talent-pools/pool-1?page=1')) {
        return {
          ...structuredClone(detail),
          candidates: Array.from({ length: 100 }, (_, i) => ({
            id: `m-${i + 1}`,
            candidateId: `c-${i + 1}`,
            candidateName: `Nurse ${i + 1}`,
            source: 'Bank',
            addedAt: '2026-10-01T08:00:00.000Z',
          })),
          total: 101,
          page: 1,
          pageSize: 100,
        };
      }
      if (path.startsWith('/talent-pools/pool-1?page=2')) {
        return {
          ...structuredClone(detail),
          candidates: [
            {
              id: 'm-101',
              candidateId: 'c-101',
              candidateName: 'Nurse 101',
              source: 'Bank',
              addedAt: '2026-10-02T08:00:00.000Z',
            },
          ],
          total: 101,
          page: 2,
          pageSize: 100,
        };
      }
      throw new ApiError(404, 'not found');
    });
    const u = userEvent.setup();
    renderAt('/talent-pools/pool-1');
    expect(await screen.findByText('Nurse 1')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–10 of 101 members')).toBeInTheDocument();
    const openLinks = screen.getAllByRole('link', { name: 'Open person' });
    expect(openLinks).toHaveLength(10);
    expect(openLinks[0]).toHaveAttribute('href', '/candidates/c-1');
    const addJobLinks = screen.getAllByRole('link', { name: 'Add to job' });
    expect(addJobLinks[0]).toHaveAttribute('href', `/candidates?tab=bank&search=${encodeURIComponent('Nurse 1')}&candidateId=c-1&pool=pool-1`);
    // Paginate through cached 10-row slices to verify server page 2 (Nurse 101) is loaded and reachable
    const nextBtn = screen.getByRole('button', { name: 'Next' });
    for (let i = 0; i < 10; i += 1) {
      await u.click(nextBtn);
    }
    expect(screen.getByText('Nurse 101')).toBeInTheDocument();
    expect(screen.getByText('Showing 101–101 of 101 members')).toBeInTheDocument();
  });
});
