import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import type { Graph, Person } from '../types';
import { selectPeople, type ExportScope } from '../export/textExport';
import { exportGedcomSubsetFromBuffer, keptFamilyIds, type GedcomExportResult } from '../export/gedcomExport';
import { ancestorDepths, descendantDepths, spousesOf } from '../graph/traversal';
import { GenerationSelect, PRESETS, safeFileName } from './ExportModal';

type Mode = 'relatives' | 'pick';

const SCOPE_KEY = 'kingraph-gedcom-scope';
const MODE_KEY = 'kingraph-gedcom-mode';

// The included-people list renders at most this many rows.
const LIST_LIMIT = 1500;
const SEARCH_LIMIT = 30;

const DEFAULT_SCOPE: ExportScope = PRESETS.find((p) => p.label === 'All descendants')!.scope;

function loadScope(): ExportScope {
  try {
    const raw = localStorage.getItem(SCOPE_KEY);
    if (!raw) return DEFAULT_SCOPE;
    const saved = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, unknown> = { ...DEFAULT_SCOPE };
    for (const [key, def] of Object.entries(DEFAULT_SCOPE)) {
      const v = saved[key];
      if (typeof v === typeof def) out[key] = v;
      else if (v === 'all' && typeof def === 'number') out[key] = Infinity;
    }
    return out as unknown as ExportScope;
  } catch {
    return DEFAULT_SCOPE;
  }
}

function loadMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'pick' ? 'pick' : 'relatives';
  } catch {
    return 'relatives';
  }
}

function years(p: Person): string {
  const b = p.birth?.year;
  const d = p.death?.year;
  if (b && d) return `${b}–${d}`;
  if (b) return `b. ${b}`;
  if (d) return `d. ${d}`;
  return '';
}

type Grow = 'ancestors' | 'descendants' | 'spouses';

function relativesOf(g: Graph, id: string, how: Grow): string[] {
  if (how === 'ancestors') return [...ancestorDepths(g, id).keys()];
  if (how === 'descendants') return [...descendantDepths(g, id).keys()];
  return [id, ...spousesOf(g, id)];
}

function PersonRow({
  person,
  included,
  onAdd,
  onRemove,
  onGrow,
}: {
  person: Person;
  included: boolean;
  onAdd?: () => void;
  onRemove?: () => void;
  onGrow: (how: Grow) => void;
}) {
  return (
    <li className={`ged-row${included ? ' included' : ''}`}>
      <span className="ged-row-name">
        {person.name}
        <span className="muted small"> {years(person)}</span>
        <span className="muted small ged-row-id"> {person.id.replace(/@/g, '')}</span>
      </span>
      <span className="ged-row-actions">
        <button className="ged-mini" title="Add with all ancestors" onClick={() => onGrow('ancestors')}>
          +↑
        </button>
        <button className="ged-mini" title="Add with all descendants" onClick={() => onGrow('descendants')}>
          +↓
        </button>
        <button className="ged-mini" title="Add with spouses / partners" onClick={() => onGrow('spouses')}>
          +⚭
        </button>
        {included ? (
          <button className="ged-mini remove" title="Remove from the export" onClick={onRemove}>
            ✕
          </button>
        ) : (
          <button className="ged-mini add" title="Add this person only" onClick={onAdd}>
            Add
          </button>
        )}
      </span>
    </li>
  );
}

