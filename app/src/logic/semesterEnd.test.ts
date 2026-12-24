import { describe, expect, it } from 'vitest'
import type { AppData, Slot } from '../data/model'
import { DEFAULT_SETTINGS, EMPTY_DATA } from '../data/model'
import { buildReport, slotsForDate } from './attendance'
import { projectSubjectMonth } from './projection'
import { buildTomorrowPlanContent } from './reminders'
import { weekdayOf } from './dates'

const TODAY = '2026-12-24'
/** One class every weekday since 1 August. */
function daily(settings: Partial<AppData['settings']> = {}, type: Slot['type'] = 'lecture'): AppData {
  return {
    ...structuredClone(EMPTY_DATA),
    subjects: [{ id: 's', shortName: 'WAD', fullName: 'WAD', nicknames: [] }],
    slots: [1, 2, 3, 4, 5].map((weekday) => ({
      id: `k${weekday}`, subjectId: 's', weekday, startTime: '10:00', endTime: '11:00', type, room: '', teacher: '',
      validFrom: '2026-08-01', validUntil: null,
    })),
    settings: { ...DEFAULT_SETTINGS, semesterStart: '2026-08-01', ...settings },
  }
}
const card = (d: AppData, today = TODAY) => buildReport(d, today, '2026-08-01', today).bySubject[0]

describe('after the semester end date', () => {
  const d = daily({ semesterEnd: '2026-11-27' })
  it('no more classes are scheduled or counted', () => {
    expect(slotsForDate(d, '2026-11-27')).toHaveLength(1)
    expect(slotsForDate(d, '2026-11-30')).toHaveLength(0)
    expect(card(d).held).toBe(card(d, '2026-11-28').held)
  })
  it('no "tomorrow\'s classes"', () => {
    expect(buildTomorrowPlanContent(d, '2026-12-28')).toBeNull()
    expect(buildTomorrowPlanContent(daily(), '2026-12-28')).not.toBeNull()
  })
  it('the month plan has nothing left', () => {
    const p = projectSubjectMonth(d, 's', '2026-12', TODAY)
    expect([p.classesInMonth, p.classesLeft, p.mustAttend, p.canSkip, p.outOfReach]).toEqual([0, 0, 0, 0, false])
    expect(p.verdict).toMatch(/No classes left this month/)
  })
})

describe('month plan with past classes nobody marked', () => {
  const plan = (d: AppData, m = '2026-12') => projectSubjectMonth(d, 's', m, TODAY)
  it('only today and later is left; the rest counts like on the subject card', () => {
    const d = daily({ semesterEnd: '2027-01-31' })
    const p = plan(d)
    expect([p.classesInMonth, p.unmarkedPast, p.classesLeft]).toEqual([23, 17, 6]) // 24, 25, 28–31 Dec left
    const c = card(d)
    expect(p.priorHeld + p.unmarkedPast).toBe(c.held)
    expect(p.priorAttended + p.unmarkedAttended).toBe(c.attended)
  })
  it('"count unmarked as present"', () => {
    const p = plan(daily({ unmarkedAsPresent: true }))
    expect([p.unmarkedPast, p.unmarkedAttended, p.classesLeft]).toEqual([17, 17, 6])
  })
  it('"count from today only" leaves them out completely', () => {
    const p = plan(daily({ ignorePastAttendance: true, countFromDate: '2026-12-14' }))
    expect([p.classesInMonth, p.unmarkedPast, p.classesLeft]).toEqual([6, 0, 6])
  })
  it('a finished month shows what it ended on, not classes to skip', () => {
    const p = plan(daily(), '2026-11')
    expect([p.classesLeft, p.canSkip, p.mustAttend]).toEqual([0, 0, 0])
    expect(p.verdict).toBe('Finished at 80.2%') // 86 classes at 80% = 69
  })
  it('a two-period lab marked once is one finished class', () => {
    const d = daily({}, 'lab')
    d.slots.push(...d.slots.map((s) => ({ ...s, id: `${s.id}b`, startTime: '11:00', endTime: '12:00' })))
    d.marks = Array.from({ length: 23 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`)
      .filter((x) => weekdayOf(x) <= 5)
      .map((date) => ({ id: date, date, slotId: `k${weekdayOf(date)}`, status: 'present' as const }))
    const p = plan(d)
    expect([p.classesInMonth, p.presentInMonth, p.unmarkedPast, p.classesLeft]).toEqual([23, 17, 0, 6])
  })
})
