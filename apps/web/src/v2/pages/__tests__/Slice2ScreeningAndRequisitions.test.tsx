import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fileResponses } from '../../api/__fixtures__/applicationFile';

const api = vi.hoisted(() => ({ getApi: vi.fn(), postApi: vi.fn(), patchApi: vi.fn(), putApi: vi.fn() }));
const authState = vi.hoisted(() => ({
  user: {
    id: 'u-mariam',
    displayName: 'Mariam Farag',
    permissions: ['APPLICATION_VIEW', 'VACANCY_VIEW'] as string[],
  },
}));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ user: authState.user }) }));

import { ScreeningPageV2 } from '../ScreeningPageV2';

describe('Slice 2 — ScreeningPageV2 compensation visibility, incomparable fit, and Request information', () => {
  beforeEach(() => {
    Object.values(api).forEach((fn) => fn.mockReset());
    authState.user.id = 'u-mariam';
    authState.user.permissions = ['APPLICATION_VIEW', 'VACANCY_VIEW'];
  });

  it('hides current salary without VIEW_CURRENT_SALARY, never infers currency/period, and marks incomparable fit', async () => {
    const user = userEvent.setup();
    const fixtures = fileResponses('applied');
    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/screening/application/a1/context') {
        return {
          applicationId: 'a1',
          stage: 'Applied',
          candidateName: 'Ahmed Embaby',
          positionTitle: 'HRIS Developer',
          vacancySalaryRange: { min: 10000, max: 15000, currency: null, period: null },
          latestExpectedSalary: null,
          salaryFit: 'not-recorded',
        };
      }
      if (p === '/screening/application/a1/draft') return null;
      if (p in fixtures) return structuredClone(fixtures[p]);
      return [];
    });

    render(
      <MemoryRouter initialEntries={['/applications/a1/screening']}>
        <Routes>
          <Route path="/applications/:id/screening" element={<ScreeningPageV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByLabelText(/Expected salary/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Current salary/i)).toBeNull();
    expect((screen.getByLabelText(/Currency/i) as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText(/Salary period/i) as HTMLSelectElement).value).toBe('');

    await user.type(screen.getByLabelText(/Expected salary/i), '12000');
    expect(screen.getByTestId('salary-fit-status')).toHaveTextContent(/Incomparable/i);
  });

  it('shows current salary when authorized, supports MasterData catalogs, and triggers Request information flow', async () => {
    const user = userEvent.setup();
    authState.user.permissions = ['APPLICATION_VIEW', 'VACANCY_VIEW', 'VIEW_CURRENT_SALARY'];
    const fixtures = fileResponses('applied');
    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/master-data/catalog/screening-methods') return [{ name: 'WhatsApp', status: 'Active' }];
      if (p === '/master-data/catalog/screening-outcomes') return [{ name: 'Passed', status: 'Active' }, { name: 'On Hold', status: 'Active' }];
      if (p === '/master-data/catalog/screening-next-actions') return [{ name: 'Request information', status: 'Active' }];
      if (p === '/screening/application/a1/context') {
        return {
          applicationId: 'a1',
          stage: 'Applied',
          candidateName: 'Ahmed Embaby',
          positionTitle: 'HRIS Developer',
          vacancySalaryRange: { min: 10000, max: 15000, currency: 'SAR', period: 'Monthly' },
          latestCurrentSalary: { amount: 9000, currency: 'SAR', period: 'Monthly' },
          latestExpectedSalary: { amount: 12000, currency: 'SAR', period: 'Monthly' },
          salaryFit: 'within',
        };
      }
      if (p === '/screening/application/a1/draft') return null;
      if (p in fixtures) return structuredClone(fixtures[p]);
      return [];
    });
    api.postApi.mockResolvedValue({ id: 'res-1' });

    render(
      <MemoryRouter initialEntries={['/applications/a1/screening']}>
        <Routes>
          <Route path="/applications/:id/screening" element={<ScreeningPageV2 />} />
          <Route path="/applications/:id" element={<div>Application File Reached</div>} />
        </Routes>
      </MemoryRouter>,
    );

    const currentInput = (await screen.findByLabelText(/Current salary/i)) as HTMLInputElement;
    expect(currentInput.value).toBe('9000');
    expect(screen.getByTestId('salary-fit-status')).toHaveTextContent('Within Range');

    await user.selectOptions(screen.getByLabelText(/Method/i), 'WhatsApp');
    await user.type(screen.getByLabelText(/Evidence source/i), 'WhatsApp voice check');
    await user.type(screen.getByLabelText(/Screen note/i), 'Need SCFHS license number before interview.');
    await user.selectOptions(screen.getByRole('combobox', { name: /Next step/i }), 'Request information');
    await user.type(screen.getByLabelText(/Information requested/i), 'Send active SCFHS registration number.');
    await user.click(screen.getByRole('button', { name: 'Save and request information' }));

    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith('/screening', expect.objectContaining({
      applicationId: 'a1',
      method: 'WhatsApp',
      currentSalary: 9000,
      expectedSalary: 12000,
    })));
    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith('/applications/a1/request-information', expect.objectContaining({
      note: 'Send active SCFHS registration number.',
    })));
    expect(await screen.findByText('Application File Reached')).toBeInTheDocument();
  });
});
