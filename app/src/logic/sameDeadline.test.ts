import { describe, expect, it } from 'vitest'
import { EMPTY_DATA, type AppData } from '../data/model'
import { extractDeadlines } from './deadlines'
import { findSameDeadline } from './sameDeadline'

const data = (title: string, subjectId?: string): AppData => ({
  ...structuredClone(EMPTY_DATA),
  subjects: [{ id: 's', shortName: 'DBMS', fullName: 'Database Management', nicknames: [] }, { id: 'c', shortName: 'CN', fullName: 'Networks', nicknames: [] }],
  deadlines: [{ id: 'd', title, dueDate: '2027-01-30', subjectId, done: false, tentative: false, reminderDates: [] }],
})
const kind = (have: string, title: string, dueDate = '2027-01-30', source?: string, subject?: string, haveSubject?: string) =>
  findSameDeadline(data(have, haveSubject), { title, dueDate, source, subjectId: subject })?.kind ?? null

describe('same deadline?', () => {
  it('the same thing in other words', () => {
    expect(kind('DBMS assignment submission', 'DBMS assignment')).toBe('same')
    expect(kind('DBMS assignment', 'Please submit the DBMS assignment')).toBe('same')
    expect(kind('Exam forms', 'Last date for exam form')).toBe('same')
    expect(kind('Database assignment', 'DBMS assignment', undefined, undefined, 's', 's')).toBe('same')
  })
  it('different things stay apart', () => {
    expect(kind('DBMS assignment 1', 'DBMS assignment 2')).toBeNull()
    expect(kind('DBMS first assignment', 'DBMS second assignment')).toBeNull()
    expect(kind('DBMS exam', 'DBMS lab exam')).toBeNull()
    expect(kind('DBMS exam', 'CN exam')).toBeNull()
    expect(kind('Assignment', 'Assignment', undefined, undefined, 'c', 's')).toBeNull()
  })
  it('another day: moved only if the text says so', () => {
    expect(kind('DBMS assignment', 'DBMS assignment', '2027-02-05', 'DBMS assignment extended to 5 Feb')).toBe('moved')
    expect(kind('CN lab report', 'CN lab report', '2027-02-05', 'CN lab report by 5 Feb')).toBe('other-date')
  })
  it('the reader takes the new date and a clean title', () => {
    const read = (t: string) => extractDeadlines(t, '2026-12-24').map((d) => [d.title, d.dueDate])
    expect(read('DBMS assignment submission extended to 5 Feb')).toEqual([['DBMS assignment submission', '2027-02-05']])
    expect(read('DBMS assignment submission has been extended from 30 Jan to 5 Feb')).toEqual([['DBMS assignment submission', '2027-02-05']])
    expect(read('Reminder: DBMS assignment submission on 30 Jan')).toEqual([['DBMS assignment submission', '2027-01-30']])
  })
})
