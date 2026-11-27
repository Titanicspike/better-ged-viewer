import { create } from 'zustand';
import type { Graph, ParseSummary, WorkerResponse } from './types';
import { decodeGraph } from './gedcom/transfer';
import {
  computeLayout,
  lineSexOf,
  type DirectExpansion,
  type ExpandKind,
  type ExpandMode,
  type LayoutResult,
} from './layout/layout';

export type Theme = 'light' | 'dark';
export type Phase = 'idle' | 'parsing' | 'ready';
export type { ExpandKind, ExpandMode };
export { lineSexOf };

interface AppState {
  phase: Phase;
  parseStage: string;
  /** Overall parse progress in [0, 1], or null when indeterminate. */
  parseProgress: number | null;
  error: string | null;
  graph: Graph | null;
  summary: ParseSummary | null;
  showSummary: boolean;
  /** Person the "export text for AI" dialog is open for, or null when closed. */
  exportRootId: string | null;
  /** Person the GEDCOM subset export dialog is open for, or null when closed. */
  gedcomExportRootId: string | null;
  /** The loaded file's original bytes, kept so a subset can be re-exported losslessly. */
  sourceFile: Blob | null;
  focusId: string | null;
  selectedId: string | null;
  /** full mode: spouses whose family of origin is shown */
  expandedIds: string[];
  /** direct mode: which relatives each person has revealed */
  directExpansions: DirectExpansion[];
  expandMode: ExpandMode;
  /** line modes only: whether the spouses of the people on the line are shown */
  lineSpouses: boolean;
  traditionalTree: boolean;
  layout: LayoutResult | null;
  layoutMs: number;
  theme: Theme;

  loadFile: (file: File) => void;
  loadSample: (path: string, name: string) => Promise<void>;
  reset: () => void;
  dismissSummary: () => void;
  openExport: (id: string) => void;
  closeExport: () => void;
  openGedcomExport: (id: string) => void;
  closeGedcomExport: () => void;
  setFocus: (id: string) => void;
  /** full mode toggles a spouse's family; direct mode needs the `kind` to toggle */
  toggleExpand: (id: string, kind?: ExpandKind) => void;
  setExpandMode: (m: ExpandMode) => void;
  setLineSpouses: (v: boolean) => void;
  setTraditionalTree: (v: boolean) => void;
  select: (id: string | null) => void;
  setTheme: (t: Theme) => void;
}

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem('kingraph-theme');
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

const EXPAND_MODES: ExpandMode[] = ['full', 'direct', 'male-line', 'female-line', 'ancestors'];

function initialExpandMode(): ExpandMode {
  try {
    const saved = localStorage.getItem('kingraph-expand-mode') as ExpandMode | null;
    if (saved && EXPAND_MODES.includes(saved)) return saved;
  } catch {
    // ignore
  }
  return 'full';
}

function initialLineSpouses(): boolean {
  try {
    return localStorage.getItem('kingraph-line-spouses') !== '0';
  } catch {
    return true;
  }
}

// Above this many people, a freshly loaded graph starts in 'direct' expand
// mode regardless of the saved preference; see the comment at the use site.
const HUGE_GRAPH_PERSONS = 25000;

function buildLayout(
  graph: Graph,
  focusId: string,
  expandedIds: string[],
  mode: ExpandMode,
  lineSpouses: boolean,
  traditionalTree: boolean,
  directExpansions: DirectExpansion[] = [],
) {
  const t0 = performance.now();
  const layout = computeLayout({
    graph, focusId, expandedIds, directExpansions, mode, lineSpouses, traditionalTree,
  });
  return { layout, layoutMs: Math.round(performance.now() - t0) };
}

