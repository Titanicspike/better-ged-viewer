import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import {
  DEFAULT_FORMAT,
  IMMEDIATE_FAMILY,
  exportText,
  type ExportFormat,
  type ExportScope,
} from '../export/textExport';

type Options = ExportScope & ExportFormat;

const STORAGE_KEY = 'kingraph-export-options';

// The generation pickers offer these counts plus "all".
export const GENERATION_CHOICES = [0, 1, 2, 3, 4, 5, 6, 8, 10];
const ALL = 'all';

// Kinship labels cost one ancestor walk per person; beyond this many people
// they are skipped so the preview stays responsive on big trees.
const RELATIONSHIP_LIMIT = 3000;

// The preview textarea shows at most this much; copy/download always get everything.
const PREVIEW_LIMIT = 200_000;

export const PRESETS: { label: string; title: string; scope: ExportScope }[] = [
  {
    label: 'Immediate family',
    title: 'Parents, siblings, spouse(s) and children',
    scope: IMMEDIATE_FAMILY,
  },
  {
    label: 'Close family',
    title: 'Grandparents to grandchildren, with aunts, uncles, cousins, nieces and nephews',
    scope: {
      ancestorGenerations: 2,
      descendantGenerations: 2,
      includeSpouses: true,
      includeSiblings: true,
      includeExtended: true,
    },
  },
  {
    label: 'All ancestors',
    title: 'Every recorded ancestor, without their siblings or other marriages',
    scope: {
      ancestorGenerations: Infinity,
      descendantGenerations: 0,
      includeSpouses: false,
      includeSiblings: false,
      includeExtended: false,
    },
  },
  {
    label: 'All descendants',
    title: 'Every recorded descendant and their spouses',
    scope: {
      ancestorGenerations: 0,
      descendantGenerations: Infinity,
      includeSpouses: true,
      includeSiblings: false,
      includeExtended: false,
    },
  },
];

function loadOptions(): Options {
  const defaults: Options = { ...IMMEDIATE_FAMILY, ...DEFAULT_FORMAT };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const saved = JSON.parse(raw) as Partial<Record<keyof Options, unknown>>;
    // Take only saved values whose type matches the default's; "all" stands for Infinity.
    const out: Record<string, unknown> = { ...defaults };
    for (const [key, def] of Object.entries(defaults)) {
      const v = saved[key as keyof Options];
      if (typeof v === 'boolean' && typeof def === 'boolean') out[key] = v;
      else if (typeof v === 'number' && typeof def === 'number') out[key] = v;
      else if (v === ALL && typeof def === 'number') out[key] = Infinity;
    }
    return out as unknown as Options;
  } catch {
    return defaults;
  }
}

function saveOptions(o: Options) {
  try {
    // JSON has no Infinity; store "all" instead
    const plain: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) plain[k] = v === Infinity ? ALL : v;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(plain));
  } catch {
    // ignore
  }
}

export function safeFileName(s: string): string {
  return s.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'family';
}

export function GenerationSelect({
  value,
  onChange,
  id,
}: {
  value: number;
  onChange: (v: number) => void;
  id: string;
}) {
  return (
    <select
      id={id}
      className="export-select"
      value={value === Infinity ? ALL : String(value)}
      onChange={(e) => onChange(e.target.value === ALL ? Infinity : Number(e.target.value))}
    >
      {GENERATION_CHOICES.map((n) => (
        <option key={n} value={n}>
          {n === 0 ? 'none' : n}
        </option>
      ))}
      <option value={ALL}>all</option>
    </select>
  );
}

