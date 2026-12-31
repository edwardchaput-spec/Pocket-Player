import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';

import { usePlaybackStore } from '../features/player/playbackStore';
import { invalidatePlaylists } from '../lib/playlistQueries';
import {
  addToPlaylist,
  createPlaylist,
  getPlaylist,
  getPlaylists,
  getStarred,
  searchLibrary,
  setRating,
  setStarred,
} from '../lib/tauri/library';
import { PlaylistSummary, Session, Song } from '../lib/tauri/types';
import { useDebouncedValue } from '../lib/useDebouncedValue';
import { Icon, IconName } from './Icon';
import { TrackSheetRequest, useTrackSheet } from './trackSheetStore';
import './TrackSheet.css';

const CREATE_BATCH = 50;

/** Host for the track action sheet and its confirmation messages. */
export function TrackSheet({ session }: { session: Session }) {
  const request = useTrackSheet((state) => state.request);
  const dismiss = useTrackSheet((state) => state.dismiss);

  useEffect(() => {
    window.addEventListener('popstate', dismiss);
    return () => {
      window.removeEventListener('popstate', dismiss);
      dismiss();
    };
  }, [dismiss]);

  return (
    <>
      {request && <Sheet request={request} session={session} />}
      <Toast />
    </>
  );
}

function Toast() {
  const toast = useTrackSheet((state) => state.toast);
  const clearToast = useTrackSheet((state) => state.clearToast);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(clearToast, 3500);
    return () => window.clearTimeout(timer);
  }, [clearToast, toast]);
  return createPortal(
    <div className="toast-region" role="status">
      {toast && (
        <p key={toast.id} className="toast">
          {toast.message}
        </p>
      )}
    </div>,
    document.body,
  );
}

