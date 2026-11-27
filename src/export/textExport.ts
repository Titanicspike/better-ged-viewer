import type { Fact, Family, Graph, Person, SourceCitation } from '../types';
import { childrenOf, siblingsOf, spousesOf } from '../graph/traversal';
import { createRelationshipLabeler } from '../graph/relationship';
import { parseGedcomDate } from '../gedcom/dates';

/**
 * Which people around the root person to include in an export.
 *
 * Generation counts may be `Infinity` for "all". Ranks in the result are
 * generations relative to the root: negative above, positive below.
 */
export interface ExportScope {
  /** Generations of ancestors to include (0 = none). */
  ancestorGenerations: number;
  /** Generations of descendants to include (0 = none). */
  descendantGenerations: number;
  /** Add the spouses/partners of everyone selected (one step; not spouses' relatives). */
  includeSpouses: boolean;
  /** Add the root's own siblings (full and half). */
  includeSiblings: boolean;
  /**
   * Extended family: siblings of the root and of every included ancestor
   * (aunts, uncles, great-aunts…) together with their descendants, followed
   * down to the same generation limit as the root's own descendants — so at
   * `descendantGenerations = 0` this reaches cousins of the root's generation,
   * at 1 also nieces, nephews and cousins' children, and so on.
   */
  includeExtended: boolean;
}

/** How each person is written out. */
export interface ExportFormat {
  /** Print GEDCOM record IDs in [brackets] after names, so duplicate names stay distinct. */
  includeIds: boolean;
  /** Print each person's kinship term relative to the root ("2nd cousin", "great-aunt"). */
  includeRelationships: boolean;
  /** Print non-vital facts (occupation, residence, burial, notes…). */
  includeFacts: boolean;
  /** Print source citations next to facts and a list of the cited sources at the end. */
  includeSources: boolean;
  /** Print places alongside dates. */
  includePlaces: boolean;
  /** Print full normalized dates ("12 Feb 1900", "about 1875") instead of just the year. */
  fullDates: boolean;
  /** Append a direct-ancestor (ahnentafel) summary for the root and an alphabetical name index. */
  includeIndex: boolean;
}

export interface TextExportOptions extends ExportScope, ExportFormat {
  rootId: string;
  /** Name of the source file, for the header. */
  sourceName?: string;
  /** Export date for the header; defaults to today. */
  date?: Date;
}

export interface TextExportResult {
  text: string;
  /** People written out. */
  peopleCount: number;
  /** Distinct generation rows in the output. */
  generationCount: number;
  /** Rough token count for LLM budgeting (about 4 characters per token). */
  approxTokens: number;
}

export const IMMEDIATE_FAMILY: ExportScope = {
  ancestorGenerations: 1,
  descendantGenerations: 1,
  includeSpouses: true,
  includeSiblings: true,
  includeExtended: false,
};

export const DEFAULT_FORMAT: ExportFormat = {
  includeIds: true,
  includeRelationships: true,
  includeFacts: true,
  includeSources: true,
  includePlaces: true,
  fullDates: true,
  includeIndex: true,
};

// A shared NOTE record attached to more than this many exported people is
// boilerplate (FamilySearch's "=== Contributors ===" block, say): it is listed
// once at the end instead of being repeated on every entry.
const SHARED_NOTE_THRESHOLD = 3;

/**
 * Choose the people in scope. Returns each selected id with its generation
 * relative to the root (root = 0, parents = -1, children = +1). Spouses share
 * their partner's generation. Where several paths reach one person (pedigree
 * collapse), the first assignment — closest to the root — wins.
 */
