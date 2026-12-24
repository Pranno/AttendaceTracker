// How dates with a month NAME are written in college messages — shared by the
// deadline reader, the holiday reader (and mirrored in EmailDates.java for the
// background email check):
//   6 Jan · 6th January, 2027 · 6th of January · 6-Jan-2027 · 06/Jan/27 · Jan 6, 2027

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** A month name, short or long, forgiving common typos ("Janaury", "Decemebr")
 *  but not other words that merely start like one ("10 marks" is not 10 March). */
export const MONTH_WORD =
  '(?:jan[aury]*|feb[ruay]*|mar(?:ch|hc|c|rch)?|apr[il]*|may|june?|july?|aug[ust]*|sep[tembr]*|oct[ober]*|nov[embr]*|dec[embr]*)\\b'
const ORD = '(?:st|nd|rd|th)?'

/** day, month, 4-digit year, 2-digit year */
const DAY_FIRST = `\\b(\\d{1,2})${ORD}(?:\\s+of\\s+|\\s*[-/.]\\s*|\\s*)(${MONTH_WORD})(?:\\.?\\s*[-/.,'’]?\\s*(20\\d{2})\\b|[-/.'’](\\d{2})\\b(?!\\s*[:.]\\d|\\s*[ap]\\.?m))?`
/** month, day, year */
const MONTH_FIRST = `\\b(${MONTH_WORD})\\.?\\s*[-/]?\\s*(\\d{1,2})${ORD}\\b(?!\\s*:\\s*\\d)(?:\\s*[-/,]?\\s*(20\\d{2})\\b)?`

export interface NamedDate {
  d: number
  m: number
  y?: number
  /** position in the text */
  at: number
}

/** Every date written with a month name, in order of appearance. */
export function namedDates(text: string): NamedDate[] {
  const out: NamedDate[] = []
  const taken: [number, number][] = []
  const month = (s: string) => MONTHS.indexOf(s.toLowerCase().slice(0, 3)) + 1
  const add = (at: number, len: number, d: number, m: number, y?: number) => {
    // "5 Jan 10 am": "Jan 10" overlaps a date that was already read
    if (taken.some(([a, b]) => at < b && at + len > a)) return
    if (d < 1 || d > 31 || m < 1) return
    taken.push([at, at + len])
    out.push({ d, m, y, at })
  }
  for (const x of text.matchAll(new RegExp(DAY_FIRST, 'gi'))) {
    add(x.index ?? 0, x[0].length, Number(x[1]), month(x[2]), x[3] ? Number(x[3]) : x[4] ? 2000 + Number(x[4]) : undefined)
  }
  for (const x of text.matchAll(new RegExp(MONTH_FIRST, 'gi'))) {
    add(x.index ?? 0, x[0].length, Number(x[2]), month(x[1]), x[3] ? Number(x[3]) : undefined)
  }
  return out.sort((a, b) => a.at - b.at)
}

/** The text without its month-name dates (for titles). */
export function stripNamedDates(text: string): string {
  return text.replace(new RegExp(DAY_FIRST, 'gi'), '').replace(new RegExp(MONTH_FIRST, 'gi'), '')
}
