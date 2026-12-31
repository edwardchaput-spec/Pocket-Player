import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { EmptyState, ErrorState } from '../../components/AsyncState';
import { Icon } from '../../components/Icon';
import { useTrackSheet } from '../../components/trackSheetStore';
import { TrackTable } from '../../components/TrackTable';
import { AlbumLink, ArtistLink } from '../../components/LibraryLinks';
import { invalidatePlaylists } from '../../lib/playlistQueries';
import {
  deletePlaylist,
  getPlaylist,
  removeFromPlaylist,
  replacePlaylist,
} from '../../lib/tauri/library';
import { PlaylistDetail, Session, Song } from '../../lib/tauri/types';
import { useCompactLayout } from '../../lib/useCompactLayout';
import { usePlaybackStore } from '../player/playbackStore';
import { countOf } from '../../lib/format';

export function PlaylistPage({ session }: { session: Session }) {
  const { playlistId = '' } = useParams();
  const query = useQuery({
    queryKey: ['profile', session.profile.profileId, 'playlist', playlistId],
    queryFn: () => getPlaylist(playlistId),
    enabled: Boolean(playlistId),
  });
  if (!playlistId)
    return <EmptyState title="Playlist not found" detail="The playlist address is invalid." />;
  if (query.isPending)
    return (
      <main className="page-content">
        <div className="state-panel">Loading playlist…</div>
      </main>
    );
  if (query.isError)
    return (
      <main className="page-content">
        <ErrorState message={query.error.message} retry={() => void query.refetch()} />
      </main>
    );
  return (
    <PlaylistContent
      key={`${query.data.id}-${query.data.changed ?? ''}`}
      playlist={query.data}
      session={session}
    />
  );
}

