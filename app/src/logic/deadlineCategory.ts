// Sort a deadline into a category, to decide what may be added from email
// automatically. Important college items (exams, submissions, official forms,
// college events) can be added straight away; everything else — scholarships,
// internships, outside competitions, webinars, promotions — stays a suggestion.

export type DeadlineCategory = 'exam' | 'submission' | 'form' | 'event' | 'other'

export const CATEGORY_LABEL: Record<DeadlineCategory, string> = {
  exam: 'Exams & tests',
  submission: 'Assignments & submissions',
  form: 'Official college forms',
  event: 'College events & festivals',
  other: 'Other (scholarships, internships, competitions…)',
}

export const AUTO_ADD_DEFAULT: DeadlineCategory[] = ['exam', 'submission', 'form', 'event']

/** Things that are NOT the college's own academic business. Checked first. */
const OTHER = new RegExp(
  '\\b(' +
    [
      'scholarships?', 'freeships?', 'fellowships?', 'mahadbt', 'buddy4study', 'financial (?:aid|assistance)', 'education loans?', 'stipend',
      // the college's own internship work and external exams are NOT "other"
      'internships?(?! (?:reports?|viva|presentations?|certificates?|diar(?:y|ies)|submissions?|seminars?|evaluation))',
      'external(?! (?:exams?|examinations?|viva|orals?|practicals?|assessments?|evaluation|examiners?|submissions?))',
      'jobs?', 'hiring', 'recruit\\w*', 'placements?', 'webinars?', 'bootcamps?',
      'hackathons?', 'ideathons?', 'coding challenges?', 'competitions?', 'contests?', 'olympiad', 'call for papers',
      'offers?', 'discounts?', 'newsletters?', 'surveys?', 'giveaways?', 'sponsor\\w*', 'startup', 'ambassador',
    ].join('|') +
    ')\\b',
  'i',
)
const EXAM = /\b(exams?|examinations?|tests?|quiz(?:zes)?|viva|orals?|mid[- ]?sems?|end[- ]?sems?|in[- ]?sems?|ise|ese|cie|unit test|practical exam|re[- ]?exam|backlog|supplementary|hall ticket|admit card|seating arrangement|timetable for exam)\b/i
const SUBMISSION = /\b(assignments?|submissions?|submit|lab (?:file|manual|record|journal)s?|journals?|record books?|projects?|reports?|presentations?|seminars?|tutorials?|homework|case stud(?:y|ies)|mini[- ]?project|write[- ]?ups?|certificates? (?:submission|upload))\b/i
const FORM = /\b(exam(?:ination)? forms?|forms?|registrations?|register|re[- ]?registration|enrol(?:l)?(?:ment)?|fees?|fee payment|payment|elective selection|course registration|no[- ]?dues|id card|bonafide|attendance (?:form|declaration)|undertaking)\b/i
const EXAM_FORM = /\b(exam(?:ination)?|backlog|re[- ]?exam|supplementary)\s+(forms?|fees?|registrations?|payments?)\b/i
const EVENT = /\b(fest|festivals?|annual day|sports day|cultural|convocation|orientation|induction|celebration|college event|guest lecture|industrial visit|expert talk|freshers|farewell|function|ceremony|parent[- ]teacher meeting|ptm)\b/i

export function categorize(...texts: (string | undefined)[]): DeadlineCategory {
  const t = texts.filter(Boolean).join(' \n ')
  if (OTHER.test(t)) return 'other'
  // "exam form", "exam fee" are forms, not the exam itself
  if (EXAM_FORM.test(t)) return 'form'
  if (EXAM.test(t)) return 'exam'
  if (SUBMISSION.test(t)) return 'submission'
  if (FORM.test(t)) return 'form'
  if (EVENT.test(t)) return 'event'
  return 'other'
}

/** The category to go by for something found in an email. `suggested` is what
 *  Gemini said. It is not taken at its word: "Fill the scholarship form" came
 *  back as an official form, and was added. If the words say scholarship,
 *  internship, competition… it is 'other', whoever forwarded it. */
