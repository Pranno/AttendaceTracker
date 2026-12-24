import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppData, Deadline, Suggestion } from '../data/model'
import { EMPTY_DATA } from '../data/model'
import type { BackgroundAdded } from './gmailNative'
import type { InboxMessage } from './gmail'

const gmail = vi.hoisted(() => ({ inbox: [] as InboxMessage[], older: [] as InboxMessage[], background: [] as BackgroundAdded[], fetches: 0 }))
vi.mock('./gmail', async (orig) => ({
  ...(await orig<typeof import('./gmail')>()),
  hasGmailSetup: () => true,
  isConnected: async () => true,
  connectedEmail: async () => 'me@college.ac.in',
  fetchInbox: async (_max: number, _cfg: unknown, also: string[] = []) => {
    gmail.fetches += 1
    await new Promise((r) => setTimeout(r, 5))
    return [...gmail.inbox, ...gmail.older.filter((m) => also.includes(m.id))]
  },
}))
vi.mock('./gmailNative', async (orig) => ({
  ...(await orig<typeof import('./gmailNative')>()),
  takeBackgroundAdded: async () => gmail.background.splice(0),
  backgroundNotifiedIds: async () => [],
  backgroundPendingCount: async () => 0,
}))
import { autoCheckEmail, checkEmailForDeadlines, matchOf, whyNotAutoAdded, type EmailApi } from './emailCheck'

let data: AppData
const api: EmailApi = {
  addSuggestions: (s) => { data = { ...data, suggestions: [...data.suggestions, ...s] } },
  addDeadline: (d, id) => { data = { ...data, deadlines: [...data.deadlines, { reminderDates: [], tentative: false, done: false, ...d, id: id! } as Deadline] } },
  deleteDeadline: (id) => { data = { ...data, deadlines: data.deadlines.filter((d) => d.id !== id) } },
  dropSuggestions: (ids) => { data = { ...data, suggestions: data.suggestions.filter((s) => !ids.includes(s.id)) } },
  markEmailsRead: (ids) => { data = { ...data, readEmailIds: [...(data.readEmailIds ?? []), ...ids] } },
  updateDeadline: (id, p) => { data = { ...data, deadlines: data.deadlines.map((d) => (d.id === id ? { ...d, ...p } : d)) } },
  updateSuggestions: (p) => { data = { ...data, suggestions: data.suggestions.map((s) => (p.has(s.id) ? { ...s, ...p.get(s.id) } : s)) } },
}
const mail = (id: string, subject: string, body: string, date = '2026-12-23'): InboxMessage =>
  ({ id, subject, body, from: 'Exam Cell <exam@college.ac.in>', snippet: '', date })
const bg = (messageId: string, title: string, dueDate: string): BackgroundAdded => ({ messageId, title, dueDate, from: 'exam@college.ac.in', snippet: '' })
const check = () => checkEmailForDeadlines(() => data, api)
const list = () => data.deadlines.map((d) => `${d.title} ${d.dueDate}`).sort()

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-24T10:00:00'), toFake: ['Date'] })
  localStorage.clear()
  data = structuredClone(EMPTY_DATA)
  Object.assign(gmail, { inbox: [], older: [], background: [], fetches: 0 })
})
afterAll(() => { vi.useRealTimers() })

describe('dates that are over', () => {
  it('are neither added nor put up for review', async () => {
    gmail.inbox = [mail('a', 'WAD', 'WAD assignment submission was on 5 Nov'), mail('b', 'CN', 'CN exam was held on 20/12/2026')]
    await check()
    expect(data.deadlines).toEqual([])
    expect(data.suggestions).toEqual([])
  })
  it('a year-less date is worked out from the day the email was sent', async () => {
    gmail.inbox = [mail('a', 'WAD', 'WAD exam on 20 May', '2026-05-10')] // read in December: not May next year
    await check()
    expect(data.deadlines).toEqual([])
  })
  it('the time is read too: over once it has passed', async () => {
    gmail.inbox = [mail('a', 'WAD', 'WAD report submission 24 Dec 9 am\nCN report submission 24 Dec 5 pm')]
    await check()
    expect(data.deadlines.map((d) => [d.title, d.dueDate, d.time])).toEqual([['CN report submission', '2026-12-24', '17:00']])
  })
  it('today still counts', async () => {
    gmail.inbox = [mail('a', 'WAD', 'WAD assignment submission on 24 Dec')]
    await check()
    expect(list()).toEqual(['WAD assignment submission 2026-12-24'])
  })
})

