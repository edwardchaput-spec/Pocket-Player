interface BrandMarkProps {
  className?: string;
}

/**
 * Pocket Player's mark: a record, its tonearm, and a play button that together
 * read as a musical note.
 *
 * The surrounding UI supplies the amber tile so this glyph stays crisp from
 * the 30 px sidebar treatment through to the larger login treatment. The app
 * icons are generated from `src-tauri/icons/icon-manifest.json`.
 */
export function BrandMark({ className }: BrandMarkProps) {
  return (
    <svg
      className={className}
      width="100%"
      height="100%"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M24.7 13.1A3 3 0 0 1 30.6 13.1V42.7A11.2 11.2 0 1 1 24.7 32.8ZM16 42.7a3.4 3.4 0 1 0 6.8 0a3.4 3.4 0 1 0-6.8 0Z"
      />
      <path
        fill="#F6EEDF"
        d="M33 15.1A2.8 2.8 0 0 1 37.3 12.6L52 21.1A2.8 2.8 0 0 1 52 26L37.3 34.5A2.8 2.8 0 0 1 33 32.1Z"
      />
    </svg>
  );
}
