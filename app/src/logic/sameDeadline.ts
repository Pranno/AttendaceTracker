// Is this deadline already in the list? The same notice arrives on WhatsApp,
// by email and again as a "Reminder: …", and "extended to 5 Feb" is a new date
// for an old deadline. Each used to become a deadline of its own, with its own
// eight reminders.
//
// Careful on purpose: only titles that are equal apart from filler words match
// ("Assignment 1" ≠ "Assignment 2", "DBMS lab exam" ≠ "DBMS exam").

import type { AppData, DateStr, Deadline } from '../data/model'

/** The message moves a date rather than announcing one. */
export const CHANGE_RE = /\b(?:extended|extension|postponed|preponed|rescheduled|re-?scheduled|revised|shifted|pushed|new (?:date|deadline))\b/i

const FILLER = new Set(
  ('reminder reminders gentle kind kindly last date dates day please note important urgent attention notice regarding reg re fwd ' +
    'the a an of for to on in at by before till until from and your all dear students student is are was has have been be will shall ' +
    'submission submissions submit submitted submitting due deadline deadlines complete completed upload ' +
    'extended extension postponed preponed rescheduled revised shifted pushed changed new updated update now').split(' '),
)

const words = (t: string) => t.toLowerCase().replace(/[’']s\b/g, '').split(/[^a-z0-9]+/).filter(Boolean)
const stem = (w: string) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)

function keyOf(title: string, subjectNames: Set<string>): string {
  return [...new Set(words(title).map(stem).filter((w) => !FILLER.has(w) && !subjectNames.has(w)))].sort().join(' ')
}

export interface Candidate {
  title: string
  dueDate: DateStr
  time?: string
  subjectId?: string
  /** the text it was read from */
  source?: string
}
export interface Match {
  deadline: Deadline
  /** 'same': already in the list · 'moved': the text says the date changed ·
   *  'other-date': same name on another day (a weekly report?) */
  kind: 'same' | 'moved' | 'other-date'
}

export function findSameDeadline(data: Pick<AppData, 'deadlines' | 'subjects'>, c: Candidate, exceptId?: string): Match | null {
  const names = (id?: string) => {
    const s = data.subjects.find((x) => x.id === id)
    return s ? [s.shortName, s.fullName, ...s.nicknames] : []
  }
  const hits: Deadline[] = []
  for (const d of data.deadlines) {
    if (d.id === exceptId) continue
    if (d.subjectId && c.subjectId && d.subjectId !== c.subjectId) continue
    // the subject's own name says nothing once both are known to be that subject
    const known = d.subjectId && d.subjectId === c.subjectId
    const strip = new Set(known ? names(d.subjectId).flatMap(words).map(stem) : [])
    const a = keyOf(d.title, strip)
    if (a !== keyOf(c.title, strip)) continue
    if (a === '' && !(known && d.dueDate === c.dueDate)) continue // nothing but filler: too vague
    hits.push(d)
  }
  const same = hits.find((d) => d.dueDate === c.dueDate)
  if (same) return { deadline: same, kind: 'same' }
  // the one still open, latest date first
  const open = hits.filter((d) => !d.done).sort((a, b) => b.dueDate.localeCompare(a.dueDate))[0]
  if (!open) return null
  return { deadline: open, kind: CHANGE_RE.test(c.source ?? c.title) ? 'moved' : 'other-date' }
}
