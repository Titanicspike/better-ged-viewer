import { describe, expect, it } from 'vitest';
import { displayName, initialsOf, isEastAsianName } from './names';

describe('displayName', () => {
  it('writes Western names given-first with a space', () => {
    expect(displayName('John', 'Smith')).toBe('John Smith');
    expect(displayName('John', '')).toBe('John');
    expect(displayName('', 'Smith')).toBe('Smith');
    expect(displayName('', '')).toBe('');
  });

  it('writes Chinese names surname-first with no space', () => {
    expect(displayName('小明', '王')).toBe('王小明');
    expect(displayName('', '王')).toBe('王');
    expect(displayName('小明', '')).toBe('小明');
  });

  it('applies the same order to Japanese and Korean names', () => {
    expect(displayName('太郎', '山田')).toBe('山田太郎');
    expect(displayName('さくら', '佐藤')).toBe('佐藤さくら');
    expect(displayName('철수', '김')).toBe('김철수');
  });

  it('treats a name as East Asian if either part is', () => {
    expect(isEastAsianName('Ming', '王')).toBe(true);
    expect(isEastAsianName('小明', 'Wang')).toBe(true);
    expect(isEastAsianName('Ming', 'Wang')).toBe(false);
    expect(displayName('Ming', '王')).toBe('王Ming');
  });
});

describe('initialsOf', () => {
  it('upper-cases Western initials', () => {
    expect(initialsOf('john', 'smith')).toBe('JS');
    expect(initialsOf(undefined, undefined)).toBe('?');
  });

  it('uses surname then given character for East Asian names', () => {
    expect(initialsOf('小明', '王')).toBe('王小');
    expect(initialsOf('', '王')).toBe('王');
  });
});