export function selectPeople(g: Graph, rootId: string, scope: ExportScope): Map<string, number> {
  const rank = new Map<string, number>();
  if (!g.persons.has(rootId)) return rank;
  rank.set(rootId, 0);

  // Ancestors: BFS up, min depth first.
  const ancestors: string[] = [rootId]; // includes root at depth 0
  for (let i = 0; i < ancestors.length; i++) {
    const cur = ancestors[i];
    const depth = -rank.get(cur)!;
    if (depth >= scope.ancestorGenerations) continue;
    for (const p of parentsOf(g, cur)) {
      if (!rank.has(p)) {
        rank.set(p, -(depth + 1));
        ancestors.push(p);
      }
    }
  }

  // Descend from a set of seeds, never going below `maxRank`.
  const walkDown = (seeds: string[], maxRank: number) => {
    const queue = [...seeds];
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i];
      const r = rank.get(cur)!;
      if (r >= maxRank) continue;
      for (const c of childrenOf(g, cur)) {
        if (!rank.has(c)) {
          rank.set(c, r + 1);
          queue.push(c);
        }
      }
    }
  };

  walkDown([rootId], scope.descendantGenerations);

  if (scope.includeSiblings || scope.includeExtended) {
    for (const s of siblingsOf(g, rootId)) if (!rank.has(s)) rank.set(s, 0);
  }

  if (scope.includeExtended) {
    // Siblings of the root and of every ancestor, each at their sibling's
    // generation, then their descendants down to the same floor as the root's
    // own descendants.
    const collateral: string[] = [];
    for (const a of ancestors) {
      for (const s of siblingsOf(g, a)) {
        if (!rank.has(s)) rank.set(s, rank.get(a)!);
        if (!collateral.includes(s)) collateral.push(s);
      }
    }
    walkDown(collateral, scope.descendantGenerations);
  }

  if (scope.includeSpouses) {
    for (const [id, r] of [...rank]) {
      for (const s of spousesOf(g, id)) if (!rank.has(s)) rank.set(s, r);
    }
  }

  return rank;
}

// ---------------------------------------------------------------------------
// helpers

const VITAL_TAGS = new Set(['BIRT', 'DEAT']);

/** Parents in the order the family lists them (used by selection; formatting groups by family). */
function parentsOf(g: Graph, id: string): string[] {
  const p = g.persons.get(id);
  if (!p) return [];
  const out: string[] = [];
  for (const fid of p.childOfFamilies) {
    const fam = g.families.get(fid);
    if (fam) for (const partner of fam.partners) if (!out.includes(partner)) out.push(partner);
  }
  return out;
}

/** Compact qualified year for headers: "1875", "abt. 1875", "bef. 1988", "2018/2024". */
function shortYear(date: string | undefined, year: number | undefined): string {
  if (date) {
    const d = parseGedcomDate(date);
    if (d.ok && d.short) return d.short;
  }
  return year !== undefined ? String(year) : '';
}

function lifespan(p: Person): string {
  const b = p.birth ? shortYear(p.birth.date, p.birth.year) : '';
  const d = p.death ? shortYear(p.death.date, p.death.year) : '';
  if (b && d) return `${b}–${d}`;
  if (b) return `b. ${b}`;
  if (d) return `d. ${d}`;
  return '';
}

function greats(n: number): string {
  if (n <= 0) return '';
  if (n <= 2) return 'great-'.repeat(n);
  return `${n}×great-`;
}

function generationLabel(rank: number, rootName: string): string {
  if (rank === 0) return `${rootName}'s own generation`;
  if (rank === -1) return "parents' generation";
  if (rank === 1) return "children's generation";
  if (rank < 0) return `${greats(-rank - 2)}grandparents' generation`;
  return `${greats(rank - 2)}grandchildren's generation`;
}

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function scopeDescription(root: Person, scope: ExportScope): string {
  const parts: string[] = [];
  const gens = (n: number) => (n === Infinity ? 'all generations' : plural(n, 'generation'));
  if (scope.ancestorGenerations > 0) parts.push(`${gens(scope.ancestorGenerations)} of ancestors`);
  if (scope.descendantGenerations > 0) parts.push(`${gens(scope.descendantGenerations)} of descendants`);
  if (scope.includeExtended) {
    parts.push('extended family (siblings of the root and of each ancestor, with their descendants)');
  } else if (scope.includeSiblings) {
    parts.push('siblings');
  }
  const head = parts.length ? parts.join(', ') : 'the root person only';
  const spouses = scope.includeSpouses
    ? "everyone's spouses/partners are included"
    : 'spouses/partners are NOT included unless they are relatives in their own right';
  return `${root.name}: ${head}; ${spouses}.`;
}

function stripAt(id: string): string {
  return id.replace(/@/g, '');
}

/** Source fields sometimes carry HTML (FamilySearch wraps titles in <i>). */
function stripTags(s: string): string {
  return collapseWhitespace(s.replace(/<\/?[a-z][^>]*>/gi, ''));
}

function isPointer(v: string | undefined): v is string {
  return !!v && v.startsWith('@') && v.endsWith('@');
}

