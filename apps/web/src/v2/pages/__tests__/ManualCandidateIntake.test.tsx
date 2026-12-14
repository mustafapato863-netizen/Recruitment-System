import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadCvPageV2 } from '../UploadCvPageV2';

const api = vi.hoisted(() => ({ getApi: vi.fn(), postApi: vi.fn(), postFormDataApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'test-user', displayName: 'Test User', roles: [{ code: 'RECRUITER' }] } }),
}));

const job = {
  id: 'vacancy-1',
  vacancyCode: 'VAC-TEST-1',
  status: 'Open',
  approvedHeadcount: 1,
  joinedHeadcount: 0,
  department: 'Engineering',
  branch: { id: 'branch-1', name: 'Example branch' },
  position: { id: 'position-1', title: 'Example role' },
  requiredSkills: ['TypeScript'],
};

describe('manual candidate intake', () => {
  beforeEach(() => {
    Object.values(api).forEach(fn => fn.mockReset());
    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/vacancies/vacancy-1') return structuredClone(job);
      if (path.startsWith('/vacancies?')) return { data: [structuredClone(job)], total: 1 };
      return { data: [], total: 0 };
    });
    api.postApi.mockImplementation(async (path: string) => path.includes('duplicate')
      ? { matches: [], duplicates: [] }
      : path === '/candidates' ? { id: 'candidate-1', candidateCode: 'CAND-TEST-1' } : { id: 'application-1' });
  });

  it('creates a candidate and applies to the selected job without uploading a CV', async () => {
    render(
      <MemoryRouter initialEntries={['/vacancies/vacancy-1/upload-cv']}>
        <Routes><Route path="/vacancies/:id/upload-cv" element={<UploadCvPageV2 />} /></Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add manually' }));
    fireEvent.change(screen.getByLabelText(/^First name/), { target: { value: 'Sample' } });
    fireEvent.change(screen.getByLabelText(/^Last name/), { target: { value: 'Applicant' } });
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'sample@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: /Validate & View Job Fit/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm & Apply to Example role/ }));
    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith(
      '/applications', expect.objectContaining({ vacancyId: 'vacancy-1' }),
    ));
    expect(api.postFormDataApi).not.toHaveBeenCalled();
  });
});
