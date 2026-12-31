import { create } from 'zustand';

import { Song } from '../lib/tauri/types';

export type TrackSheetRequest =
  | { kind: 'actions'; song: Song; onRemove?: (() => void) | undefined }
  | { kind: 'pickPlaylist'; songs: Song[]; label: string }
  | { kind: 'addSongs'; playlistId: string; playlistName: string; existingIds: string[] };

interface TrackSheetState {
  request: TrackSheetRequest | null;
  toast: { id: number; message: string } | null;
  open: (request: TrackSheetRequest) => void;
  close: () => void;
  /** Drops the sheet without touching history (system Back, or leaving by link). */
  dismiss: () => void;
  showToast: (message: string) => void;
  clearToast: () => void;
}

function sheetEntryIsCurrent(): boolean {
  const state: unknown = window.history.state;
  return typeof state === 'object' && state !== null && 'trackSheet' in state;
}

/**
 * One app-wide sheet for track actions. Opening it adds a history entry so
 * Android's Back closes the sheet instead of leaving the page underneath.
 */
export const useTrackSheet = create<TrackSheetState>((set, get) => ({
  request: null,
  toast: null,
  open: (request) => {
    if (!sheetEntryIsCurrent()) {
      window.history.pushState({ ...(window.history.state as object), trackSheet: true }, '');
    }
    set({ request });
  },
  close: () => {
    if (!get().request) return;
    set({ request: null });
    if (sheetEntryIsCurrent()) window.history.back();
  },
  dismiss: () => set({ request: null }),
  showToast: (message) => set((state) => ({ toast: { id: (state.toast?.id ?? 0) + 1, message } })),
  clearToast: () => set({ toast: null }),
}));

export function openPlaylistPicker(songs: Song[], label: string): void {
  useTrackSheet.getState().open({ kind: 'pickPlaylist', songs, label });
}
