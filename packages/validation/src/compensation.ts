export type CompensationType = 'Salary' | 'Allowance' | 'Benefit';
export type CompensationFrequency = 'Monthly' | 'Annual' | 'Once';

export interface CompensationComponentInput {
  id?: string | undefined;
  type: string;
  name: string;
  amount?: number | string | { toString(): string } | null | undefined;
  currency?: string | null | undefined;
  frequency?: string | null | undefined;
  isTaxable?: boolean | undefined;
  supersededAt?: Date | string | null | undefined;
}

export interface NormalizedCompensationComponent {
  id?: string | undefined;
  type: CompensationType;
  name: string;
  amount: number;
  amountCents: number;
  currency: string;
  frequency: CompensationFrequency;
  isTaxable: boolean;
}

export interface CompensationTypeBreakdown {
  monthlyRecurringTotal: number;
  annualRecurringTotal: number;
  oneTimeTotal: number;
  monthlyRecurringEquiv: number;
  annualizedRecurringEquiv: number;
}

export interface CurrencyCompensationSummary {
  currency: string;
  monthlyRecurringTotal: number;
  annualRecurringTotal: number;
  oneTimeTotal: number;
  monthlyRecurringEquiv: number;
  annualizedRecurringEquiv: number;
  byType: Record<CompensationType, CompensationTypeBreakdown>;
}

export interface OfferCompensationSummary {
  monthlyRecurringTotal: number;
  annualRecurringTotal: number;
  oneTimeTotal: number;
  monthlyRecurringEquiv: number;
  annualizedRecurringEquiv: number;
  primaryCurrency: string;
  mixedCurrencies: boolean;
  byCurrency: Record<string, CurrencyCompensationSummary>;
  byType: Record<CompensationType, CompensationTypeBreakdown>;
  activeComponentCount: number;
}

export interface CompensationComponentDiffItem {
  before: NormalizedCompensationComponent;
  after: NormalizedCompensationComponent;
  amountDelta: number;
  amountDeltaCents: number;
}

export interface CompensationDiff {
  added: NormalizedCompensationComponent[];
  updated: CompensationComponentDiffItem[];
  removed: NormalizedCompensationComponent[];
  unchanged: NormalizedCompensationComponent[];
  hasPayChange: boolean;
  beforeSummary: OfferCompensationSummary;
  afterSummary: OfferCompensationSummary;
}

const COMPENSATION_TYPES: readonly CompensationType[] = ['Salary', 'Allowance', 'Benefit'];

/**
 * Convert a monetary amount into integer minor units (1/100 of currency unit).
 * Uses fixed-4 rounding before Math.round to eliminate IEEE-754 float drift
 * (e.g. 19.99 * 100 = 1998.9999999999998 -> 1999).
 */
export function toMinorUnits(
  amount: number | string | { toString(): string } | null | undefined,
): number {
  if (amount === null || amount === undefined) return 0;
  const numeric = typeof amount === 'number' ? amount : Number(String(amount).trim());
  if (!Number.isFinite(numeric) || numeric === 0) return 0;
  const sign = numeric < 0 ? -1 : 1;
  const rounded = Math.round(Number((Math.abs(numeric) * 100).toFixed(4)));
  return rounded === 0 ? 0 : sign * rounded;
}

/** Convert integer minor units back to a 2-decimal currency number. */
export function fromMinorUnits(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return Number((Math.round(cents) / 100).toFixed(2));
}

export function normalizeCompensationType(type: string | null | undefined): CompensationType {
  const normalized = (type ?? '').trim().toLowerCase();
  if (normalized === 'salary') return 'Salary';
  if (normalized === 'benefit') return 'Benefit';
  return 'Allowance';
}

export function normalizeCompensationFrequency(
  frequency: string | null | undefined,
): CompensationFrequency {
  const normalized = (frequency ?? '').trim().toLowerCase();
  if (normalized === 'annual' || normalized === 'annually' || normalized === 'yearly') {
    return 'Annual';
  }
  if (normalized === 'once' || normalized === 'one-time' || normalized === 'onetime') {
    return 'Once';
  }
  return 'Monthly';
}

