import type { Graph } from '../types';
import { detectEncoding } from '../gedcom/parse';

/**
 * GEDCOM subset export: write a new GEDCOM file holding only a chosen set of
 * people.
 *
 * The export works on the original file's text, not on the parsed graph, so
 * nothing the parser ignores is lost: every included person's INDI record is
 * copied line for line (custom tags, CONC/CONT, notes, media, LDS ordinances,
 * everything). The only edits are removals of links that would otherwise
 * dangle:
 *
 * - a family is kept when at least one of its partners is included (it carries
 *   that person's marriage, divorce, etc.) or at least two of its children are
 *   (it is what makes them siblings);
 * - inside kept records, any line pointing at an excluded person or a dropped
 *   family (FAMC, FAMS, HUSB, WIFE, CHIL, ASSO, ALIA…) is removed together with
 *   its sub-lines;
 * - every other record (SOUR, NOTE, OBJE, REPO, SUBM, …) is kept when anything
 *   kept refers to it, directly or through another kept record;
 * - the header is kept, with CHAR set to UTF-8 because that is what is written;
 *   top-level records without an xref (custom definitions some programs write)
 *   are kept as they are.
 */

interface Line {
  level: number;
  tag: string;
  /** Pointer value (`@X1@`) when the whole value is a cross-reference. */
  ref: string | null;
  raw: string;
}

interface RecordBlock {
  tag: string;
  xref: string | null;
  lines: Line[];
}

export interface GedcomExportOptions {
  /** File name written into HEAD.FILE when the header has one. */
  fileName?: string;
}

export interface GedcomExportResult {
  text: string;
  people: number;
  families: number;
  /** Count of other kept records by tag (SOUR, NOTE, OBJE, …). */
  otherRecords: Record<string, number>;
  /** Links to people or families outside the export that were removed. */
  removedLinks: number;
}

const POINTER = /^@[^@#\s][^@]*@$/;

function parseLine(raw: string): Line {
  const m = raw.match(/^\s*(\d+)\s+(?:(@[^@]+@)\s+)?(\S+)(?: (.*))?$/);
  if (!m) return { level: Number.MAX_SAFE_INTEGER, tag: '', ref: null, raw };
  const value = m[4]?.trim();
  return { level: +m[1], tag: m[3], ref: value && POINTER.test(value) ? value : null, raw };
}

function splitRecords(text: string): RecordBlock[] {
  const out: RecordBlock[] = [];
  let cur: RecordBlock | null = null;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    if (!raw.trim()) continue;
    const line = parseLine(raw);
    if (line.level === 0) {
      const m = raw.match(/^\s*0\s+(@[^@]+@)\s+(\S+)/);
      cur = m ? { tag: m[2], xref: m[1], lines: [line] } : { tag: line.tag, xref: null, lines: [line] };
      out.push(cur);
    } else if (cur) {
      // Unparseable lines get the maximum level, so they stay with (and are
      // dropped with) the line above them.
      cur.lines.push(line);
    }
  }
  return out;
}

/** Remove lines that point into `excluded`, with all their sub-lines. */
function prune(lines: Line[], excluded: Set<string>): { lines: Line[]; removed: number } {
  const out: Line[] = [];
  let removed = 0;
  let skipBelow = -1;
  for (const l of lines) {
    if (skipBelow >= 0) {
      if (l.level > skipBelow) continue;
      skipBelow = -1;
    }
    if (l.level > 0 && l.ref && excluded.has(l.ref)) {
      skipBelow = l.level;
      removed++;
      continue;
    }
    out.push(l);
  }
  return { lines: out, removed };
}

function keepFamily(includedPartners: number, includedChildren: number): boolean {
  return includedPartners >= 1 || includedChildren >= 2;
}

/** Families the export keeps for `ids`, computed from the parsed graph (for previews). */
export function keptFamilyIds(g: Graph, ids: Set<string>): string[] {
  const out: string[] = [];
  for (const f of g.families.values()) {
    const partners = f.partners.filter((p) => ids.has(p)).length;
    const children = f.children.filter((c) => ids.has(c)).length;
    if (keepFamily(partners, children)) out.push(f.id);
  }
  return out;
}

