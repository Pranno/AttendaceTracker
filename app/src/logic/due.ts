// When a deadline is really due, and when its reminders come.
//
//  • With a time ("30 Jan, 5 PM") it is due at that moment.
//  • Without one it has to be finished the day BEFORE: "30 Jan" counts as
//    29 Jan, 11:59 PM. The written date stays visible.
//
// The background email check (android …/ReminderTimes.java) follows the same
// rules — keep them in step.

import type { DateStr } from '../data/model'
import { addDays, diffDays, formatShort, fromDate, pad2, toDate } from './dates'

export interface Due {
  dueDate: DateStr
  /** "17:00"; missing = no time given */
  time?: string
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
export const hasTime = (d: Due): boolean => TIME.test(d.time ?? '')

function at(date: DateStr, time: string): Date {
  const [h, m] = time.split(':').map(Number)
  const x = toDate(date)
  x.setHours(h, m, 0, 0)
  return x
}

/** The moment it must be finished by. */
export function dueMoment(d: Due): Date {
  return hasTime(d) ? at(d.dueDate, d.time!) : at(addDays(d.dueDate, -1), '23:59')
}

/** Too late? Without a time that is only after the written day has ended. */
export function isOver(d: Due, now = new Date()): boolean {
  return hasTime(d) ? dueMoment(d) <= now : d.dueDate < fromDate(now)
}

/** "17:05" → "5:05 PM" */
export function clock(time: string): string {
  const [h, m] = time.split(':').map(Number)
  return `${h % 12 === 0 ? 12 : h % 12}:${pad2(m)} ${h < 12 ? 'AM' : 'PM'}`
}

/** "30 Jan, 5:00 PM" / "30 Jan · finish by 29 Jan, 11:59 PM" */
export function dueText(d: Due, now = new Date()): string {
  const year = d.dueDate.slice(0, 4) !== String(now.getFullYear())
  const day = formatShort(d.dueDate, year)
  return hasTime(d) ? `${day}, ${clock(d.time!)}` : `${day} · finish by ${formatShort(addDays(d.dueDate, -1))}, 11:59 PM`
}

/** "in 3 days", "tomorrow", "in 5 h", "in 20 min", "today", "2 days overdue" */
export function leftText(d: Due, now = new Date()): string {
  const today = fromDate(now)
  if (isOver(d, now)) {
    const days = diffDays(d.dueDate, today)
    return days < 1 ? 'overdue' : days === 1 ? 'since yesterday' : `${days} days overdue`
  }
  const mins = Math.ceil((dueMoment(d).getTime() - now.getTime()) / 60_000)
  if (mins <= 0) return 'today' // no time given, and it is the written day
  if (mins < 60) return `in ${mins} min`
  if (mins < 24 * 60) return `in ${Math.floor(mins / 60)} h`
  const days = diffDays(today, fromDate(dueMoment(d)))
  return days <= 1 ? 'tomorrow' : `in ${days} days`
}

/** Sort key and grouping for lists. */
export type DueGroup = 'over' | 'today' | 'week' | 'later'
export function groupOf(d: Due, now = new Date()): DueGroup {
  if (isOver(d, now)) return 'over'
  const days = diffDays(fromDate(now), fromDate(dueMoment(d)))
  return days <= 0 ? 'today' : days <= 7 ? 'week' : 'later'
}
export const byDue = (a: Due, b: Due): number => dueMoment(a).getTime() - dueMoment(b).getTime()

/** Every deadline is announced this often. The stage number is part of the
 *  notification's id, so don't renumber. */
export const REMINDERS: { stage: number; minutes: number; title: string }[] = [
  { stage: 0, minutes: 10 * 1440, title: '10 days left' },
  { stage: 1, minutes: 7 * 1440, title: '7 days left' },
  { stage: 2, minutes: 3 * 1440, title: '3 days left' },
  { stage: 3, minutes: 1440, title: '1 day left' },
  { stage: 4, minutes: 720, title: '12 hours left' },
  { stage: 5, minutes: 360, title: '6 hours left' },
  { stage: 6, minutes: 120, title: '2 hours left' },
  { stage: 7, minutes: 10, title: '10 minutes left' },
]

/** When each reminder comes. `dayTime`: for deadlines without a time the
 *  "days left" ones come at this time of day instead of at 11:59 PM. */
export function reminderTimes(d: Due, dayTime: string): { stage: number; title: string; at: Date }[] {
  const due = dueMoment(d)
  return REMINDERS.map((r) => {
    if (r.minutes < 1440) return { stage: r.stage, title: r.title, at: new Date(due.getTime() - r.minutes * 60_000) }
    // whole days on the calendar, so a clock change can't shift them by an hour
    const day = addDays(fromDate(due), -r.minutes / 1440)
    const time = hasTime(d) ? d.time! : TIME.test(dayTime) ? dayTime : '18:00'
    return { stage: r.stage, title: r.title, at: at(day, time) }
  })
}