function Sheet({ request, session }: { request: TrackSheetRequest; session: Session }) {
  const close = useTrackSheet((state) => state.close);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Everything behind the sheet stops taking focus, taps and screen readers.
    const root = document.getElementById('root');
    const previous = document.activeElement;
    root?.setAttribute('inert', '');
    const closeFromKeyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', closeFromKeyboard);
    return () => {
      document.removeEventListener('keydown', closeFromKeyboard);
      root?.removeAttribute('inert');
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [close]);

  useEffect(() => {
    if (!panelRef.current?.contains(document.activeElement)) panelRef.current?.focus();
  }, [request.kind]);

  const title =
    request.kind === 'actions'
      ? request.song.title
      : request.kind === 'pickPlaylist'
        ? 'Add to playlist'
        : `Add songs to ${request.playlistName}`;
  const subtitle =
    request.kind === 'actions'
      ? [request.song.displayArtist ?? request.song.artist, request.song.album]
          .filter(Boolean)
          .join(' · ')
      : request.kind === 'pickPlaylist'
        ? request.label
        : null;

  return createPortal(
    <div className="sheet-layer">
      <button className="sheet-backdrop" type="button" tabIndex={-1} aria-hidden onClick={close} />
      <div
        ref={panelRef}
        className={`sheet ${request.kind === 'actions' ? '' : 'is-tall'}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <header className="sheet-header">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="sheet-icon-button" type="button" aria-label="Close" onClick={close}>
            <Icon name="close" />
          </button>
        </header>
        {request.kind === 'actions' ? (
          <TrackActions key={request.song.id} song={request.song} onRemove={request.onRemove} />
        ) : request.kind === 'pickPlaylist' ? (
          <PlaylistPicker songs={request.songs} session={session} />
        ) : (
          <SongPicker request={request} session={session} />
        )}
      </div>
    </div>,
    document.body,
  );
}

function SheetAction({
  icon,
  children,
  onClick,
  danger = false,
  pressed,
  disabled = false,
}: {
  icon: IconName;
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
  pressed?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      className={`sheet-row ${danger ? 'is-danger' : ''}`}
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} filled={pressed === true} />
      <span>{children}</span>
    </button>
  );
}

function TrackActions({ song, onRemove }: { song: Song; onRemove?: (() => void) | undefined }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const { open, close, dismiss, showToast } = useTrackSheet.getState();
  const [starred, setLocalStarred] = useState(Boolean(song.starred));
  const [rating, setLocalRating] = useState(song.userRating ?? 0);
  const refresh = () => void client.invalidateQueries({ queryKey: ['profile'] });
  const star = useMutation({
    mutationFn: (next: boolean) => setStarred(song.id, 'song', next),
    onMutate: (next) => setLocalStarred(next),
    onError: (error, next) => {
      setLocalStarred(!next);
      showToast(error.message);
    },
    onSuccess: (_result, next) => {
      usePlaybackStore.getState().setTrackStarred(song.id, next);
      refresh();
    },
  });
  const rate = useMutation({
    mutationFn: ({ next }: { next: number; previous: number }) => setRating(song.id, next),
    onMutate: ({ next }) => setLocalRating(next),
    onError: (error, { previous }) => {
      setLocalRating(previous);
      showToast(error.message);
    },
    onSuccess: refresh,
  });
  const finish = (action: () => void, message?: string) => {
    action();
    close();
    if (message) showToast(message);
  };
  const visit = (path: string) => {
    // Replace the sheet's own history entry so Back returns to this page.
    dismiss();
    void navigate(path, { replace: true });
  };

  return (
    <div className="sheet-body">
      <SheetAction
        icon="playlistAdd"
        onClick={() => open({ kind: 'pickPlaylist', songs: [song], label: song.title })}
      >
        Add to playlist
      </SheetAction>
      <SheetAction
        icon="playNext"
        onClick={() =>
          finish(() => usePlaybackStore.getState().playNext([song]), `“${song.title}” plays next`)
        }
      >
        Play next
      </SheetAction>
      <SheetAction
        icon="queueAdd"
        onClick={() =>
          finish(
            () => usePlaybackStore.getState().append([song]),
            `“${song.title}” added to the queue`,
          )
        }
      >
        Add to queue
      </SheetAction>
      <SheetAction
        icon="star"
        pressed={starred}
        disabled={star.isPending}
        onClick={() => star.mutate(!starred)}
      >
        {starred ? 'Remove from favourites' : 'Add to favourites'}
      </SheetAction>
      <div className="sheet-rating" role="group" aria-label="Rating">
        {[1, 2, 3, 4, 5].map((value) => (
          <button
            key={value}
            type="button"
            className={value <= rating ? 'is-active' : ''}
            aria-label={
              value === rating ? 'Clear rating' : `Rate ${value} star${value === 1 ? '' : 's'}`
            }
            disabled={rate.isPending}
            onClick={() => rate.mutate({ next: value === rating ? 0 : value, previous: rating })}
          >
            <Icon name="star" filled={value <= rating} />
          </button>
        ))}
      </div>
      {song.albumId && (
        <SheetAction
          icon="album"
          onClick={() => visit(`/albums/${encodeURIComponent(song.albumId!)}`)}
        >
          Go to album
        </SheetAction>
      )}
      {song.artistId && (
        <SheetAction
          icon="artist"
          onClick={() => visit(`/artists/${encodeURIComponent(song.artistId!)}`)}
        >
          Go to artist
        </SheetAction>
      )}
      <SheetAction
        icon="mix"
        onClick={() => visit(`/mix?recipe=songRadio&track=${encodeURIComponent(song.id)}`)}
      >
        Start a mix from this track
      </SheetAction>
      {onRemove && (
        <SheetAction icon="remove" danger onClick={() => finish(onRemove)}>
          Remove from this playlist
        </SheetAction>
      )}
    </div>
  );
}

function songCountLabel(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'song' : 'songs'}`;
}

function PlaylistPicker({ songs, session }: { songs: Song[]; session: Session }) {
  const client = useQueryClient();
  const { close, showToast } = useTrackSheet.getState();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [duplicate, setDuplicate] = useState<PlaylistSummary | null>(null);
  const playlists = useQuery({
    queryKey: ['profile', session.profile.profileId, 'playlists'],
    queryFn: getPlaylists,
  });
  const add = useMutation({
    mutationFn: async ({ playlist, again }: { playlist: PlaylistSummary; again: boolean }) => {
      let ids = songs.map((song) => song.id);
      if (!again) {
        const existing = new Set((await getPlaylist(playlist.id)).songs.map((song) => song.id));
        ids = ids.filter((id) => !existing.has(id));
      }
      if (ids.length) await addToPlaylist(playlist.id, ids);
      return ids.length;
    },
    onMutate: () => setDuplicate(null),
    onSuccess: (added, { playlist }) => {
      if (added === 0) {
        setDuplicate(playlist);
        return;
      }
      void invalidatePlaylists(client);
      const skipped = songs.length - added;
      showToast(
        `${songCountLabel(added)} added to “${playlist.name}”${skipped ? `, ${skipped} already there` : ''}`,
      );
      close();
    },
  });
  const create = useMutation({
    mutationFn: async (playlistName: string) => {
      const ids = songs.map((song) => song.id);
      const created = await createPlaylist(playlistName, ids.slice(0, CREATE_BATCH));
      if (ids.length > CREATE_BATCH) await addToPlaylist(created.id, ids.slice(CREATE_BATCH));
      return playlistName;
    },
    onSuccess: (playlistName) => {
      showToast(`${songCountLabel(songs.length)} added to “${playlistName}”`);
      close();
    },
    // A later batch can fail after the playlist itself exists.
    onSettled: () => void invalidatePlaylists(client),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  };
  const busy = add.isPending || create.isPending;
  // Most recently edited first: usually the list being built right now.
  const ordered = [...(playlists.data ?? [])].sort((left, right) =>
    (right.changed ?? '').localeCompare(left.changed ?? ''),
  );
  const error = add.error ?? create.error;

  return (
    <div className="sheet-body">
      {creating ? (
        <form className="sheet-form" onSubmit={submit}>
          <input
            autoFocus
            aria-label="New playlist name"
            placeholder="Playlist name"
            value={name}
            maxLength={200}
            enterKeyHint="done"
            onChange={(event) => setName(event.target.value)}
          />
          <button className="primary-button" disabled={!name.trim() || busy}>
            {create.isPending ? 'Saving…' : 'Create'}
          </button>
        </form>
      ) : (
        <SheetAction icon="plus" disabled={busy} onClick={() => setCreating(true)}>
          New playlist
        </SheetAction>
      )}
      {error && (
        <p className="message error-message" role="alert">
          {error.message}
        </p>
      )}
      {duplicate && (
        <div className="sheet-notice" role="alert">
          <span>Already in “{duplicate.name}”.</span>
          <button
            className="secondary-button"
            type="button"
            onClick={() => add.mutate({ playlist: duplicate, again: true })}
          >
            Add again
          </button>
        </div>
      )}
      {playlists.isPending ? (
        <p className="sheet-hint">Loading playlists…</p>
      ) : playlists.isError ? (
        <p className="sheet-hint" role="alert">
          {playlists.error.message}
        </p>
      ) : (
        <ul className="sheet-list" aria-label="Playlists">
          {ordered.map((playlist) => (
            <li key={playlist.id}>
              <button
                className="sheet-row"
                type="button"
                disabled={busy}
                onClick={() => add.mutate({ playlist, again: false })}
              >
                <Icon name="playlists" />
                <span>
                  {playlist.name}
                  <small>
                    {add.isPending && add.variables.playlist.id === playlist.id
                      ? 'Adding…'
                      : songCountLabel(playlist.songCount ?? 0)}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SongPicker({
  request,
  session,
}: {
  request: Extract<TrackSheetRequest, { kind: 'addSongs' }>;
  session: Session;
}) {
  const client = useQueryClient();
  const [text, setText] = useState('');
  const query = useDebouncedValue(text.trim(), 250);
  const [present, setPresent] = useState(() => new Set(request.existingIds));
  const songs = useQuery({
    queryKey: ['profile', session.profile.profileId, query ? 'search' : 'favourites', query],
    queryFn: () => (query ? searchLibrary(query) : getStarred()),
    select: (results) => results.songs,
  });
  const add = useMutation({
    mutationFn: (song: Song) => addToPlaylist(request.playlistId, [song.id]),
    onSuccess: (_, song) => {
      setPresent((current) => new Set(current).add(song.id));
      void invalidatePlaylists(client);
    },
  });

  return (
    <div className="sheet-body">
      <div className="sheet-form">
        <input
          autoFocus
          type="search"
          aria-label="Search songs to add"
          placeholder="Search songs, artists, albums…"
          value={text}
          enterKeyHint="search"
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      {add.isError && (
        <p className="message error-message" role="alert">
          {add.error.message}
        </p>
      )}
      {!query && <p className="sheet-hint">Your favourites. Search to find anything else.</p>}
      {songs.isPending ? (
        <p className="sheet-hint">Loading songs…</p>
      ) : songs.isError ? (
        <p className="sheet-hint" role="alert">
          {songs.error.message}
        </p>
      ) : songs.data.length === 0 ? (
        <p className="sheet-hint">{query ? `No songs match “${query}”.` : 'No favourites yet.'}</p>
      ) : (
        <ul className="sheet-list" aria-label="Songs">
          {songs.data.map((song) => {
            const added = present.has(song.id);
            return (
              <li key={song.id}>
                <button
                  className={`sheet-row ${added ? 'is-added' : ''}`}
                  type="button"
                  disabled={added || add.isPending}
                  aria-label={added ? `${song.title}, in playlist` : `Add ${song.title}`}
                  onClick={() => add.mutate(song)}
                >
                  <span>
                    {song.title}
                    <small>
                      {[song.displayArtist ?? song.artist, song.album].filter(Boolean).join(' · ')}
                    </small>
                  </span>
                  <Icon name={added ? 'check' : 'plus'} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
