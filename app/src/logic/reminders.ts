// Notifications.
//  • Deadlines: 10, 7, 3 and 1 days, 12, 6 and 2 hours and 10 minutes before
//    (rules in due.ts), until ticked off. The phone's scheduler is kept equal
//    to the app's deadlines by syncDeadlineReminders().
//  • Evening "mark your attendance" nudge and "tomorrow's classes" preview.
// Web builds can't schedule; they catch up when the app is opened.

import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import type { AppData, DateStr, Deadline } from '../data/model'
import { buildReport, freshData, isHoliday, slotsForDate, type AttendanceSummary } from './attendance'
import { addDays, todayStr } from './dates'
import { REMINDERS, dueText, isOver, leftText, reminderTimes } from './due'

/** True when today's classes are not all marked and the evening nudge is due
 *  (B11). `nowTime` is HH:MM local. */
export function eveningNudgeDue(data: AppData, today: DateStr, nowTime: string): boolean {
  if (!data.settings.eveningReminderOn) return false
  if (nowTime < data.settings.eveningReminderTime) return false
  if (isHoliday(data, today)) return false
  // Only TODAY's classes (weekday, batch, validity) — the old filter took every
  // slot of the week, so on any day some other weekday's class was "unmarked"
  // and the nudge fired even after everything had been marked.
  const slots = slotsForDate(data, today)
  if (slots.length === 0) return false
  return slots.some((s) => !data.marks.some((m) => m.date === today && m.slotId === s.id))
}

/** Ask for notification permission on the current platform. On native builds
 *  this must go through the Capacitor LocalNotifications plugin — the web
 *  Notification API is never "granted" inside the Android WebView, so using it
 *  there silently returns false and the OS prompt never appears. */
export async function ensureNotifyPermission(): Promise<boolean> {
  if (isNative()) return ensureNativePermission()
  if (!('Notification' in window)) return false
  if (Notification.permission === 'granted') return true
  if (Notification.permission === 'denied') return false
  const res = await Notification.requestPermission()
  return res === 'granted'
}

export function fireNotification(title: string, body: string): void {
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body })
    }
  } catch {
    /* some browsers restrict constructor use; ignore silently */
  }
}

/** Web only, on app open: one notice per deadline that had a reminder since the
 *  last visit, saying how long is really left. */
export function runCatchUpReminders(data: AppData): number {
  if (isNative()) return 0
  const now = new Date()
  let fired = 0
  for (const dl of data.deadlines) {
    if (dl.done || !dl.dueDate || isOver(dl, now)) continue
    const due = reminderTimes(dl, data.settings.notificationTime).filter((r) => r.at <= now)
    const latest = due[due.length - 1]
    if (!latest) continue
    const key = `attendancetracker.reminded.${dl.id}`
    const sig = `${dl.dueDate} ${dl.time ?? ''}#${latest.stage}`
    try {
      if (localStorage.getItem(key) === sig) continue
      localStorage.setItem(key, sig)
    } catch {
      /* storage may be unavailable; still fire */
    }
    fireNotification(`Deadline ${leftText(dl, now)}`, reminderBody(dl, now))
    fired += 1
  }
  return fired
}

const reminderBody = (dl: Deadline, now: Date) => `${dl.title} — due ${dueText(dl, now)}`

// ---------------- Native (Capacitor) local notifications — D6/D7 ----------------

/** True on a native platform where Local Notifications are available. */
export function isNative(): boolean {
  return Capacitor.isNativePlatform()
}

/** Stable numeric id for a deadline's notification (same deadline → same id,
 *  so reschedule replaces and cancel removes it — D7). `stage`: see REMINDERS.
 *  ReminderTimes.java makes the same ids. */
export function notifIdFor(deadlineId: string, stage = 0): number {
  let h = 0
  const s = `${deadlineId}#${stage}`
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return (h % 2_000_000_000) + 1 // avoid 0; under Java int max
}

/** Reserved ids for the recurring daily notifications (kept far from the
 *  hashed deadline ids so they can never collide). */
const EVENING_NUDGE_ID = 999_001
const TOMORROW_PLAN_ID = 999_002

