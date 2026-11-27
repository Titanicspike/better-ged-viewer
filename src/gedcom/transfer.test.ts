import { describe, expect, it } from 'vitest';
import { parseGedcomBuffer } from './parse';
import { decodeGraph, encodeGraph } from './transfer';

const SAMPLE = [
  '0 HEAD',
  '1 GEDC',
  '2 VERS 5.5.1',
  '1 CHAR UTF-8',
  '0 @I1@ INDI',
  '1 NAME John /Smith/',
  '1 SEX M',
  '1 BIRT',
  '2 DATE 12 MAR 1745',
  '2 PLAC Springfield',
  '1 DEAT',
  '2 DATE 1801',
  '1 OCCU Blacksmith',
  '2 SOUR @S1@',
  '3 PAGE p. 4',
  '2 SOUR Family bible',
  '1 NOTE Likes long walks',
  '1 NOTE @N1@',
  '1 EVEN',
  '2 TYPE Arrival',
  '2 DATE 1961',
  '2 NOTE @N1@',
  '1 SOUR @S1@',
  '1 SOUR @S9@',
  '1 FAMS @F1@',
  '0 @I2@ INDI',
  '1 NAME Mary /Jones/',
  '1 SEX F',
  '1 FAMS @F1@',
  '0 @I3@ INDI',
  '1 NAME Peter /Smith/',
  '1 FAMC @F1@',
  '2 PEDI adopted',
  '0 @F1@ FAM',
  '1 HUSB @I1@',
  '1 WIFE @I2@',
  '1 CHIL @I3@',
  '1 MARR',
  '2 DATE 1770',
  '2 PLAC Springfield',
  '0 @S1@ SOUR',
  '1 TITL Parish register',
  '1 AUTH Rev. Brown',
  '0 @N1@ NOTE Shared note',
  '1 CONT second line',
  '0 TRLR',
].join('\r\n');

function toBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('graph transfer round-trip', () => {
  it('encode → decode reproduces the graph exactly', async () => {
    const graph = parseGedcomBuffer(toBuffer(SAMPLE));
    const { transfer } = encodeGraph(graph);
    const decoded = await decodeGraph(transfer);
    expect(decoded.persons.size).toBe(graph.persons.size);
    expect(decoded.families.size).toBe(graph.families.size);
    expect([...decoded.persons.keys()]).toEqual([...graph.persons.keys()]);
    for (const [id, p] of graph.persons) expect(decoded.persons.get(id)).toEqual(p);
    for (const [id, f] of graph.families) expect(decoded.families.get(id)).toEqual(f);
    expect(decoded.sources).toEqual(graph.sources);
    expect(decoded.notes).toEqual(graph.notes);
    expect(decoded.persons.get('@I3@')!.pedigrees).toEqual({ '@F1@': 'adopted' });
  });

  it('reports monotonically increasing decode progress ending at 1', async () => {
    const graph = parseGedcomBuffer(toBuffer(SAMPLE));
    const { transfer } = encodeGraph(graph);
    const fractions: number[] = [];
    await decodeGraph(transfer, (f) => fractions.push(f));
    expect(fractions.length).toBeGreaterThan(0);
    expect(fractions[fractions.length - 1]).toBe(1);
    for (let i = 1; i < fractions.length; i++) {
      expect(fractions[i]).toBeGreaterThanOrEqual(fractions[i - 1]);
    }
  });

  it('handles an empty graph', async () => {
    const empty = { persons: new Map(), families: new Map(), sources: new Map(), notes: new Map() };
    const { transfer } = encodeGraph(empty);
    const decoded = await decodeGraph(transfer);
    expect(decoded.persons.size).toBe(0);
    expect(decoded.families.size).toBe(0);
  });
});
