import { describe, expect, it } from 'vitest';
import { parseGedcomBuffer, summarize, yearFromDate } from './parse';

const SAMPLE = [
  '0 HEAD',
  '1 GEDC',
  '2 VERS 5.5.1',
  '2 FORM LINEAGE-LINKED',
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
  '1 FAMS @F1@',
  '0 @I2@ INDI',
  '1 NAME Mary /Jones/',
  '1 SEX F',
  '1 BIRT',
  '2 DATE ABT 1750',
  '1 FAMS @F1@',
  '0 @I3@ INDI',
  '1 NAME Peter /Smith/',
  '1 SEX M',
  '1 FAMC @F1@',
  '1 FAMS @F9@',
  '0 @F1@ FAM',
  '1 HUSB @I1@',
  '1 WIFE @I2@',
  '1 CHIL @I3@',
  '1 MARR',
  '2 DATE 1770',
  '0 TRLR',
].join('\r\n');

function toBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('parseGedcomBuffer', () => {
  const graph = parseGedcomBuffer(toBuffer(SAMPLE));

  it('parses individuals with names, sex and events', () => {
    expect(graph.persons.size).toBe(3);
    const john = graph.persons.get('@I1@')!;
    expect(john.given).toBe('John');
    expect(john.surname).toBe('Smith');
    expect(john.name).toBe('John Smith');
    expect(john.sex).toBe('M');
    expect(john.birth?.year).toBe(1745);
    expect(john.birth?.place).toBe('Springfield');
    expect(john.death?.year).toBe(1801);
    expect(john.facts.some((f) => f.tag === 'OCCU' && f.value === 'Blacksmith')).toBe(true);
  });

  it('parses families and cross-links', () => {
    expect(graph.families.size).toBe(1);
    const fam = graph.families.get('@F1@')!;
    expect(fam.partners).toEqual(['@I1@', '@I2@']);
    expect(fam.children).toEqual(['@I3@']);
    expect(graph.persons.get('@I3@')!.childOfFamilies).toEqual(['@F1@']);
    expect(graph.persons.get('@I1@')!.spouseOfFamilies).toEqual(['@F1@']);
  });

  it('writes Chinese names surname-first', () => {
    const text = [
      '0 HEAD',
      '1 CHAR UTF-8',
      '0 @I1@ INDI',
      '1 NAME 小明 /王/',
      '0 @I2@ INDI',
      '1 NAME 美玲 /李/',
      '2 GIVN 美玲',
      '2 SURN 李',
      '0 @I3@ INDI',
      '1 NAME Ming /Wang/',
      '0 TRLR',
    ].join('\n');
    const g = parseGedcomBuffer(toBuffer(text));
    expect(g.persons.get('@I1@')!.name).toBe('王小明');
    expect(g.persons.get('@I2@')!.name).toBe('李美玲');
    expect(g.persons.get('@I3@')!.name).toBe('Ming Wang');
  });

  it('parses source records and citations', () => {
    const text = [
      '0 HEAD',
      '1 CHAR UTF-8',
      '0 @I1@ INDI',
      '1 NAME John /Smith/',
      '1 BIRT',
      '2 DATE 1745',
      '2 SOUR @S1@',
      '3 PAGE p. 4',
      '2 SOUR Family bible',
      '1 SOUR @S1@',
      '1 SOUR @S9@',
      '0 @S1@ SOUR',
      '1 TITL Parish register',
      '1 AUTH Rev. Brown',
      '1 PUBL Springfield 1900',
      '1 TEXT Baptised in spring',
      '0 TRLR',
    ].join('\n');
    const g = parseGedcomBuffer(toBuffer(text));
    expect([...g.sources.keys()]).toEqual(['@S1@']);
    expect(g.sources.get('@S1@')).toEqual({
      id: '@S1@',
      title: 'Parish register',
      author: 'Rev. Brown',
      publisher: 'Springfield 1900',
      text: 'Baptised in spring',
    });
    const john = g.persons.get('@I1@')!;
    const birt = john.facts.find((f) => f.tag === 'BIRT')!;
    expect(birt.citations).toEqual([{ sourceId: '@S1@', page: 'p. 4' }, { text: 'Family bible' }]);
    // the citation of the missing @S9@ record is dropped
    expect(john.citations).toEqual([{ sourceId: '@S1@' }]);
  });

  it('keeps shared notes, event types, event notes and pedigree links', () => {
    const text = [
      '0 HEAD',
      '1 CHAR UTF-8',
      '0 @I1@ INDI',
      '1 NAME John /Smith/',
      '1 EVEN',
      '2 TYPE Arrival',
      '2 DATE 1961',
      '2 NOTE @N1@',
      '1 EVEN',
      '2 DATE 1962',
      '1 NOTE @N1@',
      '1 NOTE inline text',
      '1 FAMC @F1@',
      '2 PEDI adopted',
      '1 FAMC @F2@',
      '1 FAMC @F9@',
      '2 PEDI birth',
      '0 @F1@ FAM',
      '1 CHIL @I1@',
      '0 @F2@ FAM',
      '1 CHIL @I1@',
      '0 @N1@ NOTE First line',
      '1 CONT second line',
      '0 TRLR',
    ].join('\n');
    const g = parseGedcomBuffer(toBuffer(text));
    expect(g.notes.get('@N1@')).toBe('First line\nsecond line');
    const john = g.persons.get('@I1@')!;
    expect(john.facts.map((f) => f.label)).toEqual(['Arrival', 'Event', 'Note', 'Note']);
    expect(john.facts[0].note).toBe('@N1@');
    expect(john.facts[2].value).toBe('@N1@');
    expect(john.facts[2].note).toBeUndefined();
    expect(john.childOfFamilies).toEqual(['@F1@', '@F2@']);
    expect(john.pedigrees).toEqual({ '@F1@': 'adopted' }); // @F9@ is dangling
  });

  it('drops dangling family references', () => {
    // @I3@ points to @F9@ which does not exist
    expect(graph.persons.get('@I3@')!.spouseOfFamilies).toEqual([]);
  });

  it('extracts fuzzy years', () => {
    expect(graph.persons.get('@I2@')!.birth?.year).toBe(1750);
    expect(yearFromDate('BET 1800 AND 1810')).toBe(1800);
    expect(yearFromDate('unknown')).toBeUndefined();
    expect(yearFromDate(undefined)).toBeUndefined();
  });

  it('summarizes counts and date range', () => {
    const s = summarize(graph, 'test.ged', 5);
    expect(s.people).toBe(3);
    expect(s.families).toBe(1);
    expect(s.minYear).toBe(1745);
    expect(s.maxYear).toBe(1801);
  });
});
