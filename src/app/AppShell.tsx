import { FormEvent, useEffect, useRef, useState } from 'react';
import {
  Link,
  NavLink,
  Navigate,
  NavigationType,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
} from 'react-router-dom';

import { BrandMark } from '../components/BrandMark';
import { Icon } from '../components/Icon';
import { TrackSheet } from '../components/TrackSheet';
import { HubPage, LIBRARY_HUB_LINKS, MORE_HUB_LINKS } from './HubPage';
import { Session } from '../lib/tauri/types';
import { AlbumPage } from '../features/albums/AlbumPage';
import { AlbumsPage } from '../features/albums/AlbumsPage';
import { albumViewFrom } from '../features/albums/albumViews';
import { ArtistPage } from '../features/artists/ArtistPage';
import { ArtistsPage } from '../features/artists/ArtistsPage';
import { GenrePage } from '../features/genres/GenrePage';
import { GenresPage } from '../features/genres/GenresPage';
import { HomePage } from '../features/home/HomePage';
import { MixPage } from '../features/mix/MixPage';
import { PlayerProvider } from '../features/player/PlayerProvider';
import { NowPlayingPage } from '../features/player/NowPlayingPage';
import { PlaylistPage } from '../features/playlists/PlaylistPage';
import { PlaylistsPage } from '../features/playlists/PlaylistsPage';
import { QueuePage } from '../features/queue/QueuePage';
import { SearchPage } from '../features/search/SearchPage';
import { SettingsPage } from '../features/settings/SettingsPage';
import { StatisticsPage } from '../features/statistics/StatisticsPage';
import { FavouriteTracksPage } from '../features/tracks/FavouriteTracksPage';
import { TracksPage } from '../features/tracks/TracksPage';
import { TagPage } from '../features/tags/TagPage';
import { TagsPage } from '../features/tags/TagsPage';
import { useCompactLayout } from '../lib/useCompactLayout';
import { VisualizerPage } from '../features/visualizer/VisualizerPage';

const NAV_ITEMS = [
  { to: '/home', label: 'Home', glyph: '◇' },
  { to: '/albums', label: 'Albums', glyph: '▣' },
  { to: '/artists', label: 'Artists', glyph: '◎' },
  { to: '/tracks', label: 'Tracks', glyph: '≋' },
  { to: '/genres', label: 'Genres', glyph: '⌁' },
  { to: '/tags', label: 'Tags', glyph: '⌗' },
  { to: '/playlists', label: 'Playlists', glyph: '≡' },
  { to: '/queue', label: 'Queue', glyph: '↥' },
  { to: '/now-playing', label: 'Now Playing', glyph: '▶' },
  { to: '/visualizer', label: 'Visualiser', glyph: '✺' },
  { to: '/statistics', label: 'Statistics', glyph: '∿' },
  { to: '/mix', label: 'Track Mix', glyph: '✦' },
  { to: '/settings', label: 'Settings', glyph: '⌘' },
] as const;

/** Compact-width primary destinations (ADR-010). */
const BOTTOM_NAV_ITEMS = [
  { to: '/home', label: 'Home', icon: 'home', match: ['/home'] },
  { to: '/search', label: 'Search', icon: 'search', match: ['/search'] },
  {
    to: '/library',
    label: 'Library',
    icon: 'library',
    match: ['/library', '/albums', '/artists', '/tracks', '/genres', '/tags'],
  },
  { to: '/playlists', label: 'Playlists', icon: 'playlists', match: ['/playlists'] },
  {
    to: '/more',
    label: 'More',
    icon: 'more',
    match: ['/more', '/now-playing', '/visualizer', '/queue', '/mix', '/statistics', '/settings'],
  },
] as const;