/** GEDCOM PEDI values, lower-cased; "birth" is the default and stays implicit. */
function pedigreeLabel(pedi: string | undefined): string {
  if (!pedi) return '';
  const v = pedi.trim().toLowerCase();
  return v === 'birth' ? '' : v;
}

/** "father's mother" from an ahnentafel number (2 = father, 3 = mother, 4 = father's father …). */
function ahnentafelLabel(n: number): string {
  const bits = n.toString(2).slice(1);
  return [...bits].map((b) => (b === '0' ? 'father' : 'mother')).join("'s ");
}

/** Produce the LLM-oriented text for the people in scope. */
export function exportText(g: Graph, opts: TextExportOptions): TextExportResult {
  const root = g.persons.get(opts.rootId);
  if (!root) return { text: '', peopleCount: 0, generationCount: 0, approxTokens: 0 };

  const ranks = selectPeople(g, opts.rootId, opts);
  const label = opts.includeRelationships ? createRelationshipLabeler(g, opts.rootId) : null;

  // Source records cited anywhere in the output, in first-cited order.
  const cited = new Set<string>();
  // Problems found while writing: unrecognized dates, untyped events.
  const dataNotes: string[] = [];

  // Shared NOTE records: how many exported people reference each one. Those
  // above the threshold are listed once at the end instead of inlined.
  const noteRefs = new Map<string, number>();
  for (const id of ranks.keys()) {
    const p = g.persons.get(id)!;
    const seen = new Set<string>();
    for (const f of p.facts) {
      if (f.tag === 'NOTE' && isPointer(f.value)) seen.add(f.value);
      if (isPointer(f.note)) seen.add(f.note);
    }
    for (const n of seen) noteRefs.set(n, (noteRefs.get(n) ?? 0) + 1);
  }
  const sharedNotes = new Set<string>();
  const isSharedNote = (id: string) => (noteRefs.get(id) ?? 0) > SHARED_NOTE_THRESHOLD;

  /** Text of a note value (inline text or resolved pointer); "" for boilerplate listed at the end. */
  const noteText = (v: string): { text: string; sharedId?: string } => {
    if (!isPointer(v)) return { text: collapseWhitespace(v) };
    if (isSharedNote(v)) {
      sharedNotes.add(v);
      return { text: '', sharedId: v };
    }
    const t = g.notes.get(v);
    return { text: t ? collapseWhitespace(t) : '' };
  };

  /** One string per citation: "[S1] p. 4", "\"Family bible\"", … Empty when sources are off. */
  const citeParts = (cits: SourceCitation[] | undefined): string[] => {
    if (!opts.includeSources || !cits?.length) return [];
    const parts: string[] = [];
    for (const c of cits) {
      const bits: string[] = [];
      if (c.sourceId) {
        cited.add(c.sourceId);
        bits.push(`[${stripAt(c.sourceId)}]`);
      }
      if (c.text) bits.push(`"${collapseWhitespace(c.text)}"`);
      if (c.page) bits.push(collapseWhitespace(c.page));
      if (bits.length) parts.push(bits.join(' '));
    }
    return parts;
  };

  /** Suffix for a fact line: " (sources: [S1] p. 4; [S2])" or "". */
  const citeSuffix = (cits: SourceCitation[] | undefined): string => {
    const parts = citeParts(cits);
    return parts.length ? ` (sources: ${parts.join('; ')})` : '';
  };

  /** Citations of every fact with this tag (BIRT/DEAT are facts too). */
  const vitalCitations = (p: Person, tag: string): SourceCitation[] =>
    p.facts.filter((f) => f.tag === tag).flatMap((f) => f.citations ?? []);

  /** Event-level note suffix: " — note: text" or " — note [N24]" for a shared one. */
  const noteSuffix = (v: string | undefined): string => {
    if (!v || !opts.includeFacts) return '';
    const n = noteText(v);
    if (n.sharedId) return ` — note [${stripAt(n.sharedId)}]`;
    return n.text ? ` — note: ${n.text}` : '';
  };

  const nameOf = (id: string) => g.persons.get(id)?.name ?? id;

  const ref = (id: string): string => {
    const p = g.persons.get(id);
    if (!p) return id;
    if (!ranks.has(id)) return `${p.name} (not in extract)`;
    return opts.includeIds ? `${p.name} [${stripAt(p.id)}]` : p.name;
  };

  /** Comma-join person refs; out-of-extract people are folded once there are many. */
  const refList = (ids: string[], suffix?: (id: string) => string): string => {
    const inside = ids.filter((id) => ranks.has(id));
    const outside = ids.filter((id) => !ranks.has(id));
    const parts = inside.map((id) => ref(id) + (suffix?.(id) ?? ''));
    if (outside.length > 3) parts.push(`${outside.length} more not in extract`);
    else parts.push(...outside.map((id) => ref(id) + (suffix?.(id) ?? '')));
    return parts.join(', ');
  };

  /** Normalized date text for one field, flagging values that are not dates. */
  const dateText = (raw: string | undefined, year: number | undefined, context: string): string => {
    if (!raw) return year !== undefined ? String(year) : '';
    const d = parseGedcomDate(raw);
    if (!d.ok) {
      dataNotes.push(`${context}: date field reads "${collapseWhitespace(raw)}", which is not a recognizable date`);
      return `"${collapseWhitespace(raw)}" (unrecognized date)`;
    }
    return opts.fullDates ? d.text : d.short;
  };

  /** "date, place" honouring the date and place options. */
  const when = (
    date: string | undefined,
    year: number | undefined,
    place: string | undefined,
    context: string,
  ): string => {
    const bits: string[] = [];
    const d = dateText(date, year, context);
    if (d) bits.push(d);
    if (opts.includePlaces && place) bits.push(place);
    return bits.join(', ');
  };

  const marriageText = (fam: Family, context: string): string => {
    if (!fam.marriage) return '';
    const m = when(fam.marriage.date, fam.marriage.year, fam.marriage.place, context);
    return m ? ` (married ${m})` : ' (married, date not recorded)';
  };

  /** Parents grouped as couples per family, with the link type where the file records one. */
  const parentsLine = (p: Person): string | null => {
    const groups: string[] = [];
    for (const fid of p.childOfFamilies) {
      const fam = g.families.get(fid);
      if (!fam || fam.partners.length === 0) continue;
      const pedi = pedigreeLabel(p.pedigrees?.[fid]);
      groups.push(fam.partners.map(ref).join(' + ') + (pedi ? ` (${pedi})` : ''));
    }
    return groups.length ? groups.join('; ') : null;
  };

  const factLine = (f: Fact, who: string): string | null => {
    if (VITAL_TAGS.has(f.tag)) return null;
    const cite = citeSuffix(f.citations);
    const note = noteSuffix(f.note);

    if (f.tag === 'NOTE') {
      const n = noteText(f.value ?? '');
      if (n.sharedId) return null; // listed once under "Shared notes"
      return n.text ? `Note: ${n.text}${cite}` : null;
    }

    const value = f.value && !isPointer(f.value) ? collapseWhitespace(f.value) : '';
    const w = when(f.date, undefined, f.place, `${who}, ${f.label}`);
    const bits = [value, w].filter(Boolean);
    if (f.tag === 'EVEN' && f.label === 'Event') {
      dataNotes.push(`${who}: an event with no type recorded (${bits.join(', ') || 'no details'})`);
    }
    // A pointer-only fact with nothing else to say is noise.
    if (bits.length === 0 && isPointer(f.value) && !cite && !note) return null;
    const body = bits.length === 0 ? '(recorded, no details)' : bits.join(' — ');
    return `${f.label}: ${body}${note}${cite}`;
  };

  // Sort: generation, then birth year (unknown last), then name.
  const ids = [...ranks.keys()].sort((a, b) => {
    const ra = ranks.get(a)!;
    const rb = ranks.get(b)!;
    if (ra !== rb) return ra - rb;
    const pa = g.persons.get(a)!;
    const pb = g.persons.get(b)!;
    const ya = pa.birth?.year ?? Infinity;
    const yb = pb.birth?.year ?? Infinity;
    if (ya !== yb) return ya - yb;
    return pa.name.localeCompare(pb.name);
  });

  const generationRanks = new Set(ranks.values());
  const out: string[] = [];
  const rootYears = lifespan(root);
  out.push(`# Family tree extract: ${root.name}${rootYears ? ` (${rootYears})` : ''}`);
  out.push('');
  const date = (opts.date ?? new Date()).toISOString().slice(0, 10);
  out.push(`Source: ${opts.sourceName ?? 'GEDCOM file'}, exported from KinGraph on ${date}.`);
  out.push(`Scope: ${scopeDescription(root, opts)}`);
  out.push(`Contents: ${plural(ranks.size, 'person', 'people')} across ${plural(generationRanks.size, 'generation')}.`);
  out.push('');
  out.push('How to read this:');
  out.push(
    `- People are grouped by generation relative to ${root.name} (generation 0). ` +
      'Negative generations are above (ancestors and their contemporaries), positive below.',
  );
  out.push(
    '- Each person appears exactly once, as "Name [ID] (sex, birth–death)". Years keep their qualifier: ' +
      '"abt." about, "bef." before, "aft." after, "est." estimated, "cal." calculated; "a/b" means between a and b.',
  );
  if (opts.includeIds) {
    out.push(
      '- The code in [brackets] is the GEDCOM record ID; it uniquely identifies a person even when names repeat.',
    );
  }
  out.push(
    '- Dates are normalized to "day Mon year" (e.g. 12 Feb 1900) with qualifiers written out: about, before, after, ' +
      'between … and, from … to, estimated, calculated. A value the file records in an unrecognizable form is ' +
      'quoted verbatim, marked "(unrecognized date)", and listed under "Data notes" at the end.',
  );
  out.push(
    '- "Parents" lists each set of parents as a couple joined by "+"; where the file records the kind of link ' +
      '(adopted, foster, sealing) it follows in parentheses, otherwise the link is a birth relationship or unspecified. ' +
      '"Children (with X)" lists the children of one partnership.',
  );
  out.push(
    '- "Died: not recorded" means the file has no death event at all (the person may be living or the death ' +
      'simply undocumented); "Died: date not recorded" means a death is recorded without a date.',
  );
  out.push('- "(not in extract)" marks a relative who exists in the tree but is outside the scope of this extract.');
  if (opts.includeRelationships) {
    out.push(`- "Relationship" is the kinship term from ${root.name}'s point of view.`);
  }
  if (opts.includeSources) {
    out.push(
      '- "(sources: …)" after a fact, and "Sources:" lines, cite the evidence: [S#] codes refer to the ' +
        '"Sources cited" list at the end; quoted text is an inline citation with no separate record.',
    );
  }
  if (opts.includeFacts) {
    out.push('- "note [N#]" refers to a note shared by many people, given once under "Shared notes" at the end.');
  }
  out.push('- Anything not stated here is not recorded in the source. Do not infer missing dates, places or relatives.');

  let currentRank: number | null = null;
  for (const id of ids) {
    const p = g.persons.get(id)!;
    const r = ranks.get(id)!;
    if (r !== currentRank) {
      currentRank = r;
      out.push('');
      out.push(`## Generation ${r > 0 ? `+${r}` : r} (${generationLabel(r, root.name)})`);
    }
    out.push('');
    const idPart = opts.includeIds ? ` [${stripAt(p.id)}]` : '';
    const who = `${p.name}${idPart}`;
    const meta = [p.sex !== 'U' ? p.sex : '', lifespan(p)].filter(Boolean).join(', ');
    const rootTag = id === opts.rootId ? ' — ROOT PERSON' : '';
    out.push(`### ${who}${meta ? ` (${meta})` : ''}${rootTag}`);

    if (label && id !== opts.rootId) out.push(`- Relationship to ${root.name}: ${label(id)}`);

    const born = p.birth ? when(p.birth.date, p.birth.year, p.birth.place, `${who}, Born`) : '';
    if (born) out.push(`- Born: ${born}${citeSuffix(vitalCitations(p, 'BIRT'))}`);
    else if (p.birth) out.push(`- Born: date not recorded${citeSuffix(vitalCitations(p, 'BIRT'))}`);
    if (p.death) {
      const died = when(p.death.date, p.death.year, p.death.place, `${who}, Died`);
      out.push(`- Died: ${died || 'date not recorded'}${citeSuffix(vitalCitations(p, 'DEAT'))}`);
    } else {
      out.push('- Died: not recorded');
    }

    const parents = parentsLine(p);
    if (parents) out.push(`- Parents: ${parents}`);

    const childMarker = (fam: Family) => (cid: string) => {
      const pedi = pedigreeLabel(g.persons.get(cid)?.pedigrees?.[fam.id]);
      return pedi ? ` (${pedi})` : '';
    };

    if (opts.includeSpouses) {
      for (const fid of p.spouseOfFamilies) {
        const fam = g.families.get(fid);
        if (!fam) continue;
        const partners = fam.partners.filter((x) => x !== id);
        const married = marriageText(fam, `${who}, Marriage`);
        if (partners.length) {
          out.push(`- Spouse: ${refList(partners)}${married}`);
        } else if (fam.children.length) {
          out.push(`- Partner: not recorded${married}`);
        }
        if (fam.children.length) {
          const withWhom = partners.length ? ` (with ${partners.map(nameOf).join(' and ')})` : '';
          out.push(`- Children${withWhom}: ${refList(fam.children, childMarker(fam))}`);
        }
      }
    } else {
      const children = childrenOf(g, id);
      if (children.length) out.push(`- Children: ${refList(children)}`);
    }

    if (opts.includeFacts) {
      for (const f of p.facts) {
        const line = factLine(f, who);
        if (line) out.push(`- ${line}`);
      }
    }

    const personSources = citeParts(p.citations);
    if (personSources.length) out.push(`- Sources: ${personSources.join('; ')}`);
  }

  if (opts.includeIndex) {
    // Ahnentafel: n's father is 2n, mother 2n+1, restricted to people in the extract.
    const ahnen: { n: number; id: string }[] = [];
    const queue: { n: number; id: string }[] = [{ n: 1, id: opts.rootId }];
    while (queue.length) {
      const cur = queue.shift()!;
      ahnen.push(cur);
      const p = g.persons.get(cur.id)!;
      // Prefer the family the file marks as the birth family; otherwise the first.
      const fid =
        p.childOfFamilies.find((f) => pedigreeLabel(p.pedigrees?.[f]) === '' && p.pedigrees?.[f]) ??
        p.childOfFamilies.find((f) => pedigreeLabel(p.pedigrees?.[f]) === '');
      const fam = fid ? g.families.get(fid) : undefined;
      if (!fam) continue;
      const father = fam.partners.find((x) => g.persons.get(x)?.sex === 'M') ?? fam.partners.find((x) => g.persons.get(x)?.sex !== 'F');
      const mother = fam.partners.find((x) => x !== father);
      if (father && ranks.has(father)) queue.push({ n: cur.n * 2, id: father });
      if (mother && ranks.has(mother)) queue.push({ n: cur.n * 2 + 1, id: mother });
    }
    if (ahnen.length > 1) {
      out.push('');
      out.push(`## Direct ancestors of ${root.name} (ahnentafel: the father of number n is 2n, the mother 2n+1)`);
      out.push('');
      for (const { n, id } of ahnen.sort((a, b) => a.n - b.n)) {
        const p = g.persons.get(id)!;
        const years = lifespan(p);
        const rel = n === 1 ? 'root' : ahnentafelLabel(n);
        out.push(`${n}. ${ref(id)}${years ? ` (${years})` : ''} — ${rel}`);
      }
    }

    out.push('');
    out.push('## Index of people (alphabetical)');
    out.push('');
    const byName = [...ranks.keys()].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    for (const id of byName) {
      const r = ranks.get(id)!;
      out.push(`- ${ref(id)} — generation ${r > 0 ? `+${r}` : r}`);
    }
  }

  if (cited.size) {
    out.push('');
    out.push('## Sources cited');
    out.push('');
    for (const id of cited) {
      const src = g.sources.get(id);
      const fields = src ? [src.title, src.author, src.publisher, src.text] : [];
      const desc = fields.filter((f): f is string => Boolean(f)).map(stripTags).join(' — ');
      out.push(`[${stripAt(id)}] ${desc || '(source record not found in file)'}`);
    }
  }

  if (sharedNotes.size) {
    out.push('');
    out.push('## Shared notes');
    out.push('');
    for (const id of sharedNotes) {
      const text = g.notes.get(id);
      const count = noteRefs.get(id) ?? 0;
      out.push(
        `[${stripAt(id)}] attached to ${plural(count, 'person', 'people')} in this extract: ` +
          (text ? `"${collapseWhitespace(text)}"` : '(note record not found in file)'),
      );
    }
  }

  if (dataNotes.length) {
    out.push('');
    out.push('## Data notes');
    out.push('');
    out.push('Values in the file that could not be interpreted; they are reproduced verbatim above.');
    for (const n of dataNotes) out.push(`- ${n}`);
  }
  out.push('');

  const text = out.join('\n');
  return {
    text,
    peopleCount: ranks.size,
    generationCount: generationRanks.size,
    approxTokens: Math.ceil(text.length / 4),
  };
}
