import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppData } from '../data/model'
import { DEFAULT_SETTINGS, EMPTY_DATA } from '../data/model'
import { AppProvider, useApp } from '../data/store'
import { normalizeData } from '../data/storage'
import { applyImport } from './applyImport'
import { buildReport, markFor, slotsForDate } from './attendance'
import { weekdayOf } from './dates'
import { switchTimetable } from './newTimetable'
import { projectSubjectMonth } from './projection'
import type { ParsedEntry } from './timetableImport'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const TODAY = '2026-12-24' // Thursday
beforeEach(() => { vi.useFakeTimers({ now: new Date(`${TODAY}T14:00:00`), toFake: ['Date'] }); localStorage.clear() })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

const base = (): AppData => ({
  ...structuredClone(EMPTY_DATA),
  subjects: [{ id: 's', shortName: 'WAD', fullName: 'WAD', nicknames: [] }],
  slots: [1, 2, 3, 4, 5].map((weekday) => ({ id: `k${weekday}`, subjectId: 's', weekday, startTime: '10:00', endTime: '11:00', type: 'lecture' as const, room: '', teacher: '', validFrom: '2026-08-01', validUntil: null })),
  settings: { ...DEFAULT_SETTINGS, semesterStart: '2026-08-01', semesterEnd: '2027-01-31' },
})
let app: ReturnType<typeof useApp>
async function open(d: AppData) {
  localStorage.setItem('attendancetracker.data.v1', JSON.stringify(d))
  const Probe = () => { app = useApp(); return null }
  await act(async () => { createRoot(document.createElement('div')).render(createElement(AppProvider, null, createElement(Probe))) })
}
const card = (d: AppData, today = TODAY) => buildReport(d, today, '2026-08-01', today).bySubject[0]
const plan = (d: AppData, today = TODAY, m = '2026-12') => projectSubjectMonth(d, 's', m, today)

describe('typed college totals', () => {
  const typed = (asOf: string) => { const d = base(); Object.assign(d.subjects[0], { typedHeld: 100, typedAttended: 80, typedAsOf: asOf }); return d }
  const absences = (d: AppData, from: number, to: number) => {
    for (let i = from; i <= to; i++) {
      const date = `2026-12-${String(i).padStart(2, '0')}`
      if (weekdayOf(date) <= 5) d.marks.push({ id: date, date, slotId: `k${weekdayOf(date)}`, status: 'absent' })
    }
    return d
  }
  it('later marks count on top; the card and the plan agree', () => {
    const d = absences(typed('2026-11-30'), 1, 23) // 17 classes missed since
    expect([card(d).held, card(d).attended, card(d).status]).toEqual([117, 80, 'below'])
    const p = plan(d)
    expect([p.priorHeld + p.absentInMonth, p.priorAttended]).toEqual([117, 80])
    expect([p.classesInMonth, p.classesLeft, p.status]).toEqual([23, 6, 'below'])
  })
  it('typed during the month: what they already hold is not counted again', () => {
    const d = absences(typed('2026-12-18'), 1, 23) // only 21, 22, 23 Dec are after it
    expect([card(d).held, card(d).attended]).toEqual([103, 80])
    const p = plan(d)
    expect([p.priorHeld, p.classesInMonth, p.absentInMonth, p.classesLeft, p.typedUntil]).toEqual([100, 9, 3, 6, '2026-12-18'])
  })
  it('next month starts from the same numbers', () => {
    const d = absences(typed('2026-12-24'), 1, 23)
    const jan = plan(d, TODAY, '2027-01')
    expect([jan.priorHeld, jan.priorAttended]).toEqual([105, 85]) // + 25, 28–31 Dec, assumed attended
  })
  it('totals typed in an older version count up to the update', () => {
    const d = typed('x'); delete d.subjects[0].typedAsOf
    expect(normalizeData(d).subjects[0].typedAsOf).toBe(TODAY)
  })
})