export function AppShell({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const navigate = useNavigate();
  const compact = useCompactLayout();
  const location = useLocation();
  const navigationType = useNavigationType();
  const routeSearch = new URLSearchParams(location.search).get('q') ?? '';
  // The field owns its text. The router applies URL changes late, so reading the
  // value back from the URL briefly restored the old text; that broke keyboard
  // composition and spliced corrected words into the word they replaced.
  const [search, setSearch] = useState(routeSearch);
  const [syncedLocation, setSyncedLocation] = useState(location.key);
  if (location.key !== syncedLocation) {
    setSyncedLocation(location.key);
    // Follow the URL for links and Back/Forward, never for our own typing.
    const typed = navigationType !== NavigationType.Pop && isTypedSearch(location.state);
    if (location.pathname === '/search' && !typed) setSearch(routeSearch);
  }
  const searchInput = useRef<HTMLInputElement>(null);
  const onSearchPage = location.pathname === '/search';
  const scrollerRef = useRef<HTMLDivElement>(null);

  // On phones the route pane is the scroll container (so the bottom bars can
  // never scroll away); start each destination at the top.
  useEffect(() => {
    scrollerRef.current?.scrollTo?.({ top: 0 });
  }, [location.pathname]);

  // Opening the Search tab with nothing typed goes straight to the keyboard.
  useEffect(() => {
    if (onSearchPage && !searchInput.current?.value) searchInput.current?.focus();
  }, [onSearchPage]);

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInput.current?.focus();
        searchInput.current?.select();
      } else if (!isTyping && event.key === '/') {
        event.preventDefault();
        searchInput.current?.focus();
      }
    };
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);

  const showSearchResults = (value: string, replace = onSearchPage) => {
    // Keep the raw text (spaces included) so Back restores exactly what was
    // typed. The results page trims before querying.
    void navigate(`/search${value.trim() ? `?q=${encodeURIComponent(value)}` : ''}`, {
      replace,
      state: { typedSearch: true },
    });
  };
  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    showSearchResults(search);
    // Hide the on-screen keyboard so the results are visible.
    if (compact) searchInput.current?.blur();
  };
  const parent = parentRoute(location.pathname);
  const detailPage = DETAIL_ROUTE.test(location.pathname);
  let host = session.profile.serverUrl;
  try {
    host = new URL(session.profile.serverUrl).host;
  } catch {
    /* URL was validated by Rust. */
  }
  return (
    <PlayerProvider session={session}>
      <div className="app-shell">
        <aside className="sidebar">
          <div className="app-brand">
            <span aria-hidden="true">
              <BrandMark />
            </span>
            <div>
              <strong>Pocket Player</strong>
              <small>A Navidrome Revolution</small>
            </div>
          </div>
          <nav aria-label="Main navigation">
            {NAV_ITEMS.map((item) => (
              <NavLink key={item.to} to={item.to} aria-label={item.label} title={item.label}>
                <span className="nav-glyph" aria-hidden="true">
                  {item.glyph}
                </span>
                <span className="nav-label">{item.label}</span>
              </NavLink>
            ))}
          </nav>
          <div className="connection-indicator">
            <span aria-hidden="true" />
            <div>
              <small>Connected</small>
              <strong>{host}</strong>
            </div>
          </div>
        </aside>
        <div
          className={`route-content ${detailPage || onSearchPage ? '' : 'is-titled'}`}
          ref={scrollerRef}
        >
          <header className={`workspace-header ${onSearchPage ? 'is-search' : ''}`}>
            {parent && (
              <button
                type="button"
                className="back-button"
                aria-label={`Back to ${routeTitle(parent)}`}
                title="Back"
                onClick={() => {
                  // Prefer real in-app history (genre -> album -> back to genre);
                  // fall back to the collection parent on a fresh entry.
                  if (location.key !== 'default') void navigate(-1);
                  else void navigate(parent);
                }}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24">
                  <path d="M15 5l-7 7 7 7" />
                </svg>
              </button>
            )}
            <div className="workspace-context" aria-hidden="true">
              <span>Library</span>
              <strong>{routeTitle(location.pathname, location.search)}</strong>
            </div>
            <form className="global-search" role="search" onSubmit={submitSearch}>
              <label htmlFor="global-search-input" className="sr-only">
                Search artists, albums, and tracks
              </label>
              <svg aria-hidden="true" viewBox="0 0 24 24">
                <circle cx="11" cy="11" r="6.5" />
                <path d="m16 16 4 4" />
              </svg>
              <input
                ref={searchInput}
                id="global-search-input"
                type="search"
                value={search}
                enterKeyHint="search"
                placeholder="Search artists, albums, tracks…"
                aria-keyshortcuts="Control+K Meta+K /"
                onChange={(event) => {
                  const next = event.target.value;
                  setSearch(next);
                  showSearchResults(next);
                }}
              />
              {search ? (
                <button
                  type="button"
                  className="search-clear"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearch('');
                    if (onSearchPage) showSearchResults('', true);
                    searchInput.current?.focus();
                  }}
                >
                  <span aria-hidden="true">×</span>
                </button>
              ) : (
                <kbd>Ctrl K</kbd>
              )}
            </form>
          </header>
          <Routes>
            <Route path="/home" element={<HomePage session={session} />} />
            <Route path="/search" element={<SearchPage session={session} />} />
            <Route path="/albums" element={<AlbumsPage session={session} />} />
            <Route path="/albums/:albumId" element={<AlbumPage session={session} />} />
            <Route path="/artists" element={<ArtistsPage session={session} />} />
            <Route path="/artists/:artistId" element={<ArtistPage session={session} />} />
            <Route path="/tracks" element={<TracksPage session={session} />} />
            <Route path="/tracks/favourites" element={<FavouriteTracksPage session={session} />} />
            <Route path="/genres" element={<GenresPage session={session} />} />
            <Route path="/genres/:genre" element={<GenrePage session={session} />} />
            <Route path="/tags" element={<TagsPage session={session} />} />
            <Route path="/tags/:tag" element={<TagPage session={session} />} />
            <Route path="/playlists" element={<PlaylistsPage session={session} />} />
            <Route path="/playlists/:playlistId" element={<PlaylistPage session={session} />} />
            <Route path="/queue" element={<QueuePage />} />
            <Route
              path="/library"
              element={<HubPage title="Library" links={LIBRARY_HUB_LINKS} />}
            />
            <Route path="/more" element={<HubPage title="More" links={MORE_HUB_LINKS} />} />
            <Route path="/now-playing" element={<NowPlayingPage session={session} />} />
            <Route path="/visualizer" element={<VisualizerPage session={session} />} />
            <Route path="/statistics" element={<StatisticsPage session={session} />} />
            <Route path="/mix" element={<MixPage session={session} />} />
            <Route
              path="/settings"
              element={<SettingsPage session={session} onLogout={onLogout} />}
            />
            <Route path="*" element={<Navigate to="/home" replace />} />
          </Routes>
        </div>
        <nav className="bottom-nav" aria-label="Primary">
          {BOTTOM_NAV_ITEMS.map((item) => {
            const active = item.match.some(
              (prefix) =>
                location.pathname === prefix || location.pathname.startsWith(`${prefix}/`),
            );
            const to =
              item.to === '/search' && search.trim()
                ? `/search?q=${encodeURIComponent(search)}`
                : item.to;
            return (
              <Link
                key={item.to}
                to={to}
                onClick={() => {
                  if (item.to === '/search' && onSearchPage) searchInput.current?.focus();
                }}
                className={active ? 'active' : undefined}
                aria-current={active ? 'page' : undefined}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>
      <TrackSheet session={session} />
    </PlayerProvider>
  );
}

function isTypedSearch(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'typedSearch' in state;
}

const DETAIL_ROUTE = /^\/(albums|artists|genres|tags|playlists)\/[^/]+/;

/** Collection parent for Up navigation; null on top-level destinations. */
export function parentRoute(pathname: string): string | null {
  const detail = DETAIL_ROUTE.exec(pathname);
  if (detail) return `/${detail[1]}`;
  if (pathname === '/tracks/favourites') return '/tracks';
  if (['/albums', '/artists', '/tracks', '/genres', '/tags'].includes(pathname)) return '/library';
  if (
    ['/queue', '/now-playing', '/visualizer', '/mix', '/statistics', '/settings'].includes(pathname)
  ) {
    return '/more';
  }
  return null;
}

function routeTitle(pathname: string, search = ''): string {
  if (pathname === '/albums') return albumViewFrom(search).title;
  if (pathname.startsWith('/albums/')) return 'Album';
  if (pathname.startsWith('/artists/')) return 'Artist';
  if (pathname.startsWith('/genres/')) return 'Genre';
  if (pathname.startsWith('/tags/')) return 'Tag';
  if (pathname.startsWith('/playlists/')) return 'Playlist';
  const titles: Record<string, string> = {
    '/home': 'Home',
    '/search': 'Search',
    '/artists': 'Artists',
    '/tracks': 'Tracks',
    '/tracks/favourites': 'Favourite tracks',
    '/genres': 'Genres',
    '/tags': 'Tags',
    '/playlists': 'Playlists',
    '/queue': 'Queue',
    '/library': 'Library',
    '/more': 'More',
    '/now-playing': 'Now Playing',
    '/visualizer': 'Visualiser',
    '/statistics': 'Statistics',
    '/mix': 'Track Mix',
    '/settings': 'Settings',
  };
  return titles[pathname] ?? 'Home';
}
