import { useCallback, useRef, useState } from 'react';
import { useStore } from '../store';

export function LandingScreen() {
  const phase = useStore((s) => s.phase);
  const parseStage = useStore((s) => s.parseStage);
  const parseProgress = useStore((s) => s.parseProgress);
  const error = useStore((s) => s.error);
  const loadFile = useStore((s) => s.loadFile);
  const loadSample = useStore((s) => s.loadSample);
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const f = e.dataTransfer.files?.[0];
      if (f) loadFile(f);
    },
    [loadFile],
  );

  if (phase === 'parsing') {
    const pct = parseProgress === null ? null : Math.round(parseProgress * 100);
    return (
      <div className="landing">
        <div className="landing-card">
          <div className="spinner" />
          <h1>Parsing…</h1>
          <div
            className={`progress-track ${pct === null ? 'indeterminate' : ''}`}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct ?? undefined}
            aria-label="Parsing progress"
          >
            <div
              className="progress-fill"
              style={pct === null ? undefined : { width: `${pct}%` }}
            />
          </div>
          <p className="muted">
            {parseStage}
            {pct !== null && ` ${pct}%`}
          </p>
          <p className="muted small">Parsing runs in a Web Worker — the UI stays responsive.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="landing">
      <div
        className={`landing-card dropzone ${dragging ? 'dragging' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <h1>KinGraph</h1>
        <p className="tagline">High-performance GEDCOM family tree viewer.</p>
        <p className="muted">
          Everything runs in your browser — your family data never leaves this machine.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept=".ged,.gedcom"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) loadFile(f);
            e.target.value = '';
          }}
        />
        <button className="btn primary" onClick={() => fileRef.current?.click()}>
          Choose a .ged file
        </button>
        <p className="muted">or drag &amp; drop it anywhere on this card</p>
        <div className="samples">
          <button className="btn" onClick={() => loadSample('/samples/sample-50.ged', 'sample-50.ged')}>
            Try small sample (50 people)
          </button>
          <button
            className="btn"
            onClick={() => loadSample('/samples/sample-5000.ged', 'sample-5000.ged')}
          >
            Try large sample (~5,000 people)
          </button>
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}
