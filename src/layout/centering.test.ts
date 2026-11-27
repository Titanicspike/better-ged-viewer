import { describe, expect, it } from 'vitest';
import { makeGraph } from '../graph/testUtils';
import { computeLayout } from './layout';

describe('layout centering', () => {
  it('centers a sibling group beneath the parents junction', () => {
    const g = makeGraph([['F1', ['P1', 'P2'], ['A', 'B', 'C']]]);
    const layout = computeLayout({ graph: g, focusId: 'P1', expandedIds: [] });
    const mid = (layout.byKey.get('P1')!.x + layout.byKey.get('P2')!.x) / 2;
    const kidsMid = ['A', 'B', 'C'].reduce((s, id) => s + layout.byKey.get(id)!.x, 0) / 3;
    expect(Math.abs(kidsMid - mid)).toBeLessThan(1);
  });

  it('centers parents over children too, with two families side by side', () => {
    const g = makeGraph([
      ['F1', ['P1', 'P2'], ['A', 'B']],
      ['F2', ['Q1', 'Q2'], ['D', 'E']],
      ['F3', ['B', 'D'], ['K']],
    ]);
    const layout = computeLayout({ graph: g, focusId: 'K', expandedIds: [] });
    const m1 = (layout.byKey.get('P1')!.x + layout.byKey.get('P2')!.x) / 2;
    const k1 = (layout.byKey.get('A')!.x + layout.byKey.get('B')!.x) / 2;
    // families stay near their own children (loose bound: within one card+gap)
    expect(Math.abs(m1 - k1)).toBeLessThan(200);
    // K centered under B and D
    const k = layout.byKey.get('K')!.x;
    const bd = (layout.byKey.get('B')!.x + layout.byKey.get('D')!.x) / 2;
    expect(Math.abs(k - bd)).toBeLessThan(1);
  });
});