export function emailCategory(
  suggested: DeadlineCategory | undefined,
  item: { title: string; line: string; subject?: string; body?: string },
): DeadlineCategory {
  const { title, line, subject = '', body = '' } = item
  const cat = suggested ?? categorize(title, line, subject)
  if (cat === 'other' || OTHER.test(title) || OTHER.test(line)) return 'other'
  // one notice may list an exam next to a scholarship: exams go by their own line
  if (cat !== 'exam' && OTHER.test(subject)) return 'other'
  // "Last date to register: 31 Jan" in an email that is all about a scholarship
  if ((cat === 'form' || cat === 'event') && !EXAM_FORM.test(`${title}\n${line}\n${subject}`) && countOther(body) >= 2) return 'other'
  return cat
}
const countOther = (t: string) => t.match(new RegExp(OTHER.source, 'gi'))?.length ?? 0

/** Java-compatible regex for emails that are never added by themselves. */
export const EXCLUDE_PATTERN = `(?i)${OTHER.source}`

/** Regex source (Java-compatible) for the background email check: subjects that
 *  belong to the chosen categories. Uses the same word lists as `categorize`:
 *  the separate list it had matched word beginnings ("Feedback" as "fee",
 *  "Formal" as "form") and added holiday notices as deadlines. */
export function importantSubjectPattern(cats: DeadlineCategory[]): string {
  const parts: string[] = []
  if (cats.includes('exam')) parts.push(EXAM.source)
  if (cats.includes('submission')) parts.push(SUBMISSION.source)
  if (cats.includes('form')) parts.push(FORM.source)
  if (cats.includes('event')) parts.push(EVENT.source)
  if (cats.includes('other')) parts.push('\\b(?:deadline|last date|due)\\b')
  if (!parts.length) return ''
  // "exam form" is a form, not an exam — leave it out when forms aren't wanted
  const notForms = cats.includes('form') ? '' : `^(?!.*${EXAM_FORM.source})`
  return `(?i)${notForms}${notForms ? '.*' : ''}(?:${parts.join('|')})`
}

const PUBLIC_MAIL = /^(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|proton|protonmail|rediffmail|aol)\./i

/** The college's mail domain from the connected account ("me@vupune.ac.in" and
 *  "me@students.vupune.ac.in" → "vupune.ac.in"); null for personal providers
 *  like gmail.com. */
export function collegeDomainOf(email: string | null | undefined): string | null {
  const d = (email ?? '').split('@')[1]?.toLowerCase()
  if (!d || PUBLIC_MAIL.test(d)) return null
  return mainDomain(d)
}
/** "cse.vupune.ac.in" → "vupune.ac.in", "mail.college.edu" → "college.edu" */
function mainDomain(d: string): string {
  const parts = d.split('.')
  return parts.slice(/\.(?:ac|edu|co|org|res|gov|net)\.[a-z]{2}$/.test(d) ? -3 : -2).join('.')
}

/** The college domain to go by: typed in Settings ("@college.org", or a whole
 *  address), else from the connected account. */
export function collegeDomain(settings: { emailCollegeDomain?: string }, email: string | null | undefined): string | null {
  const typed = (settings.emailCollegeDomain ?? '').trim().toLowerCase().replace(/^.*@/, '').replace(/^(?:https?:\/\/)?(?:www\.)?/, '').replace(/\/.*$/, '')
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(typed) ? typed : collegeDomainOf(email)
}

/** Regex source (Java-compatible) for senders that count as the college. With
 *  no known domain (personal Gmail account) that is any college-type address —
 *  it used to be everybody, so "only from my college" did nothing. */
export function collegeSenderPattern(domain: string | null): string {
  const host = domain ? domain.replace(/[.\-]/g, '\\$&') : '[a-z0-9-]+\\.(?:ac\\.[a-z]{2}|edu(?:\\.[a-z]{2})?)'
  return `(?i)@(?:[a-z0-9-]+\\.)*${host}(?![a-z0-9.-])`
}

/** Is the sender ("Name <x@dept.vupune.ac.in>") from the college? */
export function fromCollege(from: string, domain: string | null): boolean {
  // the address itself, not one written in the sender's name
  const address = /<([^<>]*)>\s*$/.exec(from)?.[1] ?? from
  return new RegExp(collegeSenderPattern(domain).slice(4), 'i').test(address)
}