export function ExportModal() {
  const graph = useStore((s) => s.graph);
  const summary = useStore((s) => s.summary);
  const rootId = useStore((s) => s.exportRootId);
  const close = useStore((s) => s.closeExport);

  const [options, setOptions] = useState<Options>(loadOptions);
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');

  useEffect(() => saveOptions(options), [options]);

  // Escape closes; reset transient state whenever the dialog (re)opens.
  useEffect(() => {
    if (!rootId) return;
    setCopied('idle');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rootId, close]);

  const root = rootId ? graph?.persons.get(rootId) : undefined;

  const result = useMemo(() => {
    if (!graph || !root) return null;
    // Two passes only when relationships might be too expensive: a cheap
    // count first, then the real export with labels on or off.
    const t0 = performance.now();
    let res = exportText(graph, {
      ...options,
      includeRelationships: false,
      rootId: root.id,
      sourceName: summary?.fileName,
    });
    let relationshipsSkipped = false;
    if (options.includeRelationships) {
      if (res.peopleCount <= RELATIONSHIP_LIMIT) {
        res = exportText(graph, { ...options, rootId: root.id, sourceName: summary?.fileName });
      } else {
        relationshipsSkipped = true;
      }
    }
    return { ...res, relationshipsSkipped, ms: Math.round(performance.now() - t0) };
  }, [graph, root, options, summary]);

  if (!root || !graph || !result) return null;

  const set = <K extends keyof Options>(key: K, value: Options[K]) =>
    setOptions((o) => ({ ...o, [key]: value }));

  const toggle = (key: keyof Options, label: string, title?: string, disabled = false) => (
    <label className="export-check" title={title}>
      <input
        type="checkbox"
        checked={Boolean(options[key])}
        disabled={disabled}
        onChange={(e) => set(key, e.target.checked as Options[typeof key])}
      />
      {label}
    </label>
  );

  const isPreset = (scope: ExportScope) =>
    (Object.keys(scope) as (keyof ExportScope)[]).every((k) => options[k] === scope[k]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result.text);
      setCopied('done');
    } catch {
      setCopied('failed');
    }
    setTimeout(() => setCopied('idle'), 2000);
  };

  const download = () => {
    const blob = new Blob([result.text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeFileName(root.name)}-family.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const preview =
    result.text.length > PREVIEW_LIMIT
      ? `${result.text.slice(0, PREVIEW_LIMIT)}\n\n… preview truncated (${(result.text.length - PREVIEW_LIMIT).toLocaleString()} more characters). Copy or download for the full text.`
      : result.text;

  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal export-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <header className="export-header">
          <div>
            <h2>Export text for AI</h2>
            <p className="muted">
              Around <strong>{root.name}</strong>. Paste the result into an AI assistant as context.
            </p>
          </div>
          <button className="icon-btn" onClick={close} title="Close">
            ✕
          </button>
        </header>

        <div className="export-body">
          <div className="export-controls">
            <section>
              <h3>Presets</h3>
              <div className="export-presets">
                {PRESETS.map((p) => (
                  <button
                    key={p.label}
                    className={`btn small${isPreset(p.scope) ? ' active' : ''}`}
                    title={p.title}
                    onClick={() => setOptions((o) => ({ ...o, ...p.scope }))}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </section>

            <section>
              <h3>Who to include</h3>
              <div className="export-row">
                <label htmlFor="export-anc">Generations of ancestors</label>
                <GenerationSelect
                  id="export-anc"
                  value={options.ancestorGenerations}
                  onChange={(v) => set('ancestorGenerations', v)}
                />
              </div>
              <div className="export-row">
                <label htmlFor="export-desc">Generations of descendants</label>
                <GenerationSelect
                  id="export-desc"
                  value={options.descendantGenerations}
                  onChange={(v) => set('descendantGenerations', v)}
                />
              </div>
              {toggle('includeSpouses', 'Spouses / partners', 'Add the spouses of everyone included')}
              {toggle(
                'includeSiblings',
                `${root.name}'s siblings`,
                'Brothers and sisters, including half-siblings',
                options.includeExtended,
              )}
              {toggle(
                'includeExtended',
                'Extended family',
                'Siblings of each included ancestor (aunts, uncles, great-aunts…) and their descendants, ' +
                  'down as far as the descendant limit above — cousins, nieces and nephews',
              )}
            </section>

            <section>
              <h3>What to write</h3>
              {toggle(
                'includeRelationships',
                'Kinship to root ("2nd cousin")',
                `Skipped automatically above ${RELATIONSHIP_LIMIT.toLocaleString()} people`,
              )}
              {toggle('includeFacts', 'Facts & notes', 'Occupation, residence, burial, notes…')}
              {toggle(
                'includeSources',
                'Sources',
                'Cite sources next to facts and list the cited source records at the end',
              )}
              {toggle('includePlaces', 'Places')}
              {toggle('fullDates', 'Full dates', 'Normalized full dates ("12 Mar 1745", "about 1800") instead of just the year')}
              {toggle('includeIds', 'Record IDs', 'GEDCOM IDs in [brackets], so people with the same name stay distinct')}
              {toggle(
                'includeIndex',
                'Pedigree summary & index',
                "An ahnentafel list of the root's direct ancestors and an alphabetical index of everyone in the extract",
              )}
            </section>
          </div>

          <div className="export-preview">
            <div className="export-stats">
              <span>
                <strong>{result.peopleCount.toLocaleString()}</strong> people
              </span>
              <span>
                <strong>{result.generationCount}</strong> generations
              </span>
              <span>
                ≈ <strong>{result.approxTokens.toLocaleString()}</strong> tokens
              </span>
              {result.relationshipsSkipped && (
                <span className="export-warn" title={`More than ${RELATIONSHIP_LIMIT.toLocaleString()} people`}>
                  kinship labels skipped
                </span>
              )}
            </div>
            <textarea className="export-text" readOnly value={preview} spellCheck={false} />
          </div>
        </div>

        <footer className="export-footer">
          <span className="muted small">{result.ms} ms</span>
          <div className="spacer" />
          <button className="btn" onClick={download}>
            Download .txt
          </button>
          <button className="btn primary" onClick={copy}>
            {copied === 'done' ? 'Copied ✓' : copied === 'failed' ? 'Copy failed' : 'Copy to clipboard'}
          </button>
        </footer>
      </div>
    </div>
  );
}
