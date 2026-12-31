import type { AlbumListType } from '../../lib/tauri/library';

/** Every album list the Albums page can show: value, menu label, and page title. */
export const ALBUM_VIEWS: ReadonlyArray<readonly [AlbumListType, string, string]> = [
  ['alphabeticalByName', 'A–Z', 'Albums'],
  ['alphabeticalByArtist', 'Artist', 'Albums'],
  ['newest', 'Recently added', 'Recently added'],
  ['recent', 'Recently played', 'Recently played'],
  ['frequent', 'Frequently played', 'Frequently played'],
  ['highest', 'Highest rated', 'Highest rated'],
  ['starred', 'Favourites', 'Favourite albums'],
  ['random', 'Random', 'Random albums'],
];

const DEFAULT_VIEW = ALBUM_VIEWS[0]!;

export const albumViewPath = (view: AlbumListType) => `/albums?view=${view}`;

/** The view named in the URL's query string, or the full A–Z list. */
export function albumViewFrom(search: string): { view: AlbumListType; title: string } {
  const requested = new URLSearchParams(search).get('view');
  const [view, , title] = ALBUM_VIEWS.find(([value]) => value === requested) ?? DEFAULT_VIEW;
  return { view, title };
}
