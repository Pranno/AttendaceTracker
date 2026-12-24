// Deadline reading with a choice of reader (Settings → Smart import):
//  • Standard — the offline rule-based reader in deadlines.ts
//  • Smart    — Gemini reads the message like a person would
// Smart falls back to Standard (and says so) when it can't run: no key, no
// internet, free limit reached… so pasting a message never just fails.
// Emails are sent to Gemini in ONE batch request, so checking 25 emails
// costs one request of the free tier, not 25.

import type { AppSettings, DateStr } from '../data/model'
import { addDays } from './dates'
import { extractDeadlines, type ExtractedDeadline, type SubjectRef } from './deadlines'
import { hasGeminiKey, readPartsAsJson, readTextAsJson, type Part } from './gemini'
import { extractHolidays, type ExtractedHoliday } from './holidays'
import { categorize } from './deadlineCategory'
import { mentionsTime } from './timeText'

export type DeadlineReader = 'standard' | 'smart'

export function deadlineReaderOf(settings: Pick<AppSettings, 'deadlineReader'>): DeadlineReader {
  return settings.deadlineReader !== 'standard' && hasGeminiKey() ? 'smart' : 'standard'
}
/** Emails are always read by Gemini once there is a key; the Standard reader is
 *  only the stand-in while Gemini can't be used (limit reached, no internet). */
export const emailReader = (): DeadlineReader => (hasGeminiKey() ? 'smart' : 'standard')

const ITEM_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Short task title, e.g. "WAD lab file submission"' },
    dueDate: { type: 'string', description: 'Due date as YYYY-MM-DD' },
    dueTime: { type: 'string', description: 'Time it is due as 24-hour HH:MM, ONLY if the message states one, else empty' },
    yearPrinted: { type: 'boolean', description: 'true if the message states the year of the due date' },
    subject: { type: 'string', description: 'Short name of the matching subject from the list, or empty' },
    sourceLine: { type: 'string', description: 'The sentence of the message that states this deadline' },
    urls: { type: 'array', items: { type: 'string' }, description: 'Links in the message that belong to this task' },
    category: {
      type: 'string',
      enum: ['exam', 'submission', 'form', 'event', 'other'],
      description:
        "exam = exams/tests/quizzes/vivas/hall tickets; submission = assignments, lab files, projects, reports, presentations; form = the college's own official forms, registrations and fee payments (exam form, course/elective registration, college fees); event = the college's own events and festivals (fest, annual day, convocation, orientation); other = everything else, e.g. scholarships, internships, jobs, outside competitions/hackathons, webinars, promotions — even if a form has to be filled or the college forwarded it",
    },
  },
  required: ['title', 'dueDate', 'sourceLine'],
}

const HOLIDAY_SCHEMA = {
  type: 'object',
  properties: {
    label: { type: 'string', description: 'Short name, e.g. "Diwali vacation" or "Guru Nanak Jayanti"; "Holiday" if no reason is given' },
    startDate: { type: 'string', description: 'First day off, YYYY-MM-DD' },
    endDate: { type: 'string', description: 'Last day off, YYYY-MM-DD (same as startDate for one day)' },
    yearPrinted: { type: 'boolean' },
    sourceLine: { type: 'string' },
  },
  required: ['label', 'startDate', 'endDate', 'sourceLine'],
}

const HOLIDAY_RULES = `
Also list HOLIDAYS separately: days when the college is closed or there are no lectures for everyone (holiday, vacation, break, "college will remain closed", "no lectures", classes suspended). Give the first and last day off. A holiday is NOT a deadline — never put it in the deadlines list. Exam days are not holidays.`

interface RawHoliday { label?: string; startDate?: string; endDate?: string; yearPrinted?: boolean; sourceLine?: string }

