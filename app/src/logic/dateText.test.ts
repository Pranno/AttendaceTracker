import { describe, expect, it } from 'vitest'
import { extractDeadlines } from './deadlines'
import { extractHolidays } from './holidays'

// "Today" is 24 December 2026. The background email check has the same cases
// in android/app/src/test/…/EmailDatesTest.java — keep them in step.
const TODAY = '2026-12-24'
const due = (t: string) => extractDeadlines(t, TODAY).map((d) => d.dueDate)

describe('ways of writing a date', () => {
  for (const d of ['6 Jan', '6th January', '6th of January', '6-Jan-2027', '06/Jan/27', '6-Jan-27', 'Jan 6, 2027', 'January 6', '6 Jan, 2027',
    '6 Janaury', '6/1', '06.01.2027', '6-1-2027', '6 Jan 10 am', '6 Jan 10-12']) {
    it(d, () => expect(due(`Submit report by ${d}`)).toEqual(['2027-01-06']))
  }
  it('the date does not stay in the title', () => {
    for (const d of ['6-Jan-2027', '6th of January', 'January 6, 2027']) {
      expect(extractDeadlines(`DBMS report submission by ${d}`, TODAY)[0].title).toBe('DBMS report submission')
    }
  })
  it('times, units and marks are not dates', () => {
    expect(due('Exam 10-12 noon on units 1-5, 9.10 am, on 6 Jan')).toEqual(['2027-01-06'])
    expect(due('Submit assignment of 10 marks by 6 Jan')).toEqual(['2027-01-06'])
    expect(due('Submit by 31/2')).toEqual([])
  })
  it('holiday notices read them too', () => {
    const h = extractHolidays('College will remain closed from 25-Dec-2026 to 1st of January on account of Christmas', TODAY)
    expect(h).toMatchObject([{ startDate: '2026-12-25', endDate: '2027-01-01', label: 'Christmas' }])
  })
})