export function normalizeCompensationCurrency(
  currency: string | null | undefined,
  fallback = 'AED',
): string {
  const trimmed = (currency ?? '').trim().toUpperCase();
  return trimmed.length > 0 ? trimmed : fallback;
}

export function isActiveCompensationComponent(c: Pick<CompensationComponentInput, 'supersededAt'>): boolean {
  return c.supersededAt === null || c.supersededAt === undefined;
}

export function normalizeCompensationComponent(
  c: CompensationComponentInput,
  fallbackCurrency = 'AED',
): NormalizedCompensationComponent {
  const type = normalizeCompensationType(c.type);
  const amountCents = toMinorUnits(c.amount);
  const id = typeof c.id === 'string' && c.id.trim().length > 0 ? c.id.trim() : undefined;
  return {
    ...(id !== undefined ? { id } : {}),
    type,
    name: c.name.trim(),
    amount: fromMinorUnits(amountCents),
    amountCents,
    currency: normalizeCompensationCurrency(c.currency, fallbackCurrency),
    frequency: normalizeCompensationFrequency(c.frequency),
    isTaxable: c.isTaxable ?? type === 'Salary',
  };
}

interface BucketCents {
  monthlyCents: number;
  annualCents: number;
  oneTimeCents: number;
}

function emptyBucket(): BucketCents {
  return { monthlyCents: 0, annualCents: 0, oneTimeCents: 0 };
}

function addToBucket(bucket: BucketCents, frequency: CompensationFrequency, amountCents: number): void {
  if (frequency === 'Monthly') {
    bucket.monthlyCents += amountCents;
  } else if (frequency === 'Annual') {
    bucket.annualCents += amountCents;
  } else {
    bucket.oneTimeCents += amountCents;
  }
}

function finalizeBucket(bucket: BucketCents): CompensationTypeBreakdown {
  const monthlyRecurringTotal = fromMinorUnits(bucket.monthlyCents);
  const annualRecurringTotal = fromMinorUnits(bucket.annualCents);
  const oneTimeTotal = fromMinorUnits(bucket.oneTimeCents);
  const monthlyRecurringEquiv = fromMinorUnits(
    bucket.monthlyCents + Math.round(bucket.annualCents / 12),
  );
  const annualizedRecurringEquiv = fromMinorUnits(bucket.monthlyCents * 12 + bucket.annualCents);
  return {
    monthlyRecurringTotal,
    annualRecurringTotal,
    oneTimeTotal,
    monthlyRecurringEquiv,
    annualizedRecurringEquiv,
  };
}

function emptyTypeBreakdownRecord(): Record<CompensationType, CompensationTypeBreakdown> {
  return {
    Salary: finalizeBucket(emptyBucket()),
    Allowance: finalizeBucket(emptyBucket()),
    Benefit: finalizeBucket(emptyBucket()),
  };
}

/**
 * Calculate accurate monetary totals for active (`supersededAt == null`) offer components.
 *
 * Rules:
 * - `monthlyRecurringTotal` sums strictly `frequency === 'Monthly'`.
 * - `annualRecurringTotal` sums strictly `frequency === 'Annual'`.
 * - `oneTimeTotal` sums strictly `frequency === 'Once'`.
 * - `Once` is NEVER converted into or added to monthly/annual recurring figures.
 * - `monthlyRecurringEquiv` / `annualizedRecurringEquiv` convert strictly between `Monthly` and `Annual`
 *   for legacy `monthlyPackage`/`annualFixed` compatibility and budget/band comparisons.
 */
