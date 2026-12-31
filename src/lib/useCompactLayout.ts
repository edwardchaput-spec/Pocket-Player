import { useSyncExternalStore } from 'react';

/**
 * Phones in either orientation, plus touch tablets too narrow for a data table.
 * Mouse-driven desktop windows keep the full table at every other width.
 */
const TOUCH_LAYOUT = '(max-width: 599px), (pointer: coarse) and (max-width: 1023px)';

function mediaQuery(): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(TOUCH_LAYOUT) : null;
}

function subscribe(onChange: () => void): () => void {
  const query = mediaQuery();
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

export function useCompactLayout(): boolean {
  return useSyncExternalStore(subscribe, () => mediaQuery()?.matches ?? false);
}
