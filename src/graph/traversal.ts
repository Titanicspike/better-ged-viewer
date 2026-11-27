import type { Graph } from '../types';

/** Biological parents: partners of every family this person is a child of. */
export function parentsOf(g: Graph, id: string): string[] {
  const p = g.persons.get(id);
  if (!p) return [];
  const out: string[] = [];
  for (const fid of p.childOfFamilies) {
    const fam = g.families.get(fid);
    if (fam) for (const partner of fam.partners) if (!out.includes(partner)) out.push(partner);
  }
  return out;
}

/** Children across all families this person is a partner in. */
export function childrenOf(g: Graph, id: string): string[] {
  const p = g.persons.get(id);
  if (!p) return [];
  const out: string[] = [];
  for (const fid of p.spouseOfFamilies) {
    const fam = g.families.get(fid);
    if (fam) for (const c of fam.children) if (!out.includes(c)) out.push(c);
  }
  return out;
}

export function spousesOf(g: Graph, id: string): string[] {
  const p = g.persons.get(id);
  if (!p) return [];
  const out: string[] = [];
  for (const fid of p.spouseOfFamilies) {
    const fam = g.families.get(fid);
    if (fam) for (const partner of fam.partners) if (partner !== id && !out.includes(partner)) out.push(partner);
  }
  return out;
}

/** People sharing a child-of family with `id` (full and half siblings). */
export function siblingsOf(g: Graph, id: string): string[] {
  const p = g.persons.get(id);
  if (!p) return [];
  const out: string[] = [];
  for (const fid of p.childOfFamilies) {
    const fam = g.families.get(fid);
    if (fam) for (const c of fam.children) if (c !== id && !out.includes(c)) out.push(c);
  }
  return out;
}

/**
 * BFS up the parent links. Returns minimum generation distance for every
 * reachable ancestor, including `id` itself at depth 0. `maxVisited` bounds the
 * search for callers that only need an approximate reach on huge graphs.
 */
export function ancestorDepths(g: Graph, id: string, maxVisited = Infinity): Map<string, number> {
  const depths = new Map<string, number>([[id, 0]]);
  const queue = [id];
  for (let i = 0; i < queue.length && depths.size < maxVisited; i++) {
    const cur = queue[i];
    const d = depths.get(cur)!;
    for (const parent of parentsOf(g, cur)) {
      if (!depths.has(parent)) {
        depths.set(parent, d + 1);
        queue.push(parent);
      }
    }
  }
  return depths;
}

/** BFS down the child links. Includes `id` at depth 0. */
export function descendantDepths(g: Graph, id: string, maxVisited = Infinity): Map<string, number> {
  const depths = new Map<string, number>([[id, 0]]);
  const queue = [id];
  for (let i = 0; i < queue.length && depths.size < maxVisited; i++) {
    const cur = queue[i];
    const d = depths.get(cur)!;
    for (const c of childrenOf(g, cur)) {
      if (!depths.has(c)) {
        depths.set(c, d + 1);
        queue.push(c);
      }
    }
  }
  return depths;
}

/**
 * Blood relatives of `id`: everyone descended from any ancestor of `id`
 * (including ancestors themselves and `id`). This is a single multi-source BFS
 * down the child links seeded with the ancestor set — O(V+E), not O(A·V).
 */
export function bloodRelatives(g: Graph, id: string): Set<string> {
  const seed = ancestorDepths(g, id);
  const seen = new Set<string>(seed.keys());
  const queue = [...seed.keys()];
  for (let i = 0; i < queue.length; i++) {
    for (const c of childrenOf(g, queue[i])) {
      if (!seen.has(c)) {
        seen.add(c);
        queue.push(c);
      }
    }
  }
  return seen;
}

/** Count of known ancestors, excluding the person themself. */
export function countAncestors(g: Graph, id: string): number {
  return ancestorDepths(g, id).size - 1;
}

// Cap on how far each sampled candidate's BFS runs while picking the default
// focus. On big graphs a single traversal can reach most of the population, so
// an uncapped scan is 150 × O(V+E); scores saturate at the cap instead, which
// distinguishes candidates just as well.
const FOCUS_SAMPLE_MAX_VISITED = 4000;

/**
 * Heuristic default focus: sample people and pick the one with the largest
 * ancestor × descendant reach. The product (rather than sum) biases toward
 * well-connected people in the middle of the tree, where both directions of
 * the graph — and any pedigree collapse — are visible.
 */
export function pickDefaultFocus(g: Graph): string | null {
  const ids = [...g.persons.keys()];
  if (ids.length === 0) return null;
  const step = Math.max(1, Math.floor(ids.length / 150));
  let best: string = ids[0];
  let bestScore = -1;
  for (let i = 0; i < ids.length; i += step) {
    const id = ids[i];
    const anc = ancestorDepths(g, id, FOCUS_SAMPLE_MAX_VISITED).size;
    const desc = descendantDepths(g, id, FOCUS_SAMPLE_MAX_VISITED).size;
    const score = anc * desc + anc + desc;
    if (score > bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}
