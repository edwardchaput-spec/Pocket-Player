import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import {
  addToPlaylist,
  createPlaylist,
  getPlaylist,
  getPlaylists,
  searchLibrary,
} from '../lib/tauri/library';
import { sessionFixture, songsFixture } from '../test/fixtures';
import { TrackSheet } from './TrackSheet';
import { openPlaylistPicker, useTrackSheet } from './trackSheetStore';

vi.mock('../lib/tauri/library', () => ({
  addToPlaylist: vi.fn(() => Promise.resolve()),
  createPlaylist: vi.fn(),
  getPlaylist: vi.fn(),
  getPlaylists: vi.fn(),
  getStarred: vi.fn(() => Promise.resolve({ artists: [], albums: [], songs: [] })),
  searchLibrary: vi.fn(),
  setRating: vi.fn(() => Promise.resolve()),
  setStarred: vi.fn(() => Promise.resolve()),
}));

const song = songsFixture[0]!;
const other = songsFixture[1]!;

beforeEach(() => {
  vi.clearAllMocks();
  useTrackSheet.setState(useTrackSheet.getInitialState(), true);
  vi.mocked(getPlaylists).mockResolvedValue([
    { id: 'pl:old', name: 'Older', changed: '2025-01-01' },
    { id: 'pl:new', name: 'Current', changed: '2026-01-01' },
  ]);
  vi.mocked(getPlaylist).mockResolvedValue({ id: 'pl:new', name: 'Current', songs: [other] });
});

it('adds a song in one tap, listing the latest playlist first', async () => {
  const user = renderSheet();
  act(() => openPlaylistPicker([song], song.title));

  const rows = await screen.findAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('Current');
  await user.click(screen.getByRole('button', { name: /^Current/ }));

  await waitFor(() => expect(addToPlaylist).toHaveBeenCalledWith('pl:new', [song.id]));
  expect(await screen.findByText('1 song added to “Current”')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('asks before adding a duplicate', async () => {
  const user = renderSheet();
  act(() => openPlaylistPicker([other], other.title));

  await user.click(await screen.findByRole('button', { name: /^Current/ }));
  expect(await screen.findByText('Already in “Current”.')).toBeInTheDocument();
  expect(addToPlaylist).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Add again' }));
  await waitFor(() => expect(addToPlaylist).toHaveBeenCalledWith('pl:new', [other.id]));
});

it('creates a playlist that already contains the song', async () => {
  vi.mocked(createPlaylist).mockResolvedValue({ id: 'pl:3', name: 'Road trip', songs: [song] });
  const user = renderSheet();
  act(() => openPlaylistPicker([song], song.title));

  await user.click(screen.getByRole('button', { name: 'New playlist' }));
  await user.type(screen.getByRole('textbox', { name: 'New playlist name' }), 'Road trip');
  await user.click(screen.getByRole('button', { name: 'Create' }));

  await waitFor(() => expect(createPlaylist).toHaveBeenCalledWith('Road trip', [song.id]));
  expect(await screen.findByText('1 song added to “Road trip”')).toBeInTheDocument();
});

it('keeps the song search open so several songs can be added to a playlist', async () => {
  vi.mocked(searchLibrary).mockResolvedValue({ artists: [], albums: [], songs: [song, other] });
  const user = renderSheet();
  act(() =>
    useTrackSheet.getState().open({
      kind: 'addSongs',
      playlistId: 'pl:new',
      playlistName: 'Current',
      existingIds: [other.id],
    }),
  );

  await user.type(screen.getByRole('searchbox', { name: 'Search songs to add' }), 'sec');
  await user.click(await screen.findByRole('button', { name: `Add ${song.title}` }));

  expect(await screen.findByRole('button', { name: `${song.title}, in playlist` })).toBeDisabled();
  expect(screen.getByRole('button', { name: `${other.title}, in playlist` })).toBeDisabled();
  expect(addToPlaylist).toHaveBeenCalledExactlyOnceWith('pl:new', [song.id]);
});

it('closes on system Back without leaving the page', async () => {
  renderSheet();
  act(() => useTrackSheet.getState().open({ kind: 'actions', song }));
  expect(screen.getByRole('dialog', { name: song.title })).toBeInTheDocument();

  act(() => window.history.back());
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

function renderSheet() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TrackSheet session={sessionFixture} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
