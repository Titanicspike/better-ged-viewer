import type { EventInfo, Fact, Family, Graph, Person, Sex, Source, SourceCitation } from '../types';
import { EVENT_LABELS } from './parse';

/**
 * Compact worker→main representation of a Graph.
 *
 * Structured-cloning the graph directly means serializing millions of tiny
 * objects, which blocks both threads for a long time on large files. Instead
 * we flatten everything into typed arrays (moved between threads for free via
 * the postMessage transfer list) plus one concatenated string (cloned as a
 * single flat copy). Cross-references are stored as indices, so every id
 * string exists exactly once.
 *
 * All strings are laid out in one deterministic order — person ids, family
 * ids, source ids, note ids, person details, family details, source details,
 * note texts — and `strLens` gives each string's
 * length (in UTF-16 units) in that same order, so the decoder just walks a
 * cursor through `text` and never needs per-string offsets.
 */
export interface GraphTransfer {
  personCount: number;
  familyCount: number;
  sourceCount: number;
  noteCount: number;
  /** Every string field concatenated in traversal order. */
  text: string;
  /** Uint32Array — length of each string in traversal order. */
  strLens: ArrayBuffer;
  /** Uint8Array(P) — bit0 hasBirth, bit1 hasDeath, bits 2-3 sex (0=M 1=F 2=U). */
  personFlags: ArrayBuffer;
  /** Int32Array(2P) — birth year, death year per person; 0 = unknown. */
  personYears: ArrayBuffer;
  /** Uint32Array(P+1) — cumulative fact counts. */
  factStarts: ArrayBuffer;
  /** Uint32Array(total facts + 1) — cumulative per-fact citation counts. */
  factCitStarts: ArrayBuffer;
  /** Uint32Array(P+1) — cumulative person-level citation counts. */
  citStarts: ArrayBuffer;
  /** Uint32Array(P+1) / Uint32Array(total) — FAMC links as family indices. */
  famcStarts: ArrayBuffer;
  famcRefs: ArrayBuffer;
  /** Uint32Array(P+1) / Uint32Array(total) — FAMS links as family indices. */
  famsStarts: ArrayBuffer;
  famsRefs: ArrayBuffer;
  /** Uint8Array(F) — bit0 hasMarriage. */
  familyFlags: ArrayBuffer;
  /** Int32Array(F) — marriage year; 0 = unknown. */
  familyYears: ArrayBuffer;
  /** Uint32Array(F+1) / Uint32Array(total) — partners as person indices. */
  partnerStarts: ArrayBuffer;
  partnerRefs: ArrayBuffer;
  /** Uint32Array(F+1) / Uint32Array(total) — children as person indices. */
  childStarts: ArrayBuffer;
  childRefs: ArrayBuffer;
}

const SEX_CODES: Sex[] = ['M', 'F', 'U'];

/**
 * Flatten a graph for postMessage. The graph must already be linked (dangling
 * references removed), which `parseGedcomBuffer` guarantees — every FAMC/FAMS/
 * HUSB/WIFE/CHIL reference is assumed to resolve.
 *
 * Returns the transfer object plus the list of buffers to move (not copy)
 * across the thread boundary.
 */