export function calculateOfferCompensationSummary(
  components: readonly CompensationComponentInput[],
  defaultCurrency = 'AED',
): OfferCompensationSummary {
  const active = components
    .filter(isActiveCompensationComponent)
    .map((c) => normalizeCompensationComponent(c, defaultCurrency));

  const overallBucket = emptyBucket();
  const overallTypeBuckets: Record<CompensationType, BucketCents> = {
    Salary: emptyBucket(),
    Allowance: emptyBucket(),
    Benefit: emptyBucket(),
  };

  const currencyBuckets = new Map<
    string,
    { overall: BucketCents; byType: Record<CompensationType, BucketCents> }
  >();

  let salaryCurrency: string | undefined;

  for (const item of active) {
    if (item.type === 'Salary' && salaryCurrency === undefined) {
      salaryCurrency = item.currency;
    }

    addToBucket(overallBucket, item.frequency, item.amountCents);
    addToBucket(overallTypeBuckets[item.type], item.frequency, item.amountCents);

    let entry = currencyBuckets.get(item.currency);
    if (!entry) {
      entry = {
        overall: emptyBucket(),
        byType: {
          Salary: emptyBucket(),
          Allowance: emptyBucket(),
          Benefit: emptyBucket(),
        },
      };
      currencyBuckets.set(item.currency, entry);
    }
    addToBucket(entry.overall, item.frequency, item.amountCents);
    addToBucket(entry.byType[item.type], item.frequency, item.amountCents);
  }

  const byCurrency: Record<string, CurrencyCompensationSummary> = {};
  for (const [currency, entry] of currencyBuckets.entries()) {
    const finalizedOverall = finalizeBucket(entry.overall);
    byCurrency[currency] = {
      currency,
      ...finalizedOverall,
      byType: {
        Salary: finalizeBucket(entry.byType.Salary),
        Allowance: finalizeBucket(entry.byType.Allowance),
        Benefit: finalizeBucket(entry.byType.Benefit),
      },
    };
  }

  const byType: Record<CompensationType, CompensationTypeBreakdown> = emptyTypeBreakdownRecord();
  for (const t of COMPENSATION_TYPES) {
    byType[t] = finalizeBucket(overallTypeBuckets[t]);
  }

  const currencies = [...currencyBuckets.keys()];
  const primaryCurrency = salaryCurrency ?? currencies[0] ?? defaultCurrency;

  return {
    ...finalizeBucket(overallBucket),
    primaryCurrency,
    mixedCurrencies: currencies.length > 1,
    byCurrency,
    byType,
    activeComponentCount: active.length,
  };
}

function componentMatchKey(c: NormalizedCompensationComponent): string {
  return `${c.type}|${c.name.trim().toLowerCase()}|${c.currency}|${c.frequency}`;
}

function isLegacySalaryAliasPair(a: string, b: string): boolean {
  const aliases = new Set(['basic', 'base pay', 'base salary']);
  return aliases.has(a.trim().toLowerCase()) && aliases.has(b.trim().toLowerCase());
}

function componentsEquivalent(
  before: NormalizedCompensationComponent,
  after: NormalizedCompensationComponent,
): boolean {
  const sameName =
    before.name.trim().toLowerCase() === after.name.trim().toLowerCase() ||
    (before.type === 'Salary' &&
      after.type === 'Salary' &&
      isLegacySalaryAliasPair(before.name, after.name));
  return (
    before.type === after.type &&
    sameName &&
    before.amountCents === after.amountCents &&
    before.currency === after.currency &&
    before.frequency === after.frequency &&
    before.isTaxable === after.isTaxable
  );
}

/**
 * Compare active components before and after an edit.
 * Matches existing components by `id` first, then `(type, name, currency, frequency)`,
 * then falls back to matching a single Salary slot when legacy `basePay` renames `Basic` <-> `Base pay`.
 */