function PlaylistContent({ playlist, session }: { playlist: PlaylistDetail; session: Session }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const playback = usePlaybackStore();
  const [name, setName] = useState(playlist.name);
  const [songs, setSongs] = useState(playlist.songs);
  // Phones show either the tracks or the editor; wide windows show both.
  const compact = useCompactLayout();
  const [editing, setEditing] = useState(false);
  const showEditor = !compact || editing;
  const showTracks = !compact || !editing;
  const playlistKey = ['profile', session.profile.profileId, 'playlist', playlist.id];
  const save = useMutation({
    mutationFn: () =>
      replacePlaylist(
        playlist.id,
        name.trim(),
        songs.map((song) => song.id),
      ),
    onSuccess: (updated) => {
      setSongs(updated.songs);
      client.setQueryData(playlistKey, updated);
      setEditing(false);
      void client.invalidateQueries({
        queryKey: ['profile', session.profile.profileId, 'playlists'],
      });
    },
  });
  const remove = useMutation({
    mutationFn: () => deletePlaylist(playlist.id),
    onSuccess: () => {
      void client.invalidateQueries({
        queryKey: ['profile', session.profile.profileId, 'playlists'],
      });
      void navigate('/playlists');
    },
  });
  const removeSong = useMutation({
    mutationFn: ({ song, index }: { song: Song; index: number }) =>
      removeFromPlaylist(playlist.id, index, song.id),
    onSuccess: (_, { song }) => {
      useTrackSheet.getState().showToast(`“${song.title}” removed`);
      return invalidatePlaylists(client);
    },
    onError: (error) => useTrackSheet.getState().showToast(error.message),
  });
  const cancelEditing = () => {
    setName(playlist.name);
    setSongs(playlist.songs);
    setEditing(false);
  };
  const dirty =
    name !== playlist.name ||
    songs.map((song) => song.id).join('\u001f') !==
      playlist.songs.map((song) => song.id).join('\u001f');
  const moveSong = (from: number, to: number) => {
    if (to < 0 || to >= songs.length) return;
    const next = [...songs];
    const [song] = next.splice(from, 1);
    if (song) {
      next.splice(to, 0, song);
      setSongs(next);
    }
  };
  return (
    <main className="page-content">
      <header className="detail-heading">
        <div>
          <p className="eyebrow">Playlist</p>
          {showEditor ? (
            <input
              className="title-input"
              aria-label="Playlist name"
              value={name}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
            />
          ) : (
            <h1>{playlist.name}</h1>
          )}
          <p className="muted">{countOf(songs.length, 'track')}</p>
        </div>
        <div className="button-row">
          {showTracks && (
            <>
              <button
                className="primary-button"
                type="button"
                disabled={!songs.length}
                onClick={() => playback.replaceAndPlay(songs)}
              >
                Play
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={!songs.length}
                onClick={() => playback.shuffleAndPlay(songs)}
              >
                {compact ? 'Shuffle' : 'Shuffle all'}
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={dirty}
                title={dirty ? 'Save your changes first' : undefined}
                onClick={() =>
                  useTrackSheet.getState().open({
                    kind: 'addSongs',
                    playlistId: playlist.id,
                    playlistName: playlist.name,
                    existingIds: playlist.songs.map((song) => song.id),
                  })
                }
              >
                Add songs
              </button>
            </>
          )}
          {compact && !editing && (
            <button className="secondary-button" type="button" onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
          {showEditor && (
            <>
              <button
                className={compact ? 'primary-button' : 'secondary-button'}
                type="button"
                disabled={!name.trim() || !dirty || save.isPending}
                onClick={() => save.mutate()}
              >
                {save.isPending ? 'Saving…' : 'Save changes'}
              </button>
              {compact && (
                <button className="secondary-button" type="button" onClick={cancelEditing}>
                  Cancel
                </button>
              )}
              <button
                className="danger-button"
                type="button"
                disabled={remove.isPending}
                onClick={() => {
                  if (window.confirm(`Delete “${playlist.name}”?`)) remove.mutate();
                }}
              >
                Delete
              </button>
            </>
          )}
        </div>
      </header>
      {(save.isError || remove.isError) && (
        <p className="message error-message" role="alert">
          {save.error?.message ?? remove.error?.message}
        </p>
      )}
      {songs.length ? (
        <>
          {showTracks && (
            <TrackTable
              tracks={songs}
              onPlay={(index, displayedTracks) => playback.replaceAndPlay(displayedTracks, index)}
              onPlayNext={(track) => playback.playNext([track])}
              onAddToQueue={(track) => playback.append([track])}
              onRemove={(song, index) => removeSong.mutate({ song, index })}
            />
          )}
          {showEditor && (
            <section className="playlist-editor">
              <h2>Edit order</h2>
              <p className="muted">Move or remove tracks, then save changes.</p>
              <ol>
                {songs.map((song, index) => (
                  <li key={`${song.id}-${index}`}>
                    <span>
                      <strong>{song.title}</strong>
                      <small className="library-inline-links">
                        <ArtistLink
                          artistId={song.artistId}
                          name={song.displayArtist ?? song.artist}
                        />
                        {' · '}
                        <AlbumLink albumId={song.albumId} name={song.album} />
                      </small>
                    </span>
                    <span>
                      <button
                        type="button"
                        disabled={index === 0}
                        aria-label={`Move ${song.title} up`}
                        onClick={() => moveSong(index, index - 1)}
                      >
                        <Icon name="up" />
                      </button>
                      <button
                        type="button"
                        disabled={index === songs.length - 1}
                        aria-label={`Move ${song.title} down`}
                        onClick={() => moveSong(index, index + 1)}
                      >
                        <Icon name="down" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${song.title}`}
                        onClick={() =>
                          setSongs((items) => items.filter((_, itemIndex) => itemIndex !== index))
                        }
                      >
                        <Icon name="remove" />
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      ) : (
        <EmptyState title="Empty playlist" detail="Use Add songs to start filling it." />
      )}
    </main>
  );
}
