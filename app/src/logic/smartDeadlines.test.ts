import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setGeminiKey } from './gemini'
import { deadlineReaderOf, readDeadlines, readDeadlinesFromMessages, toExtracted } from './smartDeadlines'

const subjects = [
  { shortName: 'WAD', fullName: 'Web Application Development' },
  { shortName: 'CP', fullName: 'Computer Programming' },
]

function answer(obj: unknown) {
  const fn = vi.fn(async () =>
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  )
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('Smart deadline reader', () => {
  beforeEach(() => setGeminiKey('AIzaTESTKEY1234'))
  afterEach(() => vi.unstubAllGlobals())

  it('is used once a key is saved, unless Standard was chosen', () => {
    expect(deadlineReaderOf({ deadlineReader: 'smart' })).toBe('smart')
    expect(deadlineReaderOf({ deadlineReader: 'standard' })).toBe('standard')
    expect(deadlineReaderOf({})).toBe('smart')
    setGeminiKey('')
    expect(deadlineReaderOf({ deadlineReader: 'smart' })).toBe('standard')
  })

  it('validates what Gemini returns', () => {
    const out = toExtracted(
      [
        { title: 'WAD lab file', dueDate: '2026-11-25', yearPrinted: false, subject: 'wad', sourceLine: 'Submit WAD lab file by 25/11', urls: ['https://x.com/f', 'not a url'] },
        { title: 'WAD lab file', dueDate: '2026-11-25', sourceLine: 'dup' }, // duplicate
        { title: 'Bad date', dueDate: '2026-02-31', sourceLine: '' }, // not a real date
        { title: '', dueDate: '2026-12-01', sourceLine: '' }, // no title
        { title: 'Quiz', dueDate: '2026-12-01', subject: 'XYZ', sourceLine: 'Quiz on 1 Dec', yearPrinted: true },
        { title: 'Exam', dueDate: '2027-01-10', yearPrinted: false, sourceLine: 'Exam on 10 Jan' },
      ],
      subjects,
      '2026-11-19',
    )
    expect(out).toEqual([
      { title: 'WAD lab file', dueDate: '2026-11-25', subjectHint: 'WAD', tentative: false, sourceLine: 'Submit WAD lab file by 25/11', urls: ['https://x.com/f'], category: 'submission' },
      { title: 'Quiz', dueDate: '2026-12-01', subjectHint: undefined, tentative: false, sourceLine: 'Quiz on 1 Dec', category: 'exam' },
      // year not written and rolled into next year → "next year?" like the Standard reader
      { title: 'Exam', dueDate: '2027-01-10', subjectHint: undefined, tentative: true, sourceLine: 'Exam on 10 Jan', category: 'exam' },
    ])
  })

  it('reads a pasted message with Gemini, sending today and the subject list', async () => {
    const fetchFn = answer({ deadlines: [{ title: 'CP assignment 3', dueDate: '2026-11-27', yearPrinted: false, subject: 'CP', sourceLine: 'CP assignment 3 next Friday' }] })
    const r = await readDeadlines('CP assignment 3 next Friday', '2026-11-19', subjects, 'smart')
    expect(r.reader).toBe('smart')
    expect(r.items.map((i) => i.title)).toEqual(['CP assignment 3'])
    const body = JSON.parse((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
    const prompt = body.contents[0].parts[0].text as string
    expect(prompt).toContain('Today is 2026-11-19')
    expect(prompt).toContain('CP (Computer Programming)')
  })

  it('falls back to the Standard reader and says why', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 429, message: 'quota' } }), { status: 429 })))
    const r = await readDeadlines('WAD assignment submission on 25/11', '2026-11-19', subjects, 'smart')
    expect(r.reader).toBe('standard')
    expect(r.fallbackReason).toMatch(/free limit/)
    expect(r.items[0].dueDate).toBe('2026-11-25')
  })

  it('reads many emails in ONE request', async () => {
    const fetchFn = answer({ emails: [{ id: 'm2', deadlines: [{ title: 'Fee payment', dueDate: '2026-12-05', sourceLine: 'Pay fees by 5 Dec' }] }] })
    const r = await readDeadlinesFromMessages(
      [{ id: 'm1', text: 'Hello, welcome to college' }, { id: 'm2', text: 'Pay fees by 5 Dec' }],
      '2026-11-19',
      subjects,
      'smart',
    )
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(r.byId.get('m1')).toEqual([])
    expect(r.byId.get('m2')?.[0].title).toBe('Fee payment')
  })
})

describe('Smart reader: holidays', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('returns holidays separately and validates them', async () => {
    setGeminiKey('AIzaTESTKEY1234')
    answer({
      deadlines: [{ title: 'WAD lab file submission', dueDate: '2026-11-27', sourceLine: 'WAD lab file submission on 27/11' }],
      holidays: [
        { label: 'Guru Nanak Jayanti', startDate: '2026-11-25', endDate: '2026-11-25', yearPrinted: false, sourceLine: 'College closed on 25/11' },
        { label: 'Bad', startDate: '2026-11-30', endDate: '2026-11-28', sourceLine: '' }, // end before start → dropped
      ],
    })
    const r = await readDeadlines('College closed on 25/11 …', '2026-11-20', subjects, 'smart')
    expect(r.items.map((i) => i.title)).toEqual(['WAD lab file submission'])
    expect(r.holidays).toEqual([{ label: 'Guru Nanak Jayanti', startDate: '2026-11-25', endDate: '2026-11-25', tentative: false, sourceLine: 'College closed on 25/11' }])
  })
  it('the Standard reader finds holidays too (and on fallback)', async () => {
    const r = await readDeadlines('Diwali vacation from 10/12 to 15/12', '2026-11-20', subjects, 'standard')
    expect(r.holidays.map((h) => `${h.startDate}→${h.endDate}`)).toEqual(['2026-12-10→2026-12-15'])
    expect(r.items).toEqual([])
  })
})

describe('emails read by Smart: dates without a year', () => {
  const item = { title: 'DBMS exam', dueDate: '2027-11-05', yearPrinted: false, sourceLine: 'held on 5 Nov' }
  it('are the ones nearest the day the email was sent', () => {
    expect(toExtracted([item], [], '2026-12-24', '2026-12-23')[0].dueDate).toBe('2026-11-05')
    expect(toExtracted([{ ...item, dueDate: '2027-01-05' }], [], '2026-12-24', '2026-12-23')[0].dueDate).toBe('2027-01-05')
  })
  it('a printed year, or a pasted message, is left alone', () => {
    expect(toExtracted([{ ...item, yearPrinted: true }], [], '2026-12-24', '2026-12-23')[0].dueDate).toBe('2027-11-05')
    expect(toExtracted([item], [], '2026-12-24')[0].dueDate).toBe('2027-11-05')
  })
})
