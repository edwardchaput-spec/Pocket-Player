import { currentQueueItem, usePlaybackStore } from '../features/player/playbackStore';
import { formatDuration } from '../lib/format';
import { Song } from '../lib/tauri/types';
import { Icon } from './Icon';
import type { TrackTableSort, TrackTableSortKey } from './TrackTable';
import { openPlaylistPicker, useTrackSheet } from './trackSheetStore';
import './TouchTrackList.css';

const SORTS: ReadonlyArray<[TrackTableSortKey, string]> = [
  ['title', 'Title'],
  ['artist', 'Artist'],
  ['album', 'Album'],
  ['duration', 'Length'],
  ['playCount', 'Plays'],
  ['rating', 'Rating'],
];

interface TouchTrackListProps {
  rows: ReadonlyArray<{ track: Song; sourceIndex: number }>;
  onPlay: (index: number) => void;
  onRemove?: ((track: Song, sourceIndex: number) => void) | undefined;
  sort: TrackTableSort | null;
  /** Omitted when the page has its own sort controls. */
  onSort?: ((sort: TrackTableSort | null) => void) | undefined;
}

/** Phone layout for every track table: tap a row to play, buttons for the rest. */
export function TouchTrackList({ rows, onPlay, onRemove, sort, onSort }: TouchTrackListProps) {
  const playingId = usePlaybackStore((state) => currentQueueItem(state)?.track.id);
  const openSheet = useTrackSheet((state) => state.open);
  return (
    <div className="touch-tracks">
      {onSort && rows.length > 1 && (
        <div className="touch-tracks-sort">
          <select
            aria-label="Sort tracks"
            value={sort?.key ?? ''}
            onChange={(event) =>
              onSort(
                event.target.value
                  ? { key: event.target.value as TrackTableSortKey, direction: 'ascending' }
                  : null,
              )
            }
          >
            <option value="">Original order</option>
            {SORTS.map(([key, label]) => (
              <option key={key} value={key}>
                Sort by {label.toLowerCase()}
              </option>
            ))}
          </select>
          {sort && (
            <button
              type="button"
              aria-label={sort.direction === 'ascending' ? 'Sort descending' : 'Sort ascending'}
              onClick={() =>
                onSort({
                  key: sort.key,
                  direction: sort.direction === 'ascending' ? 'descending' : 'ascending',
                })
              }
            >
              <Icon name={sort.direction === 'ascending' ? 'up' : 'down'} />
            </button>
          )}
        </div>
      )}
      <ol className="touch-tracks-list" aria-label="Tracks">
        {rows.map(({ track, sourceIndex }, index) => {
          const playing = track.id === playingId;
          return (
            <li key={`${track.id}:${sourceIndex}`} className={playing ? 'is-current' : undefined}>
              <button
                className="touch-track-main"
                type="button"
                aria-label={`Play ${track.title}`}
                aria-current={playing ? 'true' : undefined}
                onClick={() => onPlay(index)}
              >
                <strong>{track.title}</strong>
                <span>
                  <span>
                    {[track.displayArtist ?? track.artist ?? 'Unknown artist', track.album]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <time>{formatDuration(track.duration)}</time>
                </span>
              </button>
              <button
                className="touch-track-button"
                type="button"
                aria-label={`Add ${track.title} to playlist`}
                onClick={() => openPlaylistPicker([track], track.title)}
              >
                <Icon name="playlistAdd" />
              </button>
              <button
                className="touch-track-button"
                type="button"
                aria-label={`More actions for ${track.title}`}
                onClick={() =>
                  openSheet({
                    kind: 'actions',
                    song: track,
                    onRemove: onRemove && (() => onRemove(track, sourceIndex)),
                  })
                }
              >
                <Icon name="dots" />
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
