import type { EventInfo, Fact, Family, Graph, ParseSummary, Person, Sex, Source, SourceCitation } from '../types';
import { displayName } from './names';

/**
 * A raw GEDCOM tree node (tag / pointer / value / children). The streaming
 * parser below builds these one record at a time so the whole file never has
 * to exist as a tree (or even as a string) in memory at once.
 */
interface RawNode {
  tag: string | null;
  pointer: string | null;
  value: string | null;
  children: RawNode[];
}

export const EVENT_LABELS: Record<string, string> = {
  BIRT: 'Birth',
  DEAT: 'Death',
  BURI: 'Burial',
  CREM: 'Cremation',
  BAPM: 'Baptism',
  CHR: 'Christening',
  CONF: 'Confirmation',
  ADOP: 'Adoption',
  IMMI: 'Immigration',
  EMIG: 'Emigration',
  NATU: 'Naturalization',
  CENS: 'Census',
  GRAD: 'Graduation',
  RETI: 'Retirement',
  EVEN: 'Event',
  OCCU: 'Occupation',
  RESI: 'Residence',
  EDUC: 'Education',
  RELI: 'Religion',
  TITL: 'Title',
  NOTE: 'Note',
  DSCR: 'Description',
  MARR: 'Marriage',
  DIV: 'Divorce',
};

/** Extract a plausible year from a GEDCOM date string. */
export function yearFromDate(date: string | undefined | null): number | undefined {
  if (!date) return undefined;
  const m = date.match(/\d{3,4}/);
  if (!m) return undefined;
  const y = parseInt(m[0], 10);
  return y >= 100 && y <= 3000 ? y : undefined;
}

function child(node: RawNode, tag: string): RawNode | undefined {
  return node.children.find((c) => c.tag === tag);
}

function childValue(node: RawNode, tag: string): string | undefined {
  return child(node, tag)?.value ?? undefined;
}

function eventInfo(node: RawNode): EventInfo {
  const date = childValue(node, 'DATE');
  return {
    date,
    year: yearFromDate(date),
    place: childValue(node, 'PLAC'),
  };
}

function parseName(indi: RawNode): { name: string; given: string; surname: string } {
  const nameNode = child(indi, 'NAME');
  const raw = nameNode?.value ?? '';
  let given = '';
  let surname = '';
  const m = raw.match(/^([^/]*)(?:\/([^/]*)\/)?\s*(.*)$/);
  if (m) {
    given = (m[1] ?? '').trim();
    surname = (m[2] ?? '').trim();
    if (m[3]?.trim()) given = `${given} ${m[3].trim()}`.trim();
  } else {
    given = raw.trim();
  }
  // GIVN / SURN sub-records win when present
  if (nameNode) {
    given = childValue(nameNode, 'GIVN') ?? given;
    surname = childValue(nameNode, 'SURN') ?? surname;
  }
  const name = displayName(given, surname) || '(unknown)';
  return { name, given, surname };
}

/** Citations (SOUR sub-records) directly under `node`; undefined when there are none. */
function citationsOf(node: RawNode): SourceCitation[] | undefined {
  let out: SourceCitation[] | undefined;
  for (const c of node.children) {
    if (c.tag !== 'SOUR') continue;
    const cit: SourceCitation = {};
    const v = c.value?.trim();
    if (v && v.startsWith('@') && v.endsWith('@')) cit.sourceId = v;
    else if (v) cit.text = v;
    const page = childValue(c, 'PAGE');
    if (page) cit.page = page;
    (out ??= []).push(cit);
  }
  return out;
}

function parseSource(node: RawNode): Source {
  const src: Source = { id: node.pointer ?? '' };
  const title = childValue(node, 'TITL') ?? childValue(node, 'ABBR');
  if (title) src.title = title;
  const author = childValue(node, 'AUTH');
  if (author) src.author = author;
  const publisher = childValue(node, 'PUBL');
  if (publisher) src.publisher = publisher;
  const text = childValue(node, 'TEXT');
  if (text) src.text = text;
  return src;
}

