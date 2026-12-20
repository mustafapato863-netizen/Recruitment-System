import { describe, expect, it } from 'vitest';
import {
  calculateOfferCompensationSummary,
  computeCompensationDiff,
  fromMinorUnits,
  toMinorUnits,
} from '../compensation';

describe('compensation helper', () => {
  it('uses integer minor-unit math without floating-point drift', () => {
    expect(toMinorUnits(19.99)).toBe(1999);
    expect(toMinorUnits(1.005)).toBe(101);
    expect(toMinorUnits(-0.995)).toBe(-100);
    expect(Object.is(toMinorUnits(-0), 0)).toBe(true);
    expect(Object.is(toMinorUnits(-0.001), 0)).toBe(true);
    expect(fromMinorUnits(1999 + 1)).toBe(20);

    const summary = calculateOfferCompensationSummary([
      { type: 'Salary', name: 'Basic', amount: 10000.1, currency: 'AED', frequency: 'Monthly' },
      { type: 'Allowance', name: 'Housing', amount: 2000.2, currency: 'AED', frequency: 'Monthly' },
      { type: 'Benefit', name: 'Transport', amount: 0.3, currency: 'AED', frequency: 'Monthly' },
    ]);
    expect(summary.monthlyRecurringTotal).toBe(12000.6);
    expect(summary.annualRecurringTotal).toBe(0);
    expect(summary.oneTimeTotal).toBe(0);
    expect(summary.annualizedRecurringEquiv).toBe(144007.2);
  });

  it('keeps Monthly, Annual, and Once strictly separated and excludes Once from recurring equivalents', () => {
    const summary = calculateOfferCompensationSummary([
      { type: 'Salary', name: 'Basic', amount: 10000, currency: 'AED', frequency: 'Monthly' },
      { type: 'Allowance', name: 'Annual Housing', amount: 12000, currency: 'AED', frequency: 'Annual' },
      { type: 'Allowance', name: 'Monthly Meal', amount: 1000, currency: 'AED', frequency: 'Monthly' },
      { type: 'Benefit', name: 'Sign-on Bonus', amount: 15000, currency: 'AED', frequency: 'Once' },
      { type: 'Salary', name: 'Old Superseded', amount: 99999, currency: 'AED', frequency: 'Monthly', supersededAt: new Date() },
    ]);

    expect(summary.monthlyRecurringTotal).toBe(11000);
    expect(summary.annualRecurringTotal).toBe(12000);
    expect(summary.oneTimeTotal).toBe(15000);
    expect(summary.monthlyRecurringEquiv).toBe(12000);
    expect(summary.annualizedRecurringEquiv).toBe(144000);
    expect(summary.activeComponentCount).toBe(4);
    expect(summary.byType.Salary.monthlyRecurringTotal).toBe(10000);
    expect(summary.byType.Allowance.monthlyRecurringTotal).toBe(1000);
    expect(summary.byType.Allowance.annualRecurringTotal).toBe(12000);
    expect(summary.byType.Benefit.oneTimeTotal).toBe(15000);
    expect(summary.byType.Benefit.monthlyRecurringEquiv).toBe(0);
    expect(summary.byType.Benefit.annualizedRecurringEquiv).toBe(0);
  });

  it('groups by currency and preserves AED/EGP/SAR codes', () => {
    const summary = calculateOfferCompensationSummary([
      { type: 'Salary', name: 'Basic', amount: 20000, currency: 'egp', frequency: 'Monthly' },
      { type: 'Benefit', name: 'Relocation', amount: 5000, currency: 'AED', frequency: 'Once' },
    ]);
    expect(summary.primaryCurrency).toBe('EGP');
    expect(summary.mixedCurrencies).toBe(true);
    expect(summary.byCurrency.EGP?.monthlyRecurringTotal).toBe(20000);
    expect(summary.byCurrency.AED?.oneTimeTotal).toBe(5000);
  });

  it('computes diff accurately matching by id and canonical fields while ignoring superseded rows', () => {
    const before = [
      { id: 'c1', type: 'Salary', name: 'Basic', amount: 12000, currency: 'AED', frequency: 'Monthly' },
      { id: 'c2', type: 'Allowance', name: 'Housing', amount: 4000, currency: 'AED', frequency: 'Monthly' },
      { id: 'c3', type: 'Benefit', name: 'Relocation', amount: 5000, currency: 'AED', frequency: 'Once' },
      { id: 'c-old', type: 'Allowance', name: 'Old', amount: 999, currency: 'AED', frequency: 'Monthly', supersededAt: '2026-01-01T00:00:00Z' },
    ];
    const after = [
      { id: 'c1', type: 'Salary', name: 'Basic', amount: 14000, currency: 'AED', frequency: 'Monthly' },
      { id: 'c2', type: 'Allowance', name: 'Housing', amount: 4000, currency: 'AED', frequency: 'Monthly' },
      { type: 'Benefit', name: 'Sign-on', amount: 3000, currency: 'AED', frequency: 'Once' },
    ];

    const diff = computeCompensationDiff(before, after);
    expect(diff.hasPayChange).toBe(true);
    expect(diff.unchanged.map((c) => c.id)).toEqual(['c2']);
    expect(diff.updated).toHaveLength(1);
    expect(diff.updated[0]).toMatchObject({
      before: { id: 'c1', amount: 12000 },
      after: { id: 'c1', amount: 14000 },
      amountDelta: 2000,
    });
    expect(diff.added.map((c) => c.name)).toEqual(['Sign-on']);
    expect(diff.removed.map((c) => c.id)).toEqual(['c3']);
    expect(diff.beforeSummary.monthlyRecurringTotal).toBe(16000);
    expect(diff.afterSummary.monthlyRecurringTotal).toBe(18000);
    expect(diff.beforeSummary.oneTimeTotal).toBe(5000);
    expect(diff.afterSummary.oneTimeTotal).toBe(3000);
  });

  it('treats unchanged Basic <-> Base pay legacy salary slot as unchanged', () => {
    const diff = computeCompensationDiff(
      [{ id: 'c1', type: 'Salary', name: 'Basic', amount: 12000, currency: 'AED', frequency: 'Monthly', isTaxable: true }],
      [{ type: 'Salary', name: 'Base pay', amount: 12000, currency: 'AED', frequency: 'Monthly', isTaxable: true }],
    );
    expect(diff.hasPayChange).toBe(false);
    expect(diff.unchanged).toHaveLength(1);
  });
});
