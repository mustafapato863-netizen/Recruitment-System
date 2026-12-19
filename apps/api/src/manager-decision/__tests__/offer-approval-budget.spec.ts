import { describe, expect, it, vi } from 'vitest';
import { normalizeError } from '../../common/errors/error-normalizer';
import { validateOfferBasePay } from '../offer-decision.service';

const salary = (amount: number, frequency = 'Monthly', currency = 'AED') => ({ type: 'Salary', amount, frequency, currency });
const request = { gradeId: null, grade: null, budgetMin: 4400, budgetMax: 7200, budgetCurrency: 'AED', budgetPeriod: 'Monthly' };
function harness(overrides: Partial<Parameters<typeof validateOfferBasePay>[4]['vacancyRequest']> = {}, canSee = true) {
  const findFirst = vi.fn().mockResolvedValue(null);
  const validate = (components: Parameters<typeof validateOfferBasePay>[3]) => validateOfferBasePay(
    { gradeBand: { findFirst } } as unknown as Parameters<typeof validateOfferBasePay>[0],
    'org-1', async () => canSee, components,
    { branchId: 'site-1', branch: { name: 'Site' }, vacancyRequest: { ...request, ...overrides } },
  );
  return { findFirst, validate };
}

describe('optional-grade approval budget', () => {
  it.each([4400, 7200])('accepts the inclusive monthly bound %s', async (amount) => {
    const { findFirst, validate } = harness();
    await expect(validate([salary(amount)])).resolves.toEqual({ source: 'requisitionBudget' });
    expect(findFirst).not.toHaveBeenCalled();
  });
  it('falls back for a graded requisition if there is no matching active band', async () => {
    const { findFirst, validate } = harness({ gradeId: 'grade-1', grade: { name: 'G1' } });
    await expect(validate([salary(6100)])).resolves.toEqual({ source: 'requisitionBudget' });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: 'org-1', gradeId: 'grade-1', branchId: 'site-1', currency: 'AED', status: 'Active' } }));
  });
  it('compares monthly and annual amounts without rounding away an annual cent', async () => {
    const { validate } = harness({ budgetMin: 52800, budgetMax: 86400, budgetPeriod: 'Annual' });
    await expect(validate([salary(7200)])).resolves.toEqual({ source: 'requisitionBudget' });
    await expect(validate([salary(86400.01, 'Annual')])).rejects.toMatchObject({ response: { code: 'OFFER_PAY_OUTSIDE_BUDGET' } });
  });
  it('does not treat one-time pay or a different currency as base pay within budget', async () => {
    const { validate } = harness();
    await expect(validate([salary(6100, 'Once')])).rejects.toMatchObject({ response: { code: 'OFFER_BASE_PAY_INVALID' } });
    await expect(validate([salary(6100, 'Monthly', 'EGP')])).rejects.toMatchObject({ response: { code: 'OFFER_BUDGET_CURRENCY_MISMATCH' } });
  });
  it('refuses an incomplete budget rather than assuming a pay period', async () => {
    await expect(harness({ budgetPeriod: null }).validate([salary(6100)])).rejects.toMatchObject({ response: { code: 'REQUISITION_SALARY_BUDGET_MISSING' } });
  });
  it('preserves the budget refusal code and redacts amounts in the HTTP error without pay permission', async () => {
    const body = await harness({}, false).validate([salary(7201)]).catch(normalizeError);
    expect(body).toMatchObject({ statusCode: 409, code: 'OFFER_PAY_OUTSIDE_BUDGET', message: 'Base pay is outside the requisition salary budget.' });
    expect(JSON.stringify(body)).not.toMatch(/4[,.]?400|7[,.]?20[01]/);
  });
});