export function encodeGraph(
  g: Graph,
  onProgress?: (fraction: number) => void,
): { transfer: GraphTransfer; buffers: ArrayBuffer[] } {
  const P = g.persons.size;
  const F = g.families.size;
  const S = g.sources.size;
  const N = g.notes.size;

  // Pass 1: sizes.
  let strCount = P + F + S + N + S * 4 + N;
  let factTotal = 0;
  let factCitTotal = 0;
  let citTotal = 0;
  let famcTotal = 0;
  let famsTotal = 0;
  let partnerTotal = 0;
  let childTotal = 0;
  for (const p of g.persons.values()) {
    // per fact: tag, label, value, date, place, note; per FAMC: one pedigree string
    strCount +=
      3 +
      (p.birth ? 2 : 0) +
      (p.death ? 2 : 0) +
      p.facts.length * 6 +
      p.citations.length * 3 +
      p.childOfFamilies.length;
    factTotal += p.facts.length;
    citTotal += p.citations.length;
    for (const f of p.facts) {
      const n = f.citations?.length ?? 0;
      factCitTotal += n;
      strCount += n * 3;
    }
    famcTotal += p.childOfFamilies.length;
    famsTotal += p.spouseOfFamilies.length;
  }
  for (const f of g.families.values()) {
    if (f.marriage) strCount += 2;
    partnerTotal += f.partners.length;
    childTotal += f.children.length;
  }

  const personIndex = new Map<string, number>();
  const familyIndex = new Map<string, number>();

  const pieces: string[] = new Array(strCount);
  const strLens = new Uint32Array(strCount);
  let s = 0;
  const put = (str: string) => {
    pieces[s] = str;
    strLens[s] = str.length;
    s++;
  };

  const personFlags = new Uint8Array(P);
  const personYears = new Int32Array(2 * P);
  const factStarts = new Uint32Array(P + 1);
  const factCitStarts = new Uint32Array(factTotal + 1);
  const citStarts = new Uint32Array(P + 1);
  const famcStarts = new Uint32Array(P + 1);
  const famcRefs = new Uint32Array(famcTotal);
  const famsStarts = new Uint32Array(P + 1);
  const famsRefs = new Uint32Array(famsTotal);
  const familyFlags = new Uint8Array(F);
  const familyYears = new Int32Array(F);
  const partnerStarts = new Uint32Array(F + 1);
  const partnerRefs = new Uint32Array(partnerTotal);
  const childStarts = new Uint32Array(F + 1);
  const childRefs = new Uint32Array(childTotal);

  for (const id of g.persons.keys()) {
    personIndex.set(id, personIndex.size);
    put(id);
  }
  for (const id of g.families.keys()) {
    familyIndex.set(id, familyIndex.size);
    put(id);
  }
  for (const id of g.sources.keys()) put(id);
  for (const id of g.notes.keys()) put(id);

  const putCitation = (c: SourceCitation) => {
    put(c.sourceId ?? '');
    put(c.text ?? '');
    put(c.page ?? '');
  };

  // Pass 2: person details.
  let i = 0;
  let factCursor = 0;
  let factCitCursor = 0;
  let citCursor = 0;
  let famcCursor = 0;
  let famsCursor = 0;
  for (const p of g.persons.values()) {
    put(p.name);
    put(p.given);
    put(p.surname);
    const sexCode = p.sex === 'M' ? 0 : p.sex === 'F' ? 1 : 2;
    personFlags[i] = (p.birth ? 1 : 0) | (p.death ? 2 : 0) | (sexCode << 2);
    if (p.birth) {
      put(p.birth.date ?? '');
      put(p.birth.place ?? '');
      personYears[2 * i] = p.birth.year ?? 0;
    }
    if (p.death) {
      put(p.death.date ?? '');
      put(p.death.place ?? '');
      personYears[2 * i + 1] = p.death.year ?? 0;
    }
    for (const f of p.facts) {
      put(f.tag);
      put(f.label); // may come from a TYPE sub-record, so it is not derivable from the tag
      put(f.value ?? '');
      put(f.date ?? '');
      put(f.place ?? '');
      put(f.note ?? '');
      if (f.citations) for (const c of f.citations) putCitation(c);
      factCitCursor += f.citations?.length ?? 0;
      factCitStarts[++factCursor] = factCitCursor;
    }
    factStarts[i + 1] = factCursor;
    for (const c of p.citations) putCitation(c);
    citCursor += p.citations.length;
    citStarts[i + 1] = citCursor;
    for (const fid of p.childOfFamilies) {
      famcRefs[famcCursor++] = familyIndex.get(fid)!;
      put(p.pedigrees?.[fid] ?? '');
    }
    famcStarts[i + 1] = famcCursor;
    for (const fid of p.spouseOfFamilies) famsRefs[famsCursor++] = familyIndex.get(fid)!;
    famsStarts[i + 1] = famsCursor;
    i++;
    if (onProgress && i % 100000 === 0) onProgress(i / (P + F));
  }

  // Pass 3: family details.
  let j = 0;
  let partnerCursor = 0;
  let childCursor = 0;
  for (const f of g.families.values()) {
    familyFlags[j] = f.marriage ? 1 : 0;
    if (f.marriage) {
      put(f.marriage.date ?? '');
      put(f.marriage.place ?? '');
      familyYears[j] = f.marriage.year ?? 0;
    }
    for (const pid of f.partners) partnerRefs[partnerCursor++] = personIndex.get(pid)!;
    partnerStarts[j + 1] = partnerCursor;
    for (const pid of f.children) childRefs[childCursor++] = personIndex.get(pid)!;
    childStarts[j + 1] = childCursor;
    j++;
  }

  // Pass 4: source details.
  for (const src of g.sources.values()) {
    put(src.title ?? '');
    put(src.author ?? '');
    put(src.publisher ?? '');
    put(src.text ?? '');
  }
  for (const text of g.notes.values()) put(text);
  onProgress?.(1);

  const transfer: GraphTransfer = {
    personCount: P,
    familyCount: F,
    sourceCount: S,
    noteCount: N,
    text: pieces.join(''),
    strLens: strLens.buffer,
    personFlags: personFlags.buffer,
    personYears: personYears.buffer,
    factStarts: factStarts.buffer,
    factCitStarts: factCitStarts.buffer,
    citStarts: citStarts.buffer,
    famcStarts: famcStarts.buffer,
    famcRefs: famcRefs.buffer,
    famsStarts: famsStarts.buffer,
    famsRefs: famsRefs.buffer,
    familyFlags: familyFlags.buffer,
    familyYears: familyYears.buffer,
    partnerStarts: partnerStarts.buffer,
    partnerRefs: partnerRefs.buffer,
    childStarts: childStarts.buffer,
    childRefs: childRefs.buffer,
  };
  const buffers = [
    transfer.strLens,
    transfer.personFlags,
    transfer.personYears,
    transfer.factStarts,
    transfer.factCitStarts,
    transfer.citStarts,
    transfer.famcStarts,
    transfer.famcRefs,
    transfer.famsStarts,
    transfer.famsRefs,
    transfer.familyFlags,
    transfer.familyYears,
    transfer.partnerStarts,
    transfer.partnerRefs,
    transfer.childStarts,
    transfer.childRefs,
  ];
  return { transfer, buffers };
}

