import { describe, expect, it } from 'vitest';
import { parseGedcomDate } from './dates';

describe('parseGedcomDate', () => {
  it('normalizes plain dates in the forms files actually use', () => {
    expect(parseGedcomDate('12 FEB 1900')).toMatchObject({ text: '12 Feb 1900', short: '1900', year: 1900, ok: true });
    expect(parseGedcomDate('12 February 1900').text).toBe('12 Feb 1900');
    expect(parseGedcomDate('12 feb 1900').text).toBe('12 Feb 1900');
    expect(parseGedcomDate('1 SEPT 1900').text).toBe('1 Sep 1900');
    expect(parseGedcomDate('February 1900').text).toBe('Feb 1900');
    expect(parseGedcomDate('1900').text).toBe('1900');
    expect(parseGedcomDate('1900-02-12').text).toBe('12 Feb 1900');
    expect(parseGedcomDate('1900-02').text).toBe('Feb 1900');
    expect(parseGedcomDate('  05  Dec   1750 ').text).toBe('5 Dec 1750');
  });

  it('writes qualifiers out in words, with a compact form for headers', () => {
    expect(parseGedcomDate('ABT 1875')).toMatchObject({ text: 'about 1875', short: 'abt. 1875', year: 1875 });
    expect(parseGedcomDate('about 1875').text).toBe('about 1875');
    expect(parseGedcomDate('BEF 1988')).toMatchObject({ text: 'before 1988', short: 'bef. 1988' });
    expect(parseGedcomDate('after 2015')).toMatchObject({ text: 'after 2015', short: 'aft. 2015' });
    expect(parseGedcomDate('EST 1900')).toMatchObject({ text: 'estimated 1900', short: 'est. 1900' });
    expect(parseGedcomDate('CAL 12 MAR 1900')).toMatchObject({ text: 'calculated 12 Mar 1900', short: 'cal. 1900' });
    expect(parseGedcomDate('BET 2018 AND 2024')).toMatchObject({
      text: 'between 2018 and 2024',
      short: '2018/2024',
      year: 2018,
    });
    expect(parseGedcomDate('FROM 1990 TO 5 MAY 1995').text).toBe('from 1990 to 5 May 1995');
    expect(parseGedcomDate('FROM 1990')).toMatchObject({ text: 'from 1990', short: 'from 1990' });
    expect(parseGedcomDate('INT 1900 (aged 40 in 1940)').text).toBe('interpreted 1900 (aged 40 in 1940)');
  });

  it('keeps dual years and BC', () => {
    expect(parseGedcomDate('12 MAR 1750/51')).toMatchObject({ text: '12 Mar 1750/51', year: 1750 });
    expect(parseGedcomDate('500 BC')).toMatchObject({ text: '500 BC', year: -500 });
  });

  it('passes unrecognized values through and says so', () => {
    for (const raw of ['中國', 'unknown', '32 FEB 1900', '12 1900', 'Sometime in 1900', '@#DHEBREW@ 5 TSH 5700']) {
      expect(parseGedcomDate(raw), raw).toEqual({ text: raw, short: '', ok: false });
    }
    expect(parseGedcomDate('')).toEqual({ text: '', short: '', ok: false });
    expect(parseGedcomDate(undefined).ok).toBe(false);
  });

  it('reads Chinese-language dates, including Republic of China years', () => {
    expect(parseGedcomDate('大約1923年')).toMatchObject({ text: 'about 1923', short: 'abt. 1923', year: 1923 });
    expect(parseGedcomDate('1971年2月6日').text).toBe('6 Feb 1971');
    expect(parseGedcomDate('民國六十年二月六日下午四時')).toMatchObject({ text: '6 Feb 1971', year: 1971 });
    expect(parseGedcomDate('民國一百零二年').year).toBe(2013);
    expect(parseGedcomDate('二〇二四年').year).toBe(2024);
    expect(parseGedcomDate('約2000年').text).toBe('about 2000');
  });

  it('accepts the Gregorian calendar escape', () => {
    expect(parseGedcomDate('@#DGREGORIAN@ 1 JAN 1900').text).toBe('1 Jan 1900');
  });
});
