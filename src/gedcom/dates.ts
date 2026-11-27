/**
 * GEDCOM date normalization.
 *
 * Files in the wild mix "ABT 1875", "about 1875", "12 FEB 1900", "12 February
 * 1900" and "1900-02-12". Everything understood is rewritten in one form —
 * "about 1875", "12 Feb 1900", "between 2018 and 2024" — so a reader (human
 * or model) never has to decode the file's own conventions. Anything not
 * understood is passed through verbatim with `ok: false` so callers can flag
 * it instead of silently treating it as a date.
 */
export interface GedcomDate {
  /** Normalized long form, or the raw value when not understood. */
  text: string;
  /**
   * Compact form for headers and lifespans: "1875", "abt. 1875", "bef. 1988",
   * "2018/2024" (a range). Empty when the date has no usable year.
   */
  short: string;
  /** First year in the date, when understood. */
  year?: number;
  /** Whether the raw value matched a known GEDCOM date form. */
  ok: boolean;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_INDEX = new Map<string, number>();
for (let i = 0; i < MONTHS.length; i++) MONTH_INDEX.set(MONTHS[i].toLowerCase(), i);
MONTH_INDEX.set('sept', 8);
for (const [full, i] of [
  ['january', 0],
  ['february', 1],
  ['march', 2],
  ['april', 3],
  ['june', 5],
  ['july', 6],
  ['august', 7],
  ['september', 8],
  ['october', 9],
  ['november', 10],
  ['december', 11],
] as const) {
  MONTH_INDEX.set(full, i);
}

interface SimpleDate {
  text: string;
  year: number;
}

/** "[day] [month] year", "month year", "year", "year-mm-dd", with optional BC and dual year (1750/51). */
function parseSimple(s: string): SimpleDate | null {
  const t = s.trim();
  if (!t) return null;

  const iso = t.match(/^(\d{3,4})-(\d{1,2})(?:-(\d{1,2}))?$/);
  if (iso) {
    const year = +iso[1];
    const m = +iso[2] - 1;
    const d = iso[3] ? +iso[3] : undefined;
    if (m < 0 || m > 11 || (d !== undefined && (d < 1 || d > 31))) return null;
    return { text: [d, MONTHS[m], year].filter((x) => x !== undefined).join(' '), year };
  }

  const m = t.match(/^(?:(\d{1,2})\s+)?(?:([A-Za-z]+)\.?\s+)?(\d{3,4})(\/\d{1,2})?(\s*B\.?C\.?E?\.?)?$/i);
  if (!m) return null;
  const day = m[1] ? +m[1] : undefined;
  const monthName = m[2]?.toLowerCase();
  const month = monthName !== undefined ? MONTH_INDEX.get(monthName) : undefined;
  if (monthName !== undefined && month === undefined) return null;
  if (day !== undefined && (day < 1 || day > 31 || month === undefined)) return null;
  const year = +m[3];
  const yearText = m[3] + (m[4] ?? '') + (m[5] ? ' BC' : '');
  const parts: string[] = [];
  if (day !== undefined) parts.push(String(day));
  if (month !== undefined) parts.push(MONTHS[month]);
  parts.push(yearText);
  return { text: parts.join(' '), year: m[5] ? -year : year };
}

const QUALIFIERS: Record<string, { long: string; short: string }> = {
  abt: { long: 'about', short: 'abt.' },
  about: { long: 'about', short: 'abt.' },
  circa: { long: 'about', short: 'abt.' },
  ca: { long: 'about', short: 'abt.' },
  c: { long: 'about', short: 'abt.' },
  cal: { long: 'calculated', short: 'cal.' },
  calculated: { long: 'calculated', short: 'cal.' },
  est: { long: 'estimated', short: 'est.' },
  estimated: { long: 'estimated', short: 'est.' },
  bef: { long: 'before', short: 'bef.' },
  before: { long: 'before', short: 'bef.' },
  aft: { long: 'after', short: 'aft.' },
  after: { long: 'after', short: 'aft.' },
  int: { long: 'interpreted', short: 'int.' },
  interpreted: { long: 'interpreted', short: 'int.' },
};

function unknown(raw: string): GedcomDate {
  return { text: raw, short: '', ok: false };
}

const CN_DIGITS: Record<string, number> = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** Chinese numerals up to 999 ("六十" = 60, "一百二十三" = 123, "二〇二四" = 2024), or Arabic digits. */
function chineseNumber(s: string): number | undefined {
  if (/^\d+$/.test(s)) return +s;
  if (!s) return undefined;
  // Digit-by-digit form ("二〇二四", "六〇").
  if ([...s].every((ch) => ch in CN_DIGITS)) return +[...s].map((ch) => CN_DIGITS[ch]).join('');
  let total = 0;
  let current = 0;
  for (const ch of s) {
    if (ch in CN_DIGITS) current = CN_DIGITS[ch];
    else if (ch === '十') {
      total += (current || 1) * 10;
      current = 0;
    } else if (ch === '百') {
      total += (current || 1) * 100;
      current = 0;
    } else return undefined;
  }
  return total + current;
}

/**
 * Chinese-language dates: "大約1923年" (about 1923), "1971年2月6日",
 * "民國六十年二月六日" (Republic of China year 60 = 1971). Anything after the
 * day, such as a time of day, is ignored.
 */
function parseChinese(s: string): GedcomDate | null {
  const m = s.match(/^(大約|約|大概)?\s*(民國|民国)?\s*([\d〇零一二三四五六七八九十百]+)\s*年(?:\s*([\d〇零一二三四五六七八九十]+)\s*月)?(?:\s*([\d〇零一二三四五六七八九十]+)\s*日)?/u);
  if (!m) return null;
  let year = chineseNumber(m[3]);
  if (year === undefined) return null;
  if (m[2]) year += 1911;
  const month = m[4] ? chineseNumber(m[4]) : undefined;
  const day = m[5] ? chineseNumber(m[5]) : undefined;
  if (month !== undefined && (month < 1 || month > 12)) return null;
  if (day !== undefined && (day < 1 || day > 31 || month === undefined)) return null;
  const parts: string[] = [];
  if (day !== undefined) parts.push(String(day));
  if (month !== undefined) parts.push(MONTHS[month - 1]);
  parts.push(String(year));
  const about = Boolean(m[1]);
  const text = (about ? 'about ' : '') + parts.join(' ');
  return { text, short: (about ? 'abt. ' : '') + year, year, ok: true };
}

export function parseGedcomDate(raw: string | undefined | null): GedcomDate {
  if (!raw) return { text: '', short: '', ok: false };
  let s = raw.trim().replace(/\s+/g, ' ');
  const cn = parseChinese(s);
  if (cn) return cn;
  // Calendar escape: only the Gregorian one is understood.
  const esc = s.match(/^@#D([A-Z ]+)@\s*(.*)$/i);
  if (esc) {
    if (esc[1].trim().toUpperCase() !== 'GREGORIAN') return unknown(raw);
    s = esc[2];
  }
  // Optional interpretation phrase: "INT 1900 (from age at census)".
  let phrase = '';
  const ph = s.match(/^(.*?)\s*\((.*)\)$/);
  if (ph) {
    s = ph[1];
    phrase = ph[2].trim();
  }

  // Ranges and periods.
  const between = s.match(/^(?:BET|BETWEEN)\s+(.+?)\s+(?:AND|-)\s+(.+)$/i);
  if (between) {
    const a = parseSimple(between[1]);
    const b = parseSimple(between[2]);
    if (!a || !b) return unknown(raw);
    return { text: `between ${a.text} and ${b.text}`, short: `${a.year}/${b.year}`, year: a.year, ok: true };
  }
  const period = s.match(/^FROM\s+(.+?)\s+TO\s+(.+)$/i);
  if (period) {
    const a = parseSimple(period[1]);
    const b = parseSimple(period[2]);
    if (!a || !b) return unknown(raw);
    return { text: `from ${a.text} to ${b.text}`, short: `${a.year}/${b.year}`, year: a.year, ok: true };
  }
  const oneSided = s.match(/^(FROM|TO)\s+(.+)$/i);
  if (oneSided) {
    const a = parseSimple(oneSided[2]);
    if (!a) return unknown(raw);
    const word = oneSided[1].toLowerCase();
    return { text: `${word} ${a.text}`, short: `${word} ${a.year}`, year: a.year, ok: true };
  }

  // Qualified single date.
  const q = s.match(/^([A-Za-z]+)\.?\s+(.+)$/);
  if (q && QUALIFIERS[q[1].toLowerCase()]) {
    const qual = QUALIFIERS[q[1].toLowerCase()];
    const a = parseSimple(q[2]);
    if (!a) return unknown(raw);
    const suffix = phrase ? ` (${phrase})` : '';
    return { text: `${qual.long} ${a.text}${suffix}`, short: `${qual.short} ${a.year}`, year: a.year, ok: true };
  }

  const a = parseSimple(s);
  if (!a) return unknown(raw);
  const suffix = phrase ? ` (${phrase})` : '';
  return { text: a.text + suffix, short: String(a.year), year: a.year, ok: true };
}
