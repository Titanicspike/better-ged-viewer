import { describe, expect, it } from 'vitest';
import { makeGraph } from '../graph/testUtils';
import { DEFAULT_FORMAT, IMMEDIATE_FAMILY, exportText, selectPeople, type ExportScope } from './textExport';

// Four generations around ME:
//   GGF+GGM → GF, GUNCLE
//   GF+GM   → F, AUNT
//   F+M     → ME, SIB
//   ME+SP   → KID
//   KID+KSP → GKID
//   SIB+SSP → NIECE
//   AUNT+AU → COUSIN
//   COUSIN+CSP → COUSINKID
//   GUNCLE+GUW → COUSIN2 (first cousin once removed)
//   SP's parents: SF+SM → SP
const g = makeGraph([
  ['F0', ['GGF', 'GGM'], ['GF', 'GUNCLE']],
  ['F1', ['GF', 'GM'], ['F', 'AUNT']],
  ['F2', ['F', 'M'], ['ME', 'SIB']],
  ['F3', ['ME', 'SP'], ['KID']],
  ['F4', ['KID', 'KSP'], ['GKID']],
  ['F5', ['SIB', 'SSP'], ['NIECE']],
  ['F6', ['AUNT', 'AU'], ['COUSIN']],
  ['F7', ['COUSIN', 'CSP'], ['COUSINKID']],
  ['F8', ['GUNCLE', 'GUW'], ['COUSIN2']],
  ['F9', ['SF', 'SM'], ['SP']],
]);

const none: ExportScope = {
  ancestorGenerations: 0,
  descendantGenerations: 0,
  includeSpouses: false,
  includeSiblings: false,
  includeExtended: false,
};

const keys = (m: Map<string, number>) => [...m.keys()].sort();

describe('selectPeople', () => {
  it('root only when nothing is enabled', () => {
    expect(keys(selectPeople(g, 'ME', none))).toEqual(['ME']);
  });

  it('limits ancestors by generation and ranks them negatively', () => {
    const r = selectPeople(g, 'ME', { ...none, ancestorGenerations: 2 });
    expect(keys(r)).toEqual(['F', 'GF', 'GM', 'M', 'ME']);
    expect(r.get('F')).toBe(-1);
    expect(r.get('GF')).toBe(-2);
    expect(r.has('GGF')).toBe(false);
  });

  it('Infinity means every generation', () => {
    const r = selectPeople(g, 'ME', { ...none, ancestorGenerations: Infinity });
    expect(r.get('GGF')).toBe(-3);
  });

  it('limits descendants and ranks them positively', () => {
    const r = selectPeople(g, 'ME', { ...none, descendantGenerations: 1 });
    expect(keys(r)).toEqual(['KID', 'ME']);
    expect(r.get('KID')).toBe(1);
    const all = selectPeople(g, 'ME', { ...none, descendantGenerations: Infinity });
    expect(all.get('GKID')).toBe(2);
  });

  it('spouses join at their partner’s generation and go no further', () => {
    const r = selectPeople(g, 'ME', { ...none, descendantGenerations: 1, includeSpouses: true });
    expect(keys(r)).toEqual(['KID', 'KSP', 'ME', 'SP']);
    expect(r.get('SP')).toBe(0);
    expect(r.get('KSP')).toBe(1);
    expect(r.has('SF')).toBe(false); // spouse's parents are not in scope
  });

  it('immediate family preset: parents, siblings, spouse, children', () => {
    const r = selectPeople(g, 'ME', IMMEDIATE_FAMILY);
    expect(keys(r)).toEqual(['F', 'KID', 'KSP', 'M', 'ME', 'SIB', 'SP', 'SSP']);
    expect(r.has('NIECE')).toBe(false); // siblings’ children need the extended option
    expect(r.has('GKID')).toBe(false);
  });

  it('siblings alone do not pull in their spouses or children', () => {
    const r = selectPeople(g, 'ME', { ...none, includeSiblings: true });
    expect(keys(r)).toEqual(['ME', 'SIB']);
  });

  it('extended family reaches aunts, uncles and cousins down to the descendant floor', () => {
    const r = selectPeople(g, 'ME', { ...none, ancestorGenerations: 2, includeExtended: true });
    // GF's sibling is out because GGF/GGM (ancestor gen 3) are not included,
    // but siblings are found through the shared child-of family, which only
    // needs the parents' family record — so GUNCLE is in at gen -2.
    expect(keys(r)).toEqual(['AUNT', 'COUSIN', 'COUSIN2', 'F', 'GF', 'GM', 'GUNCLE', 'M', 'ME', 'SIB']);
    expect(r.get('AUNT')).toBe(-1);
    expect(r.get('COUSIN')).toBe(0);
    expect(r.get('GUNCLE')).toBe(-2);
    expect(r.get('COUSIN2')).toBe(-1);
    expect(r.has('COUSINKID')).toBe(false); // gen +1, floor is 0
    expect(r.has('NIECE')).toBe(false);
    expect(r.has('AU')).toBe(false); // spouses off

    const deeper = selectPeople(g, 'ME', {
      ...none,
      ancestorGenerations: 1,
      descendantGenerations: 1,
      includeExtended: true,
    });
    expect(deeper.get('NIECE')).toBe(1);
    expect(deeper.get('COUSINKID')).toBe(1);
    expect(deeper.has('GUNCLE')).toBe(false); // GF not included, so his siblings are not either
  });

  it('keeps the closest rank under pedigree collapse', () => {
    // A marries his first cousin B; their child C. C's grandparents overlap.
    const pc = makeGraph([
      ['F1', ['GGF', 'GGM'], ['P1', 'P2']],
      ['F2', ['P1', 'W1'], ['A']],
      ['F3', ['P2', 'W2'], ['B']],
      ['F4', ['A', 'B'], ['C']],
    ]);
    const r = selectPeople(pc, 'C', { ...none, ancestorGenerations: Infinity, includeExtended: true });
    expect(r.get('GGF')).toBe(-3);
    expect(r.get('B')).toBe(-1); // reached first as a parent, not later as a cousin's descendant
    expect([...r.keys()].filter((k) => k === 'GGF')).toHaveLength(1);
  });

  it('returns nothing for an unknown root', () => {
    expect(selectPeople(g, 'NOBODY', IMMEDIATE_FAMILY).size).toBe(0);
  });
});

