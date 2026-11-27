export type Sex = 'M' | 'F' | 'U';

export interface EventInfo {
  /** Raw GEDCOM date string, e.g. "12 MAR 1745" or "ABT 1800" */
  date?: string;
  /** Best-effort extracted year */
  year?: number;
  place?: string;
}

/** A citation of a source, attached to a person or to one of their facts. */
export interface SourceCitation {
  /** Id of a SOUR record (`@S1@`) when the citation points to one. */
  sourceId?: string;
  /** Free text for an inline citation that has no record. */
  text?: string;
  /** Where in the source (GEDCOM PAGE). */
  page?: string;
}

/** A top-level SOUR record. */
export interface Source {
  id: string;
  title?: string;
  author?: string;
  publisher?: string;
  /** Free text (TEXT) when present. */
  text?: string;
}

export interface Fact {
  tag: string;
  label: string;
  value?: string;
  date?: string;
  place?: string;
  citations?: SourceCitation[];
  /** NOTE under the event: inline text, or a pointer (`@N1@`) into `Graph.notes`. */
  note?: string;
}

export interface Person {
  id: string;
  name: string;
  given: string;
  surname: string;
  sex: Sex;
  birth?: EventInfo;
  death?: EventInfo;
  facts: Fact[];
  /** Citations attached directly to the person rather than to one fact. */
  citations: SourceCitation[];
  /** FAMC — families this person is a child of */
  childOfFamilies: string[];
  /** PEDI per child-of family id ("birth", "adopted", "foster", "sealing"), only when the file records one. */
  pedigrees?: Record<string, string>;
  /** FAMS — families this person is a partner in */
  spouseOfFamilies: string[];
}

export interface Family {
  id: string;
  partners: string[];
  children: string[];
  marriage?: EventInfo;
}

export interface Graph {
  persons: Map<string, Person>;
  families: Map<string, Family>;
  sources: Map<string, Source>;
  /** Shared NOTE records by id, referenced from facts as `@N1@` pointers. */
  notes: Map<string, string>;
}

export interface ParseSummary {
  people: number;
  families: number;
  minYear?: number;
  maxYear?: number;
  fileName?: string;
  parseMs: number;
}

import type { GraphTransfer } from './gedcom/transfer';

export type WorkerRequest = { buffer: ArrayBuffer; fileName: string };

export type WorkerResponse =
  | { type: 'progress'; stage: string; progress: number | null }
  | { type: 'done'; graph: GraphTransfer; summary: ParseSummary; focusId: string | null }
  | { type: 'error'; message: string };