/** How many records to rebuild between yields to the event loop. */
const DECODE_CHUNK = 25000;

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Rebuild a Graph from its transfer form. Runs on the main thread, so it works
 * in slices and yields to the event loop between them — the UI keeps painting
 * and `onProgress` fractions arrive while a large graph materializes.
 */
export async function decodeGraph(
  t: GraphTransfer,
  onProgress?: (fraction: number) => void,
): Promise<Graph> {
  const P = t.personCount;
  const F = t.familyCount;
  const S = t.sourceCount;
  const N = t.noteCount;
  const text = t.text;
  const strLens = new Uint32Array(t.strLens);
  const personFlags = new Uint8Array(t.personFlags);
  const personYears = new Int32Array(t.personYears);
  const factStarts = new Uint32Array(t.factStarts);
  const factCitStarts = new Uint32Array(t.factCitStarts);
  const citStarts = new Uint32Array(t.citStarts);
  const famcStarts = new Uint32Array(t.famcStarts);
  const famcRefs = new Uint32Array(t.famcRefs);
  const famsStarts = new Uint32Array(t.famsStarts);
  const famsRefs = new Uint32Array(t.famsRefs);
  const familyFlags = new Uint8Array(t.familyFlags);
  const familyYears = new Int32Array(t.familyYears);
  const partnerStarts = new Uint32Array(t.partnerStarts);
  const partnerRefs = new Uint32Array(t.partnerRefs);
  const childStarts = new Uint32Array(t.childStarts);
  const childRefs = new Uint32Array(t.childRefs);

  let s = 0;
  let pos = 0;
  const nextStr = (): string => {
    const len = strLens[s++];
    if (len === 0) return '';
    const str = text.slice(pos, pos + len);
    pos += len;
    return str;
  };
  // '' round-trips to undefined for optional fields (the parser never emits
  // empty strings for them).
  const nextOpt = (): string | undefined => nextStr() || undefined;

  const personIds: string[] = new Array(P);
  for (let i = 0; i < P; i++) personIds[i] = nextStr();
  const familyIds: string[] = new Array(F);
  for (let j = 0; j < F; j++) familyIds[j] = nextStr();
  const sourceIds: string[] = new Array(S);
  for (let k = 0; k < S; k++) sourceIds[k] = nextStr();
  const noteIds: string[] = new Array(N);
  for (let k = 0; k < N; k++) noteIds[k] = nextStr();

  const nextCitation = (): SourceCitation => {
    const c: SourceCitation = {};
    const sourceId = nextOpt();
    const cText = nextOpt();
    const page = nextOpt();
    if (sourceId) c.sourceId = sourceId;
    if (cText) c.text = cText;
    if (page) c.page = page;
    return c;
  };

  const total = P + F;
  const persons = new Map<string, Person>();
  for (let i = 0; i < P; i++) {
    const name = nextStr();
    const given = nextStr();
    const surname = nextStr();
    const flags = personFlags[i];
    let birth: EventInfo | undefined;
    if (flags & 1) {
      birth = { date: nextOpt(), year: personYears[2 * i] || undefined, place: nextOpt() };
    }
    let death: EventInfo | undefined;
    if (flags & 2) {
      death = { date: nextOpt(), year: personYears[2 * i + 1] || undefined, place: nextOpt() };
    }
    const facts: Fact[] = [];
    for (let k = factStarts[i]; k < factStarts[i + 1]; k++) {
      const tag = nextStr();
      const fact: Fact = {
        tag,
        label: nextStr() || EVENT_LABELS[tag] || tag,
        value: nextOpt(),
        date: nextOpt(),
        place: nextOpt(),
      };
      const note = nextOpt();
      if (note) fact.note = note;
      const nCit = factCitStarts[k + 1] - factCitStarts[k];
      if (nCit > 0) {
        fact.citations = [];
        for (let c = 0; c < nCit; c++) fact.citations.push(nextCitation());
      }
      facts.push(fact);
    }
    const citations: SourceCitation[] = [];
    for (let k = citStarts[i]; k < citStarts[i + 1]; k++) citations.push(nextCitation());
    const childOfFamilies: string[] = [];
    let pedigrees: Record<string, string> | undefined;
    for (let k = famcStarts[i]; k < famcStarts[i + 1]; k++) {
      const fid = familyIds[famcRefs[k]];
      childOfFamilies.push(fid);
      const pedi = nextOpt();
      if (pedi) (pedigrees ??= {})[fid] = pedi;
    }
    const spouseOfFamilies: string[] = [];
    for (let k = famsStarts[i]; k < famsStarts[i + 1]; k++) spouseOfFamilies.push(familyIds[famsRefs[k]]);
    persons.set(personIds[i], {
      id: personIds[i],
      name,
      given,
      surname,
      sex: SEX_CODES[personFlags[i] >> 2] ?? 'U',
      birth,
      death,
      facts,
      citations,
      childOfFamilies,
      ...(pedigrees ? { pedigrees } : {}),
      spouseOfFamilies,
    });
    if ((i + 1) % DECODE_CHUNK === 0) {
      onProgress?.((i + 1) / total);
      await tick();
    }
  }

  const families = new Map<string, Family>();
  for (let j = 0; j < F; j++) {
    let marriage: EventInfo | undefined;
    if (familyFlags[j] & 1) {
      marriage = { date: nextOpt(), year: familyYears[j] || undefined, place: nextOpt() };
    }
    const partners: string[] = [];
    for (let k = partnerStarts[j]; k < partnerStarts[j + 1]; k++) partners.push(personIds[partnerRefs[k]]);
    const children: string[] = [];
    for (let k = childStarts[j]; k < childStarts[j + 1]; k++) children.push(personIds[childRefs[k]]);
    families.set(familyIds[j], { id: familyIds[j], partners, children, marriage });
    if ((P + j + 1) % DECODE_CHUNK === 0) {
      onProgress?.((P + j + 1) / total);
      await tick();
    }
  }

  const sources = new Map<string, Source>();
  for (let k = 0; k < S; k++) {
    const src: Source = { id: sourceIds[k] };
    const title = nextOpt();
    const author = nextOpt();
    const publisher = nextOpt();
    const sText = nextOpt();
    if (title) src.title = title;
    if (author) src.author = author;
    if (publisher) src.publisher = publisher;
    if (sText) src.text = sText;
    sources.set(src.id, src);
  }
  const notes = new Map<string, string>();
  for (let k = 0; k < N; k++) notes.set(noteIds[k], nextStr());

  onProgress?.(1);
  return { persons, families, sources, notes };
}
