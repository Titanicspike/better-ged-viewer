import type { Graph, Sex } from '../types';
import { ancestorDepths, spousesOf } from './traversal';

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
}

function greats(n: number): string {
  if (n <= 0) return '';
  if (n <= 2) return 'great-'.repeat(n);
  return `${n}×great-`;
}

function term(sex: Sex, male: string, female: string, neutral: string): string {
  return sex === 'M' ? male : sex === 'F' ? female : neutral;
}

/**
 * Blood relationship of `target` to the focus whose ancestor depths are `fa`,
 * or null if not blood-related.
 */
function bloodLabel(g: Graph, fa: Map<string, number>, targetId: string): string | null {
  const ta = ancestorDepths(g, targetId);
  let da = Infinity;
  let db = Infinity;
  for (const [id, depthFromFocus] of fa) {
    const depthFromTarget = ta.get(id);
    if (depthFromTarget === undefined) continue;
    if (depthFromFocus + depthFromTarget < da + db) {
      da = depthFromFocus;
      db = depthFromTarget;
    }
  }
  if (!isFinite(da)) return null;

  const sex = g.persons.get(targetId)?.sex ?? 'U';

  if (da === 0 && db === 0) return 'this is the focus person';
  if (da === 0) {
    // target is a descendant of focus
    if (db === 1) return term(sex, 'son', 'daughter', 'child');
    if (db === 2) return term(sex, 'grandson', 'granddaughter', 'grandchild');
    return greats(db - 2) + term(sex, 'grandson', 'granddaughter', 'grandchild');
  }
  if (db === 0) {
    // target is an ancestor of focus
    if (da === 1) return term(sex, 'father', 'mother', 'parent');
    if (da === 2) return term(sex, 'grandfather', 'grandmother', 'grandparent');
    return greats(da - 2) + term(sex, 'grandfather', 'grandmother', 'grandparent');
  }
  if (da === 1 && db === 1) return term(sex, 'brother', 'sister', 'sibling');
  if (db === 1) {
    // sibling of an ancestor
    const base = term(sex, 'uncle', 'aunt', 'aunt/uncle');
    return da === 2 ? base : greats(da - 2) + base;
  }
  if (da === 1) {
    // descendant of a sibling
    const base = term(sex, 'nephew', 'niece', 'nephew/niece');
    return db === 2 ? base : greats(db - 2) + base;
  }
  const degree = Math.min(da, db) - 1;
  const removed = Math.abs(da - db);
  const cousin = `${ordinal(degree)} cousin`;
  if (removed === 0) return cousin;
  if (removed === 1) return `${cousin} once removed`;
  if (removed === 2) return `${cousin} twice removed`;
  return `${cousin} ${removed}× removed`;
}

/**
 * Build a labeler for one focus person. The focus's ancestor set and spouses
 * are computed once, so labelling many people against the same focus (as the
 * text export does) costs one BFS per target rather than several.
 */
export function createRelationshipLabeler(g: Graph, focusId: string): (targetId: string) => string {
  const fa = ancestorDepths(g, focusId);
  const focusSpouses = spousesOf(g, focusId);
  // blood labels of the focus's spouses' ancestors, computed on demand
  const spouseAncestors = new Map<string, Map<string, number>>();

  return (targetId: string): string => {
    if (focusId === targetId) return 'focus person';

    const blood = bloodLabel(g, fa, targetId);
    if (blood) return blood;

    if (focusSpouses.includes(targetId)) {
      return term(g.persons.get(targetId)?.sex ?? 'U', 'husband', 'wife', 'spouse');
    }

    // target is a spouse of a blood relative
    for (const s of spousesOf(g, targetId)) {
      const rel = bloodLabel(g, fa, s);
      if (rel) return `spouse of ${rel}`;
    }

    // target is a blood relative of the focus person's spouse
    for (const s of focusSpouses) {
      let sa = spouseAncestors.get(s);
      if (!sa) {
        sa = ancestorDepths(g, s);
        spouseAncestors.set(s, sa);
      }
      const rel = bloodLabel(g, sa, targetId);
      if (rel) return `spouse's ${rel}`;
    }

    return 'no known relationship';
  };
}

/**
 * Human-readable relationship of `target` to the current focus person:
 * blood relationships, spouses, and one step of affinity (spouse-of / of-spouse).
 */
export function relationshipLabel(g: Graph, focusId: string, targetId: string): string {
  return createRelationshipLabeler(g, focusId)(targetId);
}