/** Validate Gemini's holidays into the Standard reader's shape. */
export function toHolidays(items: RawHoliday[] | undefined, today: DateStr): ExtractedHoliday[] {
  const out: ExtractedHoliday[] = []
  const real = (v: string | undefined) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((v ?? '').trim())
    if (!m) return null
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? (`${m[1]}-${m[2]}-${m[3]}` as DateStr) : null
  }
  for (const h of items ?? []) {
    const start = real(h.startDate)
    const end = real(h.endDate) ?? start
    if (!start || !end || end < start) continue
    if (out.some((x) => x.startDate === start && x.endDate === end)) continue
    out.push({
      label: (h.label ?? '').trim() || 'Holiday',
      startDate: start,
      endDate: end,
      tentative: h.yearPrinted === false && start.slice(0, 4) > today.slice(0, 4),
      sourceLine: (h.sourceLine ?? '').trim().slice(0, 300),
    })
  }
  return out
}

function instructions(today: DateStr, subjects: SubjectRef[]): string {
  const list = subjects.length
    ? subjects.map((s) => `${s.shortName}${s.fullName && s.fullName !== s.shortName ? ` (${s.fullName})` : ''}${s.nicknames?.length ? ` — also called ${s.nicknames.join(', ')}` : ''}`).join('; ')
    : '(none)'
  return `You read messages a college student received (class WhatsApp groups, notices, emails) and pull out deadlines.
Today is ${today}. The student's subjects: ${list}.
Extract EVERY dated item the student has to act on, of every kind, for example:
- exams and tests: mid-sem, end-sem, unit test, quiz, viva, oral, practical exam, hall ticket / admit card download
- submissions: assignments, lab files / journals, reports, projects, presentations, seminars, certificates, documents
- registrations and forms: event / hackathon / workshop / course (NPTEL etc.) registration or enrolment, any form to fill, applications (internships, scholarships)
- payments: exam fees, college fees, fines
- other dated must-dos: meetings, orientations, mandatory events
Rules:
- One item per distinct deadline. Skip anything with no date, and plain announcements with nothing to do.
- dueDate as YYYY-MM-DD. Dates in these messages are day-first (05/11 = 5 November). Resolve "tomorrow", "next Monday", "this Friday" from today. If the year is not written, use the next such date on or after today and set yearPrinted to false.
- dueTime: the exact time as 24-hour HH:MM ("5 pm" → 17:00, "midnight" at the end of the due day → 23:59). For a time window use the END for things handed in, registered or paid, and the START for exams, tests and events. If no time is written leave it empty — never guess one.
- title: short and specific (what + subject), not the whole sentence. No dates or times in the title.
- subject: the short name from the student's list if the deadline clearly belongs to one, else "".
- Never invent deadlines or dates that are not in the message.`
}

export interface RawItem { title?: string; dueDate?: string; dueTime?: string; yearPrinted?: boolean; subject?: string; sourceLine?: string; urls?: string[]; category?: string }
const CATS = ['exam', 'submission', 'form', 'event', 'other'] as const

/** "The exam was held on 5 Nov", sent in December: a date without a year is the
 *  one nearest the day the email was sent (at most ~6 months back, like the
 *  Standard reader), not the next one coming up a year later. */
function nearestYear(dueDate: DateStr, sent: DateStr): DateStr {
  if (dueDate <= addDays(sent, 183) || dueDate.endsWith('-02-29')) return dueDate
  return `${Number(dueDate.slice(0, 4)) - 1}${dueDate.slice(4)}` as DateStr
}

/** Validate Gemini's items into the same shape the Standard reader returns.
 *  `sent`: the day the email was sent (emails only). `text`: the message, to
 *  catch a time that isn't in it at all. */
