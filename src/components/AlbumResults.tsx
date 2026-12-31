import { useInfiniteQuery } from '@tanstack/react-query';

import { AlbumSummary, AppError, Session } from '../lib/tauri/types';
import { AlbumGrid } from './AlbumGrid';
import { EmptyState, ErrorState, LoadingCards } from './AsyncState';
import { LoadMore } from './LoadMore';

const PAGE_SIZE = 48;

/** The albums view of a genre or tag. */
export function AlbumResults({
  session,
  queryKey,
  load,
  emptyDetail,
}: {
  session: Session;
  queryKey: readonly string[];
  load: (size: number, offset: number) => Promise<AlbumSummary[]>;
  emptyDetail: string;
}) {
  const query = useInfiniteQuery({
    queryKey: ['profile', session.profile.profileId, ...queryKey, 'albums'],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => load(PAGE_SIZE, pageParam),
    getNextPageParam: (last, pages) =>
      last.length === PAGE_SIZE ? pages.length * PAGE_SIZE : undefined,
    retry: (count, error: AppError) => error.retryable && count < 2,
  });
  if (query.isPending) return <LoadingCards />;
  if (query.isError)
    return <ErrorState message={query.error.message} retry={() => void query.refetch()} />;
  const albums = query.data.pages.flat();
  if (albums.length === 0) return <EmptyState title="No albums" detail={emptyDetail} />;
  return (
    <>
      <AlbumGrid albums={albums} proxyBaseUrl={session.proxyBaseUrl} />
      <LoadMore query={query} />
    </>
  );
}
