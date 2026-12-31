import { useEffect, useRef } from 'react';

interface PagedQuery {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => Promise<unknown>;
}

/** Fetches the next page of an infinite query as the end of the list nears. */
export function LoadMore({ query }: { query: PagedQuery }) {
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = query;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && hasNextPage && !isFetchingNextPage) {
          void fetchNextPage();
        }
      },
      { rootMargin: '480px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  if (!hasNextPage) return null;
  return (
    <div ref={ref} className="infinite-scroll-status" aria-live="polite">
      {isFetchingNextPage ? 'Loading…' : 'Scroll for more'}
    </div>
  );
}
