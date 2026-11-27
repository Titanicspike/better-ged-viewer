/**
 * Name display rules shared by the parser, the renderer and the exporters.
 *
 * Chinese names (and Japanese and Korean, which follow the same convention)
 * are written surname first with no space between the parts: 王小明, not
 * "小明 王". A name counts as East Asian when either part contains Han,
 * kana or Hangul characters.
 */

const EAST_ASIAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function isEastAsianName(given: string, surname: string): boolean {
  return EAST_ASIAN.test(given) || EAST_ASIAN.test(surname);
}

/** Full display name in the order the name's own culture uses. */
export function displayName(given: string, surname: string): string {
  const g = given.trim();
  const s = surname.trim();
  if (isEastAsianName(g, s)) return s + g;
  return [g, s].filter(Boolean).join(' ');
}

/** Two-character avatar text: initials for Western names, surname-first characters for East Asian ones. */
export function initialsOf(given?: string, surname?: string): string {
  const g = given?.trim() ?? '';
  const s = surname?.trim() ?? '';
  if (isEastAsianName(g, s)) return (s[0] ?? '') + (g[0] ?? '') || '?';
  return ((g[0] ?? '') + (s[0] ?? '')).toUpperCase() || '?';
}
