import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { getAlbumList } from '../../lib/tauri/library';
import { albumsFixture, sessionFixture } from '../../test/fixtures';
import { AlbumsPage } from './AlbumsPage';

vi.mock('../../lib/tauri/library', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/tauri/library')>()),
  getAlbumList: vi.fn(() => Promise.resolve(albumsFixture)),
}));

function renderAlbums(entry: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <AlbumsPage session={sessionFixture} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('opens the list named in the link and follows the view menu', async () => {
  renderAlbums('/albums?view=recent');
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Recently played');
  await waitFor(() => expect(getAlbumList).toHaveBeenLastCalledWith('recent', 48, 0));

  await userEvent.selectOptions(screen.getByLabelText('View'), 'newest');
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Recently added');
  await waitFor(() => expect(getAlbumList).toHaveBeenLastCalledWith('newest', 48, 0));
});

it('falls back to every album for an unknown view', async () => {
  renderAlbums('/albums?view=nonsense');
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Albums');
  await waitFor(() => expect(getAlbumList).toHaveBeenLastCalledWith('alphabeticalByName', 48, 0));
});
