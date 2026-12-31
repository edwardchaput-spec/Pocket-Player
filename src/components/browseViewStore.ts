import { create } from 'zustand';

export type BrowseView = 'albums' | 'tracks';
export type BrowseKind = 'artist' | 'genre' | 'tag';

interface BrowseViewState {
  views: Record<BrowseKind, BrowseView>;
  setView: (kind: BrowseKind, view: BrowseView) => void;
}

/**
 * Albums or tracks, per kind of page, so the next genre opens the way the last
 * one was left. It lasts until the app closes.
 */
export const useBrowseView = create<BrowseViewState>((set) => ({
  views: { artist: 'albums', genre: 'tracks', tag: 'tracks' },
  setView: (kind, view) => set((state) => ({ views: { ...state.views, [kind]: view } })),
}));