export function toExtracted(items: RawItem[] | undefined, subjects: SubjectRef[], today: DateStr, sent?: DateStr, text?: string): ExtractedDeadline[] {
  const timesOk = text === undefined || mentionsTime(text)
  const out: ExtractedDeadline[] = []
  const seen = new Set<string>()
  for (const it of items ?? []) {
    const title = (it.title ?? '').trim()
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((it.dueDate ?? '').trim())
    if (!title || !m) continue
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) continue // not a real date
    const written = `${m[1]}-${m[2]}-${m[3]}` as DateStr
    const dueDate = sent && it.yearPrinted === false ? nearestYear(written, sent) : written
    const key = `${title.toLowerCase()}|${dueDate}`
    if (seen.has(key)) continue
    seen.add(key)
    const hint = (it.subject ?? '').trim().toLowerCase()
    const subj = hint ? subjects.find((s) => s.shortName.toLowerCase() === hint) : undefined
    const urls = (it.urls ?? []).filter((u) => typeof u === 'string' && /^(https?:\/\/|www\.)/i.test(u.trim())).map((u) => u.trim())
    const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec((it.dueTime ?? '').trim())
    out.push({
      title,
      dueDate,
      ...(time && timesOk ? { time: `${time[1].padStart(2, '0')}:${time[2]}` } : {}),
      subjectHint: subj?.shortName,
      // same meaning as the Standard reader: year not written AND it landed in a later year ("next year?")
      tentative: it.yearPrinted === false && dueDate.slice(0, 4) > today.slice(0, 4),
      sourceLine: (it.sourceLine ?? title).trim().slice(0, 300),
      ...(urls.length ? { urls } : {}),
      category: (CATS as readonly string[]).includes(it.category ?? '') ? (it.category as (typeof CATS)[number]) : categorize(title, it.sourceLine),
    })
  }
  return out
}

export interface DeadlineReadResult {
  items: ExtractedDeadline[]
  /** Holiday notices found in the same message. */
  holidays: ExtractedHoliday[]
  reader: DeadlineReader
  /** Set when Smart was chosen but the Standard reader had to be used. */
  fallbackReason?: string
}

/** Read one pasted message with the chosen reader. */
export async function readDeadlines(
  text: string,
  today: DateStr,
  subjects: SubjectRef[],
  reader: DeadlineReader,
): Promise<DeadlineReadResult> {
  if (reader === 'smart') {
    try {
      const ans = await readTextAsJson<{ deadlines?: RawItem[]; holidays?: RawHoliday[] }>({
        text: `MESSAGE:\n${text.slice(0, 30_000)}`,
        prompt: instructions(today, subjects) + HOLIDAY_RULES,
        schema: {
          type: 'object',
          properties: { deadlines: { type: 'array', items: ITEM_SCHEMA }, holidays: { type: 'array', items: HOLIDAY_SCHEMA } },
          required: ['deadlines', 'holidays'],
        },
      })
      return { items: toExtracted(ans.deadlines, subjects, today, undefined, text), holidays: toHolidays(ans.holidays, today), reader: 'smart' }
    } catch (err) {
      return {
        items: extractDeadlines(text, today, subjects),
        holidays: extractHolidays(text, today),
        reader: 'standard',
        fallbackReason: err instanceof Error ? err.message : 'Smart reader failed.',
      }
    }
  }
  return { items: extractDeadlines(text, today, subjects), holidays: extractHolidays(text, today), reader: 'standard' }
}

/** A PDF or photo attached to an email, base64. */
export interface EmailFile { name: string; mimeType: string; data: string }
export interface EmailToRead { id: string; text: string; date?: DateStr; from?: string; files?: EmailFile[] }

/** What Gemini is told about emails, and the shape of its answer. The background
 *  check (GeminiReader.java) is handed exactly these; `today` is then {{TODAY}}. */
export function emailPrompt(today: string, subjects: SubjectRef[]): string {
  return `${instructions(today, subjects)}
There are several emails below, each starting with "=== EMAIL id=… sent=YYYY-MM-DD ===". A PDF or photo that belongs to an email follows a line "=== ATTACHMENT of EMAIL id=… ===": read it as part of that email. For emails, work out "tomorrow", "next Monday" and dates without a year from the day that email was SENT, not from today; a date the email speaks of as already over stays in the past.
If a notice or attached schedule covers many subjects, branches, years or divisions, give only the rows for the student's own subjects listed above. If you can't tell which are theirs, give one item for the whole schedule with its first date.
The category decides what goes straight into the student's deadlines, so judge it from the WHOLE email — sender, subject and what it is really about — not from words like "form" or "register" alone:
- exam, submission, form and event are ONLY for the college's own academic and official business.
- Scholarships, freeships, fellowships, financial aid, internships and jobs, placement drives, hackathons, competitions, webinars, paid or outside courses, newsletters and advertising are ALWAYS "other" — also when the college forwards them, and also when the student has to fill a form or register.
- Leave advertising and newsletters out completely.
Return the deadlines per email id; emails with none can be left out.`
}
export const EMAIL_SCHEMA = {
  type: 'object',
  properties: {
    emails: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, deadlines: { type: 'array', items: { ...ITEM_SCHEMA, required: [...ITEM_SCHEMA.required, 'category'] } } },
        required: ['id', 'deadlines'],
      },
    },
  },
  required: ['emails'],
}