export async function ensureNativePermission(): Promise<boolean> {
  try {
    const perm = await LocalNotifications.checkPermissions()
    if (perm.display === 'granted') return true
    // 'denied' on Android 13+ is permanent for the session — re-calling
    // requestPermissions() afterwards silently no-ops, so bail out early.
    if (perm.display === 'denied') return false
    const res = await LocalNotifications.requestPermissions()
    return res.display === 'granted'
  } catch {
    return false
  }
}

function reminderDateTime(date: DateStr, time: string): Date {
  const [h, m] = (time || '18:00').split(':').map(Number)
  const d = new Date(date + 'T00:00:00')
  // `Number(h) || 18` turned a valid 00:xx into 18:xx
  d.setHours(Number.isFinite(h) ? h : 18, Number.isFinite(m) ? m : 0, 0, 0)
  return d
}

interface Planned { id: number; title: string; body: string; at: Date }

/** Android allows 500 waiting alarms per app. The soonest ones go first; the
 *  rest follow when the app is opened again. */
const MAX_DEADLINE_ALARMS = 300

/** Reminders this close together become one notification (6 PM day reminders
 *  and the "6 hours before 11:59 PM" one at 5:59 PM). */
const TOGETHER_MS = 2 * 60_000

/** Every reminder still to come, soonest first; several at the same time are
 *  one notification listing them. Pure — testable. */
export function plannedDeadlineReminders(data: AppData, now: Date): Planned[] {
  const single: (Planned & { line: string })[] = []
  for (const dl of data.deadlines) {
    if (dl.done || !dl.dueDate) continue
    for (const r of reminderTimes(dl, data.settings.notificationTime)) {
      if (r.at > now) single.push({ id: notifIdFor(dl.id, r.stage), title: `⏰ ${r.title}`, body: reminderBody(dl, now), at: r.at, line: `${r.title}: ${reminderBody(dl, now)}` })
    }
  }
  single.sort((a, b) => a.at.getTime() - b.at.getTime())
  const groups: (typeof single)[] = []
  for (const p of single) {
    const g = groups[groups.length - 1]
    if (g && p.at.getTime() - g[0].at.getTime() <= TOGETHER_MS) g.push(p)
    else groups.push([p])
  }
  return groups.slice(0, MAX_DEADLINE_ALARMS).map((g) =>
    g.length === 1
      ? { id: g[0].id, title: g[0].title, body: g[0].body, at: g[0].at }
      : { id: notifIdFor('together', g[0].at.getTime()), title: `⏰ ${g.length} deadlines coming up`, body: g.map((p) => p.line).join('\n'), at: g[0].at },
  )
}

/** Ids of every notification waiting in the OS scheduler. */
async function pendingIds(): Promise<number[]> {
  try {
    return (await LocalNotifications.getPending()).notifications.map((n) => n.id)
  } catch {
    return []
  }
}

async function cancelIds(ids: number[]): Promise<void> {
  if (ids.length === 0) return
  try {
    await LocalNotifications.cancel({ notifications: ids.map((id) => ({ id })) })
  } catch {
    /* nothing to cancel */
  }
}

// One job at a time: two overlapping syncs could cancel what the other just set.
let jobs: Promise<void> = Promise.resolve()
const enqueue = (job: () => Promise<void>): Promise<void> => (jobs = jobs.then(job).catch(() => {}))

/** What this session has scheduled: id → time and text. null = not known yet
 *  (app just started), so ask the OS and set everything again. */
let scheduled: Map<number, { at: number; sig: string }> | null = null
// What the next job has to do. Everything asked for before it starts is done by
// that one job, clearing FIRST: as separate jobs, an edit made while another
// sync was still queued had its new reminders set and then cancelled.
let waiting: AppData | null = null
let toClear = new Set<string>()
let jobQueued = false
function queueJob(): Promise<void> {
  if (jobQueued) return jobs
  jobQueued = true
  return enqueue(async () => {
    jobQueued = false
    const ids = [...toClear].flatMap((d) => REMINDERS.map((r) => notifIdFor(d, r.stage)))
    toClear = new Set()
    const data = waiting
    waiting = null
    for (const id of ids) scheduled?.delete(id)
    await cancelIds(ids)
    if (data) await setReminders(data)
  })
}

