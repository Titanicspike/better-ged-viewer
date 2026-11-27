import { describe, expect, it } from 'vitest';
import { exportGedcomSubset, keptFamilyIds } from './gedcomExport';
import { parseGedcomBuffer } from '../gedcom/parse';

const FILE = [
  '0 HEAD',
  '1 SOUR TestApp',
  '1 SUBM @U1@',
  '1 GEDC',
  '2 VERS 5.5.1',
  '2 FORM LINEAGE-LINKED',
  '1 CHAR ANSI',
  '1 FILE family.ged',
  '0 @U1@ SUBM',
  '1 NAME Researcher',
  // grandparents
  '0 @I1@ INDI',
  '1 NAME John /Smith/',
  '1 SEX M',
  '1 _CUSTOM something the viewer ignores',
  '1 OBJE @O1@',
  '1 FAMS @F1@',
  '0 @I2@ INDI',
  '1 NAME Mary /Jones/',
  '1 SEX F',
  '1 FAMS @F1@',
  // their children
  '0 @I3@ INDI',
  '1 NAME Peter /Smith/',
  '1 SEX M',
  '1 BIRT',
  '2 DATE 1 JAN 1800',
  '2 SOUR @S1@',
  '3 PAGE p. 4',
  '1 NOTE @N1@',
  '1 ASSO @I5@',
  '2 RELA Godfather',
  '1 FAMC @F1@',
  '2 PEDI birth',
  '1 FAMS @F2@',
  '0 @I4@ INDI',
  '1 NAME Anne /Smith/',
  '1 SEX F',
  '1 FAMC @F1@',
  // Peter's wife and son
  '0 @I5@ INDI',
  '1 NAME Ruth /Brown/',
  '1 SEX F',
  '1 FAMS @F2@',
  '0 @I6@ INDI',
  '1 NAME Paul /Smith/',
  '1 SEX M',
  '1 FAMC @F2@',
  '0 @F1@ FAM',
  '1 HUSB @I1@',
  '1 WIFE @I2@',
  '1 CHIL @I3@',
  '1 CHIL @I4@',
  '1 MARR',
  '2 DATE 1795',
  '0 @F2@ FAM',
  '1 HUSB @I3@',
  '1 WIFE @I5@',
  '1 CHIL @I6@',
  '1 MARR',
  '2 DATE 1825',
  '2 NOTE A long marriage note that',
  '3 CONC  continues here',
  '0 @S1@ SOUR',
  '1 TITL Parish register',
  '1 REPO @R1@',
  '0 @S2@ SOUR',
  '1 TITL Unused source',
  '0 @R1@ REPO',
  '1 NAME County archive',
  '0 @N1@ NOTE Peter was a miller.',
  '0 @O1@ OBJE',
  '1 FILE john.jpg',
  '0 _PLAC_DEFN',
  '1 PLAC Springfield',
  '0 TRLR',
  '',
].join('\n');

const recordIds = (text: string, tag: string) =>
  [...text.matchAll(new RegExp(`^0 (@[^@]+@) ${tag}\\b`, 'gm'))].map((m) => m[1]);

