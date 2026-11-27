import { useMemo } from 'react';
import { useStore } from '../store';
import { treeRendererRef } from '../render/CanvasStage';
import { childrenOf, countAncestors } from '../graph/traversal';
import { relationshipLabel } from '../graph/relationship';

/** Show a shared note's text instead of its @N1@ pointer. */
function resolveNote(graph: { notes: Map<string, string> }, value: string): string {
  return value.startsWith('@') ? (graph.notes.get(value) ?? value) : value;
}

export function DetailsPanel() {
  const graph = useStore((s) => s.graph);
  const selectedId = useStore((s) => s.selectedId);
  const focusId = useStore((s) => s.focusId);
  const layout = useStore((s) => s.layout);
  const select = useStore((s) => s.select);
  const setFocus = useStore((s) => s.setFocus);
  const toggleExpand = useStore((s) => s.toggleExpand);
  const openExport = useStore((s) => s.openExport);
  const openGedcomExport = useStore((s) => s.openGedcomExport);

  const person = selectedId ? graph?.persons.get(selectedId) : undefined;

  const stats = useMemo(() => {
    if (!graph || !person || !focusId) return null;
    const ageAtDeath =
      person.birth?.year !== undefined && person.death?.year !== undefined
        ? person.death.year - person.birth.year
        : null;
    return {
      ageAtDeath,
      children: childrenOf(graph, person.id).length,
      ancestors: countAncestors(graph, person.id),
      relationship: relationshipLabel(graph, focusId, person.id),
    };
  }, [graph, person, focusId]);

  if (!person || !graph) return null;

  const node = layout?.byKey.get(person.id);
  const isFocus = person.id === focusId;

  return (
    <aside className="details">
      <header>
        <div className={`sex-badge sex-${person.sex}`}>{person.sex}</div>
        <div>
          <h2>{person.name}</h2>
          <p className="muted">
            {person.birth?.year ?? '?'} – {person.death?.year ?? (person.birth?.year ? '' : '?')}
            {stats?.ageAtDeath !== null && stats?.ageAtDeath !== undefined && (
              <span> · died at ~{stats.ageAtDeath}</span>
            )}
          </p>
        </div>
        <button className="icon-btn close" onClick={() => select(null)} title="Close">
          ✕
        </button>
      </header>

      {stats && (
        <section className="stats">
          <div>
            <span className="stat-value">{isFocus ? '★' : stats.relationship}</span>
            <span className="stat-label">{isFocus ? 'focus person' : 'relationship to focus'}</span>
          </div>
          <div>
            <span className="stat-value">{stats.children}</span>
            <span className="stat-label">children</span>
          </div>
          <div>
            <span className="stat-value">{stats.ancestors}</span>
            <span className="stat-label">known ancestors</span>
          </div>
        </section>
      )}

      <section className="actions">
        {!isFocus && (
          <button className="btn" onClick={() => setFocus(person.id)}>
            Set as focus
          </button>
        )}
        <button className="btn" onClick={() => treeRendererRef.current?.focusOnPerson(person.id)}>
          Jump to
        </button>
        {node?.expandable && (
          <button className="btn" onClick={() => toggleExpand(person.id)}>
            {node.expanded ? 'Collapse family of origin' : 'Expand family of origin'}
          </button>
        )}
        <button
          className="btn"
          onClick={() => openExport(person.id)}
          title="Export this person's family as text to paste into an AI assistant"
        >
          Export for AI…
        </button>
        <button
          className="btn"
          onClick={() => openGedcomExport(person.id)}
          title="Save this person's relatives, or people you pick, as a new GEDCOM file"
        >
          Export GEDCOM…
        </button>
      </section>

      <section className="facts">
        <h3>Facts</h3>
        {person.facts.length === 0 && <p className="muted">No recorded facts.</p>}
        <dl>
          {person.facts.map((f, i) => (
            <div key={i} className="fact">
              <dt>{f.label}</dt>
              <dd>
                {f.value && <div>{resolveNote(graph, f.value)}</div>}
                {f.date && <div>{f.date}</div>}
                {f.place && <div className="muted">{f.place}</div>}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {node?.pathCount !== undefined && node.pathCount >= 2 && (
        <section className="collapse-note">
          Pedigree collapse: reachable via {node.pathCount} ancestral lines.
        </section>
      )}
    </aside>
  );
}