function parseIndividual(node: RawNode): Person {
  const { name, given, surname } = parseName(node);
  const sexRaw = (childValue(node, 'SEX') ?? 'U').toUpperCase();
  const sex: Sex = sexRaw === 'M' || sexRaw === 'F' ? sexRaw : 'U';

  let birth: EventInfo | undefined;
  let death: EventInfo | undefined;
  const facts: Fact[] = [];

  for (const c of node.children) {
    const tag = c.tag ?? '';
    if (tag === 'BIRT') birth = eventInfo(c);
    else if (tag === 'DEAT') death = eventInfo(c);
    if (EVENT_LABELS[tag]) {
      // A custom event/fact is labelled by its TYPE ("Arrival"), not "Event".
      const type = tag === 'EVEN' || tag === 'FACT' ? childValue(c, 'TYPE') : undefined;
      const fact: Fact = {
        tag,
        label: type?.trim() || EVENT_LABELS[tag],
        value: c.value ?? undefined,
        date: childValue(c, 'DATE'),
        place: childValue(c, 'PLAC'),
      };
      const citations = citationsOf(c);
      if (citations) fact.citations = citations;
      if (tag !== 'NOTE') {
        const note = childValue(c, 'NOTE');
        if (note) fact.note = note;
      }
      facts.push(fact);
    }
  }

  const childOfFamilies: string[] = [];
  let pedigrees: Record<string, string> | undefined;
  for (const c of node.children) {
    if (c.tag !== 'FAMC' || !c.value) continue;
    childOfFamilies.push(c.value);
    const pedi = childValue(c, 'PEDI');
    if (pedi) (pedigrees ??= {})[c.value] = pedi;
  }

  return {
    id: node.pointer ?? '',
    name,
    given,
    surname,
    sex,
    birth,
    death,
    facts,
    citations: citationsOf(node) ?? [],
    childOfFamilies,
    ...(pedigrees ? { pedigrees } : {}),
    spouseOfFamilies: node.children.filter((c) => c.tag === 'FAMS' && c.value).map((c) => c.value as string),
  };
}

function parseFamily(node: RawNode): Family {
  const partners: string[] = [];
  const children: string[] = [];
  let marriage: EventInfo | undefined;
  for (const c of node.children) {
    if ((c.tag === 'HUSB' || c.tag === 'WIFE') && c.value) partners.push(c.value);
    else if (c.tag === 'CHIL' && c.value) children.push(c.value);
    else if (c.tag === 'MARR') marriage = eventInfo(c);
  }
  return { id: node.pointer ?? '', partners, children, marriage };
}

/**
 * Reports parsing progress: a human-readable stage plus an overall fraction in
 * [0, 1], or null while progress cannot be measured (indeterminate).
 */
export type ParseProgress = (stage: string, progress: number | null) => void;

// Fraction of the overall progress scale spent reading records; the remainder
// covers cross-link cleanup.
const PARSE_SPAN = 0.9;

/**
 * Pick a TextDecoder encoding for the file. GEDCOM headers are ASCII-compatible
 * in every encoding we handle, so when there is no BOM we sniff the CHAR line.
 */
export function detectEncoding(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  let head = '';
  for (let i = 0; i < bytes.length && i < 2048; i++) head += String.fromCharCode(bytes[i]);
  const m = head.match(/\d\s+CHAR\s+([^\r\n]+)/);
  const charset = m ? m[1].trim().toUpperCase() : '';
  if (charset.includes('ANSI') || charset.includes('1252')) return 'windows-1252';
  // ANSEL has no native decoder; windows-1252 keeps ASCII intact and only
  // garbles the rare combining diacritics.
  if (charset.includes('ANSEL')) return 'windows-1252';
  if (charset.includes('MAC')) return 'macintosh';
  return 'utf-8';
}

interface LineParts {
  level: number;
  pointer: string | null;
  tag: string;
  value: string | null;
}