describe('exportText', () => {
  const rich = makeGraph([
    ['@F1@', ['@I1@', '@I2@'], ['@I3@', '@I4@']],
    ['@F2@', ['@I3@', '@I5@'], ['@I6@']],
  ]);
  const p = (id: string) => rich.persons.get(id)!;
  Object.assign(p('@I1@'), {
    name: 'Robert Smith',
    sex: 'M',
    birth: { date: '12 MAR 1850', year: 1850, place: 'Boston, Massachusetts' },
    death: { date: 'ABT 1920', year: 1920 },
    facts: [
      { tag: 'BIRT', label: 'Birth', date: '12 MAR 1850', place: 'Boston, Massachusetts' },
      { tag: 'OCCU', label: 'Occupation', value: 'Carpenter', date: '1880' },
      { tag: 'NOTE', label: 'Note', value: 'Emigrated from\nCork in 1848.' },
      { tag: 'NOTE', label: 'Note', value: '@N1@' },
    ],
  });
  Object.assign(p('@I2@'), { name: 'Mary Jones', sex: 'F', birth: { year: 1855 }, death: {} });
  Object.assign(p('@I3@'), { name: 'John Smith', sex: 'M', birth: { date: '1880', year: 1880 } });
  Object.assign(p('@I4@'), { name: 'Anna Smith', sex: 'F' });
  Object.assign(p('@I5@'), { name: 'Jane Doe', sex: 'F' });
  Object.assign(p('@I6@'), { name: 'Alice Smith', sex: 'F', birth: { year: 1910 } });
  rich.families.get('@F2@')!.marriage = { date: '4 JUN 1905', year: 1905, place: 'Salem' };

  const base = { ...IMMEDIATE_FAMILY, ...DEFAULT_FORMAT, rootId: '@I3@', date: new Date('2026-09-13T12:00:00Z') };

  it('writes a header, generation sections and per-person blocks', () => {
    const res = exportText(rich, { ...base, sourceName: 'smith.ged' });
    expect(res.peopleCount).toBe(6);
    expect(res.generationCount).toBe(3);
    expect(res.approxTokens).toBe(Math.ceil(res.text.length / 4));
    const t = res.text;
    expect(t).toContain('# Family tree extract: John Smith (b. 1880)');
    expect(t).toContain('Source: smith.ged, exported from KinGraph on 2026-09-13.');
    expect(t).toContain('Contents: 6 people across 3 generations.');
    expect(t).toContain("## Generation -1 (parents' generation)");
    expect(t).toContain("## Generation 0 (John Smith's own generation)");
    expect(t).toContain("## Generation +1 (children's generation)");
    expect(t).toContain('### John Smith [I3] (M, b. 1880) — ROOT PERSON');
    expect(t).toContain('### Robert Smith [I1] (M, 1850–abt. 1920)');
    expect(t).toContain('- Relationship to John Smith: father');
    expect(t).toContain('- Born: 12 Mar 1850, Boston, Massachusetts');
    expect(t).toContain('- Died: about 1920');
    expect(t).toContain('- Spouse: Mary Jones [I2]');
    expect(t).toContain('- Children (with Mary Jones): John Smith [I3], Anna Smith [I4]');
    expect(t).toContain('- Spouse: Jane Doe [I5] (married 4 Jun 1905, Salem)');
    expect(t).toContain('- Parents: Robert Smith [I1] + Mary Jones [I2]');
    expect(t).toContain('### Anna Smith [I4] (F)\n- Relationship to John Smith: sister\n- Died: not recorded');
    expect(t).toContain('- Occupation: Carpenter — 1880');
    expect(t).toContain('- Note: Emigrated from Cork in 1848.');
    expect(t).not.toContain('@N1@'); // pointer-only note is skipped
    expect(t).toContain('- Died: date not recorded'); // Mary has a bare DEAT
    // the root's generation sorts by birth year, unknown years last
    expect(t.indexOf('### John Smith')).toBeLessThan(t.indexOf('### Anna Smith'));
  });

  it('honours the formatting switches', () => {
    const t = exportText(rich, {
      ...base,
      includeIds: false,
      includeRelationships: false,
      includeFacts: false,
      includePlaces: false,
      fullDates: false,
    }).text;
    expect(t).not.toContain('[I1]');
    expect(t).not.toContain('Relationship to');
    expect(t).not.toContain('Occupation');
    expect(t).not.toContain('Boston');
    expect(t).toContain('- Born: 1850\n');
    expect(t).toContain('- Died: abt. 1920'); // year-only mode still keeps the qualifier
    expect(t).toContain('(married 1905)');
    expect(t).not.toContain('about 1920');
  });

  it('marks relatives outside the scope and drops spouse lines when spouses are off', () => {
    const t = exportText(rich, { ...base, includeSpouses: false, includeSiblings: false, descendantGenerations: 0 })
      .text;
    expect(t).not.toContain('Spouse:');
    expect(t).not.toContain('Jane Doe [I5]');
    // Robert's children line still shows Anna, marked as outside the extract
    expect(t).toContain('- Children: John Smith [I3], Anna Smith (not in extract)');
    // John's own children are listed without the partner
    expect(t).toContain('- Children: Alice Smith (not in extract)');
    expect(t).toContain('spouses/partners are NOT included');
  });

  it('cites sources and lists the cited records when sources are on', () => {
    const sg = makeGraph([['@F1@', ['@I1@', '@I2@'], ['@I3@']]]);
    const john = sg.persons.get('@I1@')!;
    Object.assign(john, {
      name: 'John Smith',
      birth: { date: '1745', year: 1745 },
      facts: [
        { tag: 'BIRT', label: 'Birth', date: '1745', citations: [{ sourceId: '@S1@', page: 'p. 4' }] },
        { tag: 'OCCU', label: 'Occupation', value: 'Blacksmith', citations: [{ text: 'Family bible' }] },
      ],
      citations: [{ sourceId: '@S2@' }, { sourceId: '@S1@' }],
    });
    sg.sources.set('@S1@', { id: '@S1@', title: 'Parish register', author: 'Rev. <i>Brown</i>' });
    sg.sources.set('@S2@', { id: '@S2@', title: 'Census 1800', publisher: 'https://example.org/x' });
    sg.sources.set('@S3@', { id: '@S3@', title: 'Never cited' });

    const t = exportText(sg, { ...base, rootId: '@I1@' }).text;
    expect(t).toContain('- Born: 1745 (sources: [S1] p. 4)');
    expect(t).toContain('- Occupation: Blacksmith (sources: "Family bible")');
    expect(t).toContain('- Sources: [S2]; [S1]');
    expect(t).toContain('"Sources cited" list at the end');
    const bib = t.slice(t.indexOf('## Sources cited'));
    expect(bib).toContain('[S1] Parish register — Rev. Brown');
    expect(bib).toContain('[S2] Census 1800 — https://example.org/x');
    expect(bib).not.toContain('S3');
    // first-cited order: S1 is cited on the Born line before S2 on the Sources line
    expect(bib.indexOf('[S1]')).toBeLessThan(bib.indexOf('[S2]'));

    const off = exportText(sg, { ...base, rootId: '@I1@', includeSources: false }).text;
    expect(off).toContain('- Born: 1745\n');
    expect(off).not.toContain('sources');
    expect(off).not.toContain('Sources');
    expect(off).not.toContain('[S1]');
  });

  it('keeps date qualifiers in the header lifespan', () => {
    const q = makeGraph([['F1', ['P'], ['A', 'B', 'C']]]);
    Object.assign(q.persons.get('A')!, { birth: { date: '1935', year: 1935 }, death: { date: 'BEF 2026', year: 2026 } });
    Object.assign(q.persons.get('B')!, { death: { date: 'BET 2018 AND 2024', year: 2018 } });
    Object.assign(q.persons.get('C')!, { birth: { date: 'AFT 2015', year: 2015 } });
    const t = exportText(q, { ...base, rootId: 'P', includeSpouses: false }).text;
    expect(t).toContain('### A [A] (1935–bef. 2026)');
    expect(t).toContain('### B [B] (d. 2018/2024)');
    expect(t).toContain('### C [C] (b. aft. 2015)');
    expect(t).toContain('- Died: between 2018 and 2024');
  });

  it('groups parents into couples and labels non-birth links', () => {
    const a = makeGraph([
      ['F1', ['BF', 'BM'], ['KID']],
      ['F2', ['AF', 'AM'], ['KID']],
    ]);
    a.persons.get('KID')!.pedigrees = { '@F1@': 'birth', F1: 'birth', F2: 'adopted' };
    const t = exportText(a, { ...base, rootId: 'KID', includeSpouses: true }).text;
    expect(t).toContain('- Parents: BF [BF] + BM [BM]; AF [AF] + AM [AM] (adopted)');
    // the adoptive parents' children line marks the link too
    expect(t).toContain('- Children (with AM): KID [KID] (adopted)');
    expect(t).toContain('- Children (with BM): KID [KID]\n');
  });

  it('inlines rare notes, lists boilerplate notes once, and resolves event notes', () => {
    const n = makeGraph([['F1', ['P'], ['A', 'B', 'C', 'D', 'E']]]);
    n.notes.set('@N1@', 'Contributors: everyone');
    n.notes.set('@N2@', 'Came by ship\nin 1961');
    for (const id of ['P', 'A', 'B', 'C', 'D']) {
      n.persons.get(id)!.facts.push({ tag: 'NOTE', label: 'Note', value: '@N1@' });
    }
    n.persons.get('E')!.facts.push(
      { tag: 'NOTE', label: 'Note', value: '@N2@' },
      { tag: 'NOTE', label: 'Note', value: 'Plain inline note' },
      { tag: 'EVEN', label: 'Arrival', date: '1961', note: '@N2@' },
      { tag: 'EVEN', label: 'Departure', date: '1970', note: '@N1@' },
    );
    const t = exportText(n, { ...base, rootId: 'P', includeSpouses: false }).text;
    expect(t).not.toContain('Note: Contributors');
    expect(t).toContain('- Note: Came by ship in 1961');
    expect(t).toContain('- Note: Plain inline note');
    expect(t).toContain('- Arrival: 1961 — note: Came by ship in 1961');
    expect(t).toContain('- Departure: 1970 — note [N1]');
    // five NOTE facts plus E's event note make six referencing people
    expect(t).toContain('## Shared notes\n\n[N1] attached to 6 people in this extract: "Contributors: everyone"');
    expect(t).not.toContain('[N2] attached');
  });

  it('flags unrecognized dates and untyped events under Data notes', () => {
    const d = makeGraph([['F1', ['P'], ['A']]]);
    Object.assign(d.persons.get('A')!, {
      death: { date: '中國' },
      facts: [
        { tag: 'DEAT', label: 'Death', date: '中國' },
        { tag: 'EVEN', label: 'Event', date: '1961' },
      ],
    });
    const t = exportText(d, { ...base, rootId: 'P', includeSpouses: false }).text;
    expect(t).toContain('- Died: "中國" (unrecognized date)');
    expect(t).toContain('- Event: 1961');
    const notes = t.slice(t.indexOf('## Data notes'));
    expect(notes).toContain('- A [A], Died: date field reads "中國", which is not a recognizable date');
    expect(notes).toContain('- A [A]: an event with no type recorded (1961)');
    expect(exportText(rich, base).text).not.toContain('## Data notes');
  });

  it('appends an ahnentafel summary and an alphabetical index', () => {
    const t = exportText(rich, { ...base, ancestorGenerations: 2 }).text;
    const ahn = t.slice(t.indexOf('## Direct ancestors of John Smith'), t.indexOf('## Index of people'));
    expect(ahn).toContain('1. John Smith [I3] (b. 1880) — root');
    expect(ahn).toContain('2. Robert Smith [I1] (1850–abt. 1920) — father');
    expect(ahn).toContain('3. Mary Jones [I2] (b. 1855) — mother');
    const idx = t.slice(t.indexOf('## Index of people'));
    expect(idx).toContain('- Alice Smith [I6] — generation +1');
    expect(idx).toContain('- Robert Smith [I1] — generation -1');
    expect(idx.indexOf('Alice')).toBeLessThan(idx.indexOf('Anna'));

    const off = exportText(rich, { ...base, includeIndex: false }).text;
    expect(off).not.toContain('## Direct ancestors');
    expect(off).not.toContain('## Index of people');
  });

  it('folds long lists of out-of-scope relatives', () => {
    const big = makeGraph([['F1', ['P'], ['A', 'B', 'C', 'D', 'E']]]);
    const t = exportText(big, { ...base, rootId: 'P', includeSpouses: false, descendantGenerations: 0 }).text;
    expect(t).toContain('- Children: 5 more not in extract');
  });

  it('labels deep generations', () => {
    const deep = makeGraph([
      ['F1', ['A'], ['B']],
      ['F2', ['B'], ['C']],
      ['F3', ['C'], ['D']],
      ['F4', ['D'], ['E']],
      ['F5', ['E'], ['F']],
    ]);
    const t = exportText(deep, { ...base, rootId: 'F', ancestorGenerations: Infinity }).text;
    expect(t).toContain("## Generation -2 (grandparents' generation)");
    expect(t).toContain("## Generation -3 (great-grandparents' generation)");
    expect(t).toContain("## Generation -5 (3×great-grandparents' generation)");
    expect(t).toContain('- Relationship to F: 3×great-grandparent');
    expect(t).toContain('Scope: F: all generations of ancestors');
  });

  it('returns an empty result for an unknown root', () => {
    expect(exportText(rich, { ...base, rootId: 'nope' })).toEqual({
      text: '',
      peopleCount: 0,
      generationCount: 0,
      approxTokens: 0,
    });
  });
});
