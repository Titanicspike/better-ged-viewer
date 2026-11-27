import { useRef } from 'react';
import { useStore, lineSexOf, type ExpandMode } from '../store';
import { SearchBox } from './SearchBox';
import { treeRendererRef } from '../render/CanvasStage';

export function TopBar() {
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const loadFile = useStore((s) => s.loadFile);
  const expandMode = useStore((s) => s.expandMode);
  const setExpandMode = useStore((s) => s.setExpandMode);
  const lineSpouses = useStore((s) => s.lineSpouses);
  const setLineSpouses = useStore((s) => s.setLineSpouses);
  const traditionalTree = useStore((s) => s.traditionalTree);
  const setTraditionalTree = useStore((s) => s.setTraditionalTree);
  const focusId = useStore((s) => s.focusId);
  const openExport = useStore((s) => s.openExport);
  const openGedcomExport = useStore((s) => s.openGedcomExport);
  const fileRef = useRef<HTMLInputElement>(null);
  const lineSex = lineSexOf(expandMode);

  const exportPNG = async () => {
    const blob = await treeRendererRef.current?.exportPNG();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kingraph.png';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="topbar">
      <span className="logo">KinGraph</span>
      <SearchBox />
      <select
        className="mode-select"
        value={expandMode}
        onChange={(e) => setExpandMode(e.target.value as ExpandMode)}
        title={
          'Full tree shows every blood relative at once. ' +
          "Direct relatives starts with the immediate family — click a card's + to reveal more, step by step. " +
          'Male line follows sons of sons from the focus; female line follows daughters of daughters. ' +
          "Ancestors shows the whole pedigree upward plus the focus's own spouse and children, and no collateral kin."
        }
      >
        <option value="full">Full tree</option>
        <option value="direct">Direct relatives</option>
        <option value="male-line">Male line</option>
        <option value="female-line">Female line</option>
        <option value="ancestors">Ancestors</option>
      </select>
      {lineSex && (
        <label
          className="line-toggle"
          title={
            lineSex === 'M'
              ? 'Show the wives (and other partners) of the men on the line'
              : 'Show the husbands (and other partners) of the women on the line'
          }
        >
          <input
            type="checkbox"
            checked={lineSpouses}
            onChange={(e) => setLineSpouses(e.target.checked)}
          />
          {lineSex === 'M' ? 'Wives' : 'Husbands'}
        </label>
      )}
      <label className="line-toggle" title="Repeat shared ancestors and relatives in separate branches instead of connecting across the tree">
        <input type="checkbox" checked={traditionalTree}
          onChange={(e) => setTraditionalTree(e.target.checked)} />
        Traditional tree
      </label>
      <div className="spacer" />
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
      <button className="btn" onClick={() => fileRef.current?.click()}>
        Open file
      </button>
      <button className="btn" onClick={exportPNG} title="Export current view as PNG">
        Export PNG
      </button>
      <button
        className="btn"
        onClick={() => focusId && openExport(focusId)}
        disabled={!focusId}
        title="Export the focus person's family as text to paste into an AI assistant"
      >
        Export text
      </button>
      <button
        className="btn"
        onClick={() => focusId && openGedcomExport(focusId)}
        disabled={!focusId}
        title="Save part of the tree (relatives of the focus person, or people you pick) as a new GEDCOM file"
      >
        Export GEDCOM
      </button>
      <button
        className="icon-btn"
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        title="Toggle dark mode"
      >
        {theme === 'dark' ? '☀' : '☾'}
      </button>
    </div>
  );
}
