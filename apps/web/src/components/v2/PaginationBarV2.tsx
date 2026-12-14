import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ButtonV2 } from './Button';

export interface PaginationBarV2Props {
  ariaLabel: string;
  page: number;
  pageCount: number;
  start: number;
  end: number;
  total: number;
  itemLabel?: string;
  prevAriaLabel?: string;
  nextAriaLabel?: string;
  compact?: boolean;
  alwaysShow?: boolean;
  onPageChange: (nextPage: number) => void;
}

/**
 * Standardized accessible pagination bar for V2 tables and cards.
 * Renders nothing when all rows fit on a single page unless `alwaysShow` is true.
 */
export function PaginationBarV2({
  ariaLabel,
  page,
  pageCount,
  start,
  end,
  total,
  itemLabel,
  prevAriaLabel,
  nextAriaLabel,
  compact = false,
  alwaysShow = false,
  onPageChange,
}: PaginationBarV2Props) {
  if (!alwaysShow && pageCount <= 1) return null;
  const rangeText = itemLabel ? `Showing ${start}–${end} of ${total} ${itemLabel}` : `${start}–${end} of ${total}`;

  return (
    <div
      className={compact ? 'rf2-pager rf2-pager--compact' : 'rf2-pager'}
      role="navigation"
      aria-label={ariaLabel}
    >
      <span className="rf2-pager__summary" aria-live="polite">{rangeText}</span>
      <div className="rf2-pager__controls">
        <ButtonV2
          kind="secondary"
          size="sm"
          icon={<ChevronLeft />}
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          aria-label={prevAriaLabel}
        >
          Previous
        </ButtonV2>
        {pageCount > 1 ? <span className="rf2-pager__page">{page} / {pageCount}</span> : null}
        <ButtonV2
          kind="secondary"
          size="sm"
          icon={<ChevronRight />}
          disabled={page >= pageCount}
          onClick={() => onPageChange(page + 1)}
          aria-label={nextAriaLabel}
        >
          Next
        </ButtonV2>
      </div>
    </div>
  );
}