/** Split one GEDCOM line: `LEVEL [@XREF@] TAG [VALUE]`. Returns null for junk lines. */
function splitLine(line: string): LineParts | null {
  const sp1 = line.indexOf(' ');
  const levelStr = sp1 === -1 ? line : line.slice(0, sp1);
  const level = +levelStr;
  if (!Number.isInteger(level) || level < 0 || levelStr.length === 0) return null;
  let rest = sp1 === -1 ? '' : line.slice(sp1 + 1);

  let pointer: string | null = null;
  if (rest.charCodeAt(0) === 64 /* @ */) {
    const close = rest.indexOf('@', 1);
    if (close === -1) return null;
    pointer = rest.slice(0, close + 1);
    rest = rest.slice(close + 2);
  }

  const sp2 = rest.indexOf(' ');
  const tag = sp2 === -1 ? rest : rest.slice(0, sp2);
  if (!tag) return null;
  const value = sp2 === -1 ? null : rest.slice(sp2 + 1);
  return { level, pointer, tag, value: value === '' ? null : value };
}

/**
 * Incremental record builder: feed lines in file order, and each completed
 * level-0 INDI/FAM record is converted and stored immediately so its raw tree
 * can be garbage-collected. Records of any other type are skipped without
 * building nodes at all.
 */
class RecordAssembler {
  readonly persons = new Map<string, Person>();
  readonly families = new Map<string, Family>();
  readonly sources = new Map<string, Source>();
  readonly notes = new Map<string, string>();
  private root: RawNode | null = null;
  private stack: RawNode[] = [];
  private skipping = false;
  private sawFirstRecord = false;

  pushLine(line: string): void {
    const parts = splitLine(line);
    if (!parts) return;
    const { level, pointer, tag, value } = parts;

    if (level === 0) {
      this.flush();
      if (!this.sawFirstRecord) {
        this.sawFirstRecord = true;
        if (tag !== 'HEAD') throw new Error('Not a GEDCOM file (it does not start with "0 HEAD")');
      }
      this.skipping = !((tag === 'INDI' || tag === 'FAM' || tag === 'SOUR' || tag === 'NOTE') && pointer);
      if (!this.skipping) {
        this.root = { tag, pointer, value, children: [] };
        this.stack.length = 0;
        this.stack[0] = this.root;
      }
      return;
    }
    if (this.skipping || !this.root) return;

    // Inline continuation lines into their parent's value.
    if (tag === 'CONC' || tag === 'CONT') {
      const target = this.stack[level - 1];
      if (target) target.value = (target.value ?? '') + (tag === 'CONT' ? '\n' : '') + (value ?? '');
      return;
    }

    const parent = this.stack[level - 1];
    if (!parent) return; // malformed nesting; drop the line like read-gedcom's lenient mode
    const node: RawNode = { tag, pointer, value, children: [] };
    parent.children.push(node);
    this.stack[level] = node;
    this.stack.length = level + 1;
  }

  flush(): void {
    const rec = this.root;
    this.root = null;
    if (!rec || !rec.pointer) return;
    if (rec.tag === 'INDI') this.persons.set(rec.pointer, parseIndividual(rec));
    else if (rec.tag === 'FAM') this.families.set(rec.pointer, parseFamily(rec));
    else if (rec.tag === 'SOUR') this.sources.set(rec.pointer, parseSource(rec));
    else if (rec.tag === 'NOTE') this.notes.set(rec.pointer, rec.value ?? '');
  }
}

/** Drop dangling references so traversal code never has to null-check both sides. */
function linkGraph(
  persons: Map<string, Person>,
  families: Map<string, Family>,
  sources: Map<string, Source>,
  notes: Map<string, string>,
  onProgress?: ParseProgress,
): Graph {
  // A citation pointing at a missing SOUR record keeps only its own text/page,
  // and is dropped altogether if nothing is left.
  const unlink = (cits: SourceCitation[]): SourceCitation[] => {
    for (const c of cits) if (c.sourceId && !sources.has(c.sourceId)) delete c.sourceId;
    return cits.filter((c) => c.sourceId || c.text || c.page);
  };
  onProgress?.('Linking records…', PARSE_SPAN);
  let i = 0;
  const total = persons.size + families.size || 1;
  for (const p of persons.values()) {
    if (onProgress && i++ % 50000 === 0) {
      onProgress('Linking records…', PARSE_SPAN + (1 - PARSE_SPAN) * (i / total));
    }
    p.childOfFamilies = p.childOfFamilies.filter((f) => families.has(f));
    if (p.pedigrees) {
      for (const fid of Object.keys(p.pedigrees)) if (!families.has(fid)) delete p.pedigrees[fid];
      if (Object.keys(p.pedigrees).length === 0) delete p.pedigrees;
    }
    p.spouseOfFamilies = p.spouseOfFamilies.filter((f) => families.has(f));
    p.citations = unlink(p.citations);
    for (const f of p.facts) {
      if (!f.citations) continue;
      f.citations = unlink(f.citations);
      if (f.citations.length === 0) delete f.citations;
    }
  }
  for (const f of families.values()) {
    if (onProgress && i++ % 50000 === 0) {
      onProgress('Linking records…', PARSE_SPAN + (1 - PARSE_SPAN) * (i / total));
    }
    f.partners = f.partners.filter((p) => persons.has(p));
    f.children = f.children.filter((p) => persons.has(p));
  }
  return { persons, families, sources, notes };
}

