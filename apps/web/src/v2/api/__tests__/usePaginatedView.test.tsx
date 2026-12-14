import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaginationBarV2 } from '../../../components/v2';
import { axeViolations } from '../../../components/v2/__tests__/axe';
import { DEFAULT_PAGE_SIZE, usePaginatedView } from '../usePaginatedView';
import { clearViewCache, readViewCache, setViewCacheEnabled } from '../viewCache';

interface Row {
  id: string;
  label: string;
}

const makeRows = (count: number): Row[] =>
  Array.from({ length: count }, (_, idx) => ({ id: `r-${idx + 1}`, label: `Row ${idx + 1}` }));

function Harness({
  items,
  initialPage = 1,
  alwaysShow = false,
  onPrefetchNext,
}: {
  items: Row[];
  initialPage?: number;
  alwaysShow?: boolean;
  onPrefetchNext?: (nextPage: number) => void;
}) {
  const [page, setPage] = useState(initialPage);
  const pager = usePaginatedView({
    items,
    page,
    cacheKeyPrefix: 'test:rows',
    onPrefetchNext,
  });

  return (
    <div>
      <ul>
        {pager.pageRows.map((row) => (
          <li key={row.id}>{row.label}</li>
        ))}
      </ul>
      <PaginationBarV2
        alwaysShow={alwaysShow}
        ariaLabel="Rows pagination"
        itemLabel="rows"
        page={pager.safePage}
        pageCount={pager.pageCount}
        start={pager.start}
        end={pager.end}
        total={pager.total}
        onPageChange={setPage}
      />
    </div>
  );
}

describe('usePaginatedView + PaginationBarV2', () => {
  beforeEach(() => {
    document.documentElement.setAttribute('data-ui', 'v2');
    clearViewCache();
    setViewCacheEnabled(true);
  });

  afterEach(() => {
    setViewCacheEnabled(false);
    clearViewCache();
  });

  it('caps slices at 10 rows, pre-caches page N+1 in viewCache, and passes axe', async () => {
    const u = userEvent.setup();
    const onPrefetchNext = vi.fn();
    const items = makeRows(24);

    const { container } = render(<Harness items={items} onPrefetchNext={onPrefetchNext} />);

    expect(DEFAULT_PAGE_SIZE).toBe(10);
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByText('Showing 1–10 of 24 rows')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();

    await waitFor(() => {
      const nextCached = readViewCache<Row[]>('test:rows:p2');
      expect(nextCached?.data).toHaveLength(10);
      expect(nextCached?.data[0]?.label).toBe('Row 11');
    });
    expect(onPrefetchNext).toHaveBeenCalledWith(2);

    await u.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Showing 11–20 of 24 rows')).toBeInTheDocument();
    expect(screen.getByText('Row 11')).toBeInTheDocument();

    await waitFor(() => {
      const page3Cached = readViewCache<Row[]>('test:rows:p3');
      expect(page3Cached?.data).toHaveLength(4);
      expect(page3Cached?.data[0]?.label).toBe('Row 21');
    });
    expect(onPrefetchNext).toHaveBeenCalledWith(3);

    await u.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText('Showing 21–24 of 24 rows')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();

    expect(await axeViolations(container)).toEqual([]);
  });

  it('clamps safePage when items shrink and hides bar on single page unless alwaysShow is set', () => {
    const { rerender } = render(<Harness items={makeRows(25)} initialPage={3} />);
    expect(screen.getByText('Showing 21–25 of 25 rows')).toBeInTheDocument();

    rerender(<Harness items={makeRows(4)} initialPage={3} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.queryByRole('navigation', { name: 'Rows pagination' })).toBeNull();

    rerender(<Harness items={makeRows(4)} initialPage={3} alwaysShow />);
    expect(screen.getByRole('navigation', { name: 'Rows pagination' })).toBeInTheDocument();
    expect(screen.getByText('Showing 1–4 of 4 rows')).toBeInTheDocument();
  });
});
