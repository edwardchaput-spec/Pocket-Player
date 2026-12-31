import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

import { AlbumGrid } from '../../components/AlbumGrid';
import { EmptyState, ErrorState, LoadingCards, PageHeader } from '../../components/AsyncState';
import { getAlbumList } from '../../lib/tauri/library';
import { AppError, Session } from '../../lib/tauri/types';
import { ALBUM_VIEWS, albumViewFrom } from './albumViews';

const PAGE_SIZE = 48;
export function AlbumsPage({ session }: { session: Session }) {
  const [params, setParams] = useSearchParams();
  const { view, title } = albumViewFrom(params.toString());
  const query = useInfiniteQuery({
    queryKey: ['profile', session.profile.profileId, 'albums', view],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => getAlbumList(view, PAGE_SIZE, pageParam),
    getNextPageParam: (last, pages) =>
      // Navidrome reshuffles for each request, so more random pages would repeat albums.
      last.length === PAGE_SIZE && view !== 'random' ? pages.length * PAGE_SIZE : undefined,
    retry: (count, error: AppError) => error.retryable && count < 2,
  });
  const albums = query.data?.pages.flat() ?? [];
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = query;
  const loadMoreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = loadMoreRef.current;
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
  return (
    <main className="page-content">
      <PageHeader>
        <div>
          <p className="eyebrow">Library</p>
          <h1>{title}</h1>
        </div>
        <label className="inline-select">
          <span>View</span>
          <select
            value={view}
            onChange={(event) => setParams({ view: event.target.value }, { replace: true })}
          >
            {ALBUM_VIEWS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </PageHeader>
      {query.isPending ? (
        <LoadingCards />
      ) : query.isError ? (
        <ErrorState message={query.error.message} retry={() => void query.refetch()} />
      ) : albums.length === 0 ? (
        <EmptyState title="No albums" detail="This album view is empty." />
      ) : (
        <>
          <AlbumGrid albums={albums} proxyBaseUrl={session.proxyBaseUrl} />
          {query.hasNextPage && (
            <div ref={loadMoreRef} className="infinite-scroll-status" aria-live="polite">
              {query.isFetchingNextPage ? 'Loading…' : 'Scroll for more'}
            </div>
          )}
        </>
      )}
    </main>
  );
}
