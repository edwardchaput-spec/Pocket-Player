import { QueryClient } from '@tanstack/react-query';

/** Refreshes playlist views only; other cached library pages stay as they are. */
export function invalidatePlaylists(client: QueryClient): Promise<void> {
  return client.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === 'profile' &&
      queryKey.some((part) => typeof part === 'string' && /^(home-)?playlists?$/.test(part)),
  });
}
