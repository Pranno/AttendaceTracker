import { describe, expect, it } from 'vitest'
import { extractDeadlines } from './deadlines'
import { toExtracted } from './smartDeadlines'
import { readTime } from './timeText'

// Same cases as EmailDatesTest.java (background email check).
const CASES: [string, string | undefined][] = [
  ['Submit by 30 Jan 5 pm', '17:00'],
  ['Submit by 30 Jan, 5.30 PM', '17:30'],
  ['Submit by 30 Jan 5:30 p.m.', '17:30'],
  ['Submit by 5pm on 30/1', '17:00'],
  ['Submit by 30 Jan 17:00', '17:00'],
  ['Submit by 30 Jan 1700 hrs', '17:00'],
  ['Submit by 30 Jan 5:00', '17:00'],
  ['Submit by 30 Jan 11:59 PM', '23:59'],
  ['Submit before midnight 30 Jan', '23:59'],
  ['Submit by 12 noon, 30 Jan', '12:00'],
  ['Submit by 30 Jan EOD', '23:59'],
  ['DBMS exam 30 Jan 10-12 noon', '10:00'],
  ['DBMS exam 30 Jan, 2-4 pm', '14:00'],
  ['DBMS exam 30 Jan 10 am to 1 pm', '10:00'],
  ['DBMS exam 30 Jan 10.30 - 11.30', '10:30'],
  ['Fee payment on 30 Jan between 10 am and 5 pm', '17:00'],
  ['Office opens 10 am, submit before 4 pm on 30 Jan', '16:00'],
  ['Exam on 30 Jan', undefined],
  ['Exam on units 1-5, 30 Jan', undefined],
  ['Exam on 30.01.2027', undefined],
  ['Submit from 06.01 - 08.01', undefined],
  ['Submit 10 copies by 30 Jan', undefined],
  ['Assignment 3 and 4 by 30 Jan', undefined],
]

describe('reading the time', () => {
  for (const [line, time] of CASES) it(`${line} → ${time ?? 'none'}`, () => expect(readTime(line)).toBe(time))
})

describe('deadline readers', () => {
  const read = (t: string) => extractDeadlines(t, '2026-12-24').map((d) => [d.title, d.dueDate, d.time])
  it('Standard: time goes to the deadline, not into the title', () => {
    expect(read('DBMS report submission by 30 Jan 5 pm')).toEqual([['DBMS report submission', '2027-01-30', '17:00']])
    expect(read('DBMS exam on 30 Jan at 10:30 am')).toEqual([['DBMS exam', '2027-01-30', '10:30']])
    expect(read('DBMS exam on 30 Jan')).toEqual([['DBMS exam', '2027-01-30', undefined]])
  })
  it('Standard: a time on the next line belongs to the date above', () => {
    expect(read('WAD exam on 30 Jan\nTime: 10 am to 12 pm\nVenue: 204')[0][2]).toBe('10:00')
    expect(read('WAD exam on 30 Jan\nOffice hours 10 am to 5 pm')[0][2]).toBeUndefined()
  })
  it('Smart: takes the time, but not one the message doesn’t have', () => {
    const item = { title: 'Report', dueDate: '2027-01-30', dueTime: '17:00', sourceLine: 'x' }
    expect(toExtracted([item], [], '2026-12-24', undefined, 'Report by 30 Jan 5 pm')[0].time).toBe('17:00')
    expect(toExtracted([{ ...item, dueTime: '23:59' }], [], '2026-12-24', undefined, 'Report by 30 Jan')[0].time).toBeUndefined()
    expect(toExtracted([{ ...item, dueTime: '' }], [], '2026-12-24', undefined, 'Report by 30 Jan 5 pm')[0].time).toBeUndefined()
  })
})
