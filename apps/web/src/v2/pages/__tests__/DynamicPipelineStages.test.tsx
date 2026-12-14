import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import * as fixtures from '../../api/__fixtures__/jobs';
import { JobPipelineV2 } from '../JobPipelineV2';

const api = vi.hoisted(() => ({ getApi: vi.fn(), postApi: vi.fn(), patchApi: vi.fn(), postFormDataApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'test-user', displayName: 'Test User', seat: 'manager' } }),
}));

describe('admin-configured pipeline stages', () => {
  beforeEach(() => {
    Object.values(api).forEach(fn => fn.mockReset());
    const names = ['Screening', 'HR Interview', 'Skills task', 'Review', 'Offer', 'Pre-Hire', 'Joined'];
    const pipelineStages = names.map((name, index) => ({
      id: 'step-' + index,
      name,
      stageType: name,
      stageKey: name === 'HR Interview' ? 'Interview' : name,
    }));
    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/vacancies/v1') {
        const job = fixtures.jobDetail();
        return { ...job, position: { ...job.position, title: 'Example role' }, pipelineStages };
      }
      if (path.startsWith('/applications?')) return {
        data: [{
          id: 'application-1',
          applicationCode: 'APP-TEST',
          stage: 'Skills task',
          candidate: { firstName: 'Test', lastName: 'Applicant' },
          allowedTransitions: [],
          version: 3,
        }],
        total: 1,
      };
      if (path.startsWith('/vacancies/v1/')) return [];
      throw new ApiError(404, 'not found');
    });
  });

  it('renders configured names and only offers the immediate next stage', async () => {
    const user = userEvent.setup();
    document.documentElement.setAttribute('data-ui', 'v2');
    render(
      <MemoryRouter initialEntries={['/vacancies/v1']}>
        <Routes><Route path="/vacancies/:id" element={<JobPipelineV2 />} /></Routes>
      </MemoryRouter>,
    );
    const board = await screen.findByRole('region', { name: 'Example role pipeline' });
    expect(within(board).getByRole('heading', { name: /HR Interview/ })).toBeInTheDocument();
    expect(within(board).getByRole('heading', { name: /Skills task/ })).toBeInTheDocument();
    expect(within(board).getByRole('link', { name: 'Test Applicant' })).toBeInTheDocument();

    await user.click(within(board).getByRole('button', { name: /Move .*to/i }));
    expect(within(board).getByRole('menuitem', { name: /^Review/ })).not.toHaveAttribute('aria-disabled', 'true');
    expect(within(board).getByRole('menuitem', { name: /^Offer/ })).toHaveAttribute('aria-disabled', 'true');
  });
});
