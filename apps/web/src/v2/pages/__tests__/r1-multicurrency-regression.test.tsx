import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import * as fx from '../../api/__fixtures__/teamWork';

const api = vi.hoisted(() => ({ getApi: vi.fn(), postApi: vi.fn(), patchApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({
  ...(await vi.importActual<object>('../../../api/client')),
  ...api,
}));
vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'u-karim',
      displayName: 'Karim Hassan',
      permissions: ['APPLICATION_VIEW', 'OFFER_PAY_VIEW'],
      roles: [{ code: 'HIRING_MANAGER' }],
    },
  }),
}));

import { OfferDecisionDrawer } from '../../drawers/OfferDecisionDrawer';

describe('R1 OfferDecisionDrawer multi-currency regression', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const multiCurrencyOffer = {
      ...fx.pendingOffers[0],
      currentVersion: {
        ...(fx.pendingOffers[0].versions as Array<Record<string, unknown>>)[0],
        versionStamp: '2026-10-30T10:00:00.000Z',
        components: [
          { id: 'c-sal', type: 'Salary', name: 'Basic', amount: 12000, currency: 'AED', frequency: 'Monthly', isTaxable: true },
          { id: 'c-ben', type: 'Benefit', name: 'Cairo Relocation', amount: 25000, currency: 'EGP', frequency: 'Once', isTaxable: false },
        ],
      },
    };
    const responses: Record<string, unknown> = {
      ...fx.decisionPaths(),
      '/offers/o1': multiCurrencyOffer,
    };
    api.getApi.mockImplementation(async (p: string) => {
      if (p in responses) return structuredClone(responses[p]);
      throw new ApiError(404, `nf ${p}`);
    });
  });

  it('preserves distinct component currencies on multi-currency offers without triggering a false diff', async () => {
    const u = userEvent.setup();
    api.postApi.mockResolvedValue({ id: 'd1', decision: 'Approve', toStatus: 'Approved' });
    document.documentElement.setAttribute('data-ui', 'v2');

    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route
            path="*"
            element={
              <OfferDecisionDrawer
                offerId="o1"
                ownerName="Mariam Farag"
                showPay
                onClose={() => undefined}
                onDone={() => undefined}
              />
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Offer for Lina Hassan' });
    await within(dialog).findByText('Submitted by Mariam Farag');

    // No user edits were made: there must be no false compensation diff / confirmation prompt
    expect(within(dialog).queryByTestId('compensation-diff')).toBeNull();

    await u.click(within(dialog).getByRole('button', { name: 'Approve offer' }));
    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith(
        '/offers/o1/versions/ov1/decision',
        expect.objectContaining({
          decision: 'Approve',
          components: expect.arrayContaining([
            expect.objectContaining({ id: 'c-sal', currency: 'AED' }),
            expect.objectContaining({ id: 'c-ben', currency: 'EGP' }),
          ]),
        }),
      ),
    );
  });
});