export function GedcomExportModal() {
  const graph = useStore((s) => s.graph);
  const sourceFile = useStore((s) => s.sourceFile);
  const rootId = useStore((s) => s.gedcomExportRootId);
  const close = useStore((s) => s.closeGedcomExport);

  const [mode, setMode] = useState<Mode>(loadMode);
  const [scope, setScope] = useState<ExportScope>(loadScope);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<
    { kind: 'idle' } | { kind: 'busy' } | { kind: 'done'; res: GedcomExportResult } | { kind: 'error'; msg: string }
  >({ kind: 'idle' });

  useEffect(() => {
    try {
      const plain = Object.fromEntries(Object.entries(scope).map(([k, v]) => [k, v === Infinity ? 'all' : v]));
      localStorage.setItem(SCOPE_KEY, JSON.stringify(plain));
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      // ignore
    }
  }, [scope, mode]);

  // A new file starts with an empty pick list.
  useEffect(() => setPicked(new Set()), [graph]);

  useEffect(() => {
    if (!rootId) return;
    setStatus({ kind: 'idle' });
    setQuery('');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rootId, close]);

  const root = rootId ? graph?.persons.get(rootId) : undefined;

  const relativesSet = useMemo(
    () => (graph && root ? new Set(selectPeople(graph, root.id, scope).keys()) : new Set<string>()),
    [graph, root, scope],
  );

  const ids = mode === 'relatives' ? relativesSet : picked;

  const families = useMemo(() => (graph ? keptFamilyIds(graph, ids).length : 0), [graph, ids]);

  const sorted = useMemo(() => {
    if (!graph) return [];
    const list: Person[] = [];
    for (const id of ids) {
      const p = graph.persons.get(id);
      if (p) list.push(p);
    }
    return list.sort(
      (a, b) =>
        Number(b.id === rootId) - Number(a.id === rootId) ||
        a.surname.localeCompare(b.surname) ||
        a.name.localeCompare(b.name) ||
        (a.birth?.year ?? 0) - (b.birth?.year ?? 0),
    );
  }, [graph, ids, rootId]);

  const searchResults = useMemo(() => {
    if (!graph || query.trim().length < 2) return [];
    const q = query.trim().toLowerCase();
    const out: Person[] = [];
    for (const p of graph.persons.values()) {
      if (p.name.toLowerCase().includes(q) || p.id.toLowerCase() === `@${q.replace(/@/g, '')}@`) {
        out.push(p);
        if (out.length >= SEARCH_LIMIT) break;
      }
    }
    return out;
  }, [graph, query]);

  if (!graph || !root) return null;

  // Any edit to the list switches to pick mode, starting from what is shown now.
  const edit = (fn: (s: Set<string>) => void) => {
    const next = new Set(ids);
    fn(next);
    setPicked(next);
    setMode('pick');
    setStatus({ kind: 'idle' });
  };
  const grow = (id: string, how: Grow) => edit((s) => relativesOf(graph, id, how).forEach((x) => s.add(x)));

  const switchMode = (m: Mode) => {
    // Entering pick mode with nothing picked yet starts from the relatives selection.
    if (m === 'pick' && picked.size === 0) setPicked(new Set(relativesSet));
    setMode(m);
    setStatus({ kind: 'idle' });
  };

  const isPreset = (s: ExportScope) => (Object.keys(s) as (keyof ExportScope)[]).every((k) => scope[k] === s[k]);
  const setScopeKey = <K extends keyof ExportScope>(key: K, value: ExportScope[K]) =>
    setScope((o) => ({ ...o, [key]: value }));
  const toggle = (key: keyof ExportScope, label: string, title?: string, disabled = false) => (
    <label className="export-check" title={title}>
      <input
        type="checkbox"
        checked={Boolean(scope[key])}
        disabled={disabled}
        onChange={(e) => setScopeKey(key, e.target.checked as ExportScope[typeof key])}
      />
      {label}
    </label>
  );

  const fileName = `${safeFileName(root.name)}-${mode === 'relatives' ? 'family' : 'selection'}.ged`;

  const download = async () => {
    if (!sourceFile || ids.size === 0) return;
    setStatus({ kind: 'busy' });
    try {
      const buffer = await sourceFile.arrayBuffer();
      const res = exportGedcomSubsetFromBuffer(buffer, ids, { fileName });
      const url = URL.createObjectURL(new Blob([res.text], { type: 'text/plain;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      setStatus({ kind: 'done', res });
    } catch (err) {
      setStatus({ kind: 'error', msg: err instanceof Error ? err.message : 'Export failed' });
    }
  };

  const doneSummary = (res: GedcomExportResult) => {
    const other = Object.entries(res.otherRecords)
      .map(([tag, n]) => `${n} ${tag}`)
      .join(', ');
    return `Saved ${res.people} people, ${res.families} families${other ? `, ${other}` : ''}` +
      (res.removedLinks ? ` · ${res.removedLinks} links to people outside the export removed` : '');
  };

  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal export-modal ged-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <header className="export-header">
          <div>
            <h2>Export GEDCOM subset</h2>
            <p className="muted">
              Save part of the tree as a new .ged file. Each included person's record is copied in full — every fact,
              note, source and media link — along with the families, sources and notes it refers to.
            </p>
          </div>
          <button className="icon-btn" onClick={close} title="Close">
            ✕
          </button>
        </header>

        <div className="export-body">
          <div className="export-controls">
            <div className="ged-tabs" role="tablist">
              <button
                role="tab"
                aria-selected={mode === 'relatives'}
                className={`btn small${mode === 'relatives' ? ' active' : ''}`}
                onClick={() => switchMode('relatives')}
              >
                Relatives of {root.given || root.name}
              </button>
              <button
                role="tab"
                aria-selected={mode === 'pick'}
                className={`btn small${mode === 'pick' ? ' active' : ''}`}
                onClick={() => switchMode('pick')}
              >
                Pick people
              </button>
            </div>

            {mode === 'relatives' ? (
              <>
                <section>
                  <h3>Presets</h3>
                  <div className="export-presets">
                    {PRESETS.map((p) => (
                      <button
                        key={p.label}
                        className={`btn small${isPreset(p.scope) ? ' active' : ''}`}
                        title={p.title}
                        onClick={() => setScope({ ...p.scope })}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </section>
                <section>
                  <h3>Who to include</h3>
                  <div className="export-row">
                    <label htmlFor="ged-anc">Generations of ancestors</label>
                    <GenerationSelect
                      id="ged-anc"
                      value={scope.ancestorGenerations}
                      onChange={(v) => setScopeKey('ancestorGenerations', v)}
                    />
                  </div>
                  <div className="export-row">
                    <label htmlFor="ged-desc">Generations of descendants</label>
                    <GenerationSelect
                      id="ged-desc"
                      value={scope.descendantGenerations}
                      onChange={(v) => setScopeKey('descendantGenerations', v)}
                    />
                  </div>
                  {toggle('includeSpouses', 'Spouses / partners', 'Add the spouses of everyone included')}
                  {toggle(
                    'includeSiblings',
                    `${root.name}'s siblings`,
                    'Brothers and sisters, including half-siblings',
                    scope.includeExtended,
                  )}
                  {toggle(
                    'includeExtended',
                    'Extended family',
                    'Siblings of each included ancestor (aunts, uncles, great-aunts…) and their descendants, ' +
                      'down as far as the descendant limit above — cousins, nieces and nephews',
                  )}
                </section>
                <p className="muted small">
                  To fine-tune, use the buttons on any row in the list: that switches to <em>Pick people</em> starting
                  from this selection.
                </p>
              </>
            ) : (
              <>
                <section>
                  <h3>Find people to add</h3>
                  <input
                    className="ged-search"
                    type="text"
                    placeholder="Search by name or ID…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    autoFocus
                  />
                  {searchResults.length > 0 && (
                    <ul className="ged-list ged-search-results">
                      {searchResults.map((p) => (
                        <PersonRow
                          key={p.id}
                          person={p}
                          included={picked.has(p.id)}
                          onAdd={() => edit((s) => s.add(p.id))}
                          onRemove={() => edit((s) => s.delete(p.id))}
                          onGrow={(how) => grow(p.id, how)}
                        />
                      ))}
                    </ul>
                  )}
                  {query.trim().length >= 2 && searchResults.length === 0 && (
                    <p className="muted small">No one matches.</p>
                  )}
                </section>
                <section>
                  <h3>Whole selection</h3>
                  <div className="export-presets">
                    <button
                      className="btn small"
                      title="Add the spouses / partners of everyone selected"
                      onClick={() => edit((s) => [...s].forEach((id) => spousesOf(graph, id).forEach((x) => s.add(x))))}
                    >
                      + Everyone's spouses
                    </button>
                    <button
                      className="btn small"
                      title={`Replace the selection with the "Relatives of ${root.name}" choice`}
                      onClick={() => edit((s) => {
                        s.clear();
                        relativesSet.forEach((x) => s.add(x));
                      })}
                    >
                      Reset to relatives
                    </button>
                    <button className="btn small" onClick={() => edit((s) => s.clear())}>
                      Clear
                    </button>
                  </div>
                </section>
                <p className="muted small">
                  +↑ adds a person with all their ancestors, +↓ with all their descendants, +⚭ with their spouses.
                </p>
              </>
            )}
          </div>

          <div className="export-preview">
            <div className="export-stats">
              <span>
                <strong>{ids.size.toLocaleString()}</strong> people
              </span>
              <span>
                <strong>{families.toLocaleString()}</strong> families
              </span>
              <span>sources, notes and media follow automatically</span>
            </div>
            <ul className="ged-list ged-included">
              {sorted.length === 0 && <li className="muted ged-empty">Nobody selected yet.</li>}
              {sorted.slice(0, LIST_LIMIT).map((p) => (
                <PersonRow
                  key={p.id}
                  person={p}
                  included
                  onRemove={() => edit((s) => s.delete(p.id))}
                  onGrow={(how) => grow(p.id, how)}
                />
              ))}
              {sorted.length > LIST_LIMIT && (
                <li className="muted ged-empty">
                  … and {(sorted.length - LIST_LIMIT).toLocaleString()} more (all will be exported)
                </li>
              )}
            </ul>
          </div>
        </div>

        <footer className="export-footer">
          <span className={`small ${status.kind === 'error' ? 'export-warn' : 'muted'}`}>
            {status.kind === 'done' && doneSummary(status.res)}
            {status.kind === 'error' && status.msg}
            {status.kind === 'busy' && 'Writing…'}
            {!sourceFile && 'The original file is not available; reopen it to export.'}
          </span>
          <div className="spacer" />
          <button
            className="btn primary"
            onClick={download}
            disabled={!sourceFile || ids.size === 0 || status.kind === 'busy'}
          >
            Download .ged
          </button>
        </footer>
      </div>
    </div>
  );
}
