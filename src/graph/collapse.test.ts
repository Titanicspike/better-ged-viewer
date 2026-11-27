import { describe, expect, it } from 'vitest';
import { makeGraph } from './testUtils';
import { detectPedigreeCollapse } from './collapse';

describe('detectPedigreeCollapse', () => {
  it('finds no collapse in a clean tree', () => {
    const g = makeGraph([
      ['F1', ['GF', 'GM'], ['F']],
      ['F2', ['F', 'M'], ['ME']],
    ]);
    expect(detectPedigreeCollapse(g, 'ME').size).toBe(0);
  });

  it('detects a first-cousin marriage (shared grandparents, 2 paths)', () => {
    // GF+GM have two children A and B; A's son marries B's daughter;
    // their child FOCUS reaches GF/GM via both parents.
    const g = makeGraph([
      ['F1', ['GF', 'GM'], ['A', 'B']],
      ['F2', ['A', 'AW'], ['H']],
      ['F3', ['B', 'BH'], ['W']],
      ['F4', ['H', 'W'], ['FOCUS']],
    ]);
    const collapse = detectPedigreeCollapse(g, 'FOCUS');
    expect(collapse.get('GF')).toBe(2);
    expect(collapse.get('GM')).toBe(2);
    // single-path ancestors are not flagged
    expect(collapse.has('A')).toBe(false);
    expect(collapse.has('H')).toBe(false);
    expect(collapse.has('FOCUS')).toBe(false);
  });

  it('multiplies paths through stacked cousin marriages', () => {
    // Both of FOCUS's parents are themselves children of first-cousin
    // marriages sharing the same great-great-grandparents.
    const g = makeGraph([
      ['T', ['GGF', 'GGM'], ['C1', 'C2', 'C3', 'C4']],
      ['U1', ['C1', 'X1'], ['D1']],
      ['U2', ['C2', 'X2'], ['D2']],
      ['U3', ['C3', 'X3'], ['D3']],
      ['U4', ['C4', 'X4'], ['D4']],
      ['V1', ['D1', 'D2'], ['P1']],
      ['V2', ['D3', 'D4'], ['P2']],
      ['W', ['P1', 'P2'], ['FOCUS']],
    ]);
    const collapse = detectPedigreeCollapse(g, 'FOCUS');
    expect(collapse.get('GGF')).toBe(4);
    expect(collapse.get('GGM')).toBe(4);
  });

  it('is well-behaved when focus has no ancestors', () => {
    const g = makeGraph([['F1', ['A', 'B'], []]]);
    expect(detectPedigreeCollapse(g, 'A').size).toBe(0);
  });
});
