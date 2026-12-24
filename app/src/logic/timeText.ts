// Clock times in college messages: "5 pm", "5.30 PM", "17:00", "1700 hrs",
// "10-12 noon", "10 am to 5 pm", "before midnight". Mirrored in EmailDates.java
// for the background email check — keep the two (and their tests) in step.

interface Found {
  at: number
  end: number
  /** minutes since midnight; `to` for a range */
  from: number
  to?: number
}

const T = '(\\d{1,2})(?:\\s?[:.]\\s?([0-5]\\d))?'
const MER = '(a\\.?m\\b\\.?|p\\.?m\\b\\.?|noon\\b|midnight\\b)'
const RANGE = `(?<![\\d./:-])${T}\\s*${MER}?\\s*(?:-|–|—|to|till|until|and)\\s*${T}\\s*${MER}?(?![\\d/:])`
const SINGLE = `(?<![\\d./:])${T}\\s*${MER}`
const HOURS24 = `(?<![\\d./:-])([01]?\\d|2[0-3]):([0-5]\\d)(?![\\d:])|\\b([01]\\d|2[0-3])([0-5]\\d)\\s*(?:hrs?|hours)\\b`
const WORDS = "\\b(noon|midnight|end of (?:the )?day|eod)\\b|\\b(\\d{1,2})\\s*o['’]?\\s?clock\\b"

/** hour + "am"/"pm"/… → minutes since midnight, or null if it isn't a time */
function mins(h: number, m: number, mer?: string): number | null {
  const k = mer?.[0]?.toLowerCase()
  if (m > 59) return null
  if (mer && /^midnight/i.test(mer)) return h === 12 ? 23 * 60 + 59 : null
  if (mer && /^noon/i.test(mer)) return h === 12 ? 12 * 60 + m : null
  if (k === 'a' || k === 'p') {
    if (h < 1 || h > 12) return h <= 23 && h > 12 && k === 'p' ? h * 60 + m : null // "17:00 pm"
    return ((h % 12) + (k === 'p' ? 12 : 0)) * 60 + m
  }
  if (h > 23) return null
  // no am/pm: nothing at college is due between 1 and 7 in the morning
  return (h >= 1 && h <= 6 ? h + 12 : h) * 60 + m
}

function findTimes(line: string): Found[] {
  const out: Found[] = []
  const add = (f: Found) => {
    if (!out.some((x) => f.at < x.end && f.end > x.at)) out.push(f)
  }
  for (const x of line.matchAll(new RegExp(RANGE, 'gi'))) {
    const [h1, m1, h2, m2] = [x[1], x[2] ?? '0', x[4], x[5] ?? '0'].map(Number)
    const [mer1, mer2] = [x[3], x[6]]
    // "units 1-5" has neither am/pm nor minutes; "06.01 - 08.01" are dates
    const looksLikeTime = mer1 || mer2 || (x[2] && x[5] && (/:/.test(x[0]) || [m1, m2].every((m) => m % 15 === 0)))
    if (!looksLikeTime) continue
    const to = mins(h2, m2, mer2)
    if (to === null) continue
    let from = mins(h1, m1, mer1)
    if (!mer1 && mer2) {
      // "2-4 pm" → 2 pm, "10-12 noon" and "10-1 pm" → 10 am
      const same = /^p/i.test(mer2) ? mins(h1, m1, 'pm') : mins(h1, m1, 'am')
      from = same !== null && same <= to ? same : mins(h1, m1, 'am')
    }
    if (from === null) continue
    const at = x.index ?? 0
    add({ at, end: at + x[0].trimEnd().length, from, to })
  }
  for (const x of line.matchAll(new RegExp(SINGLE, 'gi'))) {
    const v = mins(Number(x[1]), Number(x[2] ?? 0), x[3])
    if (v !== null) add({ at: x.index ?? 0, end: (x.index ?? 0) + x[0].length, from: v })
  }
  for (const x of line.matchAll(new RegExp(HOURS24, 'gi'))) {
    const v = x[1] !== undefined ? mins(Number(x[1]), Number(x[2])) : Number(x[3]) * 60 + Number(x[4])
    if (v !== null) add({ at: x.index ?? 0, end: (x.index ?? 0) + x[0].length, from: v })
  }
  for (const x of line.matchAll(new RegExp(WORDS, 'gi'))) {
    const v = x[2] ? mins(Number(x[2]), 0) : /^noon/i.test(x[1]) ? 12 * 60 : 23 * 60 + 59
    if (v !== null) add({ at: x.index ?? 0, end: (x.index ?? 0) + x[0].length, from: v })
  }
  return out.sort((a, b) => a.at - b.at)
}

const LAST_MOMENT = /\b(?:by|before|till|until|up ?to|latest|closes?(?: at)?|ends?(?: at)?)\W*$/i
/** Something handed in: of "10 am to 5 pm" the END counts. An exam starts at 10. */
const HAND_IN = /submi|upload|regist|\bforms?\b|\bfees?\b|\bpay|\bapply|enrol|\bfill|collect|hand ?in/i

/** The time something on this line is due, "HH:MM", or undefined if none is written. */
export function readTime(line: string): string | undefined {
  const all = findTimes(line)
  if (all.length === 0) return undefined
  const last = all.find((f) => LAST_MOMENT.test(line.slice(0, f.at)))
  const f = last ?? all[0]
  const v = f.to !== undefined && (last || HAND_IN.test(line)) ? f.to : f.from
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`
}

export const mentionsTime = (text: string): boolean => text.split(/\r?\n/).some((l) => findTimes(l).length > 0)

/** The line without its times (for titles). */
export function stripTimes(line: string): string {
  let out = line
  for (const f of findTimes(line).reverse()) {
    const before = out.slice(0, f.at).replace(/\s*\b(?:at|by|before|till|until|up ?to|from|between|timings?|time)\s*[:\-–]?\s*$/i, '')
    out = `${before} ${out.slice(f.end)}`
  }
  return out
}