describe('editing a class', () => {
  it('keeps the attendance already marked that day', async () => {
    await open(base())
    act(() => app.setMark(TODAY, 'k4', 'absent'))
    const before = card(app.data)
    act(() => app.changeSlotFrom('k4', { room: '204' }, TODAY))
    const [now] = slotsForDate(app.data, TODAY)
    expect([now.room, markFor(app.data, TODAY, now.id)]).toEqual(['204', 'absent'])
    expect([card(app.data).held, card(app.data).attended]).toEqual([before.held, before.attended])
  })
  it('marks lost this way before are found again', () => {
    const d = base()
    d.slots = d.slots.map((s) => (s.id === 'k4' ? { ...s, validUntil: '2026-12-16' } : s))
    d.slots.push({ ...d.slots[3], id: 'new', validFrom: '2026-12-17', validUntil: null })
    d.marks.push({ id: 'm', date: '2026-12-17', slotId: 'k4', status: 'absent' }, { id: 'n', date: '2026-12-10', slotId: 'k4', status: 'present' })
    expect(normalizeData(d).marks.map((m) => [m.date, m.slotId])).toEqual([['2026-12-17', 'new'], ['2026-12-10', 'k4']])
  })
})

describe('a new timetable', () => {
  const entry = (weekday: number, startTime: string): ParsedEntry =>
    ({ raw: '', subjectShort: 'WAD', type: 'lecture', teacher: '', room: '', weekday, startTime, endTime: `${Number(startTime.slice(0, 2)) + 1}:00`, needsReview: false })
  const imported = [entry(1, '10:00'), entry(2, '10:00'), entry(3, '10:00'), entry(4, '14:00'), entry(5, '10:00')]
  it('replaces moved classes from the chosen day, without touching the past', () => {
    const d = base()
    d.marks.push({ id: 'm', date: TODAY, slotId: 'k4', status: 'present' })
    const r = applyImport(d, imported, [], TODAY)
    expect([r.newSlots.length, r.alreadyThere, r.missing.map((s) => s.id)]).toEqual([1, 4, ['k4']])
    const after = switchTimetable(d, r.newSlots, r.missing, TODAY)
    expect(card(after).held).toBe(card(d).held)
    expect(slotsForDate(after, TODAY).map((s) => [s.startTime, markFor(after, TODAY, s.id)])).toEqual([['14:00', 'present']])
    expect(slotsForDate(after, '2026-12-17').map((s) => s.startTime)).toEqual(['10:00'])
  })
  it('the same timetable again: nothing is missing', () => {
    expect(applyImport(base(), [1, 2, 3, 4, 5].map((w) => entry(w, '10:00')), [], TODAY).missing).toEqual([])
  })
})

describe('a lecture added by hand', () => {
  const lecture = { subjectId: 's', weekday: 3, startTime: '15:00', endTime: '16:00', type: 'lecture' as const, room: '', teacher: '', validFrom: TODAY, validUntil: null }
  it('from today: no attendance for the weeks before, also after changing the semester dates', async () => {
    const d = base()
    d.settings.semesterStart = null
    d.settings.semesterEnd = null
    await open(d)
    act(() => app.addSlot(lecture, { fromExactDate: true }))
    act(() => app.updateSettings({ semesterStart: '2026-08-01', semesterEnd: '2027-01-31' }))
    expect(app.data.slots[5].validFrom).toBe(TODAY)
    expect(card(app.data).held).toBe(card(base()).held)
  })
})

describe('storage full', () => {
  it('is reported, and archiving changes nothing', async () => {
    await open(base())
    const real = Storage.prototype.setItem
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    act(() => app.setMark(TODAY, 'k4', 'present'))
    expect(app.saveFailed).toBe(true)
    expect(() => app.archiveSemester()).toThrow(/enough storage/)
    expect(app.data.slots).toHaveLength(5)
    full.mockImplementation(function (this: Storage, k: string, v: string) { real.call(this, k, v) })
    act(() => { expect(app.retrySave()).toBe(true) })
    expect(app.saveFailed).toBe(false)
    expect(JSON.parse(localStorage.getItem('attendancetracker.data.v1')!).marks).toHaveLength(1)
  })
})
