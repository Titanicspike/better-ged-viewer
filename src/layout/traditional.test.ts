import { describe, expect, it } from 'vitest';
import { makeGraph } from '../graph/testUtils';
import { computeLayout } from './layout';

describe('traditional tree', () => {
  const graph = makeGraph([
    ['grandparents', ['G', 'H'], ['DAD', 'MOM']],
    ['parents', ['DAD', 'MOM'], ['FOCUS']],
    ['own', ['FOCUS', 'SPOUSE'], ['CHILD']],
  ]);

  it('repeats shared relatives without losing people or changing source records', () => {
    const before = JSON.stringify([...graph.persons]);
    const result = computeLayout({ graph, focusId: 'FOCUS', expandedIds: [],
      mode: 'ancestors', traditionalTree: true });
    expect(new Set(result.nodes.map((n) => n.personId))).toEqual(new Set(['FOCUS', 'DAD', 'MOM', 'G', 'H']));
    expect(result.keysByPerson.get('G')).toHaveLength(2);
    expect(result.keysByPerson.get('H')).toHaveLength(2);
    for (const keys of result.keysByPerson.values()) {
      for (const key of keys) {
        const node = result.byKey.get(key)!;
        expect(node.ghost).toBe(false);
        expect(node.expandable).toBe(false);
        if (keys.length > 1) expect(node.dupKeys).toEqual(keys);
      }
    }
    expect(JSON.stringify([...graph.persons])).toBe(before);
    expect(result.byKey.get('FOCUS')?.x).toBe(0);
    // Both shared couples get a local connector above their own child.
    expect(result.edges.filter((e) => e.kind === 'couple')).toHaveLength(3);
  });

  it('keeps the connected layout available when switched off', () => {
    const result = computeLayout({ graph, focusId: 'FOCUS', expandedIds: [], mode: 'ancestors' });
    expect(result.keysByPerson.get('G')).toHaveLength(1);
  });

  it('terminates on ancestry cycles and keeps finite coordinates', () => {
    const cycle = makeGraph([
      ['one', ['A'], ['B']], ['two', ['B'], ['A']],
    ]);
    const result = computeLayout({ graph: cycle, focusId: 'A', expandedIds: [], traditionalTree: true });
    expect(result.nodes.length).toBeLessThanOrEqual(4);
    expect(result.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
  });

  it('retains expansion controls for hidden spouse families', () => {
    const g = makeGraph([
      ['own', ['FOCUS', 'SP'], ['KID']], ['origin', ['P'], ['SP']],
    ]);
    const result = computeLayout({ graph: g, focusId: 'FOCUS', expandedIds: [], traditionalTree: true });
    expect(result.byKey.get('SP')?.expandable).toBe(true);
    expect(result.keysByPerson.has('P')).toBe(false);
    const expanded = computeLayout({ graph: g, focusId: 'FOCUS', expandedIds: ['SP'], traditionalTree: true });
    expect(expanded.keysByPerson.has('P')).toBe(true);
    expect(expanded.byKey.get('SP')?.expanded).toBe(true);
  });
});


describe('traditional ancestor branches', () => {
  it('shows only parents per occurrence, even when another ancestor is their sibling', () => {
    const graph = makeGraph([
      ['root', ['A', 'B'], ['FOCUS']],
      ['left', ['X', 'Y'], ['A']],
      ['right', ['C', 'D'], ['B']],
      ['shared', ['G', 'H'], ['X', 'C']],
      ['older', ['GG', 'GH'], ['G']],
      ['other-marriage', ['X', 'C'], ['EXTRA']],
    ]);
    const result = computeLayout({ graph, focusId: 'FOCUS', expandedIds: [],
      mode: 'ancestors', traditionalTree: true });
    // X and C belong only to their own parent branches, never as collateral
    // siblings or as a couple through an unrelated marriage.
    expect(result.keysByPerson.get('X')).toHaveLength(1);
    expect(result.keysByPerson.get('C')).toHaveLength(1);
    for (const id of ['G', 'H', 'GG', 'GH']) expect(result.keysByPerson.get(id)).toHaveLength(2);
    expect(result.keysByPerson.has('EXTRA')).toBe(false);
    // Every non-root occurrence has its own descent edge to exactly one child.
    expect(result.edges.filter((e) => e.kind === 'child')).toHaveLength(7);
    for (const node of result.nodes) {
      const incoming = result.edges.filter((e) => e.kind === 'child' &&
        e.points.at(-1)?.[0] === node.x && e.points.at(-1)?.[1] === node.y - node.h / 2);
      expect(incoming.length).toBeLessThanOrEqual(1);
    }
  });

  it('stops real ancestry cycles on each branch', () => {
    const graph = makeGraph([['a', ['A'], ['B']], ['b', ['B'], ['A']]]);
    const result = computeLayout({ graph, focusId: 'A', expandedIds: [],
      mode: 'ancestors', traditionalTree: true });
    expect(result.nodes).toHaveLength(3);
    expect(result.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
  });
});
