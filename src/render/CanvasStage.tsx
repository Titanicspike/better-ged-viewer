import { useEffect, useRef } from 'react';
import { TreeRenderer } from './renderer';
import { useStore, type ExpandMode } from '../store';

/**
 * Module-level handle so toolbar / search / details panel can drive the camera
 * without threading refs through the component tree.
 */
export const treeRendererRef: { current: TreeRenderer | null } = { current: null };

export function CanvasStage() {
  const hostRef = useRef<HTMLDivElement>(null);
  const prevFocus = useRef<string | null>(null);
  const prevMode = useRef<ExpandMode | null>(null);

  const graph = useStore((s) => s.graph);
  const layout = useStore((s) => s.layout);
  const theme = useStore((s) => s.theme);
  const selectedId = useStore((s) => s.selectedId);
  const focusId = useStore((s) => s.focusId);
  const expandMode = useStore((s) => s.expandMode);

  useEffect(() => {
    let disposed = false;
    let renderer: TreeRenderer | null = null;
    TreeRenderer.create(hostRef.current!, {
      onSelect: (id) => useStore.getState().select(id),
      onToggleExpand: (id, kind) => useStore.getState().toggleExpand(id, kind),
    }).then((r) => {
      if (disposed) {
        r.destroy();
        return;
      }
      renderer = r;
      treeRendererRef.current = r;
      // apply whatever state exists by the time async init finishes
      const s = useStore.getState();
      r.setTheme(s.theme);
      r.setFocusId(s.focusId);
      r.setData(s.graph, s.layout, { fit: true });
      r.setSelected(s.selectedId);
      prevFocus.current = s.focusId;
      prevMode.current = s.expandMode;
    });
    return () => {
      disposed = true;
      renderer?.destroy();
      treeRendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const r = treeRendererRef.current;
    if (!r) return;
    const focusChanged = focusId !== prevFocus.current;
    const modeChanged = prevMode.current !== null && expandMode !== prevMode.current;
    prevFocus.current = focusId;
    prevMode.current = expandMode;
    r.setFocusId(focusId);
    // fit on new file / focus switch / mode switch — each of those replaces the
    // chart wholesale, and the old camera would frame empty space; animate in
    // place on expand/collapse, where most cards keep their meaning
    const reframe = focusChanged || modeChanged;
    r.setData(graph, layout, { animate: !reframe, fit: reframe });
  }, [graph, layout, focusId, expandMode]);

  useEffect(() => {
    treeRendererRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    treeRendererRef.current?.setSelected(selectedId);
  }, [selectedId]);

  return <div ref={hostRef} className="canvas-host" />;
}
