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
//  • Gemini reads every email exactly once, when it is new — here or in the
//    background check, which hands its answers over. Only while Gemini can't be
//    used (limit, no internet) the simple reader stands in; its finds are marked
//    `rough`, and Gemini's answer replaces them at a later check

import type { AppData, Deadline, Suggestion } from '../data/model'
import { backgroundNotifiedIds, backgroundPendingCount, noteAppCheck, takeBackgroundAdded, type BackgroundRead, type BackgroundStatus } from './gmailNative'
import { connectedEmail, fetchInbox, hasGmailSetup, isConnected, parseMessagesWith, toSuggestions, type ParsedMessage } from './gmail'
import { dueText, isOver } from './due'
import { cancelDeadlineNotification, notifyNow } from './reminders'
import { emailReader, fromEmailAnswer } from './smartDeadlines'
import { todayStr } from './dates'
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
  /** new emails Gemini couldn't read yet; it gets them at the next check */
  waitingForAi: number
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

/** The store, plus a copy of the data that already has the changes made through
 *  it (React applies them later, the rest of a check needs them now). */
interface Working { data: AppData; api: Required<EmailApi> }
function workingCopy(data: AppData, api: EmailApi): Working {
  const w: Working = {
    data,
    api: {
      addSuggestions(s) { api.addSuggestions(s); w.data = { ...w.data, suggestions: [...w.data.suggestions, ...s] } },
      addDeadline(d, id) {
        api.addDeadline(d, id)
        w.data = { ...w.data, deadlines: [...w.data.deadlines, { reminderDates: [], tentative: false, ...d, done: false, id: id ?? '' }] }
      },
      updateSuggestions(p) {
        api.updateSuggestions?.(p)
        w.data = { ...w.data, suggestions: w.data.suggestions.map((x) => (p.has(x.id) ? { ...x, ...p.get(x.id) } : x)) }
      },
      dropSuggestions(ids) { api.dropSuggestions?.(ids); w.data = { ...w.data, suggestions: w.data.suggestions.filter((x) => !ids.includes(x.id)) } },
      deleteDeadline(id) { api.deleteDeadline?.(id); w.data = { ...w.data, deadlines: w.data.deadlines.filter((x) => x.id !== id) } },
      updateDeadline(id, patch) {
        api.updateDeadline?.(id, patch)
        w.data = { ...w.data, deadlines: w.data.deadlines.map((x) => (x.id === id ? { ...x, ...patch } : x)) }
      },
      markEmailsRead(ids) { api.markEmailsRead?.(ids); w.data = { ...w.data, readEmailIds: [...(w.data.readEmailIds ?? []), ...ids] } },
    },
  }
  return w
}

/** Emails with suggestions that still need a proper reading: found by the simple
 *  reader while Gemini couldn't be used, or by the background check without
 *  Gemini (which takes only the first date). */
function roughlyRead(data: AppData): Map<string, Suggestion[]> {
  const done = new Set(data.readEmailIds ?? [])
  const out = new Map<string, Suggestion[]>()
  for (const s of data.suggestions) {
    if (!s.messageId || done.has(s.messageId) || !(s.rough || isBackgroundAdd(s))) continue
    out.set(s.messageId, [...(out.get(s.messageId) ?? []), s])
  }
  return out
}
/** Added by the background check with the simple reader. */
const isBackgroundAdd = (s: Suggestion) => s.id.endsWith('_bg')

/** Try to add a suggestion to the deadlines; returns what it became. */
function tryAdd(w: Working, s: Suggestion, domain: string | null): Suggestion {
  if (!shouldAutoAdd(s, w.data.settings, domain)) return s
  const match = matchOf(w.data, s)
  if (match?.kind === 'same') {
    // a repeat or reminder; at most it adds the time that was missing
    if (s.time && !match.deadline.time && !match.deadline.done) w.api.updateDeadline(match.deadline.id, { time: s.time })
    return { ...s, status: 'added' }
  }
  if (match?.kind === 'moved') return s // a new date for one you have: you confirm it
  const id = `dl_${s.id}`
  w.api.addDeadline({ title: s.title, dueDate: s.date!, time: s.time, subjectId: s.subjectId, sourceText: s.sourceSnippet }, id)
  return { ...s, status: 'added', autoDeadlineId: id }
}

