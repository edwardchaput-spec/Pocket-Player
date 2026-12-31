import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useBrowseView } from '../../components/browseViewStore';
import { getAlbumsByGenre, getSongsByGenre } from '../../lib/tauri/library';
import { albumsFixture, sessionFixture, songsFixture } from '../../test/fixtures';
import { usePlaybackStore } from '../player/playbackStore';
import { GenrePage } from './GenrePage';

vi.mock('../../lib/tauri/library', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/tauri/library')>();
  return {
    ...actual,
    getAlbumsByGenre: vi.fn(),
    getSongsByGenre: vi.fn(),
  };
});

describe('GenrePage playback actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePlaybackStore.setState(usePlaybackStore.getInitialState(), true);
    useBrowseView.setState(useBrowseView.getInitialState(), true);
  });

  it('shuffles every currently loaded genre track through the shared playback action', async () => {
    vi.mocked(getSongsByGenre).mockResolvedValue(songsFixture);
    const user = userEvent.setup();
    renderGenrePage();

    await user.click(await screen.findByRole('button', { name: 'Shuffle loaded tracks' }));

    const playback = usePlaybackStore.getState();
    expect(playback.shuffleMode).toBe(true);
    expect(new Set(playback.queue.map((item) => item.track.id))).toEqual(
      new Set(songsFixture.map((track) => track.id)),
    );
    expect(playback.unshuffledQueue?.map((item) => item.track.id)).toEqual(
      songsFixture.map((track) => track.id),
    );
    expect(screen.getByRole('button', { name: 'Play all' })).toBeEnabled();
  });

  it('switches between tracks and albums, and remembers the choice for the next genre', async () => {
    vi.mocked(getSongsByGenre).mockResolvedValue(songsFixture);
    vi.mocked(getAlbumsByGenre).mockResolvedValue(albumsFixture);
    const user = userEvent.setup();
    const first = renderGenrePage();

    expect(await screen.findByRole('button', { name: 'Tracks' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(getAlbumsByGenre).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Albums' }));

    expect(await screen.findByRole('link', { name: 'First Album' })).toHaveAttribute(
      'href',
      '/albums/album%3Aone',
    );
    expect(getAlbumsByGenre).toHaveBeenCalledWith('Dream Pop', 48, 0);
    expect(screen.queryByText('Third')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Play all' })).toBeEnabled();

    first.unmount();
    renderGenrePage();
    expect(await screen.findByRole('link', { name: 'First Album' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Tracks' }));
    expect(await screen.findByText('Third')).toBeInTheDocument();
  });
});

function renderGenrePage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/genres/Dream%20Pop']}>
        <Routes>
          <Route path="/genres/:genre" element={<GenrePage session={sessionFixture} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
