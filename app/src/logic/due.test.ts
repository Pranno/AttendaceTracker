import { describe, expect, it } from 'vitest'
import { dueMoment, dueText, groupOf, isOver, leftText, reminderTimes } from './due'

const s = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
const day = { dueDate: '2027-01-30' }
const timed = { dueDate: '2027-01-30', time: '17:00' }
const at = (t: string) => new Date(t)

describe('when it is due', () => {
  it('no time given: 11:59 PM the day before', () => {
    expect(s(dueMoment(day))).toBe('2027-01-29 23:59')
    expect(s(dueMoment({ dueDate: '2027-01-01' }))).toBe('2026-12-31 23:59')
    expect(dueText(day, at('2027-01-10T10:00'))).toBe('30 Jan · finish by 29 Jan, 11:59 PM')
  })
  it('a time is taken as it is', () => {
    expect(s(dueMoment(timed))).toBe('2027-01-30 17:00')
    expect(dueText(timed, at('2027-01-10T10:00'))).toBe('30 Jan, 5:00 PM')
  })
  it('overdue only when it is really too late', () => {
    expect(isOver(day, at('2027-01-30T12:00'))).toBe(false)
    expect(isOver(day, at('2027-01-31T00:01'))).toBe(true)
    expect(isOver(timed, at('2027-01-30T16:59'))).toBe(false)
    expect(isOver(timed, at('2027-01-30T17:00'))).toBe(true)
  })
  it('time left', () => {
    expect(['2027-01-10T10:00', '2027-01-28T10:00', '2027-01-29T18:59', '2027-01-29T23:39', '2027-01-30T09:00', '2027-02-02T09:00'].map((t) => leftText(day, at(t)))).toEqual(
      ['in 19 days', 'tomorrow', 'in 5 h', 'in 20 min', 'today', '3 days overdue'])
    expect(groupOf(day, at('2027-01-29T09:00'))).toBe('today')
    expect(groupOf(timed, at('2027-01-29T09:00'))).toBe('week')
  })
})

describe('reminders: 10, 7, 3, 1 days, 12, 6, 2 hours, 10 minutes', () => {
  it('with a time, counted from exactly that time', () => {
    expect(reminderTimes(timed, '18:00').map((r) => s(r.at))).toEqual([
      '2027-01-20 17:00', '2027-01-23 17:00', '2027-01-27 17:00', '2027-01-29 17:00',
      '2027-01-30 05:00', '2027-01-30 11:00', '2027-01-30 15:00', '2027-01-30 16:50'])
  })
  it('without a time, the day reminders come at the chosen time of day', () => {
    expect(reminderTimes(day, '18:00').map((r) => s(r.at))).toEqual([
      '2027-01-19 18:00', '2027-01-22 18:00', '2027-01-26 18:00', '2027-01-28 18:00',
      '2027-01-29 11:59', '2027-01-29 17:59', '2027-01-29 21:59', '2027-01-29 23:49'])
  })
})
