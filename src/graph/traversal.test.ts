import { describe, expect, it } from 'vitest';
import { makeGraph } from './testUtils';
import {
  ancestorDepths,
  bloodRelatives,
  childrenOf,
  descendantDepths,
  parentsOf,
  siblingsOf,
  spousesOf,
} from './traversal';

// Three generations:
//   GF+GM → F, AUNT
//   F+M   → ME, SIB
//   ME+SP → KID
//   AUNT+AU → COUSIN
const g = makeGraph([
  ['F1', ['GF', 'GM'], ['F', 'AUNT']],
  ['F2', ['F', 'M'], ['ME', 'SIB']],
  ['F3', ['ME', 'SP'], ['KID']],
  ['F4', ['AUNT', 'AU'], ['COUSIN']],
]);

describe('basic link helpers', () => {
  it('parentsOf / childrenOf / spousesOf / siblingsOf', () => {
    expect(parentsOf(g, 'ME').sort()).toEqual(['F', 'M']);
    expect(childrenOf(g, 'F').sort()).toEqual(['ME', 'SIB']);
    expect(spousesOf(g, 'ME')).toEqual(['SP']);
    expect(siblingsOf(g, 'ME')).toEqual(['SIB']);
    expect(parentsOf(g, 'GF')).toEqual([]);
  });
});

describe('ancestorDepths / descendantDepths', () => {
  it('returns minimum generation distances including self', () => {
    const anc = ancestorDepths(g, 'ME');
    expect(anc.get('ME')).toBe(0);
    expect(anc.get('F')).toBe(1);
    expect(anc.get('M')).toBe(1);
    expect(anc.get('GF')).toBe(2);
    expect(anc.has('AUNT')).toBe(false);
    expect(anc.has('SP')).toBe(false);

    const desc = descendantDepths(g, 'GF');
    expect(desc.get('F')).toBe(1);
    expect(desc.get('ME')).toBe(2);
    expect(desc.get('KID')).toBe(3);
    expect(desc.get('COUSIN')).toBe(2);
    expect(desc.has('M')).toBe(false);
  });
});

describe('bloodRelatives', () => {
  it('includes cousins and descendants but not in-laws', () => {
    const blood = bloodRelatives(g, 'ME');
    for (const id of ['ME', 'F', 'M', 'GF', 'GM', 'SIB', 'KID', 'AUNT', 'COUSIN']) {
      expect(blood.has(id), id).toBe(true);
    }
    expect(blood.has('SP')).toBe(false); // spouse is not blood
    expect(blood.has('AU')).toBe(false); // aunt's husband is not blood
  });
});

describe('bloodRelatives as a spouse expansion set', () => {
  it('covers ancestors, siblings, ancestors’ siblings, and their descendants', () => {
    const g2 = makeGraph([
      ['F1', ['SGF', 'SGM'], ['SF', 'SUNCLE']],
      ['F2', ['SF', 'SM'], ['SP', 'SSIB']],
      ['F3', ['ME', 'SP'], []],
      ['F4', ['SSIB', 'SSP'], ['NIECE']],
    ]);
    const origin = bloodRelatives(g2, 'SP');
    for (const id of ['SF', 'SM', 'SGF', 'SGM', 'SSIB', 'SUNCLE', 'NIECE']) {
      expect(origin.has(id), id).toBe(true);
    }
    expect(origin.has('ME')).toBe(false); // own spouse is not blood
    expect(origin.has('SSP')).toBe(false); // sibling's spouse is not blood
  });
});
