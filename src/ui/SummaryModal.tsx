import { useStore } from '../store';

export function SummaryModal() {
  const summary = useStore((s) => s.summary);
  const showSummary = useStore((s) => s.showSummary);
  const dismiss = useStore((s) => s.dismissSummary);
  const graph = useStore((s) => s.graph);
  const focusId = useStore((s) => s.focusId);
  const layoutMs = useStore((s) => s.layoutMs);

  if (!showSummary || !summary) return null;
  const focusName = focusId ? graph?.persons.get(focusId)?.name : undefined;

  return (
    <div className="modal-backdrop" onClick={dismiss}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>{summary.fileName ?? 'GEDCOM file'} loaded</h2>
        <div className="summary-grid">
          <div>
            <span className="stat-value">{summary.people.toLocaleString()}</span>
            <span className="stat-label">individuals</span>
          </div>
          <div>
            <span className="stat-value">{summary.families.toLocaleString()}</span>
            <span className="stat-label">families</span>
          </div>
          <div>
            <span className="stat-value">
              {summary.minYear !== undefined ? `${summary.minYear}–${summary.maxYear}` : '—'}
            </span>
            <span className="stat-label">date range</span>
          </div>
          <div>
            <span className="stat-value">
              {(summary.parseMs / 1000).toFixed(2)}s / {layoutMs}ms
            </span>
            <span className="stat-label">parse / layout</span>
          </div>
        </div>
        {focusName && (
          <p className="muted">
            Starting from <strong>{focusName}</strong> — click any person to inspect, search to jump,
            or set a new focus from the details panel.
          </p>
        )}
        <button className="btn primary" onClick={dismiss}>
          Explore the tree
        </button>
      </div>
    </div>
  );
}
