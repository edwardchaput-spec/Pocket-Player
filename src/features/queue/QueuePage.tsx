import { useState } from 'react';

import { EmptyState, PageHeader } from '../../components/AsyncState';
import { Icon } from '../../components/Icon';
import { openPlaylistPicker } from '../../components/trackSheetStore';
import { useCompactLayout } from '../../lib/useCompactLayout';
import { formatDuration } from '../../lib/format';
import { AlbumLink, ArtistLink } from '../../components/LibraryLinks';
import { usePlaybackStore } from '../player/playbackStore';

export function QueuePage() {
  const state = usePlaybackStore();
  const compact = useCompactLayout();
  const [editing, setEditing] = useState(false);
  const showEditing = !compact || editing;
  return (
    <main className="page-content queue-page">
      <PageHeader>
        <div>
          <p className="eyebrow">Now playing</p>
          <h1>Queue</h1>
        </div>
        <div className="button-row">
          <button
            className={`secondary-button ${state.shuffleMode ? 'is-active' : ''}`}
            type="button"
            onClick={() => state.toggleShuffle()}
          >
            Shuffle {state.shuffleMode ? 'on' : 'off'}
          </button>
          <button className="secondary-button" type="button" onClick={() => state.cycleRepeat()}>
            Repeat: {state.repeatMode}
          </button>
          <button
            className="secondary-button"
            type="button"
            disabled={!state.queue.length}
            onClick={() =>
              openPlaylistPicker(
                state.queue.map((item) => item.track),
                'Current queue',
              )
            }
          >
            Save to playlist
          </button>
          {compact && (
            <button
              className={`secondary-button ${editing ? 'is-active' : ''}`}
              type="button"
              aria-pressed={editing}
              disabled={!state.queue.length}
              onClick={() => setEditing((value) => !value)}
            >
              {editing ? 'Done' : 'Edit'}
            </button>
          )}
          <button
            className="danger-button"
            type="button"
            disabled={!state.queue.length}
            onClick={() => state.clear()}
          >
            Clear
          </button>
        </div>
      </PageHeader>
      {!state.queue.length ? (
        <EmptyState
          title="Queue is empty"
          detail="Play an album or add tracks from your library."
        />
      ) : (
        <ol className="queue-list">
          {state.queue.map((item, index) => (
            <li
              key={item.occurrenceId}
              className={index === state.currentIndex ? 'is-current' : ''}
            >
              <div className="queue-copy">
                <button className="queue-main" type="button" onClick={() => state.jumpTo(index)}>
                  <span className="queue-position">
                    {index === state.currentIndex ? <Icon name="play" /> : index + 1}
                  </span>
                  <strong>{item.track.title}</strong>
                  <span>{formatDuration(item.track.duration)}</span>
                </button>
                <small className="queue-metadata library-inline-links">
                  <ArtistLink
                    artistId={item.track.artistId}
                    name={item.track.displayArtist ?? item.track.artist}
                  />
                  {' · '}
                  <AlbumLink albumId={item.track.albumId} name={item.track.album} />
                </small>
              </div>
              {showEditing && (
                <div className="queue-actions">
                  <button
                    type="button"
                    disabled={index === 0}
                    aria-label={`Move ${item.track.title} up`}
                    onClick={() => state.move(index, index - 1)}
                  >
                    <Icon name="up" />
                  </button>
                  <button
                    type="button"
                    disabled={index === state.queue.length - 1}
                    aria-label={`Move ${item.track.title} down`}
                    onClick={() => state.move(index, index + 1)}
                  >
                    <Icon name="down" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${item.track.title} from queue`}
                    onClick={() => state.removeAt(index)}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </main>
  );
}