/** Make the phone's reminders match `data`: new or changed deadlines are
 *  (re)scheduled; ones that are done, deleted, archived or replaced by a
 *  backup are cancelled. Call it whenever deadlines change — it only touches
 *  what is different. No-op on web. */
export function syncDeadlineReminders(data: AppData): Promise<void> {
  if (!isNative()) return Promise.resolve()
  waiting = data
  return queueJob()
}

async function setReminders(d: AppData): Promise<void> {
  const now = new Date()
  const plan = plannedDeadlineReminders(d, now)
  const wanted = new Map(plan.map((p) => [p.id, { at: p.at.getTime(), sig: `${p.at.getTime()}|${p.title}|${p.body}` }]))
  const before = scheduled
  scheduled = null // unknown again if anything below fails
  if (before) {
    // one that already went off stays readable in the notification shade
    await cancelIds([...before].filter(([id, x]) => !wanted.has(id) && x.at > now.getTime()).map(([id]) => id))
  } else {
    const own = new Set(allDailyIds())
    // 999_300… are "right now" notices about to be shown
    await cancelIds((await pendingIds()).filter((id) => !wanted.has(id) && !own.has(id) && !(id >= 999_300 && id < 999_400)))
  }
  const todo = plan.filter((p) => before?.get(p.id)?.sig !== wanted.get(p.id)!.sig)
  if (todo.length > 0) {
    if (!(await ensureNativePermission())) return
    await LocalNotifications.schedule({
      notifications: todo.map((p) => ({
        id: p.id,
        title: p.title,
        body: p.body,
        largeBody: p.body, // long titles stay readable
        // while idle: a sleeping phone would hold it back until it is next used
        schedule: { at: p.at, allowWhileIdle: true },
        smallIcon: 'ic_stat_icon_config_sample',
      })),
    })
  }
  scheduled = wanted
}

/** Done, edited or deleted: cancel this deadline's reminders at once and take
 *  the ones already showing off the screen. */
export function cancelDeadlineNotification(deadlineId: string): Promise<void> {
  if (!isNative()) return Promise.resolve()
  toClear.add(deadlineId)
  return queueJob()
}

// ---------------- Daily notifications: evening nudge + tomorrow's plan ----------------

/** Evening "mark your attendance" nudge (B11) — fires now on both platforms. */
export async function fireEveningNudgeAsync(title: string, body: string): Promise<void> {
  if (isNative()) {
    if (!(await ensureNativePermission())) return
    await LocalNotifications.schedule({
      notifications: [{ id: EVENING_NUDGE_ID, title, body, schedule: { at: new Date(Date.now() + 500) } }],
    })
    return
  }
  fireNotification(title, body)
}

/** Show a notification right now (native or browser). Ids rotate in a
 *  reserved range so several quick notices don't replace each other. */
let instantSeq = 0
export async function notifyNow(title: string, body: string): Promise<void> {
  if (isNative()) {
    if (!(await ensureNativePermission())) return
    instantSeq = (instantSeq + 1) % 50
    await LocalNotifications.schedule({
      notifications: [{ id: 999_300 + instantSeq, title, body, schedule: { at: new Date(Date.now() + 500) }, smallIcon: 'ic_stat_icon_config_sample' }],
    })
    return
  }
  fireNotification(title, body)
}

/** Name the classes still unmarked for the copy of the recurring nudge. */
function eveningNudgeBody(names: string[]): string {
  if (names.length === 0) return 'Today\u2019s classes aren\u2019t all marked yet. Open Attendance Buddy to log them.'
  const list = names.slice(0, 3).join(', ') + (names.length > 3 ? ' \u2026' : '')
  return `Still unmarked today: ${list}. Open Attendance Buddy to log them.`
}

/** One entry per class still unmarked on `today` — used by the scheduled
 *  evening nudge so it can name what is missing ("Physics, Lab"). */