/** One email's answer in the readers' common shape. */
export function fromEmailAnswer(items: RawItem[] | undefined, m: EmailToRead, subjects: SubjectRef[], today: DateStr): ExtractedDeadline[] {
  // a time may be written in the attachment only, which we can't look into
  return toExtracted(items, subjects, today, m.date, m.files?.length ? undefined : m.text)
}

const CHARS_PER_REQUEST = 60_000
const FILE_CHARS_PER_REQUEST = 16_000_000 // base64; Google takes 20 MB per request

function requestsFor(messages: EmailToRead[]): EmailToRead[][] {
  const out: EmailToRead[][] = []
  let chars = 0
  let files = 0
  for (const m of messages) {
    const c = Math.min(m.text.length, 4_000)
    const f = (m.files ?? []).reduce((n, x) => n + x.data.length, 0)
    if (out.length === 0 || chars + c > CHARS_PER_REQUEST || files + f > FILE_CHARS_PER_REQUEST) {
      out.push([])
      chars = 0
      files = 0
    }
    out[out.length - 1].push(m)
    chars += c
    files += f
  }
  return out
}

function partsFor(messages: EmailToRead[], withFiles: boolean): Part[] {
  const parts: Part[] = []
  for (const m of messages) {
    parts.push({ text: `=== EMAIL id=${m.id}${m.date ? ` sent=${m.date}` : ''} ===\n${m.from ? `From: ${m.from}\n` : ''}${m.text.slice(0, 4_000)}` })
    if (withFiles) {
      for (const f of m.files ?? []) {
        parts.push({ text: `=== ATTACHMENT of EMAIL id=${m.id} === ${f.name}` }, { inlineData: { mimeType: f.mimeType, data: f.data } })
      }
    }
  }
  return parts
}

/** Read many emails at once. Dates without a year are worked out from the day
 *  each email was sent. `readByAi`: the ones Gemini really read — the others
 *  got the Standard reader and are tried again at a later check. */
export async function readDeadlinesFromMessages(
  messages: EmailToRead[],
  today: DateStr,
  subjects: SubjectRef[],
  reader: DeadlineReader,
): Promise<{ byId: Map<string, ExtractedDeadline[]>; reader: DeadlineReader; readByAi: Set<string>; fallbackReason?: string }> {
  const byId = new Map<string, ExtractedDeadline[]>()
  const readByAi = new Set<string>()
  let fallbackReason: string | undefined
  if (reader === 'smart') {
    for (const batch of requestsFor(messages)) {
      const ask = (withFiles: boolean) =>
        readPartsAsJson<{ emails?: { id?: string; deadlines?: RawItem[] }[] }>(partsFor(batch, withFiles), emailPrompt(today, subjects), EMAIL_SCHEMA, 'email')
      try {
        const hasFiles = batch.some((m) => m.files?.length)
        // a damaged or protected PDF must not cost us the emails themselves
        const ans = await ask(true).catch((err) => {
          if (hasFiles && !(err instanceof Error && /limit|reach Google|key/i.test(err.message))) return ask(false)
          throw err
        })
        for (const m of batch) {
          readByAi.add(m.id)
          byId.set(m.id, fromEmailAnswer(ans.emails?.find((e) => e.id === m.id)?.deadlines, m, subjects, today))
        }
      } catch (err) {
        fallbackReason = err instanceof Error ? err.message : 'Smart reader failed.'
        break // limit reached or offline: the next batch would fail too
      }
    }
  }
  for (const m of messages) if (!byId.has(m.id)) byId.set(m.id, extractDeadlines(m.text, m.date ?? today, subjects))
  return { byId, reader: reader === 'smart' && messages.length > 0 && !fallbackReason ? 'smart' : 'standard', readByAi, fallbackReason }
}