/**
 * Build the graph model from raw GEDCOM record nodes. Exposed separately so
 * tests can drive it with hand-built trees if needed.
 */
export function buildGraph(records: RawNode[], onProgress?: ParseProgress): Graph {
  const persons = new Map<string, Person>();
  const families = new Map<string, Family>();
  const sources = new Map<string, Source>();
  const notes = new Map<string, string>();
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (onProgress && i % 2000 === 0) {
      onProgress('Building graph…', PARSE_SPAN * (i / records.length));
    }
    if (rec.tag === 'INDI' && rec.pointer) persons.set(rec.pointer, parseIndividual(rec));
    else if (rec.tag === 'FAM' && rec.pointer) families.set(rec.pointer, parseFamily(rec));
    else if (rec.tag === 'SOUR' && rec.pointer) sources.set(rec.pointer, parseSource(rec));
    else if (rec.tag === 'NOTE' && rec.pointer) notes.set(rec.pointer, rec.value ?? '');
  }
  return linkGraph(persons, families, sources, notes, onProgress);
}

// Decode/parse this many bytes between progress reports.
const CHUNK_SIZE = 1 << 20;

/**
 * Parse a GEDCOM file (5.5.1 or 7.0) from an ArrayBuffer into our graph model.
 *
 * Streams the buffer through TextDecoder in chunks: the file is never held as
 * one giant string and only the current record's tree exists at a time, which
 * keeps memory flat and progress honest even for multi-hundred-MB files.
 */
export function parseGedcomBuffer(buffer: ArrayBuffer, onProgress?: ParseProgress): Graph {
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder(detectEncoding(bytes));
  const assembler = new RecordAssembler();

  let carry = '';
  for (let offset = 0; offset < bytes.length || offset === 0; offset += CHUNK_SIZE) {
    const isLast = offset + CHUNK_SIZE >= bytes.length;
    const text = carry + decoder.decode(bytes.subarray(offset, offset + CHUNK_SIZE), { stream: !isLast });
    const lines = text.split(/\r\n|\r|\n/);
    carry = lines.pop() ?? '';
    for (const line of lines) {
      if (line) assembler.pushLine(line);
    }
    onProgress?.('Parsing records…', PARSE_SPAN * Math.min(1, (offset + CHUNK_SIZE) / bytes.length));
  }
  if (carry) assembler.pushLine(carry);
  assembler.flush();

  if (assembler.persons.size === 0 && assembler.families.size === 0) {
    throw new Error('No individuals or families found in this GEDCOM file');
  }
  return linkGraph(assembler.persons, assembler.families, assembler.sources, assembler.notes, onProgress);
}

export function summarize(graph: Graph, fileName: string, parseMs: number): ParseSummary {
  let minYear: number | undefined;
  let maxYear: number | undefined;
  for (const p of graph.persons.values()) {
    for (const y of [p.birth?.year, p.death?.year]) {
      if (y === undefined) continue;
      if (minYear === undefined || y < minYear) minYear = y;
      if (maxYear === undefined || y > maxYear) maxYear = y;
    }
  }
  return {
    people: graph.persons.size,
    families: graph.families.size,
    minYear,
    maxYear,
    fileName,
    parseMs,
  };
}