export const useStore = create<AppState>((set, get) => {
  const parseBuffer = (buffer: ArrayBuffer, fileName: string, source: Blob) => {
    set({
      phase: 'parsing',
      parseStage: 'Reading file…',
      parseProgress: null,
      error: null,
      selectedId: null,
    });
    const worker = new Worker(new URL('./gedcom/gedcom.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      if (msg.type === 'progress') {
        set({ parseStage: msg.stage, parseProgress: msg.progress });
      } else if (msg.type === 'error') {
        set({ phase: 'idle', error: msg.message });
        worker.terminate();
      } else {
        worker.terminate();
        // The worker covers progress up to 0.8; rebuilding the graph from its
        // transfer form fills the rest, yielding to the event loop as it goes.
        void (async () => {
          try {
            const graph = await decodeGraph(msg.graph, (f) =>
              set({ parseStage: 'Preparing view…', parseProgress: 0.8 + 0.2 * f }),
            );
            const focusId = msg.focusId;
            // 'full' mode lays out every blood relative of the focus; on a
            // densely interconnected graph this size that is most of the file
            // (minutes of layout, then far too many nodes to render). Start
            // such graphs in 'direct' mode — the saved preference still
            // applies to reasonably sized files.
            let expandMode = get().expandMode;
            if (expandMode === 'full' && graph.persons.size > HUGE_GRAPH_PERSONS) {
              expandMode = 'direct';
            }
            // Let the 100% bar paint before layout blocks the thread.
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            set({ parseStage: 'Computing layout…', parseProgress: null });
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            const layoutInfo = focusId
              ? buildLayout(graph, focusId, [], expandMode, get().lineSpouses, get().traditionalTree)
              : { layout: null, layoutMs: 0 };
            set({
              phase: 'ready',
              graph,
              sourceFile: source,
              summary: msg.summary,
              showSummary: true,
              focusId,
              expandedIds: [],
              directExpansions: [],
              selectedId: null,
              expandMode,
              ...layoutInfo,
            });
          } catch {
            set({ phase: 'idle', error: 'Failed to prepare the family tree for display' });
          }
        })();
      }
    };
    worker.onerror = (e) => {
      set({ phase: 'idle', error: e.message || 'Worker failed while parsing the file' });
      worker.terminate();
    };
    worker.postMessage({ buffer, fileName }, [buffer]);
  };

  return {
    phase: 'idle',
    parseStage: '',
    parseProgress: null,
    error: null,
    graph: null,
    summary: null,
    showSummary: false,
    exportRootId: null,
    gedcomExportRootId: null,
    sourceFile: null,
    focusId: null,
    selectedId: null,
    expandedIds: [],
    directExpansions: [],
    expandMode: initialExpandMode(),
    lineSpouses: initialLineSpouses(),
    traditionalTree: (() => { try { return localStorage.getItem("kingraph-traditional-tree") === "1"; } catch { return false; } })(),
    layout: null,
    layoutMs: 0,
    theme: initialTheme(),

    loadFile: (file) => {
      set({ phase: 'parsing', parseStage: 'Reading file…', parseProgress: null, error: null });
      file
        .arrayBuffer()
        .then((buffer) => parseBuffer(buffer, file.name, file))
        .catch(() => set({ phase: 'idle', error: 'Could not read the file' }));
    },

    loadSample: async (path, name) => {
      set({ phase: 'parsing', parseStage: 'Downloading sample…', parseProgress: null, error: null });
      try {
        const res = await fetch(path);
        if (!res.ok) throw new Error();
        const buffer = await res.arrayBuffer();
        // The buffer is transferred to the worker; the Blob keeps a copy.
        parseBuffer(buffer, name, new Blob([buffer]));
      } catch {
        set({
          phase: 'idle',
          error: 'Sample file not found. Run `npm run gen:data` to generate the sample GEDCOM files.',
        });
      }
    },

    reset: () =>
      set({
        phase: 'idle',
        graph: null,
        summary: null,
        showSummary: false,
        exportRootId: null,
        gedcomExportRootId: null,
        sourceFile: null,
        focusId: null,
        selectedId: null,
        expandedIds: [],
        directExpansions: [],
        layout: null,
        error: null,
      }),

    dismissSummary: () => set({ showSummary: false }),

    openExport: (id) => {
      if (get().graph?.persons.has(id)) set({ exportRootId: id });
    },

    closeExport: () => set({ exportRootId: null }),

    openGedcomExport: (id) => {
      if (get().graph?.persons.has(id)) set({ gedcomExportRootId: id });
    },

    closeGedcomExport: () => set({ gedcomExportRootId: null }),

    setFocus: (id) => {
      const { graph, expandMode, lineSpouses } = get();
      if (!graph || !graph.persons.has(id)) return;
      set({ focusId: id, expandedIds: [], directExpansions: [], ...buildLayout(graph, id, [], expandMode, lineSpouses, get().traditionalTree) });
    },

    toggleExpand: (id, kind) => {
      const { graph, focusId, expandedIds, directExpansions, expandMode, lineSpouses, traditionalTree } = get();
      if (!graph || !focusId) return;
      if (expandMode === 'direct') {
        if (!kind) return;
        const has = directExpansions.some((e) => e.id === id && e.kind === kind);
        let next = has
          ? directExpansions.filter((e) => !(e.id === id && e.kind === kind))
          : [...directExpansions, { id, kind }];
        let built = buildLayout(graph, focusId, expandedIds, expandMode, lineSpouses, traditionalTree, next);
        if (has) {
          // drop expansions of people the collapse just hid, so they don't
          // silently come back if those people are revealed again later
          const pruned = next.filter((e) => built.layout.keysByPerson.has(e.id));
          if (pruned.length !== next.length) {
            next = pruned;
            built = buildLayout(graph, focusId, expandedIds, expandMode, lineSpouses, traditionalTree, next);
          }
        }
        set({ directExpansions: next, ...built });
        return;
      }
      const next = expandedIds.includes(id)
        ? expandedIds.filter((e) => e !== id)
        : [...expandedIds, id];
      set({ expandedIds: next, ...buildLayout(graph, focusId, next, expandMode, lineSpouses, traditionalTree) });
    },

    setExpandMode: (m) => {
      try {
        localStorage.setItem('kingraph-expand-mode', m);
      } catch {
        // ignore
      }
      const { graph, focusId, lineSpouses } = get();
      // expansions mean different things per mode; start the new mode clean
      if (graph && focusId) {
        set({ expandMode: m, expandedIds: [], directExpansions: [], ...buildLayout(graph, focusId, [], m, lineSpouses, get().traditionalTree) });
      } else {
        set({ expandMode: m, expandedIds: [], directExpansions: [] });
      }
    },

    setLineSpouses: (v) => {
      try {
        localStorage.setItem('kingraph-line-spouses', v ? '1' : '0');
      } catch {
        // ignore
      }
      const { graph, focusId, expandMode, expandedIds, directExpansions } = get();
      if (graph && focusId && lineSexOf(expandMode)) {
        set({ lineSpouses: v, ...buildLayout(graph, focusId, expandedIds, expandMode, v, get().traditionalTree, directExpansions) });
      } else {
        set({ lineSpouses: v });
      }
    },

    setTraditionalTree: (v) => {
      try { localStorage.setItem('kingraph-traditional-tree', v ? '1' : '0'); } catch { /* ignore */ }
      const { graph, focusId, expandedIds, directExpansions, expandMode, lineSpouses } = get();
      set({ traditionalTree: v, ...(graph && focusId
        ? buildLayout(graph, focusId, expandedIds, expandMode, lineSpouses, v, directExpansions) : {}) });
    },

    select: (id) => set({ selectedId: id }),

    setTheme: (t) => {
      try {
        localStorage.setItem('kingraph-theme', t);
      } catch {
        // ignore
      }
      set({ theme: t });
    },
  };
});
