import { describe, expect, it } from 'vitest';
import { makeGraph } from '../graph/testUtils';
import { CARD_W, COUPLE_GAP, GAP_X, computeLayout } from './layout';

// FOCUS's blood family plus a spouse (SP) with a rich family of origin:
//   SGF+SGM â†’ SF, SUNCLE ; SF+SM â†’ SP, SSIB ; SSIB+SSP â†’ NIECE
// and a child from SP's earlier marriage: SP+EX â†’ STEPKID
const g = makeGraph([
  ['F1', ['DAD', 'MOM'], ['FOCUS']],
  ['F2', ['FOCUS', 'SP'], ['KID']],
  ['F3', ['SGF', 'SGM'], ['SF', 'SUNCLE']],
  ['F4', ['SF', 'SM'], ['SP', 'SSIB']],
  ['F5', ['SSIB', 'SSP'], ['NIECE']],
  ['F6', ['SP', 'EX'], ['STEPKID']],
]);

describe('computeLayout membership', () => {
  it('shows blood relatives and their spouses by default, not in-laws', () => {
    const layout = computeLayout({ graph: g, focusId: 'FOCUS', expandedIds: [] });
    for (const id of ['FOCUS', 'DAD', 'MOM', 'KID', 'SP']) {
      expect(layout.byKey.has(id), id).toBe(true);
    }
    for (const id of ['SF', 'SM', 'SSIB', 'NIECE', 'STEPKID', 'EX']) {
      expect(layout.byKey.has(id), id).toBe(false);
    }
    const sp = layout.byKey.get('SP')!;
    expect(sp.role).toBe('spouse');
    expect(sp.expandable).toBe(true);
    expect(sp.expanded).toBe(false);
  });

  it('expanding a spouse reveals their whole blood family, including children of siblings and step-children', () => {
    const layout = computeLayout({ graph: g, focusId: 'FOCUS', expandedIds: ['SP'] });
    // regression: children of in-law relatives (NIECE) and the spouse's
    // children from another marriage (STEPKID) must be shown
    for (const id of ['SF', 'SM', 'SGF', 'SGM', 'SUNCLE', 'SSIB', 'NIECE', 'STEPKID', 'EX']) {
      expect(layout.byKey.has(id), id).toBe(true);
    }
    expect(layout.byKey.get('NIECE')!.role).toBe('inlaw');
    expect(layout.byKey.get('NIECE')!.band).toBeGreaterThan(0);
    expect(layout.byKey.get('SSP')!.role).toBe('spouse'); // sibling-in-law's spouse, attachable
    expect(layout.byKey.get('EX')!.role).toBe('spouse');
    // the expanded spouse keeps its toggle so the band can be collapsed again
    const sp = layout.byKey.get('SP')!;
    expect(sp.expanded).toBe(true);
    expect(sp.expandable).toBe(true);
    // STEPKID hangs off SP: there must be a child edge ending at STEPKID's top
    const stepkid = layout.byKey.get('STEPKID')!;
    const hasEdge = layout.edges.some(
      (e) =>
        e.kind === 'child' &&
        e.points[e.points.length - 1][0] === stepkid.x &&
        e.points[e.points.length - 1][1] === stepkid.y - stepkid.h / 2,
    );
    expect(hasEdge).toBe(true);
  });

  it('a spouse with hidden children but no recorded parents still gets a "+"', () => {
    const g2 = makeGraph([
      ['F1', ['FOCUS', 'SP2'], ['KID']],
      ['F2', ['SP2', 'EX2'], ['OTHERKID']],
    ]);
    const layout = computeLayout({ graph: g2, focusId: 'FOCUS', expandedIds: [] });
    expect(layout.byKey.get('SP2')!.expandable).toBe(true);
    expect(layout.byKey.has('OTHERKID')).toBe(false);

    const expanded = computeLayout({ graph: g2, focusId: 'FOCUS', expandedIds: ['SP2'] });
    expect(expanded.byKey.has('OTHERKID')).toBe(true);
    expect(expanded.byKey.has('EX2')).toBe(true);
  });

  it('orders siblings by birth year within a row', () => {
    // children listed out of age order in the file
    const g2 = makeGraph([
      ['F1', ['P1', 'P2'], ['C', 'A', 'B']],
    ]);
    g2.persons.get('A')!.birth = { year: 1900 };
    g2.persons.get('B')!.birth = { year: 1904 };
    g2.persons.get('C')!.birth = { year: 1908 };
    const layout = computeLayout({ graph: g2, focusId: 'P1', expandedIds: [] });
    const [xa, xb, xc] = ['A', 'B', 'C'].map((id) => layout.byKey.get(id)!.x);
    expect(xa).toBeLessThan(xb);
    expect(xb).toBeLessThan(xc);
  });

  it('falls back to GEDCOM child order when birth years are missing', () => {
    const g2 = makeGraph([
      ['F1', ['P1', 'P2'], ['X', 'Y', 'Z']],
    ]);
    const layout = computeLayout({ graph: g2, focusId: 'P1', expandedIds: [] });
    const [xx, xy, xz] = ['X', 'Y', 'Z'].map((id) => layout.byKey.get(id)!.x);
    expect(xx).toBeLessThan(xy);
    expect(xy).toBeLessThan(xz);
  });

  it('keeps a married sibling adjacent to their spouse while age-ordered', () => {
    const g2 = makeGraph([
      ['F1', ['P1', 'P2'], ['B', 'A']],
      ['F2', ['B', 'BW'], []],
    ]);
    g2.persons.get('A')!.birth = { year: 1900 };
    g2.persons.get('B')!.birth = { year: 1905 };
    const layout = computeLayout({ graph: g2, focusId: 'P1', expandedIds: [] });
    const a = layout.byKey.get('A')!;
    const b = layout.byKey.get('B')!;
    const bw = layout.byKey.get('BW')!;
    expect(a.x).toBeLessThan(Math.min(b.x, bw.x)); // A older, fully left of B's couple
    expect(Math.abs(b.x - bw.x)).toBeLessThan(300); // couple stays adjacent
  });

  it('every shown child has an incoming descent line when a parent is shown', () => {
    const layout = computeLayout({ graph: g, focusId: 'FOCUS', expandedIds: ['SP'] });
    const childEndpoints = new Set(
      layout.edges
        .filter((e) => e.kind === 'child')
        .map((e) => `${e.points[e.points.length - 1][0]},${e.points[e.points.length - 1][1]}`),
    );
    for (const node of layout.nodes) {
      if (node.ghost) continue;
      const person = g.persons.get(node.personId)!;
      const hasShownParent = person.childOfFamilies.some((fid) =>
        g.families.get(fid)!.partners.some((p) => layout.byKey.has(p)),
      );
      if (!hasShownParent) continue;
      expect(
        childEndpoints.has(`${node.x},${node.y - node.h / 2}`),
        `${node.personId} should have a descent line`,
      ).toBe(true);
    }
  });
});

