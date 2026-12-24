// Check Gmail for new deadlines — used by the "Fetch from Gmail" button and
// automatically when the app starts or comes back to the front (at most every
// hour). Deadlines in the categories chosen in Settings (exams,
// submissions, official forms, college events — optionally only from the
// college's own mail domain) are ADDED straight away; everything else is
// kept as a suggestion to add by hand. A notification says what happened.
//
// Rules that keep the list clean:
//  • only one check runs at a time (two at once added everything twice)
//  • dates that are already over are ignored
//  • an email is dealt with once: deleting, dismissing or undoing sticks
//  • an email the background check added is still read in full here, because
//    the background check only takes its first date

import type { AppData, Deadline, Suggestion } from '../data/model'
import { backgroundNotifiedIds, backgroundPendingCount, noteAppCheck, takeBackgroundAdded, type BackgroundStatus } from './gmailNative'
import { connectedEmail, fetchInbox, hasGmailSetup, isConnected, parseMessagesWith, toSuggestions } from './gmail'
import { dueText, isOver } from './due'
import { cancelDeadlineNotification, notifyNow } from './reminders'
import { deadlineReaderOf } from './smartDeadlines'
import { findSameDeadline, type Match } from './sameDeadline'
import { AUTO_ADD_DEFAULT, categorize, collegeDomain as collegeDomainFor, emailCategory, fromCollege } from './deadlineCategory'

const LAST_CHECK = 'at.gmail.lastAutoCheck.v1'
export const AUTO_CHECK_EVERY_MS = 60 * 60 * 1000

export interface EmailApi {
  addSuggestions: (s: Suggestion[]) => void
  addDeadline: (d: Omit<Deadline, 'id' | 'reminderDates' | 'done' | 'tentative'> & { tentative?: boolean }, id?: string) => void
  /** change suggestions already saved (used to auto-add ones found by an older fetch) */
  updateSuggestions?: (patch: Map<string, Partial<Suggestion>>) => void
  dropSuggestions?: (ids: string[]) => void
  deleteDeadline?: (id: string) => void
  updateDeadline?: (id: string, patch: Partial<Deadline>) => void
  markEmailsRead?: (messageIds: string[]) => void
}

/** The parts of the app store the email check needs. */
export function emailApiOf(
  app: Required<Pick<EmailApi, 'addSuggestions' | 'addDeadline' | 'deleteDeadline' | 'updateDeadline' | 'markEmailsRead'>> & {
    setData: (updater: (d: AppData) => AppData) => void
  },
): EmailApi {
  return {
    addSuggestions: app.addSuggestions,
    addDeadline: app.addDeadline,
    deleteDeadline: app.deleteDeadline,
    updateDeadline: app.updateDeadline,
    markEmailsRead: app.markEmailsRead,
    updateSuggestions: (patch) =>
      app.setData((d) => ({ ...d, suggestions: d.suggestions.map((x) => (patch.has(x.id) ? { ...x, ...patch.get(x.id) } : x)) })),
    dropSuggestions: (ids) => app.setData((d) => ({ ...d, suggestions: d.suggestions.filter((x) => !ids.includes(x.id)) })),
  }
}

/** The app's data, or a way to get the newest data when the check really starts. */
type DataSource = AppData | (() => AppData)
const read = (src: DataSource): AppData => (typeof src === 'function' ? src() : src)

const NOTIFIED = 'at.gmail.notified.v1'
function loadNotified(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(NOTIFIED) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}
function saveNotified(ids: Set<string>) {
  try {
    localStorage.setItem(NOTIFIED, JSON.stringify([...ids].slice(-500)))
  } catch {
    /* ignore */
  }
}

export interface EmailCheckResult {
  checked: number
  fresh: Suggestion[]
  /** of `fresh`, the ones added to deadlines automatically */
  autoAdded: Suggestion[]
  reader: 'standard' | 'smart'
  fallbackReason?: string
}

/** "Lab report (due 25 Nov), Hackathon registration (due 28 Nov) +1 more" */
export function describeFinds(list: Suggestion[]): string {
  const parts = list.slice(0, 2).map((s) => `${s.title}${s.date ? ` (due ${dueText({ dueDate: s.date, time: s.time })})` : ''}`)
  return parts.join(', ') + (list.length > 2 ? ` +${list.length - 2} more` : '')
}

/** Why an email deadline was NOT added by itself (shown next to it). */
export function whyNotAutoAdded(s: Suggestion, settings: AppData['settings'], collegeDomain: string | null): string | null {
  if (settings.emailAutoAdd === false) return 'auto-add is off'
  if (s.undone) return 'you undid it'
  if (!s.date) return 'no date found'
  if (isOver({ dueDate: s.date, time: s.time })) return 'the date is already over'
  const cats = settings.emailAutoAddCategories ?? AUTO_ADD_DEFAULT
  if (!cats.includes(s.category ?? 'other')) return s.category && s.category !== 'other' ? `${s.category} isn’t ticked in Settings` : 'not an exam, submission, form or college event'
  if (settings.emailCollegeOnly !== false && s.from && !fromCollege(s.from, collegeDomain)) return `sent from outside your college (${/@([^>\s]+)/.exec(s.from)?.[1] ?? s.from})`
  return null
}