export function unmarkedTodayClasses(data: AppData, today: DateStr): string[] {
  const names: string[] = []
  for (const slot of slotsForDate(data, today)) {
    if (data.marks.some((m) => m.date === today && m.slotId === slot.id)) continue
    const subj = data.subjects.find((s) => s.id === slot.subjectId)
    if (subj) names.push(subj.shortName || subj.fullName)
  }
  return names
}

// ---- Daily notifications are ONE-SHOT, one per day, never `repeats: true` ----
// The Capacitor Android plugin implements `{ at, repeats: true }` as
// setRepeating(at, interval = at − now): the repeat interval is "time from
// arming until the first fire". The app re-arms on every mark, so a nudge
// armed 10 minutes before 18:00 then fired every 10 minutes, with a frozen
// body, every day — including holidays and fully-marked days. Instead we
// schedule separate one-shot notifications for the next DAYS_AHEAD days, each
// computed for its own date, and re-sync whenever data changes (marking the
// last class of a day removes that day's nudge).
// A month, so they keep coming when the app isn't opened for a while (it used
// to be a week, then silence).
const DAYS_AHEAD = 30
/** Beyond this, "can skip" would be based on marks that are too old to trust. */
const ADVICE_DAYS = 7
const EVENING_BASE_ID = 999_100
const TOMORROW_BASE_ID = 999_200
const allDailyIds = (): number[] => [
  EVENING_NUDGE_ID, // legacy repeating alarms from older versions — cancel them too
  TOMORROW_PLAN_ID,
  ...Array.from({ length: DAYS_AHEAD }, (_, i) => EVENING_BASE_ID + i),
  ...Array.from({ length: DAYS_AHEAD }, (_, i) => TOMORROW_BASE_ID + i),
]

/** Evening "mark attendance" nudges for the coming days: only for days that
 *  have classes for you, are not holidays, and still have something unmarked.
 *  Pure — testable. */
export function plannedEveningNudges(data: AppData, now: Date): { id: number; at: Date; title: string; body: string }[] {
  if (!data.settings.eveningReminderOn) return []
  const out: { id: number; at: Date; title: string; body: string }[] = []
  const today = todayStr()
  for (let i = 0; i < DAYS_AHEAD; i++) {
    const day = addDays(today, i)
    const at = reminderDateTime(day, data.settings.eveningReminderTime)
    if (at.getTime() <= now.getTime()) continue
    if (isHoliday(data, day)) continue
    const unmarked = unmarkedTodayClasses(data, day)
    if (unmarked.length === 0) continue // no classes, or everything already marked
    out.push({ id: EVENING_BASE_ID + i, at, title: 'Mark your attendance', body: eveningNudgeBody(unmarked) })
  }
  return out
}

/** A subject sits exactly at the threshold (canMiss === 0) — skipping one
 *  more class drops it below, so the plan notification warns about it but
 *  still lists it under "Can skip". */
export function isBorderlineSummary(s: AttendanceSummary): boolean {
  return s.held > 0 && s.status !== 'nodata' && s.percent >= s.threshold && s.canMiss === 0
}

/** Split tomorrow's classes into must-attend vs can-skip using the live
 *  attendance maths: a class lands in "Have to attend" when its subject is
 *  already below the threshold, or when skipping it would drop the subject
 *  below it (canMiss === 0). Borderline subjects are listed under Can skip
 *  with a warning instead of being forced into Must attend. Pure — testable. */
export function classifyTomorrowSlots(
  data: AppData,
  tomorrow: DateStr,
  summaries: AttendanceSummary[],
): { must: string[]; skip: string[]; warn: string[] } {
  const bySubject = new Map(summaries.map((s) => [s.subjectId, s]))
  const must: string[] = []
  const skip: string[] = []
  const warn: string[] = []
  for (const slot of slotsForDate(data, tomorrow)) {
    // already marked "No class" / "Cancelled" in advance → nothing to attend
    const pre = data.marks.find((m) => m.date === tomorrow && m.slotId === slot.id)?.status
    if (pre === 'noclass' || pre === 'cancelled') continue
    const subj = data.subjects.find((s) => s.id === slot.subjectId)
    if (!subj) continue
    const label = `${subj.shortName || subj.fullName} ${slot.startTime}`
    const sum = bySubject.get(slot.subjectId)
    if (!sum || sum.held === 0 || sum.status === 'nodata') {
      skip.push(label) // no history yet — nothing to protect
      continue
    }
    if (sum.status === 'below') must.push(label)
    else if (isBorderlineSummary(sum)) {
      skip.push(label)
      if (!warn.includes(subj.shortName || subj.fullName))
        warn.push(`${subj.shortName || subj.fullName} is at ${Math.round(sum.threshold)}% \u2014 skipping puts you below`)
    } else skip.push(label)
  }
  return { must, skip, warn }
}