describe('direct expand mode', () => {
  const kinds = (layout: ReturnType<typeof computeLayout>, id: string) =>
    (layout.byKey.get(id)!.expandChips ?? []).map((c) => `${c.kind}${c.expanded ? '-' : '+'}`);
  const all = (id: string) =>
    (['parents', 'siblings', 'children'] as const).map((kind) => ({ id, kind }));

  it('starts with the immediate family only', () => {
    const layout = computeLayout({ graph: g, focusId: 'FOCUS', expandedIds: [], mode: 'direct' });
    for (const id of ['FOCUS', 'DAD', 'MOM', 'SP', 'KID']) {
      expect(layout.byKey.has(id), id).toBe(true);
    }
    for (const id of ['SF', 'SM', 'SGF', 'SGM', 'SUNCLE', 'SSIB', 'NIECE', 'STEPKID', 'EX']) {
      expect(layout.byKey.has(id), id).toBe(false);
    }
    // SP has hidden parents (+ sibling) and a hidden partner and child; DAD
    // and KID have their whole immediate family shown; the focus never has chips
    expect(kinds(layout, 'SP')).toEqual(['parents+', 'siblings+', 'children+']);
    expect(kinds(layout, 'DAD')).toEqual([]);
    expect(kinds(layout, 'KID')).toEqual([]);
    expect(kinds(layout, 'FOCUS')).toEqual([]);
    for (const n of layout.nodes) expect(n.expandable, n.personId).toBe(false);
  });

  it('reveals only the requested kind of relative', () => {
    const parents = computeLayout({
      graph: g, focusId: 'FOCUS', expandedIds: [], mode: 'direct',
      directExpansions: [{ id: 'SP', kind: 'parents' }],
    });
    expect(parents.byKey.has('SF')).toBe(true);
    expect(parents.byKey.has('SM')).toBe(true);
    for (const id of ['SSIB', 'EX', 'STEPKID']) expect(parents.byKey.has(id), id).toBe(false);
    expect(kinds(parents, 'SP')).toEqual(['parents-', 'siblings+', 'children+']);

    const siblings = computeLayout({
      graph: g, focusId: 'FOCUS', expandedIds: [], mode: 'direct',
      directExpansions: [{ id: 'SP', kind: 'siblings' }],
    });
    expect(siblings.byKey.has('SSIB')).toBe(true);
    expect(siblings.byKey.has('SSP')).toBe(true);
    for (const id of ['SF', 'SM', 'EX', 'STEPKID']) expect(siblings.byKey.has(id), id).toBe(false);

    const children = computeLayout({
      graph: g, focusId: 'FOCUS', expandedIds: [], mode: 'direct',
      directExpansions: [{ id: 'SP', kind: 'children' }],
    });
    expect(children.byKey.has('EX')).toBe(true);
    expect(children.byKey.has('STEPKID')).toBe(true);
    for (const id of ['SF', 'SM', 'SSIB']) expect(children.byKey.has(id), id).toBe(false);
  });

  it('expands one step at a time, marking relatives-of-spouses as in-laws', () => {
    const layout = computeLayout({
      graph: g, focusId: 'FOCUS', expandedIds: [], mode: 'direct', directExpansions: all('SP'),
    });
    for (const id of ['SF', 'SM', 'SSIB', 'SSP', 'STEPKID', 'EX']) {
      expect(layout.byKey.has(id), id).toBe(true);
    }
    for (const id of ['SGF', 'SGM', 'SUNCLE', 'NIECE']) {
      expect(layout.byKey.has(id), id).toBe(false);
    }
    expect(layout.byKey.get('SF')!.role).toBe('inlaw');
    expect(layout.byKey.get('EX')!.role).toBe('spouse');
    // every expanded kind stays togglable for collapse
    expect(kinds(layout, 'SP')).toEqual(['parents-', 'siblings-', 'children-']);
    expect(kinds(layout, 'SSIB')).toEqual(['children+']); // hidden NIECE
    expect(kinds(layout, 'SF')).toEqual(['parents+', 'siblings+']); // SGF/SGM, SUNCLE
    expect(kinds(layout, 'EX')).toEqual([]);

    const deeper = computeLayout({
      graph: g, focusId: 'FOCUS', expandedIds: [], mode: 'direct',
      directExpansions: [...all('SP'), { id: 'SSIB', kind: 'children' }],
    });
    expect(deeper.byKey.has('NIECE')).toBe(true);
  });

  it('applies an expansion listed before the one that reveals its person', () => {
    const layout = computeLayout({
      graph: g, focusId: 'FOCUS', expandedIds: [], mode: 'direct',
      directExpansions: [{ id: 'SSIB', kind: 'children' }, { id: 'SP', kind: 'siblings' }],
    });
    expect(layout.byKey.has('NIECE')).toBe(true);
    expect(kinds(layout, 'SSIB')).toContain('children-');
  });

  it('ignores stale expansions of people not currently shown', () => {
    const layout = computeLayout({
      graph: g, focusId: 'FOCUS', expandedIds: [], mode: 'direct',
      directExpansions: [{ id: 'SSIB', kind: 'children' }],
    });
    expect(layout.byKey.has('SSIB')).toBe(false);
    expect(layout.byKey.has('NIECE')).toBe(false);
  });

  it('gives traditional-tree cards the same chips', () => {
    const layout = computeLayout({
      graph: g, focusId: 'FOCUS', expandedIds: [], mode: 'direct', traditionalTree: true,
      directExpansions: [{ id: 'SP', kind: 'parents' }],
    });
    expect(layout.byKey.has('SF')).toBe(true);
    expect(kinds(layout, 'SP')).toEqual(['parents-', 'siblings+', 'children+']);
  });
});