interface Reading {
  /** every email that was read, also those without a date */
  ids: string[]
  parsed: ParsedMessage[]
  /** the ones Gemini read */
  byAi: Set<string>
  /** Gemini should have read them (there is a key) */
  aiWanted: boolean
}

/** Turn a reading of emails into deadlines and suggestions. */
function settle(w: Working, reading: Reading, domain: string | null): Suggestion[] {
  const { parsed, byAi, aiWanted } = reading
  const rough = roughlyRead(w.data)
  // Dates that are already over are nothing to act on.
  const current = parsed.map((p) => ({ ...p, items: p.items.filter((i) => !isOver(i)) })).filter((p) => p.items.length > 0)
  let fresh = toSuggestions(current, w.data.suggestions.filter((s) => !rough.has(s.messageId ?? '')), w.data.subjects).map((s) => ({
    ...s,
    // ids of their own, so they can't clash with the rough ones they replace
    ...(rough.has(s.messageId!) ? { id: s.id.replace(/_(\d+)$/, '_v$1') } : {}),
    ...(aiWanted && !byAi.has(s.messageId!) ? { rough: true } : {}),
  }))

  // An email that was only read roughly before: the better reading replaces that,
  // except where the user already did something with it.
  for (const id of reading.ids) {
    const before = rough.get(id)
    if (!before) continue
    const ai = byAi.has(id)
    if (!ai && before.some((s) => s.rough)) {
      fresh = fresh.filter((s) => s.messageId !== id) // the simple reader again: nothing new
      continue
    }
    const p = parsed.find((x) => x.message.id === id)
    if (!p && !ai) continue // the simple reader finds nothing: keep what there is
    const mine = fresh.filter((s) => s.messageId === id)
    for (const old of before) {
      const dl = w.data.deadlines.find((d) => d.id === old.autoDeadlineId)
      const untouched = !!dl && !dl.done && dl.title === old.title && dl.dueDate === old.date
      // older versions turned "was held on 5 Nov" into 5 Nov of NEXT year
      const wasPast = !!p && mine.length === 0 && p.items.some((i) => i.dueDate.slice(5) === old.date?.slice(5))
      if (untouched && (ai || wasPast || mine.length > 0)) {
        w.api.deleteDeadline(dl.id)
        // Gemini sees no deadline in it at all: you were told it was added, so it waits for you to decide
        if (!p) w.api.updateSuggestions(new Map([[old.id, { status: 'new', category: 'other', autoDeadlineId: undefined, rough: undefined }]]))
        else w.api.dropSuggestions([old.id])
      } else if (old.status === 'new' && !old.undone && (ai || mine.length > 0)) {
        w.api.dropSuggestions([old.id])
      } else {
        // edited, ticked off, deleted, dismissed or undone: leave that one alone, only take the other dates
        fresh = fresh.filter((s) => s.messageId !== id || s.date !== old.date)
      }
    }
  }

  const final = fresh.map((s) => tryAdd(w, s, domain))
  w.api.addSuggestions(final)
  // Dealt with, never to be read again: what Gemini read, and without a key what
  // the simple reader found something in. What Gemini still has to read stays open.
  const found = new Set(parsed.map((p) => p.message.id))
  w.api.markEmailsRead(reading.ids.filter((id) => byAi.has(id) || (!aiWanted && found.has(id))))
  return final
}

const domainOf = async (data: AppData) => collegeDomainFor(data.settings, await connectedEmail().catch(() => null))

/** Take over what the hourly background check found while the app was closed;
 *  returns the data as it is afterwards. */
