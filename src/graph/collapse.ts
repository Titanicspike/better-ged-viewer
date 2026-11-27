import type { Graph } from '../types';
import { ancestorDepths, parentsOf } from './traversal';

const PATH_COUNT_CAP = 999;

/**
 * Pedigree collapse detection.
 *
 * Counts the number of distinct ancestral paths from `focusId` to each of its
 * ancestors. Any ancestor with 2+ paths is reachable via multiple lines of
 * descent (cousin marriage etc.). Path counts are computed with a topological
 * DP over the ancestor DAG (edges child → parent), so it is O(V+E).
 *
 * Returns a map of personId → pathCount containing only entries with count ≥ 2.
 */
export function detectPedigreeCollapse(g: Graph, focusId: string): Map<string, number> {
  const universe = ancestorDepths(g, focusId); // includes focus at depth 0
  if (universe.size <= 1) return new Map();

  // In-degree of a node = number of its children (within the universe) that
  // list it as a parent, i.e. incoming edges in the child→parent DAG.
  const indeg = new Map<string, number>();
  const parentsCache = new Map<string, string[]>();
  for (const id of universe.keys()) {
    const ps = parentsOf(g, id).filter((p) => universe.has(p));
    parentsCache.set(id, ps);
    for (const p of ps) indeg.set(p, (indeg.get(p) ?? 0) + 1);
  }

  const paths = new Map<string, number>([[focusId, 1]]);
  const queue: string[] = [focusId];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    const curPaths = paths.get(cur) ?? 0;
    for (const p of parentsCache.get(cur) ?? []) {
      paths.set(p, Math.min(PATH_COUNT_CAP, (paths.get(p) ?? 0) + curPaths));
      const left = (indeg.get(p) ?? 0) - 1;
      indeg.set(p, left);
      if (left === 0) queue.push(p);
    }
  }

  const collapsed = new Map<string, number>();
  for (const [id, n] of paths) {
    if (n >= 2 && id !== focusId) collapsed.set(id, n);
  }
  return collapsed;
}
