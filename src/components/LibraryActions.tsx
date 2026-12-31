import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { usePlaybackStore } from '../features/player/playbackStore';
import { setRating, setStarred } from '../lib/tauri/library';
import { Song } from '../lib/tauri/types';
import { openPlaylistPicker } from './trackSheetStore';

export function FavoriteButton({
  id,
  itemType,
  starred,
  label,
}: {
  id: string;
  itemType: 'song' | 'album' | 'artist';
  starred: string | null | undefined;
  label: string;
}) {
  const client = useQueryClient();
  const [active, setActive] = useState(Boolean(starred));
  const mutation = useMutation({
    mutationFn: (next: boolean) => setStarred(id, itemType, next),
    onMutate: (next) => setActive(next),
    onError: () => setActive((value) => !value),
    onSuccess: (_result, next) => {
      if (itemType === 'song') usePlaybackStore.getState().setTrackStarred(id, next);
      void client.invalidateQueries({ queryKey: ['profile'] });
    },
  });
  return (
    <button
      className={`icon-button ${active ? 'is-active' : ''}`}
      type="button"
      aria-label={`${active ? 'Remove' : 'Add'} ${label} ${active ? 'from' : 'to'} favourites`}
      aria-pressed={active}
      disabled={mutation.isPending}
      onClick={() => mutation.mutate(!active)}
    >
      {active ? '★' : '☆'}
    </button>
  );
}

export function RatingControl({ id, value }: { id: string; value: number | null | undefined }) {
  const client = useQueryClient();
  const [rating, setLocalRating] = useState(value ?? 0);
  const mutation = useMutation({
    mutationFn: (next: number) => setRating(id, next),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['profile'] }),
  });
  return (
    <select
      className="rating-select"
      aria-label="Rating"
      value={rating}
      disabled={mutation.isPending}
      onChange={(event) => {
        const next = Number(event.target.value);
        setLocalRating(next);
        mutation.mutate(next);
      }}
    >
      <option value={0}>Unrated</option>
      {[1, 2, 3, 4, 5].map((item) => (
        <option key={item} value={item}>
          {item} star{item === 1 ? '' : 's'}
        </option>
      ))}
    </select>
  );
}

export function AddToPlaylistButton({ track }: { track: Song }) {
  return (
    <button
      type="button"
      title="Add to playlist"
      aria-label={`Add ${track.title} to playlist`}
      onClick={() => openPlaylistPicker([track], track.title)}
    >
      ≡+
    </button>
  );
}