function currentSummaries(data: AppData): AttendanceSummary[] {
  const today = todayStr()
  const rangeStart = data.settings.semesterStart ?? data.slots.reduce((min, s) => (s.validFrom < min ? s.validFrom : min), today)
  return buildReport(freshData(data), today, rangeStart, today).bySubject
}

/** Build the "tomorrow's classes" notification copy from live data. Returns
 *  null when there is nothing scheduled (or everything is cancelled/holiday). */
export function buildTomorrowPlanContent(
  data: AppData,
  tomorrow: DateStr,
  opts: { summaries?: AttendanceSummary[]; advice?: boolean } = {},
): { title: string; body: string } | null {
  if (isHoliday(data, tomorrow)) return null
  const { must, skip, warn } = classifyTomorrowSlots(data, tomorrow, opts.summaries ?? currentSummaries(data))
  if (must.length === 0 && skip.length === 0) return null
  if (opts.advice === false) {
    const time = (x: string) => x.slice(-5)
    const all = [...must, ...skip].sort((a, b) => time(a).localeCompare(time(b)))
    return { title: "Tomorrow's classes", body: `${all.join(', ')} · open the app to see what you can skip` }
  }
  const parts: string[] = []
  if (must.length) parts.push(`Have to attend: ${must.join(', ')}`)
  if (skip.length) parts.push(`Can skip: ${skip.join(', ')}`)
  let body = parts.join(' \u00b7 ')
  if (warn.length) body += ` \u26a0\ufe0f ${warn.join('; ')}`
  return { title: "Tomorrow's classes", body }
}

/** "Tomorrow's classes" previews: on day D at the chosen time, about day D+1 —
 *  only when D+1 has classes for you and is not a holiday. Pure — testable. */
export function plannedTomorrowPlans(data: AppData, now: Date): { id: number; at: Date; title: string; body: string }[] {
  const out: { id: number; at: Date; title: string; body: string }[] = []
  if (data.settings.classPreviewOn === false) return out
  const today = todayStr()
  const summaries = currentSummaries(data)
  for (let i = 0; i < DAYS_AHEAD; i++) {
    const day = addDays(today, i)
    const at = reminderDateTime(day, data.settings.classPreviewTime ?? data.settings.notificationTime)
    if (at.getTime() <= now.getTime()) continue
    const content = buildTomorrowPlanContent(data, addDays(day, 1), { summaries, advice: i < ADVICE_DAYS })
    if (!content) continue
    out.push({ id: TOMORROW_BASE_ID + i, at, ...content })
  }
  return out
}

/** Arm/disarm both recurring daily notifications. Called whenever data or
 *  settings change while the app is open (native only; web relies on the
 *  open-app checks). Content is a snapshot taken now — the app re-syncs on
 *  every launch, which keeps the plan fresh in practice. */
export async function syncDailyNotifications(data: AppData): Promise<void> {
  if (!isNative()) return
  try {
    await LocalNotifications.cancel({ notifications: allDailyIds().map((id) => ({ id })) })
  } catch {
    /* nothing armed yet */
  }
  const now = new Date()
  const planned = [...plannedEveningNudges(data, now), ...plannedTomorrowPlans(data, now)]
  if (planned.length === 0) return
  if (!(await ensureNativePermission())) return
  await LocalNotifications.schedule({
    notifications: planned.map((n) => ({
      id: n.id,
      title: n.title,
      body: n.body,
      schedule: { at: n.at, allowWhileIdle: true },
      smallIcon: 'ic_stat_icon_config_sample',
    })),
  })
}
