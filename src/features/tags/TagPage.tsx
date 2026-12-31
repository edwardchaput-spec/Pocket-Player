import { useInfiniteQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';

import { AlbumResults } from '../../components/AlbumResults';
import { EmptyState, ErrorState, PageHeader } from '../../components/AsyncState';
import { BrowseViewSwitch } from '../../components/BrowseViewSwitch';
import { useBrowseView } from '../../components/browseViewStore';
import { LoadMore } from '../../components/LoadMore';
import { TrackTable } from '../../components/TrackTable';
import { getAlbumsByTag, queryTracks } from '../../lib/tauri/library';
import { Session } from '../../lib/tauri/types';
import { usePlaybackStore } from '../player/playbackStore';

const PAGE_SIZE = 200;

export function TagPage({ session }: { session: Session }) {
  const { tag = '' } = useParams();
  const playback = usePlaybackStore();
  const query = useInfiniteQuery({
    queryKey: ['profile', session.profile.profileId, 'tag', tag],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      queryTracks({
        query: '',
        tag,
        sortBy: 'album',
        descending: false,
        offset: pageParam,
        size: PAGE_SIZE,
      }),
    enabled: Boolean(tag),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((total, page) => total + page.tracks.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
  });
  const tracks = query.data?.pages.flatMap((page) => page.tracks) ?? [];
  const total = query.data?.pages[0]?.total ?? 0;
  const view = useBrowseView((state) => state.views.tag);

  return (
    <main className="page-content">
      <PageHeader>
        <div>
          <p className="eyebrow">Tag</p>
          <h1>{tag}</h1>
          {total > 0 && <p className="muted">{total.toLocaleString()} matching tracks</p>}
        </div>
        {tracks.length > 0 && (
          <div className="button-row">
            <button
              className="primary-button"
              type="button"
              onClick={() => playback.replaceAndPlay(tracks)}
            >
              Play loaded tracks
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={() => playback.shuffleAndPlay(tracks)}
            >
              Shuffle loaded tracks
            </button>
          </div>
        )}
      </PageHeader>
      <BrowseViewSwitch kind="tag" />
      {view === 'albums' ? (
        <AlbumResults
          session={session}
          queryKey={['tag', tag]}
          load={(size, offset) => getAlbumsByTag(tag, size, offset)}
          emptyDetail="No indexed albums use this tag."
        />
      ) : query.isPending ? (
        <div className="state-panel">
          <p>Loading tagged tracks…</p>
        </div>
      ) : query.isError ? (
        <ErrorState message={query.error.message} retry={() => void query.refetch()} />
      ) : tracks.length === 0 ? (
        <EmptyState title="No tracks" detail="No indexed tracks use this tag." />
      ) : (
        <>
          <TrackTable
            detailed
            tracks={tracks}
            onPlay={(index, displayedTracks) => playback.replaceAndPlay(displayedTracks, index)}
            onPlayNext={(track) => playback.playNext([track])}
            onAddToQueue={(track) => playback.append([track])}
          />
          <LoadMore query={query} />
        </>
      )}
    </main>
  );
}