describe('line modes', () => {
  // ROOT's descendants over three generations. Only SON→GSON continues the
  // male line; GSON2 is a daughter's son, so he is off it.
  //   ROOT+WIFE → SON, DAU
  //   SON+SWIFE → GSON, GDAU ; DAU+DHUSB → GSON2, GDAU2
  //   GSON+GWIFE → GGSON ; GDAU2+... → (nothing)
  const lg = makeGraph([
    ['L1', ['ROOT', 'WIFE'], ['SON', 'DAU']],
    ['L2', ['SON', 'SWIFE'], ['GSON', 'GDAU']],
    ['L3', ['DAU', 'DHUSB'], ['GSON2', 'GDAU2']],
    ['L4', ['GSON', 'GWIFE'], ['GGSON']],
  ]);
  const sexes: Record<string, 'M' | 'F'> = {
    ROOT: 'M', WIFE: 'F', SON: 'M', DAU: 'F', SWIFE: 'F', DHUSB: 'M',
    GSON: 'M', GDAU: 'F', GSON2: 'M', GDAU2: 'F', GWIFE: 'F', GGSON: 'M',
  };
  for (const [id, sex] of Object.entries(sexes)) lg.persons.get(id)!.sex = sex;

  it('male line follows sons of sons only, with wives', () => {
    const layout = computeLayout({ graph: lg, focusId: 'ROOT', expandedIds: [], mode: 'male-line' });
    for (const id of ['ROOT', 'SON', 'GSON', 'GGSON']) {
      expect(layout.byKey.has(id), id).toBe(true);
      expect(layout.byKey.get(id)!.role, id).toBe('blood');
    }
    for (const id of ['WIFE', 'SWIFE', 'GWIFE']) {
      expect(layout.byKey.has(id), id).toBe(true);
      expect(layout.byKey.get(id)!.role, id).toBe('spouse');
    }
    // daughters, their husbands, and everyone below them stay off the chart —
    // GSON2 is male but reached through a daughter
    for (const id of ['DAU', 'GDAU', 'DHUSB', 'GSON2', 'GDAU2']) {
      expect(layout.byKey.has(id), id).toBe(false);
    }
  });

  it('hides the wives when lineSpouses is off, keeping the line intact', () => {
    const layout = computeLayout({
      graph: lg,
      focusId: 'ROOT',
      expandedIds: [],
      mode: 'male-line',
      lineSpouses: false,
    });
    expect([...layout.byKey.keys()].sort()).toEqual(['GGSON', 'GSON', 'ROOT', 'SON']);
    // each generation still hangs off the one above it
    const endpoints = new Set(
      layout.edges
        .filter((e) => e.kind === 'child')
        .map((e) => e.points[e.points.length - 1].join(',')),
    );
    for (const id of ['SON', 'GSON', 'GGSON']) {
      const n = layout.byKey.get(id)!;
      expect(endpoints.has(`${n.x},${n.y - n.h / 2}`), id).toBe(true);
    }
  });

  it('female line follows daughters of daughters, with husbands', () => {
    const layout = computeLayout({ graph: lg, focusId: 'ROOT', expandedIds: [], mode: 'female-line' });
    // ROOT anchors the line whatever his own sex; only daughters continue it
    for (const id of ['ROOT', 'DAU', 'GDAU2']) {
      expect(layout.byKey.has(id), id).toBe(true);
    }
    expect(layout.byKey.get('WIFE')!.role).toBe('spouse');
    expect(layout.byKey.get('DHUSB')!.role).toBe('spouse');
    for (const id of ['SON', 'GSON', 'GGSON', 'GSON2', 'GDAU']) {
      expect(layout.byKey.has(id), id).toBe(false);
    }
  });

  it('offers no expand chips — the chart is exactly the line', () => {
    const layout = computeLayout({ graph: lg, focusId: 'ROOT', expandedIds: [], mode: 'male-line' });
    for (const node of layout.nodes) {
      expect(node.expandable, node.personId).toBe(false);
    }
  });

  it('places generations on descending rows and never repeats a person', () => {
    const layout = computeLayout({ graph: lg, focusId: 'ROOT', expandedIds: [], mode: 'male-line' });
    const y = (id: string) => layout.byKey.get(id)!.y;
    expect(y('ROOT')).toBeLessThan(y('SON'));
    expect(y('SON')).toBeLessThan(y('GSON'));
    expect(y('GSON')).toBeLessThan(y('GGSON'));
    expect(y('WIFE')).toBe(y('ROOT')); // spouses share their partner's row
    for (const keys of layout.keysByPerson.values()) expect(keys.length).toBe(1);
  });

  it('shows just the focus when the line stops immediately', () => {
    const layout = computeLayout({ graph: lg, focusId: 'GGSON', expandedIds: [], mode: 'male-line' });
    expect([...layout.byKey.keys()]).toEqual(['GGSON']);
  });
});