export async function importBackgroundAdds(data: AppData, api: EmailApi): Promise<AppData> {
  const items = await takeBackgroundAdded()
  if (!items.length) return data
  const w = workingCopy(data, api)

  // Gemini's answers: treated exactly as if the app had asked, without asking again
  const answers = items.filter((x): x is BackgroundRead => 'ai' in x)
  if (answers.length) {
    const done = new Set([...(data.readEmailIds ?? [])])
    const rough = roughlyRead(data)
    const known = new Set(data.suggestions.map((s) => s.messageId))
    const today = todayStr()
    const parsed: ParsedMessage[] = []
    const ids: string[] = []
    for (const a of answers) {
      // the app's own reminders take over from the ones the background check set
      a.deadlines.forEach((_, i) => void cancelDeadlineNotification(`dl_sug_${a.messageId}_bga${i}`))
      if (done.has(a.messageId) || ids.includes(a.messageId) || (known.has(a.messageId) && !rough.has(a.messageId))) continue
      ids.push(a.messageId)
      const email = { id: a.messageId, text: [a.subject, a.body].filter(Boolean).join('\n'), date: a.date, files: a.files ? [{ name: '', mimeType: '', data: '' }] : undefined }
      const got = fromEmailAnswer(a.deadlines, email, data.subjects, today)
      if (got.length) parsed.push({ message: { id: a.messageId, subject: a.subject, from: a.from, snippet: a.snippet, body: a.body, date: a.date }, items: got })
    }
    settle(w, { ids, parsed, byAi: new Set(ids), aiWanted: true }, await domainOf(data))
  }

  // Finds of the simple reader (no Gemini key, or Gemini couldn't be used)
  const seen = new Set([...w.data.suggestions.map((s) => s.messageId), ...(w.data.readEmailIds ?? [])].filter(Boolean))
  const sugs: Suggestion[] = []
  for (const it of items) {
    if ('ai' in it || seen.has(it.messageId)) continue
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
    if (matchOf(w.data, sug)?.kind !== 'same') {
      const id = `dl_${sug.id}`
      w.api.addDeadline({ title: it.title, dueDate: it.dueDate, time: sug.time, sourceText: sug.sourceSnippet }, id)
      sug.autoDeadlineId = id
    } else {
      void cancelDeadlineNotification(`dl_${sug.id}`) // already have it: drop the reminders the background check set
    }
    sugs.push(sug)
  }
  if (sugs.length) w.api.addSuggestions(sugs)
  return w.data
}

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

async function runCheck(data: AppData, store: EmailApi, opts: { notify?: boolean }): Promise<EmailCheckResult> {
  const w = workingCopy(await importBackgroundAdds(data, store), store)
  const rough = roughlyRead(w.data)
  const msgs = await fetchInbox(25, undefined, [...rough.keys()].slice(-20))
  // only emails that weren't read before
  const seenIds = new Set([...w.data.suggestions.map((s) => s.messageId), ...(w.data.readEmailIds ?? [])].filter(Boolean))
  const unseen = msgs.filter((m) => rough.has(m.id) || !seenIds.has(m.id))
  const want = emailReader()
  const domain = await domainOf(w.data)
  const withFiles = w.data.settings.emailAttachments !== false
  const { parsed, reader, readByAi, fallbackReason } = await parseMessagesWith(unseen, w.data.subjects, want, (m) => withFiles && fromCollege(m.from, domain))
  const waitingFor = w.data.suggestions // the ones from before this check
  const final = settle(w, { ids: unseen.map((m) => m.id), parsed, byAi: readByAi, aiWanted: want === 'smart' }, domain)
  const autoAdded = final.filter((s) => s.autoDeadlineId)

  // suggestions an earlier fetch left waiting that now qualify
  const patch = new Map<string, Partial<Suggestion>>()
  for (const { id } of waitingFor) {
    const old = w.data.suggestions.find((s) => s.id === id)
    if (old?.status !== 'new' || old.cameFrom !== 'gmail') continue
    const withCat = { ...old, category: emailCategory(old.category, { title: old.title, line: old.sourceSnippet }) }
    const now = tryAdd(w, withCat, domain)
    if (now.autoDeadlineId) autoAdded.push(now)
    if (now.status !== 'new' || now.category !== old.category) patch.set(old.id, { status: now.status, category: now.category, autoDeadlineId: now.autoDeadlineId })
  }
  if (patch.size) w.api.updateSuggestions(patch)
  const waitingForAi = want === 'smart' ? unseen.filter((m) => !readByAi.has(m.id)).length : 0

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
  await noteAppCheck(msgs.map((m) => m.id), unseen.filter((m) => want === 'smart' && !readByAi.has(m.id)).map((m) => m.id))
  saveStatus({
    at: Date.now(),
    ok: true,
    text: `${readByAi.size ? `AI read ${readByAi.size} new email${readByAi.size === 1 ? '' : 's'}` : 'no new emails'} — ${autoAdded.length} added, ${toReview.length} to review${waitingForAi ? `. ${waitingForAi} waiting for AI (${fallbackReason ?? 'not available'})` : ''}`
      .replace(/^no new emails/, want === 'smart' ? (waitingForAi ? 'simple reader used' : 'no new emails') : `checked ${msgs.length} emails`),
  })
  return { checked: msgs.length, fresh: final, autoAdded, reader, fallbackReason, waitingForAi }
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