describe('exportGedcomSubset', () => {
  it('copies included people verbatim, with everything the parser ignores', () => {
    const res = exportGedcomSubset(FILE, new Set(['@I1@', '@I2@', '@I3@']));
    expect(res.text).toContain('1 _CUSTOM something the viewer ignores');
    expect(res.text).toContain('2 SOUR @S1@\n3 PAGE p. 4');
    expect(res.text).toContain('1 FAMC @F1@\n2 PEDI birth');
    expect(recordIds(res.text, 'INDI')).toEqual(['@I1@', '@I2@', '@I3@']);
    expect(res.people).toBe(3);
  });

  it('keeps referenced sources, notes, media, repositories and submitters only', () => {
    const res = exportGedcomSubset(FILE, new Set(['@I1@', '@I2@', '@I3@']));
    expect(recordIds(res.text, 'SOUR')).toEqual(['@S1@']);
    expect(recordIds(res.text, 'REPO')).toEqual(['@R1@']);
    expect(recordIds(res.text, 'NOTE')).toEqual(['@N1@']);
    expect(recordIds(res.text, 'OBJE')).toEqual(['@O1@']);
    expect(recordIds(res.text, 'SUBM')).toEqual(['@U1@']);
    expect(res.otherRecords).toEqual({ SUBM: 1, SOUR: 1, REPO: 1, NOTE: 1, OBJE: 1 });

    const none = exportGedcomSubset(FILE, new Set(['@I4@']));
    expect(recordIds(none.text, 'SOUR')).toEqual([]);
    expect(recordIds(none.text, 'OBJE')).toEqual([]);
  });

  it('removes links to people and families outside the export', () => {
    const res = exportGedcomSubset(FILE, new Set(['@I1@', '@I2@', '@I3@']));
    // F2 keeps Peter's marriage, minus his wife and son
    expect(recordIds(res.text, 'FAM')).toEqual(['@F1@', '@F2@']);
    expect(res.text).not.toMatch(/@I4@|@I5@|@I6@/);
    expect(res.text).not.toContain('RELA Godfather'); // ASSO subtree went with its link
    expect(res.text).toContain('0 @F2@ FAM\n1 HUSB @I3@\n1 MARR\n2 DATE 1825\n2 NOTE A long marriage note that\n3 CONC  continues here');
    expect(res.removedLinks).toBe(4); // I3: ASSO; F1: CHIL I4; F2: WIFE I5, CHIL I6
  });

  it('drops a family that would hold a single child and nobody else', () => {
    const res = exportGedcomSubset(FILE, new Set(['@I6@']));
    expect(recordIds(res.text, 'FAM')).toEqual([]);
    expect(res.text).not.toContain('FAMC');
    // two siblings keep their shared family even without parents
    const sibs = exportGedcomSubset(FILE, new Set(['@I3@', '@I4@']));
    expect(sibs.text).toContain('0 @F1@ FAM\n1 CHIL @I3@\n1 CHIL @I4@\n1 MARR');
  });

  it('rewrites the header charset and file name and ends with a trailer', () => {
    const res = exportGedcomSubset(FILE, new Set(['@I1@']), { fileName: 'subset.ged' });
    expect(res.text.startsWith('0 HEAD\n1 SOUR TestApp')).toBe(true);
    expect(res.text).toContain('1 CHAR UTF-8');
    expect(res.text).toContain('1 FILE subset.ged');
    expect(res.text).toContain('0 _PLAC_DEFN\n1 PLAC Springfield');
    expect(res.text.endsWith('0 TRLR\n')).toBe(true);
    expect(res.text.match(/0 TRLR/g)).toHaveLength(1);
  });

  it('keeps CRLF line endings', () => {
    const res = exportGedcomSubset(FILE.replace(/\n/g, '\r\n'), new Set(['@I1@']));
    expect(res.text).toContain('0 HEAD\r\n');
    expect(res.text.endsWith('0 TRLR\r\n')).toBe(true);
  });

  it('round-trips through the parser with the same people and links', () => {
    const ids = new Set(['@I1@', '@I2@', '@I3@', '@I5@', '@I6@']);
    const res = exportGedcomSubset(FILE, ids);
    const g = parseGedcomBuffer(new TextEncoder().encode(res.text).buffer);
    expect([...g.persons.keys()].sort()).toEqual([...ids].sort());
    expect(g.families.get('@F1@')!.children).toEqual(['@I3@']);
    expect(g.families.get('@F2@')!.children).toEqual(['@I6@']);
    expect(g.persons.get('@I3@')!.spouseOfFamilies).toEqual(['@F2@']);

    const original = parseGedcomBuffer(new TextEncoder().encode(FILE).buffer);
    expect(keptFamilyIds(original, ids).sort()).toEqual(recordIds(res.text, 'FAM').sort());
  });
});
