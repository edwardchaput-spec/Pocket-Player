import { useQuery } from '@tanstack/react-query';

import { EmptyState, ErrorState, PageHeader } from '../../components/AsyncState';
import { TrackTable } from '../../components/TrackTable';
import { countOf } from '../../lib/format';
import { getStarred } from '../../lib/tauri/library';
import type { Session } from '../../lib/tauri/types';
import { usePlaybackStore } from '../player/playbackStore';

export function FavouriteTracksPage({ session }: { session: Session }) {
  const favourites = useQuery({
    // Shared with the home section, so the list opens at once.
    queryKey: ['profile', session.profile.profileId, 'home-favourite-tracks'],
    queryFn: getStarred,
  });
  const playback = usePlaybackStore();
  const tracks = favourites.data?.songs ?? [];

  return (
    <main className="page-content library-page">
      <PageHeader>
        <div>
          <p className="eyebrow">Library</p>
          <h1>Favourite tracks</h1>
        </div>
        {tracks.length > 0 && (
          <div className="index-summary">
            <button
              className="primary-button"
              type="button"
              onClick={() => playback.shuffleAndPlay(tracks)}
            >
              Shuffle favourites
            </button>
            <span>{countOf(tracks.length, 'track')}</span>
          </div>
        )}
      </PageHeader>
      {favourites.isPending ? (
        <div className="state-panel">Loading favourites…</div>
      ) : favourites.isError ? (
        <ErrorState message={favourites.error.message} retry={() => void favourites.refetch()} />
      ) : tracks.length === 0 ? (
        <EmptyState title="No favourite tracks" detail="Star tracks to see them here." />
      ) : (
        <TrackTable
          detailed
          tracks={tracks}
          onPlay={(index, displayedTracks) => playback.replaceAndPlay(displayedTracks, index)}
          onPlayNext={(track) => playback.playNext([track])}
          onAddToQueue={(track) => playback.append([track])}
        />
      )}
    </main>
  );
}
