import { useMemo, useState } from 'react';
import { useStore } from '../store';
import { treeRendererRef } from '../render/CanvasStage';

export function SearchBox() {
  const graph = useStore((s) => s.graph);
  const select = useStore((s) => s.select);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);

  const results = useMemo(() => {
    if (!graph || query.trim().length < 2) return [];
    const q = query.trim().toLowerCase();
    const out: { id: string; name: string; years: string }[] = [];
    for (const p of graph.persons.values()) {
      if (p.name.toLowerCase().includes(q)) {
        out.push({
          id: p.id,
          name: p.name,
          years: p.birth?.year ? `${p.birth.year}${p.death?.year ? `–${p.death.year}` : ''}` : '',
        });
        if (out.length >= 20) break;
      }
    }
    return out;
  }, [graph, query]);

  const pick = (id: string) => {
    select(id);
    treeRendererRef.current?.focusOnPerson(id);
    setOpen(false);
    setQuery('');
  };

  return (
    <div className="search">
      <input
        type="text"
        placeholder="Search people…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && results.length > 0) pick(results[0].id);
          if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && results.length > 0 && (
        <ul className="search-results">
          {results.map((r) => (
            <li key={r.id}>
              <button onMouseDown={(e) => e.preventDefault()} onClick={() => pick(r.id)}>
                <span>{r.name}</span>
                {r.years && <span className="muted">{r.years}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
