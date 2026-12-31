import { useInfiniteQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';

import { AlbumResults } from '../../components/AlbumResults';
import { EmptyState, ErrorState, PageHeader } from '../../components/AsyncState';
import { BrowseViewSwitch } from '../../components/BrowseViewSwitch';
import { useBrowseView } from '../../components/browseViewStore';
import { LoadMore } from '../../components/LoadMore';
import { TrackTable } from '../../components/TrackTable';
import { getAlbumsByGenre, getSongsByGenre } from '../../lib/tauri/library';
import { Session } from '../../lib/tauri/types';
import { usePlaybackStore } from '../player/playbackStore';

const PAGE_SIZE = 200;
export function GenrePage({ session }: { session: Session }) {
  const { genre = '' } = useParams();
  const playback = usePlaybackStore();
  const query = useInfiniteQuery({
    queryKey: ['profile', session.profile.profileId, 'genre', genre],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => getSongsByGenre(genre, PAGE_SIZE, pageParam),
    enabled: Boolean(genre),
    getNextPageParam: (last, pages) =>
      last.length === PAGE_SIZE ? pages.length * PAGE_SIZE : undefined,
  });
  const tracks = query.data?.pages.flat() ?? [];
  const view = useBrowseView((state) => state.views.genre);
  return (
    <main className="page-content">
      <PageHeader>
        <div>
          <p className="eyebrow">Genre</p>
          <h1>{genre}</h1>
        </div>
        {tracks.length > 0 && (
          <div className="button-row">
            <button
              className="primary-button"
              type="button"
              onClick={() => playback.replaceAndPlay(tracks)}
            >
              Play all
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
      <BrowseViewSwitch kind="genre" />
      {view === 'albums' ? (
        <AlbumResults
          session={session}
          queryKey={['genre', genre]}
          load={(size, offset) => getAlbumsByGenre(genre, size, offset)}
          emptyDetail="This genre has no visible albums."
        />
      ) : query.isPending ? (
        <div className="state-panel">
          <p>Loading tracks…</p>
        </div>
      ) : query.isError ? (
        <ErrorState message={query.error.message} retry={() => void query.refetch()} />
      ) : tracks.length === 0 ? (
        <EmptyState title="No tracks" detail="This genre has no visible tracks." />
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