describe('an email is dealt with once', () => {
  const submission = mail('a', 'DBMS', 'DBMS assignment submission by 5 Jan')
  it('a deleted deadline stays deleted after the history is cleared', async () => {
    gmail.inbox = [submission]
    await check()
    expect(list()).toHaveLength(1)
    data = { ...data, deadlines: [], suggestions: [] } // deleted, then "Clear history"
    await check()
    expect(data.deadlines).toEqual([])
    expect(data.suggestions).toEqual([])
  })
  it('an undone one is not added again', async () => {
    gmail.inbox = [submission]
    await check()
    data = { ...data, deadlines: [], suggestions: data.suggestions.map((s): Suggestion => ({ ...s, status: 'new', autoDeadlineId: undefined, undone: true })) }
    await check()
    expect(data.deadlines).toEqual([])
    expect(whyNotAutoAdded(data.suggestions[0], data.settings, 'college.ac.in')).toBe('you undid it')
  })
  it('two checks at the same time add it once', async () => {
    gmail.inbox = [submission]
    const [, r] = await Promise.all([autoCheckEmail(() => data, api), check()])
    expect(list()).toHaveLength(1)
    expect(data.suggestions).toHaveLength(1)
    expect(gmail.fetches).toBe(1)
    expect(r.autoAdded).toHaveLength(1) // Fetch still reports what was added
  })
  it('Fetch still checks when the automatic check had nothing to do', async () => {
    localStorage.setItem('at.gmail.lastAutoCheck.v1', String(Date.now()))
    gmail.inbox = [submission]
    await Promise.all([autoCheckEmail(() => data, api), check()])
    expect(list()).toHaveLength(1)
  })
})

describe('repeats and new dates', () => {
  it('a reminder email does not add a second deadline, but fills in the time', async () => {
    gmail.inbox = [mail('a', 'DBMS', 'DBMS assignment submission by 30 Jan')]
    await check()
    gmail.inbox = [mail('b', 'DBMS', 'Reminder: DBMS assignment on 30 Jan 5 pm')]
    await check()
    expect(data.deadlines.map((d) => [d.title, d.dueDate, d.time])).toEqual([['DBMS assignment submission', '2027-01-30', '17:00']])
    gmail.inbox = [mail('c', 'DBMS', 'Final reminder: submit DBMS assignment by 30 Jan')]
    data = { ...data, deadlines: data.deadlines.map((d) => ({ ...d, done: true })) }
    await check()
    expect(data.deadlines).toHaveLength(1) // finished: not again
  })
  it('an extended date waits for you, linked to the old one', async () => {
    gmail.inbox = [mail('a', 'DBMS', 'DBMS assignment submission by 30 Jan')]
    await check()
    gmail.inbox = [mail('b', 'DBMS', 'DBMS assignment submission extended from 30 Jan to 5 Feb')]
    await check()
    expect(list()).toEqual(['DBMS assignment submission 2027-01-30'])
    const s = data.suggestions.find((x) => x.messageId === 'b')!
    expect([s.status, s.date]).toEqual(['new', '2027-02-05'])
    expect(matchOf(data, s)).toMatchObject({ kind: 'moved', deadline: { dueDate: '2027-01-30' } })
  })
})

describe('emails the background check added from', () => {
  const schedule = mail('x', 'Exam schedule', 'DBMS exam on 5 Jan\nWAD exam on 7 Jan\nCN exam on 9 Jan')
  const all = ['CN exam 2027-01-09', 'DBMS exam 2027-01-05', 'WAD exam 2027-01-07']
  it('get all their dates, even right after another check and when no longer among the newest', async () => {
    localStorage.setItem('at.gmail.lastAutoCheck.v1', String(Date.now()))
    gmail.older = [schedule]
    gmail.background = [bg('x', 'Exam schedule', '2027-01-05')]
    await autoCheckEmail(() => data, api)
    expect(list()).toEqual(all)
    await check()
    expect(list()).toEqual(all)
  })
  it('keep the user’s own changes', async () => {
    gmail.background = [bg('x', 'Exam schedule', '2027-01-05')]
    await check() // email itself could not be read yet
    expect(list()).toEqual(['Exam schedule 2027-01-05'])
    data = { ...data, deadlines: data.deadlines.map((d) => ({ ...d, title: 'My DBMS exam' })) }
    gmail.inbox = [schedule]
    await check()
    expect(list()).toEqual(['CN exam 2027-01-09', 'My DBMS exam 2027-01-05', 'WAD exam 2027-01-07'])
  })
  it('stay when the app’s reader finds nothing in them', async () => {
    gmail.background = [bg('x', 'Exam form', '2027-01-05')]
    gmail.inbox = [mail('x', 'Exam form', 'see attachment')]
    await check()
    expect(list()).toEqual(['Exam form 2027-01-05'])
  })
  it('go to review when the full email turns out to be about a scholarship', async () => {
    gmail.background = [bg('x', 'Registration open', '2027-01-31')]
    gmail.inbox = [mail('x', 'Registration open', 'Last date for registration is 31 Jan\nThis scholarship is for all. Scholarship amount 10000')]
    await check()
    expect(data.deadlines).toEqual([])
    expect(data.suggestions).toMatchObject([{ status: 'new', category: 'other', date: '2027-01-31' }])
  })
  it('are removed when the date was really in the past (older versions rolled it to next year)', async () => {
    gmail.background = [bg('x', 'DBMS exam results', '2027-11-05')]
    gmail.inbox = [mail('x', 'DBMS exam results', 'The DBMS exam was held on 5 Nov')]
    await check()
    expect(data.deadlines).toEqual([])
  })
})