export function computeCompensationDiff(
  beforeComponents: readonly CompensationComponentInput[],
  afterComponents: readonly CompensationComponentInput[],
  defaultCurrency = 'AED',
): CompensationDiff {
  const beforeActive = beforeComponents
    .filter(isActiveCompensationComponent)
    .map((c) => normalizeCompensationComponent(c, defaultCurrency));
  const afterActive = afterComponents
    .filter(isActiveCompensationComponent)
    .map((c) => normalizeCompensationComponent(c, defaultCurrency));

  const matchedBeforeIndices = new Set<number>();
  const matchedAfterIndices = new Set<number>();
  const pairs: Array<{ beforeIndex: number; afterIndex: number }> = [];

  // Pass 1: exact id match
  for (let ai = 0; ai < afterActive.length; ai += 1) {
    const afterItem = afterActive[ai];
    if (!afterItem?.id) continue;
    const bi = beforeActive.findIndex(
      (b, idx) => !matchedBeforeIndices.has(idx) && b.id === afterItem.id,
    );
    if (bi >= 0) {
      matchedBeforeIndices.add(bi);
      matchedAfterIndices.add(ai);
      pairs.push({ beforeIndex: bi, afterIndex: ai });
    }
  }

  // Pass 2: canonical (type, name, currency, frequency)
  for (let ai = 0; ai < afterActive.length; ai += 1) {
    if (matchedAfterIndices.has(ai)) continue;
    const afterItem = afterActive[ai];
    if (!afterItem) continue;
    const key = componentMatchKey(afterItem);
    const bi = beforeActive.findIndex(
      (b, idx) => !matchedBeforeIndices.has(idx) && componentMatchKey(b) === key,
    );
    if (bi >= 0) {
      matchedBeforeIndices.add(bi);
      matchedAfterIndices.add(ai);
      pairs.push({ beforeIndex: bi, afterIndex: ai });
    }
  }

  // Pass 3: matching Salary slot (handles Basic <-> Base pay or basePay edits without id)
  const unmatchedBeforeSalaries = beforeActive
    .map((b, idx) => ({ b, idx }))
    .filter(({ b, idx }) => !matchedBeforeIndices.has(idx) && b.type === 'Salary');
  const unmatchedAfterSalaries = afterActive
    .map((a, idx) => ({ a, idx }))
    .filter(({ a, idx }) => !matchedAfterIndices.has(idx) && a.type === 'Salary');
  if (unmatchedBeforeSalaries.length === 1 && unmatchedAfterSalaries.length === 1) {
    const bEntry = unmatchedBeforeSalaries[0]!;
    const aEntry = unmatchedAfterSalaries[0]!;
    matchedBeforeIndices.add(bEntry.idx);
    matchedAfterIndices.add(aEntry.idx);
    pairs.push({ beforeIndex: bEntry.idx, afterIndex: aEntry.idx });
  }

  // Pass 4: same (type, name) when currency or frequency changed without id
  for (let ai = 0; ai < afterActive.length; ai += 1) {
    if (matchedAfterIndices.has(ai)) continue;
    const afterItem = afterActive[ai];
    if (!afterItem) continue;
    const nameKey = `${afterItem.type}|${afterItem.name.trim().toLowerCase()}`;
    const bi = beforeActive.findIndex(
      (b, idx) =>
        !matchedBeforeIndices.has(idx) && `${b.type}|${b.name.trim().toLowerCase()}` === nameKey,
    );
    if (bi >= 0) {
      matchedBeforeIndices.add(bi);
      matchedAfterIndices.add(ai);
      pairs.push({ beforeIndex: bi, afterIndex: ai });
    }
  }

  const unchanged: NormalizedCompensationComponent[] = [];
  const updated: CompensationComponentDiffItem[] = [];

  for (const { beforeIndex, afterIndex } of pairs) {
    const before = beforeActive[beforeIndex]!;
    const after = afterActive[afterIndex]!;
    if (componentsEquivalent(before, after)) {
      unchanged.push(after);
    } else {
      const deltaCents = after.amountCents - before.amountCents;
      updated.push({
        before,
        after,
        amountDeltaCents: deltaCents,
        amountDelta: fromMinorUnits(deltaCents),
      });
    }
  }

  const removed = beforeActive.filter((_, idx) => !matchedBeforeIndices.has(idx));
  const added = afterActive.filter((_, idx) => !matchedAfterIndices.has(idx));

  return {
    added,
    updated,
    removed,
    unchanged,
    hasPayChange: added.length > 0 || updated.length > 0 || removed.length > 0,
    beforeSummary: calculateOfferCompensationSummary(beforeActive, defaultCurrency),
    afterSummary: calculateOfferCompensationSummary(afterActive, defaultCurrency),
  };
}