const STATUS = 'at.gmail.autoStatus.v1' // last check by the app, good or not
const LAST_OK = 'at.gmail.autoOk.v1' // last one that worked
/** Fired on `window` whenever a check finished, so the screen can update. */
export const EMAIL_CHECKED_EVENT = 'at-email-checked'
export interface AutoStatus { at: number; ok: boolean; text: string }
function loadStatus(key: string): AutoStatus | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as AutoStatus | null
  } catch {
    return null
  }
}
export const lastAutoStatus = () => loadStatus(STATUS)
export function lastGoodStatus(): AutoStatus | null {
  const last = lastAutoStatus()
  return loadStatus(LAST_OK) ?? (last?.ok ? last : null)
}

export function agoText(at: number, now: number): string {
  const mins = Math.max(0, Math.floor((now - at) / 60_000))
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const h = Math.floor(mins / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.floor(h / 24)} days ago`
}

/** What to show about email checks: the newest one that worked — by the app OR
 *  in the background (the background ones were never shown, so this said
 *  "22 h ago" although email had been checked since) — and what went wrong
 *  if there was a newer try that didn't work. */
export function describeChecks(
  good: AutoStatus | null,
  last: AutoStatus | null,
  bg: BackgroundStatus | null,
  now: number,
): { line: string; problem: string | null } {
  const inBackground = !!bg && bg.okBy === 'background' && bg.okAt > (good?.at ?? 0)
  const at = inBackground ? bg.okAt : good?.at ?? 0
  const text = inBackground ? `${bg.okText} (in the background)` : good?.text
  const failed = [
    last && !last.ok ? { at: last.at, why: last.text } : null,
    bg?.problem ? { at: bg.tryAt, why: bg.problem } : null,
  ]
    .filter((x): x is { at: number; why: string } => !!x && x.at > at)
    .sort((a, b) => b.at - a.at)[0]
  return {
    line: at ? `Last check ${agoText(at, now)}: ${text}` : 'Not checked yet.',
    problem: failed ? `The last try (${agoText(failed.at, now)}) didn’t work: ${failed.why}` : null,
  }
}
function saveStatus(st: AutoStatus) {
  try {
    localStorage.setItem(STATUS, JSON.stringify(st))
    if (st.ok) localStorage.setItem(LAST_OK, JSON.stringify(st))
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(EMAIL_CHECKED_EVENT))
}

/** The deadline this suggestion repeats or changes, if you have it already. */
export function matchOf(data: Pick<AppData, 'deadlines' | 'subjects'>, s: Suggestion): Match | null {
  return s.date ? findSameDeadline(data, { title: s.title, dueDate: s.date, time: s.time, subjectId: s.subjectId, source: s.sourceSnippet }) : null
}

/** Should this email suggestion go straight into the deadlines? */
export function shouldAutoAdd(s: Suggestion, settings: AppData['settings'], collegeDomain: string | null): boolean {
  if (settings.emailAutoAdd === false || !s.date || s.undone) return false
  if (isOver({ dueDate: s.date, time: s.time })) return false // "the exam was held on…" is not a deadline
  const cats = settings.emailAutoAddCategories ?? AUTO_ADD_DEFAULT
  if (!cats.includes(s.category ?? 'other')) return false
  // sender unknown (found by an older version) → can't tell, don't block
  if (settings.emailCollegeOnly !== false && s.from && !fromCollege(s.from, collegeDomain)) return false
  return true
}

/** Move deadlines the hourly background check added (app closed) into the
 *  app's deadlines; returns the data as it is afterwards. */
export async function importBackgroundAdds(data: AppData, api: EmailApi): Promise<AppData> {
  const items = await takeBackgroundAdded()
  if (!items.length) return data
  const seen = new Set([...data.suggestions.map((s) => s.messageId), ...(data.readEmailIds ?? [])].filter(Boolean))
  const sugs: Suggestion[] = []
  const deadlines = [...data.deadlines]
  for (const it of items) {
    if (seen.has(it.messageId)) continue
    seen.add(it.messageId)
    const sug: Suggestion = {
      id: `sug_${it.messageId}_bg`,
      kind: 'deadline',
      title: it.title,
      date: it.dueDate,
      time: it.dueTime || undefined,
      sourceSnippet: `${it.title} — ${it.snippet}`.slice(0, 200),
      cameFrom: 'gmail',
      messageId: it.messageId,
      from: it.from,
      category: categorize(it.title, it.snippet),
      status: 'added',
    }
    if (matchOf({ subjects: data.subjects, deadlines }, sug)?.kind !== 'same') {
      const id = `dl_${sug.id}`
      api.addDeadline({ title: it.title, dueDate: it.dueDate, time: sug.time, sourceText: sug.sourceSnippet }, id)
      sug.autoDeadlineId = id
      deadlines.push({ id, title: it.title, dueDate: it.dueDate, done: false, tentative: false, reminderDates: [] } as unknown as Deadline)
    } else {
      void cancelDeadlineNotification(`dl_${sug.id}`) // already have it: drop the reminders the background check set
    }
    sugs.push(sug)
  }
  api.addSuggestions(sugs)
  return { ...data, suggestions: [...data.suggestions, ...sugs], deadlines }
}

/** Added by the background check, so only its first date is known so far. */
const isBackgroundAdd = (s: Suggestion) => s.id.endsWith('_bg') && !!s.messageId

/** The check that is running right now, if any. */
let running: Promise<EmailCheckResult | null> | null = null

async function exclusive<T extends EmailCheckResult | null>(job: () => Promise<T>): Promise<T> {
  const p = job()
  running = p
  try {
    return await p
  } finally {
    if (running === p) running = null
  }
}

/** Check Gmail now. While another check is running its result is shared
 *  instead of reading (and adding) the same emails a second time. */
export async function checkEmailForDeadlines(src: DataSource, api: EmailApi, opts: { notify?: boolean } = {}): Promise<EmailCheckResult> {
  while (running) {
    const r = await running.catch(() => null)
    if (r) return r
  }
  return exclusive(() => runCheck(read(src), api, opts))
}

async function runCheck(data: AppData, api: EmailApi, opts: { notify?: boolean }): Promise<EmailCheckResult> {
  data = await importBackgroundAdds(data, api)
  const readIds = new Set(data.readEmailIds ?? [])
  // emails the background check added a deadline from: read them in full once
  const half = new Map(data.suggestions.filter((s) => isBackgroundAdd(s) && !readIds.has(s.messageId!)).map((s) => [s.messageId!, s]))
  const msgs = await fetchInbox(25, undefined, [...half.keys()].slice(-20))
  // only emails not seen before are read (saves the Smart reader's free limit)
  const seenIds = new Set([...data.suggestions.map((s) => s.messageId), ...readIds].filter(Boolean))
  const unseen = msgs.filter((m) => half.has(m.id) || !seenIds.has(m.id))
  const { parsed, reader, fallbackReason } = await parseMessagesWith(unseen, data.subjects, deadlineReaderOf(data.settings))
  const domain = collegeDomainFor(data.settings, await connectedEmail().catch(() => null))

  // Dates that are already over are nothing to act on.
  const current = parsed
    .map((p) => ({ ...p, items: p.items.filter((i) => !isOver(i)) }))
    .filter((p) => p.items.length > 0)
  let fresh = toSuggestions(current, data.suggestions.filter((s) => !half.has(s.messageId ?? '')), data.subjects)

  // Settle what the background check added against the full reading.
  const gone = new Set<string>() // deadline ids removed here
  for (const [messageId, bg] of half) {
    const p = parsed.find((x) => x.message.id === messageId)
    if (!p) continue
    const dl = data.deadlines.find((d) => d.id === bg.autoDeadlineId)
    const untouched = !!dl && !dl.done && dl.title === bg.title && dl.dueDate === bg.date
    const mine = fresh.filter((s) => s.messageId === messageId)
    // older versions turned "was held on 5 Nov" into 5 Nov of NEXT year
    const wasPast = mine.length === 0 && p.items.some((i) => i.dueDate.slice(5) === bg.date?.slice(5))
    if (untouched && (wasPast || mine.length > 0)) {
      // Replace the rough one by the properly read ones (right title, subject, every
      // date). If it turns out to be a scholarship or the like, it goes to review.
      gone.add(dl.id)
      api.deleteDeadline?.(dl.id)
      api.dropSuggestions?.([bg.id])
    } else {
      // edited, ticked off, deleted or undone by the user: leave that one alone, only take the other dates
      fresh = fresh.filter((s) => s.messageId !== messageId || s.date !== bg.date)
    }
  }

  const autoAdded: Suggestion[] = []
  // what is in the list, growing as this check adds to it
  const have: Pick<AppData, 'deadlines' | 'subjects'> = { subjects: data.subjects, deadlines: data.deadlines.filter((d) => !gone.has(d.id)) }
  const tryAdd = (s: Suggestion): Suggestion => {
    if (!shouldAutoAdd(s, data.settings, domain)) return s
    const match = matchOf(have, s)
    if (match?.kind === 'same') {
      // a repeat or reminder; at most it adds the time that was missing
      if (s.time && !match.deadline.time && !match.deadline.done) {
        api.updateDeadline?.(match.deadline.id, { time: s.time })
        have.deadlines = have.deadlines.map((d) => (d.id === match.deadline.id ? { ...d, time: s.time } : d))
      }
      return { ...s, status: 'added' as const }
    }
    if (match?.kind === 'moved') return s // a new date for one you have: you confirm it
    const id = `dl_${s.id}`
    api.addDeadline({ title: s.title, dueDate: s.date!, time: s.time, subjectId: s.subjectId, sourceText: s.sourceSnippet }, id)
    have.deadlines.push({ id, title: s.title, dueDate: s.date!, time: s.time, subjectId: s.subjectId, done: false, tentative: false, reminderDates: [] })
    const added = { ...s, status: 'added' as const, autoDeadlineId: id }
    autoAdded.push(added)
    return added
  }
  const final = fresh.map(tryAdd)
  api.addSuggestions(final)
  // Dealt with: every email a date was found in, and — when Smart read them —
  // the ones without any (asking Gemini about them every hour used up its free limit).
  const found = new Set(parsed.map((p) => p.message.id))
  api.markEmailsRead?.(unseen.filter((m) => found.has(m.id) || reader === 'smart').map((m) => m.id))

  // suggestions an earlier fetch left waiting that now qualify
  if (api.updateSuggestions) {
    const patch = new Map<string, Partial<Suggestion>>()
    for (const old of data.suggestions) {
      if (old.status !== 'new' || old.cameFrom !== 'gmail') continue
      const withCat = { ...old, category: emailCategory(old.category, { title: old.title, line: old.sourceSnippet }) }
      const r = tryAdd(withCat)
      if (r.status !== 'new' || r.category !== old.category) patch.set(old.id, { status: r.status, category: r.category, autoDeadlineId: r.autoDeadlineId })
    }
    if (patch.size) api.updateSuggestions(patch)
  }

  // one notification per email: skip emails already told about (here or by the background check)
  const notified = loadNotified()
  for (const id of await backgroundNotifiedIds()) notified.add(id)
  let firstRun = false
  try {
    firstRun = localStorage.getItem(LAST_CHECK) === null
  } catch {
    /* ignore */
  }
  const isNew = (s: Suggestion) => !s.messageId || !notified.has(s.messageId)
  const newAdded = autoAdded.filter(isNew)
  const toReview = final.filter((s) => s.status === 'new')
  const newReview = toReview.filter(isNew)
  const reviewEmails = new Set(newReview.map((s) => s.messageId ?? s.id)).size
  if (opts.notify !== false && !firstRun && newAdded.length) {
    await notifyNow(
      `📬 Added ${newAdded.length} deadline${newAdded.length === 1 ? '' : 's'} from your email`,
      `${describeFinds(newAdded)}.`,
    ).catch(() => {})
  }
  if (opts.notify !== false && !firstRun && reviewEmails) {
    await notifyNow(
      `📬 ${reviewEmails} new email${reviewEmails === 1 ? '' : 's'} need review`,
      `Open Settings → College email to add or dismiss ${reviewEmails === 1 ? 'it' : 'them'}.`,
    ).catch(() => {})
  }
  for (const s of final) if (s.messageId) notified.add(s.messageId)
  saveNotified(notified)
  try {
    localStorage.setItem(LAST_CHECK, String(Date.now()))
  } catch {
    /* ignore */
  }
  await noteAppCheck(msgs.map((m) => m.id))
  saveStatus({ at: Date.now(), ok: true, text: `checked ${msgs.length} emails — ${autoAdded.length} added, ${toReview.length} to review` })
  return { checked: msgs.length, fresh: final, autoAdded, reader, fallbackReason }
}

/** App start / back to the front: check Gmail if connected and not checked in
 *  the last hour — or straight away when the background check found new
 *  college email (so tapping its notification really adds the deadlines). */
export async function autoCheckEmail(src: DataSource, api: EmailApi): Promise<void> {
  if (running || !hasGmailSetup()) return
  await exclusive(async () => {
    try {
      if (!(await isConnected())) return null
      // deadlines the hourly background check added while the app was closed
      const before = read(src)
      const data = await importBackgroundAdds(before, api)
      let last = 0
      try {
        last = Number(localStorage.getItem(LAST_CHECK) ?? 0)
      } catch {
        /* ignore */
      }
      const pending = await backgroundPendingCount()
      // something came in from the background check → read those emails in full now
      if (data === before && pending === 0 && Date.now() - last < AUTO_CHECK_EVERY_MS) return null
      return await runCheck(data, api, { notify: true })
    } catch (e) {
      saveStatus({ at: Date.now(), ok: false, text: e instanceof Error ? e.message : 'could not reach Gmail' })
      return null
    }
  })
}
