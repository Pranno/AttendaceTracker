import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppData, Deadline } from '../data/model'
import { EMPTY_DATA } from '../data/model'
import type { BackgroundRead } from './gmailNative'
import type { InboxMessage } from './gmail'

// Gemini reads every email exactly once. A fake Gemini counts what it is sent.
const box = vi.hoisted(() => ({ inbox: [] as InboxMessage[], background: [] as unknown[] }))
vi.mock('./gmail', async (orig) => ({
  ...(await orig<typeof import('./gmail')>()),
  hasGmailSetup: () => true,
  isConnected: async () => true,
  connectedEmail: async () => 'me@college.ac.in',
  fetchInbox: async () => box.inbox,
}))
vi.mock('./gmailNative', async (orig) => ({
  ...(await orig<typeof import('./gmailNative')>()),
  takeBackgroundAdded: async () => box.background.splice(0),
  backgroundNotifiedIds: async () => [],
  backgroundPendingCount: async () => 0,
  noteAppCheck: async () => {},
  useNativeGmail: () => true,
  nativeToken: async () => 'token',
}))
import { autoCheckEmail, checkEmailForDeadlines, type EmailApi } from './emailCheck'
import { setGeminiKey } from './gemini'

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
const mail = (id: string, body: string, more: Partial<InboxMessage> = {}): InboxMessage =>
  ({ id, subject: 'Notice', body, from: 'Exam Cell <exam@college.ac.in>', snippet: '', date: '2026-12-23', ...more })
const item = (title: string, dueDate: string, category = 'submission', dueTime = '') => ({ title, dueDate, dueTime, category, sourceLine: title, yearPrinted: true })
const check = () => checkEmailForDeadlines(() => data, api)
const list = () => data.deadlines.map((d) => `${d.title} ${d.dueDate}${d.time ? ` ${d.time}` : ''}`).sort()

let answers: Record<string, unknown[]>
let limit: boolean
let requests: number
let sent: string[]
let files: number
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-24T10:00:00'), toFake: ['Date'] })
  localStorage.clear()
  setGeminiKey('AIzaTEST')
  data = structuredClone(EMPTY_DATA)
  Object.assign(box, { inbox: [], background: [] })
  answers = {}
  limit = false
  requests = files = 0
  sent = []
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    if (url.includes('/attachments/')) return new Response(JSON.stringify({ data: 'AAA-_' }))
    requests += 1
    if (limit) return new Response('{}', { status: 429 })
    const parts = JSON.parse(init.body).contents[0].parts as { text?: string; inlineData?: unknown }[]
    const ids = parts.map((p) => /^=== EMAIL id=(\S+)/.exec(p.text ?? '')?.[1]).filter((x): x is string => !!x)
    sent.push(...ids)
    files += parts.filter((p) => p.inlineData).length
    const emails = ids.filter((id) => answers[id]).map((id) => ({ id, deadlines: answers[id] }))
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ emails }) }] } }] }))
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('each email goes to Gemini once', () => {
  it('only new ones, and no request at all without new email', async () => {
    box.inbox = [mail('a', 'submit by Friday'), mail('b', 'hello')]
    answers.a = [item('Lab file', '2027-01-08')]
    for (let i = 0; i < 5; i++) await check()
    expect([sent, requests]).toEqual([['a', 'b'], 1])
    box.inbox = [mail('c', 'new one'), ...box.inbox]
    for (let i = 0; i < 5; i++) await check()
    expect([sent, requests]).toEqual([['a', 'b', 'c'], 2])
    expect(list()).toEqual(['Lab file 2027-01-08'])
  })
  it('many emails: several requests, still each once', async () => {
    box.inbox = Array.from({ length: 25 }, (_, i) => mail(`m${i}`, 'x'.repeat(5000)))
    await check()
    await check()
    expect(sent).toHaveLength(25)
    expect(new Set(sent).size).toBe(25)
    expect(requests).toBe(2)
  })
  it('not again after the background check had Gemini read it', async () => {
    const read = (messageId: string, deadlines: unknown[], body = 'text'): BackgroundRead =>
      ({ ai: true, messageId, subject: 'Exam', from: 'e@college.ac.in', date: '2026-12-23', snippet: '', body, deadlines: deadlines as BackgroundRead['deadlines'] })
    box.background = [read('a', [item('DBMS exam', '2027-01-05', 'exam', '10:00'), item('CN exam', '2027-01-07', 'exam')], 'at 10 am'), read('b', [])]
    box.inbox = [mail('a', 'at 10 am'), mail('b', 'hello')]
    await autoCheckEmail(() => data, api)
    expect(requests).toBe(0)
    expect(list()).toEqual(['CN exam 2027-01-07', 'DBMS exam 2027-01-05 10:00'])
    await check()
    expect(requests).toBe(0)
  })
})

describe('when the limit is reached', () => {
  it('the simple reader fills in; Gemini reads it later and its answer replaces that', async () => {
    limit = true
    box.inbox = [mail('a', 'DBMS assignment submission by 5 Jan\nfor batch B only, batch A by 8 Jan')]
    const r = await check()
    expect([r.waitingForAi, list()]).toEqual([1, ['DBMS assignment submission 2027-01-05']])
    await check() // still no luck: nothing doubles
    expect(list()).toHaveLength(1)
    limit = false
    answers.a = [item('DBMS assignment', '2027-01-08')]
    await check()
    await check()
    expect([sent, list()]).toEqual([['a'], ['DBMS assignment 2027-01-08']])
  })
  it('what you changed or deleted meanwhile stays that way', async () => {
    limit = true
    box.inbox = [mail('a', 'DBMS assignment submission by 5 Jan'), mail('b', 'CN report submission by 6 Jan')]
    await check()
    data = { ...data, deadlines: data.deadlines.filter((d) => !d.title.startsWith('CN')).map((d) => ({ ...d, title: 'My DBMS work' })) }
    limit = false
    answers.a = [item('DBMS assignment', '2027-01-05')]
    answers.b = [item('CN report', '2027-01-06')]
    await check()
    expect(list()).toEqual(['My DBMS work 2027-01-05'])
  })
  it('if Gemini then finds no deadline in it, you decide', async () => {
    limit = true
    box.inbox = [mail('a', 'Last form submission was a success, see you on 5 Jan')]
    await check()
    expect(list()).toHaveLength(1)
    limit = false
    await check()
    expect(list()).toEqual([])
    expect(data.suggestions).toMatchObject([{ status: 'new', date: '2027-01-05' }])
  })
})

describe('attached PDFs', () => {
  const attachments = [{ id: 'x', name: 'Schedule.pdf', mimeType: 'application/pdf', size: 50_000 }]
  it('are read with college emails only', async () => {
    box.inbox = [mail('a', 'see attached', { attachments }), mail('b', 'see attached', { attachments, from: 'ads@shop.com' })]
    answers.a = [item('DBMS exam', '2027-01-05', 'exam', '10:00')]
    await check()
    expect(files).toBe(1)
    expect(list()).toEqual(['DBMS exam 2027-01-05 10:00']) // the time is only in the PDF
  })
  it('not when switched off', async () => {
    data.settings.emailAttachments = false
    box.inbox = [mail('a', 'see attached', { attachments })]
    await check()
    expect(files).toBe(0)
  })
})