describe('ancestors mode', () => {
  // FOCUS's four grandparents, both parents, a spouse and two children, plus
  // collateral kin that must never appear: an aunt, her child (a cousin), a
  // sibling, a nephew, and a spouse for one of the children.
  const ag = makeGraph([
    ['A1', ['PGF', 'PGM'], ['DAD', 'AUNT']],
    ['A2', ['MGF', 'MGM'], ['MOM']],
    ['A3', ['DAD', 'MOM'], ['FOCUS', 'SIB']],
    ['A4', ['AUNT', 'UNCLE'], ['COUSIN']],
    ['A5', ['SIB', 'SIBSP'], ['NEPHEW']],
    ['A6', ['FOCUS', 'SP'], ['KID1', 'KID2']],
    ['A7', ['KID1', 'KIDSP'], ['GRANDKID']],
  ]);

  it('shows every ancestor plus the focus’s own spouse and children, and nothing else', () => {
    const layout = computeLayout({ graph: ag, focusId: 'FOCUS', expandedIds: [], mode: 'ancestors' });
    for (const id of ['FOCUS', 'DAD', 'MOM', 'PGF', 'PGM', 'MGF', 'MGM', 'SP', 'KID1', 'KID2']) {
      expect(layout.byKey.has(id), id).toBe(true);
    }
    // no siblings, aunts/uncles, cousins, nephews, children-in-law or grandchildren
    for (const id of ['SIB', 'SIBSP', 'NEPHEW', 'AUNT', 'UNCLE', 'COUSIN', 'KIDSP', 'GRANDKID']) {
      expect(layout.byKey.has(id), id).toBe(false);
    }
    expect(layout.byKey.get('SP')!.role).toBe('spouse');
    expect(layout.byKey.get('PGM')!.role).toBe('blood');
    expect(layout.byKey.get('KID1')!.role).toBe('blood');
  });

  it('stacks the generations and keeps each ancestor couple together', () => {
    const layout = computeLayout({ graph: ag, focusId: 'FOCUS', expandedIds: [], mode: 'ancestors' });
    const n = (id: string) => layout.byKey.get(id)!;
    expect(n('PGF').y).toBeLessThan(n('DAD').y);
    expect(n('DAD').y).toBeLessThan(n('FOCUS').y);
    expect(n('FOCUS').y).toBeLessThan(n('KID1').y);
    expect(n('PGF').y).toBe(n('MGF').y);
    expect(n('DAD').y).toBe(n('MOM').y);
    expect(n('SP').y).toBe(n('FOCUS').y);
    // partners sit side by side
    expect(Math.abs(n('PGF').x - n('PGM').x)).toBeLessThan(CARD_W + GAP_X);
    // the paternal line stays left of the maternal one
    expect(n('PGF').x).toBeLessThan(n('MGF').x);
  });

  it('offers no expand chips', () => {
    const layout = computeLayout({ graph: ag, focusId: 'FOCUS', expandedIds: ['SP'], mode: 'ancestors' });
    for (const node of layout.nodes) expect(node.expandable, node.personId).toBe(false);
    expect(layout.byKey.has('KIDSP')).toBe(false); // stale expansion ignored
  });

  it('shows just the focus when nothing is recorded around them', () => {
    const lone = makeGraph([['X1', ['OTHER'], ['NOBODY']]]);
    const layout = computeLayout({ graph: lone, focusId: 'NOBODY', expandedIds: [], mode: 'ancestors' });
    expect([...layout.byKey.keys()].sort()).toEqual(['NOBODY', 'OTHER']);
  });
});

