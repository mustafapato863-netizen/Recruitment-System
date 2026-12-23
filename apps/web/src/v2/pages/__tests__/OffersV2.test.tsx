import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Offer } from '@recruitflow/contracts';
import { getApi } from '../../../api/client';
import { OffersV2 } from '../OffersV2';

vi.mock('../../../api/client', () => ({ getApi: vi.fn() }));
const getOffers = vi.mocked(getApi);

const rows: Offer[] = [
  {
    id: 'offer-1', organizationId: 'org-1', applicationId: 'app-1',
    vacancyId: 'vac-1', offerCode: 'OFF-001', status: 'Pending Approval',
    candidateName: 'Nora Candidate', positionTitle: 'Registered Nurse',
    createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-11-18T00:00:00Z',
  },
  {
    id: 'offer-2', organizationId: 'org-1', applicationId: 'app-2',
    vacancyId: 'vac-2', offerCode: 'OFF-002', status: 'Accepted',
    candidateName: 'Adam Candidate', positionTitle: 'Software Engineer',
    createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-11-15T00:00:00Z',
  },
];

function show(path = '/offers') {
  return render(<MemoryRouter initialEntries={[path]}><OffersV2 /></MemoryRouter>);
}

describe('OffersV2', () => {
  beforeEach(() => { getOffers.mockReset(); });

  it('loads persisted offers without exposing compensation and keeps offer-to-file deep links', async () => {
    getOffers.mockResolvedValue({ data: rows });
    show();
    expect(await screen.findByRole('link', { name: /^OFF-001/ })).toHaveAttribute('href', '/offers/offer-1?returnTo=%2Foffers');
    expect(screen.getByRole('link', { name: /^OFF-002/ })).toHaveAttribute('href', '/offers/offer-2?returnTo=%2Foffers');
    expect(within(screen.getByRole('table', { name: 'Offers' })).getAllByRole('row')).toHaveLength(3);
    expect(screen.queryByText('99999')).not.toBeInTheDocument();
    expect(getOffers).toHaveBeenCalledExactlyOnceWith('/offers');
  });

  it('filters by status, search and vacancy from the URL', async () => {
    const user = userEvent.setup();
    getOffers.mockResolvedValue(rows);
    show('/offers?vacancyId=vac-1');
    expect(await screen.findByRole('link', { name: /^OFF-001/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^OFF-002/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Accepted offers/ }));
    expect(screen.getByText('No offers found')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Offer status' }), 'all');
    expect(screen.getByRole('link', { name: /^OFF-001/ })).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Search offers' }), 'missing');
    expect(screen.getByText('No offers found')).toBeInTheDocument();
  });

  it('finds offers awaiting a response and shows only the non-pay deadline and next step', async () => {
    const user = userEvent.setup();
    getOffers.mockResolvedValue([...rows, {
      ...rows[0],
      id: 'offer-3',
      offerCode: 'OFF-003',
      status: 'Sent',
      currentVersion: { offerExpiry: '2025-06-15T00:00:00.000Z', monthlyPackage: 99999 },
    }]);
    show();
    await user.click(await screen.findByRole('button', { name: /Awaiting response/ }));
    const row = within(screen.getByRole('row', { name: /OFF-003/ }));
    expect(row.getByText('Awaiting candidate response')).toBeInTheDocument();
    expect(row.getByText('Response deadline passed · 15 Jun 2025')).toBeInTheDocument();
    expect(row.getByRole('link')).toHaveAttribute('href', '/offers/offer-3?returnTo=%2Foffers%3Fstatus%3DSent');
    expect(screen.queryByText('99999')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('link', { name: /^OFF-001/ })).toBeInTheDocument();
  });

  it('never renders separated recurring or one-time compensation fields on the offer index', async () => {
    getOffers.mockResolvedValue([
      {
        ...rows[0],
        currentVersion: {
          id: 'ov-rich',
          offerId: 'offer-1',
          versionNumber: 1,
          approvalStatus: 'Pending',
          isLocked: false,
          components: [],
          approvals: [],
          createdAt: '2026-10-01T00:00:00Z',
          monthlyPackage: 11000,
          annualFixed: 132000,
          monthlyRecurringTotal: 10000,
          annualRecurringTotal: 12000,
          oneTimeTotal: 5000,
        },
      },
    ]);
    show();
    expect(await screen.findByRole('link', { name: /^OFF-001/ })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/10,?000|11,?000|12,?000|5,?000|132,?000/);
  });

  it('fails visibly and offers a retry rather than silently showing an empty list', async () => {
    const user = userEvent.setup();
    getOffers.mockRejectedValueOnce(new Error('Offers service unavailable')).mockResolvedValueOnce(rows);
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Offers service unavailable');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('link', { name: /^OFF-001/ })).toBeInTheDocument());
  });
});