/** Export the people in `personIds` from GEDCOM `text` as a new GEDCOM file. */
export function exportGedcomSubset(
  text: string,
  personIds: Set<string>,
  opts: GedcomExportOptions = {},
): GedcomExportResult {
  const records = splitRecords(text);
  const eol = /\r\n/.test(text.slice(0, 4096)) ? '\r\n' : '\n';

  const byXref = new Map<string, RecordBlock>();
  for (const r of records) if (r.xref) byXref.set(r.xref, r);

  // Decide families from their raw member links.
  const keptFams = new Set<string>();
  for (const r of records) {
    if (r.tag !== 'FAM' || !r.xref) continue;
    let partners = 0;
    let children = 0;
    for (const l of r.lines) {
      if (l.level !== 1 || !l.ref || !personIds.has(l.ref)) continue;
      if (l.tag === 'HUSB' || l.tag === 'WIFE') partners++;
      else if (l.tag === 'CHIL') children++;
    }
    if (keepFamily(partners, children)) keptFams.add(r.xref);
  }

  const excluded = new Set<string>();
  for (const r of records) {
    if (!r.xref) continue;
    if ((r.tag === 'INDI' && !personIds.has(r.xref)) || (r.tag === 'FAM' && !keptFams.has(r.xref))) {
      excluded.add(r.xref);
    }
  }

  // Seed with the header, kept people and families, and xref-less records;
  // then pull in whatever they refer to.
  const kept = new Map<RecordBlock, Line[]>();
  let removedLinks = 0;
  const queue: RecordBlock[] = [];
  const keep = (r: RecordBlock) => {
    if (kept.has(r)) return;
    const { lines, removed } = prune(r.lines, excluded);
    removedLinks += removed;
    kept.set(r, lines);
    queue.push(r);
  };
  for (const r of records) {
    if (r.tag === 'TRLR') continue;
    if (!r.xref || (r.tag === 'INDI' && personIds.has(r.xref)) || (r.tag === 'FAM' && keptFams.has(r.xref))) {
      keep(r);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    for (const l of kept.get(queue[i])!) {
      if (!l.ref || excluded.has(l.ref)) continue;
      const target = byXref.get(l.ref);
      if (target) keep(target);
    }
  }

  // Write in the original order, header first and trailer last.
  const parts: string[] = [];
  let people = 0;
  let families = 0;
  const otherRecords: Record<string, number> = {};
  const headers = records.filter((r) => r.tag === 'HEAD');
  for (const r of [...headers, ...records.filter((r) => r.tag !== 'HEAD')]) {
    const lines = kept.get(r);
    if (!lines) continue;
    if (r.tag === 'HEAD') {
      parts.push(...rewriteHeader(lines, opts));
      continue;
    }
    if (r.tag === 'INDI' && r.xref) people++;
    else if (r.tag === 'FAM' && r.xref) families++;
    else if (r.xref) otherRecords[r.tag] = (otherRecords[r.tag] ?? 0) + 1;
    for (const l of lines) parts.push(l.raw);
  }
  if (headers.length === 0) parts.unshift('0 HEAD', '1 GEDC', '2 VERS 5.5.1', '2 FORM LINEAGE-LINKED', '1 CHAR UTF-8');
  parts.push('0 TRLR');

  return { text: parts.join(eol) + eol, people, families, otherRecords, removedLinks };
}

function rewriteHeader(lines: Line[], opts: GedcomExportOptions): string[] {
  return lines.map((l) => {
    const indent = l.raw.match(/^\s*/)![0];
    if (l.level === 1 && l.tag === 'CHAR') return `${indent}1 CHAR UTF-8`;
    if (l.level === 1 && l.tag === 'FILE' && opts.fileName) return `${indent}1 FILE ${opts.fileName}`;
    return l.raw;
  });
}

/** Decode the original file bytes (any encoding the parser accepts) and export. */
export function exportGedcomSubsetFromBuffer(
  buffer: ArrayBuffer,
  personIds: Set<string>,
  opts: GedcomExportOptions = {},
): GedcomExportResult {
  const bytes = new Uint8Array(buffer);
  const text = new TextDecoder(detectEncoding(bytes)).decode(bytes);
  return exportGedcomSubset(text, personIds, opts);
}
