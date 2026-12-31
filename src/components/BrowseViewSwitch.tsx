import { BrowseKind, BrowseView, useBrowseView } from './browseViewStore';
import './BrowseViewSwitch.css';

const OPTIONS: ReadonlyArray<readonly [BrowseView, string]> = [
  ['albums', 'Albums'],
  ['tracks', 'Tracks'],
];

export function BrowseViewSwitch({ kind }: { kind: BrowseKind }) {
  const current = useBrowseView((state) => state.views[kind]);
  const setView = useBrowseView((state) => state.setView);
  return (
    <div className="browse-switch" role="group" aria-label="Show results as">
      {OPTIONS.map(([view, label]) => (
        <button
          key={view}
          type="button"
          aria-pressed={current === view}
          onClick={() => setView(kind, view)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
