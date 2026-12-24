// A new version of the timetable: which current classes it no longer has, and
// switching over from a given day without touching the attendance before it.

import type { AppData, DateStr, Slot } from '../data/model'
import { slotMatchesBatch } from '../data/model'
import { addDays } from './dates'

type Class = Omit<Slot, 'id'>
export const sameClass = (a: Class, b: Class): boolean =>
  a.subjectId === b.subjectId && a.weekday === b.weekday && a.startTime === b.startTime &&
  a.endTime === b.endTime && a.type === b.type && (a.batch ?? '') === (b.batch ?? '')

/** Your classes running on or after `day` that the imported timetable doesn't have. */
export function classesNotIn(data: AppData, imported: Class[], day: DateStr): Slot[] {
  return data.slots.filter((s) => (s.validUntil === null || s.validUntil >= day) && slotMatchesBatch(s.batch, data.settings.myBatch) && !imported.some((x) => sameClass(x, s)))
}

const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))

/** Point marks and teacher swaps from `day` on at another class. */
export function moveMarks(d: AppData, fromId: string, toId: string, day: DateStr): AppData {
  const taken = new Set(d.marks.filter((m) => m.slotId === toId).map((m) => m.date))
  return {
    ...d,
    marks: d.marks.map((m) =>
      m.slotId === fromId && m.date >= day && !taken.has(m.date) ? { ...m, slotId: toId, id: `${m.date}_${toId}` } : m),
    conversions: d.conversions.map((c) => (c.slotId === fromId && c.date >= day ? { ...c, slotId: toId } : c)),
  }
}

/** Use the new timetable from `day` on. `ending` (classesNotIn) stop the day
 *  before; `added` start on `day` — both used to run side by side from the
 *  semester start, so a class that only moved was counted twice. Attendance
 *  already marked from `day` on goes to the same subject's class that weekday. */
export function switchTimetable(data: AppData, added: Slot[], ending: Slot[], day: DateStr): AppData {
  const newSlots = added.map((s) => ({ ...s, validFrom: day, fixedStart: true }))
  const endingIds = new Set(ending.map((s) => s.id))
  let d: AppData = {
    ...data,
    slots: [
      ...data.slots
        .map((s) => (endingIds.has(s.id) ? { ...s, validUntil: addDays(day, -1) } : s))
        // one that only started on or after that day never ran: nothing to keep
        .filter((s) => !endingIds.has(s.id) || s.validUntil! >= s.validFrom),
      ...newSlots,
    ],
  }
  const used = new Set<string>()
  for (const old of ending) {
    const next = newSlots
      .filter((s) => s.subjectId === old.subjectId && s.weekday === old.weekday && !used.has(s.id))
      .sort((a, b) => Math.abs(mins(a.startTime) - mins(old.startTime)) - Math.abs(mins(b.startTime) - mins(old.startTime)))[0]
    if (!next) continue
    used.add(next.id)
    d = moveMarks(d, old.id, next.id, day)
  }
  return d
}
