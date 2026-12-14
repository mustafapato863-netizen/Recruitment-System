import { useEffect, useMemo, useRef } from 'react';
import { DEFAULT_VIEW_STALE_MS, readViewCache, writeViewCache } from './viewCache';

export const DEFAULT_PAGE_SIZE = 10;

export interface UsePaginatedViewOptions<T> {
  items: readonly T[];
  page: number;
  pageSize?: number;
  cacheKeyPrefix: string;
  staleMs?: number;
  onPrefetchNext?: (nextPage: number) => void;
}

export interface PaginatedViewResult<T> {
  pageRows: T[];
  safePage: number;
  pageCount: number;
  total: number;
  start: number;
  end: number;
}

/**
 * Shared deep pagination + next-page cache hook for V2 lists and tables.
 * Serves pre-warmed page slices immediately and proactively caches `safePage + 1`
 * in viewCache after render so Next-page clicks have zero slice latency.
 */
export function usePaginatedView<T>({
  items,
  page,
  pageSize = DEFAULT_PAGE_SIZE,
  cacheKeyPrefix,
  staleMs = DEFAULT_VIEW_STALE_MS,
  onPrefetchNext,
}: UsePaginatedViewOptions<T>): PaginatedViewResult<T> {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const nextSliceCacheRef = useRef<{ source: readonly T[]; page: number; rows: T[] } | null>(null);
  const prefetchRef = useRef(onPrefetchNext);
  prefetchRef.current = onPrefetchNext;

  const pageRows = useMemo(() => {
    const startIdx = (safePage - 1) * pageSize;
    if (
      nextSliceCacheRef.current?.source === items &&
      nextSliceCacheRef.current.page === safePage
    ) {
      return nextSliceCacheRef.current.rows;
    }
    const cacheHit = readViewCache<T[]>(`${cacheKeyPrefix}:p${safePage}`, staleMs);
    const expectedLen = Math.min(pageSize, Math.max(0, total - startIdx));
    if (cacheHit?.fresh && Array.isArray(cacheHit.data) && cacheHit.data.length === expectedLen) {
      const slice = items.slice(startIdx, startIdx + pageSize);
      if (slice.every((item, idx) => item === cacheHit.data[idx])) {
        return cacheHit.data;
      }
    }
    return items.slice(startIdx, startIdx + pageSize);
  }, [items, safePage, pageSize, cacheKeyPrefix, staleMs, total]);

  useEffect(() => {
    writeViewCache(`${cacheKeyPrefix}:p${safePage}`, pageRows);
    if (safePage < pageCount) {
      const nextPage = safePage + 1;
      const nextStart = safePage * pageSize;
      const nextRows = items.slice(nextStart, nextStart + pageSize);
      nextSliceCacheRef.current = { source: items, page: nextPage, rows: nextRows };
      writeViewCache(`${cacheKeyPrefix}:p${nextPage}`, nextRows);
      prefetchRef.current?.(nextPage);
    } else {
      nextSliceCacheRef.current = null;
    }
  }, [items, pageRows, safePage, pageCount, pageSize, cacheKeyPrefix]);

  const start = total ? (safePage - 1) * pageSize + 1 : 0;
  const end = Math.min(safePage * pageSize, total);
  return { pageRows, safePage, pageCount, total, start, end };
}
