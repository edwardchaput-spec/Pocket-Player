const PATHS = {
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
  search: 'M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M16 16l4.5 4.5',
  library: 'M5 4v16M10 4v16M14 4.5l5 15',
  playlists: 'M4 6h12M4 11h12M4 16h7M18 11v7.5M18 18.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  more: 'M4 7h16M4 12h16M4 17h16',
  playlistAdd: 'M4 6h12M4 11h12M4 16h6M17 13v8M13 17h8',
  playNext: 'M4 6h16M4 18h9M4 12h9M16 10l5 4-5 4z',
  queueAdd: 'M4 6h16M4 12h16M4 18h7M17.5 15v6M14.5 18h6',
  star: 'M12 4l2.5 5.2 5.5.8-4 4 1 5.7-5-2.7-5 2.7 1-5.7-4-4 5.5-.8z',
  album: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
  artist: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M4.5 20c.8-4 3.5-6 7.5-6s6.7 2 7.5 6',
  mix: 'M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z',
  remove: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12.5l4.5 4.5L19 7',
  plus: 'M12 5v14M5 12h14',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  edit: 'M4 20l1-4L16 5l3 3L8 19z',
} as const;

const SOLID_PATHS = {
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M6.5 5h4v14h-4zM13.5 5h4v14h-4z',
  previous: 'M5 5h2.5v14H5zM19 5v14L8.5 12z',
  next: 'M16.5 5H19v14h-2.5zM5 5v14l10.5-7z',
  dots: 'M12 4a1.8 1.8 0 1 0 0 3.6A1.8 1.8 0 0 0 12 4M12 10.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6M12 16.4a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6',
} as const;

export type IconName = keyof typeof PATHS | keyof typeof SOLID_PATHS;

/** Drawn icons: Android swaps symbols such as ⏮ and ▶ for colour emoji. */
export function Icon({ name, filled = false }: { name: IconName; filled?: boolean }) {
  const solid = name in SOLID_PATHS;
  const path = solid
    ? SOLID_PATHS[name as keyof typeof SOLID_PATHS]
    : PATHS[name as keyof typeof PATHS];
  return (
    <svg
      className={`icon ${solid || filled ? 'is-solid' : ''}`}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}