describe('men are placed left of women', () => {
  const sexed = (fams: [string, string[], string[]][], sexes: Record<string, 'M' | 'F' | 'U'>) => {
    const graph = makeGraph(fams);
    for (const [id, sex] of Object.entries(sexes)) graph.persons.get(id)!.sex = sex;
    return graph;
  };

  it('orders a couple husband-first even when the file lists the wife first', () => {
    // both families record the wife as the first partner
    const g2 = sexed(
      [
        ['F1', ['MOM', 'DAD'], ['FOCUS']],
        ['F2', ['WIFE', 'FOCUS'], ['KID']],
      ],
      { MOM: 'F', DAD: 'M', FOCUS: 'M', WIFE: 'F', KID: 'F' },
    );
    const layout = computeLayout({ graph: g2, focusId: 'FOCUS', expandedIds: [] });
    const x = (id: string) => layout.byKey.get(id)!.x;
    expect(x('DAD')).toBeLessThan(x('MOM')); // parents
    expect(x('FOCUS')).toBeLessThan(x('WIFE')); // spouses
    // still adjacent, in the same couple block
    expect(x('MOM') - x('DAD')).toBe(CARD_W + COUPLE_GAP);
    expect(x('WIFE') - x('FOCUS')).toBe(CARD_W + COUPLE_GAP);
  });

  it('sends the paternal ancestor line left whichever partner the file lists first', () => {
    const g2 = sexed(
      [
        ['F1', ['MOM', 'DAD'], ['FOCUS']],
        ['F2', ['PGM', 'PGF'], ['DAD']],
        ['F3', ['MGM', 'MGF'], ['MOM']],
      ],
      { MOM: 'F', DAD: 'M', FOCUS: 'M', PGM: 'F', PGF: 'M', MGM: 'F', MGF: 'M' },
    );
    const layout = computeLayout({ graph: g2, focusId: 'FOCUS', expandedIds: [], mode: 'ancestors' });
    const x = (id: string) => layout.byKey.get(id)!.x;
    expect(x('PGF')).toBeLessThan(x('PGM'));
    expect(x('MGF')).toBeLessThan(x('MGM'));
    expect(x('PGM')).toBeLessThan(x('MGF')); // the whole paternal couple is left of the maternal one
  });

  it('keeps a multi-marriage chain adjacent rather than grouping by sex', () => {
    // one man, two wives: he can only sit at an end, so the chain is flipped
    // as a whole rather than pulling him between them
    const g2 = sexed(
      [
        ['F1', ['W1', 'HUSB'], ['A']],
        ['F2', ['HUSB', 'W2'], ['B']],
      ],
      { W1: 'F', HUSB: 'M', W2: 'F', A: 'M', B: 'F' },
    );
    const layout = computeLayout({ graph: g2, focusId: 'A', expandedIds: [] });
    const x = (id: string) => layout.byKey.get(id)!.x;
    const step = CARD_W + COUPLE_GAP;
    expect(Math.abs(x('HUSB') - x('W1'))).toBe(step);
    expect(Math.abs(x('HUSB') - x('W2'))).toBe(step);
    expect(x('HUSB')).toBeGreaterThan(Math.min(x('W1'), x('W2')));
    expect(x('HUSB')).toBeLessThan(Math.max(x('W1'), x('W2')));
  });

  it('leaves same-sex and unrecorded-sex couples in their recorded order', () => {
    const g2 = sexed(
      [
        ['F1', ['P1', 'P2'], ['FOCUS']],
        ['F2', ['FOCUS', 'SP'], ['KID']],
      ],
      { P1: 'F', P2: 'F', FOCUS: 'F', SP: 'U', KID: 'U' },
    );
    const layout = computeLayout({ graph: g2, focusId: 'FOCUS', expandedIds: [] });
    const x = (id: string) => layout.byKey.get(id)!.x;
    expect(x('P1')).toBeLessThan(x('P2'));
    expect(x('SP')).toBeLessThan(x('FOCUS')); // unknown sex ranks ahead of a woman
  });
});
