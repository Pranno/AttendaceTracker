import { describe, expect, it } from 'vitest'
import { categorize, collegeDomain, collegeDomainOf, emailCategory, fromCollege, importantSubjectPattern } from './deadlineCategory'

describe('deadline categories (what may be auto-added from email)', () => {
  const cases: [string, string][] = [
    ['Mid-sem exam of SDC on 2 Dec', 'exam'],
    ['Hall ticket download from 8/12', 'exam'],
    ['WAD lab file submission by 27/11', 'submission'],
    ['Mini project report to be submitted', 'submission'],
    ['Fill the exam form before 30/11', 'form'],
    ['Exam fee payment last date 28 Nov', 'form'],
    ['Elective course registration closes 1 Dec', 'form'],
    ['Annual cultural fest on 15 Dec', 'event'],
    ['Convocation ceremony on 20 Dec', 'event'],
    ['Apply for the merit scholarship by 30/11', 'other'],
    ['Scholarship form last date 30/11', 'other'], // a form, but a scholarship one
    ['Internship applications close on 5/12', 'other'],
    ['Register for the national hackathon by 3/12', 'other'],
    ['Webinar on AI careers, register by 2/12', 'other'],
    ['Something due on 4/12', 'other'],
    ['MahaDBT form last date 31 Jan', 'other'],
    ['External viva on 31 Jan', 'exam'],
    ['Internship report submission by 31 Jan', 'submission'],
  ]
  for (const [t, c] of cases) it(`${t} → ${c}`, () => expect(categorize(t)).toBe(c))

  it('college domain from the connected account', () => {
    expect(collegeDomainOf('pranjal@vupune.ac.in')).toBe('vupune.ac.in')
    expect(collegeDomainOf('me@gmail.com')).toBeNull()
    expect(fromCollege('Exam Cell <exams@vupune.ac.in>', 'vupune.ac.in')).toBe(true)
    expect(fromCollege('CSE <hod@cse.vupune.ac.in>', 'vupune.ac.in')).toBe(true)
    expect(fromCollege('Scholarships <noreply@buddy4study.com>', 'vupune.ac.in')).toBe(false)
    // personal Gmail connected: any college-type address, not everybody
    expect(fromCollege('anyone@x.com', null)).toBe(false)
    expect(fromCollege('Exam Cell <exams@vupune.ac.in>', null)).toBe(true)
    // connected with a student sub-domain
    expect(collegeDomainOf('me@students.vupune.ac.in')).toBe('vupune.ac.in')
    // look-alikes
    expect(fromCollege('exams@vupune.ac.in <spam@x.com>', 'vupune.ac.in')).toBe(false)
    expect(fromCollege('a@vupune.ac.in.x.com', 'vupune.ac.in')).toBe(false)
    expect(fromCollege('a@notvupune.ac.in', 'vupune.ac.in')).toBe(false)
  })

  it('background pattern covers the chosen categories only', () => {
    const re = new RegExp(importantSubjectPattern(['exam', 'form']).replace('(?i)', ''), 'i')
    expect(re.test('Mid-sem exam timetable')).toBe(true)
    expect(re.test('Exam form submission')).toBe(true)
    expect(re.test('Annual fest')).toBe(false)
  })
})

describe('background email check: which subjects are added', () => {
  const all = new RegExp(importantSubjectPattern(['exam', 'submission', 'form', 'event']).replace('(?i)', ''), 'i')
  for (const s of ['Feedback for guest session', 'Formal dress code', 'Testimonials wanted', 'College closed on 25 December', 'Christmas vacation'])
    it(`not: ${s}`, () => expect(all.test(s)).toBe(false))
  for (const s of ['Exam fees', 'Lab reports', 'Mid-sem timetable', 'Elective registration', 'Annual day', 'Assignments due'])
    it(`yes: ${s}`, () => expect(all.test(s)).toBe(true))
  it('an exam form is a form, not an exam', () => {
    const exams = new RegExp(importantSubjectPattern(['exam']).replace('(?i)', ''), 'i')
    expect(exams.test('Exam form last date')).toBe(false)
    expect(exams.test('DBMS exam')).toBe(true)
  })
})

describe('Gemini’s category is checked', () => {
  const at = (cat: Parameters<typeof emailCategory>[0], title: string, line: string, subject = '', body = '') => emailCategory(cat, { title, line, subject, body })
  it('scholarships and the like are never an official form', () => {
    expect(at('form', 'Scholarship form', 'Fill the scholarship form by 31 Jan')).toBe('other')
    expect(at('form', 'Submit renewal application', 'Last date 31 Jan', 'MahaDBT Scholarship renewal')).toBe('other')
    expect(at('form', 'Register', 'Last date 31 Jan', 'Important notice', 'The scholarship is open. Scholarship amount: …')).toBe('other')
    expect(at('event', 'Register', 'Register by 31 Jan', 'National hackathon')).toBe('other')
  })
  it('real college work stays', () => {
    expect(at('form', 'Exam form', 'Fill the exam form by 31 Jan', 'Exam form', 'Scholarship students pay less. Scholarship proof needed.')).toBe('form')
    expect(at('exam', 'DBMS exam', 'DBMS exam 31 Jan', 'Exams and scholarship notice')).toBe('exam')
    expect(at('submission', 'Internship report', 'Internship report submission 31 Jan')).toBe('submission')
    expect(at(undefined, 'Exam fee', 'Exam fee by 31 Jan')).toBe('form')
  })
  it('the college domain can be typed in Settings', () => {
    for (const d of ['mycollege.org', '@mycollege.org', 'exam@mycollege.org', 'www.mycollege.org/']) expect(collegeDomain({ emailCollegeDomain: d }, 'me@gmail.com')).toBe('mycollege.org')
    expect(collegeDomain({ emailCollegeDomain: 'mycol' }, 'me@vupune.ac.in')).toBe('vupune.ac.in') // still typing
    expect(collegeDomain({}, 'me@gmail.com')).toBeNull()
  })
})
