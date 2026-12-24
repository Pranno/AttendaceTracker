import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface N { id: number; title: string; body: string; schedule: { at: Date; allowWhileIdle?: boolean } }
const os = vi.hoisted(() => ({ pending: new Map<number, unknown>(), allowed: true, scheduleCalls: 0, slowMs: 0 }))
vi.mock('@capacitor/core', async (orig) => {
  const m = await orig<typeof import('@capacitor/core')>()
  return { ...m, Capacitor: { ...m.Capacitor, isNativePlatform: () => true, getPlatform: () => 'android' } }
})
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    checkPermissions: async () => ({ display: os.allowed ? 'granted' : 'denied' }),
    getPending: async () => ({ notifications: [...os.pending.keys()].map((id) => ({ id })) }),
    cancel: async (o: { notifications: { id: number }[] }) => o.notifications.forEach((n) => os.pending.delete(n.id)),
    schedule: async (o: { notifications: { id: number }[] }) => { os.scheduleCalls += 1; if (os.slowMs) await new Promise((r) => setTimeout(r, os.slowMs)); o.notifications.forEach((n) => os.pending.set(n.id, n)) },
  },
}))
import { EMPTY_DATA, type AppData } from '../data/model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// a fresh copy of the app per test: the scheduler remembers what it has set
let R: typeof import('./reminders')
let app: ReturnType<typeof import('../data/store').useApp>
let unmount = () => {}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const armed = (id: string) => [0, 1, 2, 3, 4, 5, 6, 7].flatMap((s) => (os.pending.get(R.notifIdFor(id, s)) as N | undefined) ?? [])
const times = (id: string) => armed(id).map((n) => { const d = n.schedule.at; return `${d.getDate()}/${d.getMonth() + 1} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` })

async function start(saved?: Partial<AppData>) {
  vi.resetModules()
  R = await import('./reminders')
  const S = await import('../data/store')
  if (saved) localStorage.setItem('attendancetracker.data.v1', JSON.stringify({ ...EMPTY_DATA, ...saved }))
  const Probe = () => { app = S.useApp(); return null }
  const root = createRoot(document.createElement('div'))
  await act(async () => { root.render(createElement(S.AppProvider, null, createElement(Probe))) })
  unmount = () => act(() => root.unmount())
  await settle()
}

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2027-01-10T10:00:00'), toFake: ['Date'] })
  localStorage.clear()
  os.pending.clear()
  os.allowed = true
  await start()
  act(() => {
    app.addSubject('WAD', 'WAD')
    app.addDeadline({ title: 'Report', dueDate: '2027-01-30' }, 'dl_1')
    app.addSuggestions([{ id: 'sug_m1_0', kind: 'deadline', title: 'x', date: null, sourceSnippet: '', cameFrom: 'gmail', messageId: 'm1', status: 'dismissed' }])
  })
  await settle()
})
afterEach(() => { unmount(); vi.useRealTimers() })

describe('each deadline is announced 8 times', () => {
  it('without a time: day reminders at 6 PM, the others before 29 Jan 11:59 PM', () => {
    expect(times('dl_1')).toEqual(['19/1 18:00', '22/1 18:00', '26/1 18:00', '28/1 18:00', '29/1 11:59', '29/1 17:59', '29/1 21:59', '29/1 23:49'])
    expect(armed('dl_1').every((n) => n.schedule.allowWhileIdle)).toBe(true)
    expect(armed('dl_1')[0]).toMatchObject({ title: '⏰ 10 days left', body: 'Report — due 30 Jan · finish by 29 Jan, 11:59 PM' })
  })
  it('adding a time, and moving the date, moves them', async () => {
    act(() => app.updateDeadline('dl_1', { time: '17:00' }))
    await settle()
    expect(times('dl_1')).toEqual(['20/1 17:00', '23/1 17:00', '27/1 17:00', '29/1 17:00', '30/1 05:00', '30/1 11:00', '30/1 15:00', '30/1 16:50'])
    act(() => app.updateDeadline('dl_1', { dueDate: '2027-01-12' }))
    await settle()
    expect(times('dl_1')).toEqual(['11/1 17:00', '12/1 05:00', '12/1 11:00', '12/1 15:00', '12/1 16:50']) // only those still to come
  })
  it('an edit that changes nothing about the reminders keeps them', async () => {
    act(() => app.updateDeadline('dl_1', { notes: 'bring print' }))
    await settle()
    expect(armed('dl_1')).toHaveLength(8)
  })
  it('stop when ticked off or deleted, and come back when un-ticked', async () => {
    act(() => app.toggleDeadlineDone('dl_1'))
    await settle()
    expect(armed('dl_1')).toHaveLength(0)
    act(() => app.toggleDeadlineDone('dl_1'))
    await settle()
    expect(armed('dl_1')).toHaveLength(8)
    act(() => app.deleteDeadline('dl_1'))
    await settle()
    expect(armed('dl_1')).toHaveLength(0)
  })
  it('quick changes while the phone is still busy lose nothing', async () => {
    os.slowMs = 5
    for (let i = 0; i < 4; i++) {
      act(() => app.addDeadline({ title: `New ${i}`, dueDate: `2027-02-1${i}`, time: `1${i}:00` }, `n${i}`))
      act(() => app.updateDeadline(`n${i}`, { dueDate: `2027-02-2${i}` }))
      act(() => app.updateDeadline('dl_1', { time: `0${i + 6}:00` }))
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 150)) })
    os.slowMs = 0
    expect([0, 1, 2, 3].map((i) => armed(`n${i}`).length)).toEqual([8, 8, 8, 8])
    expect(times('dl_1')[7]).toBe('30/1 08:50')
  })
  it('changing one deadline does not set all the others again', async () => {
    act(() => app.addDeadline({ title: 'Other', dueDate: '2027-02-20' }, 'dl_2'))
    await settle()
    const calls = os.scheduleCalls
    act(() => app.toggleDeadlineDone('dl_2'))
    await settle()
    expect(os.scheduleCalls).toBe(calls)
    expect(armed('dl_1')).toHaveLength(8)
  })
  it('never more than Android allows, soonest first', () => {
    const data = { ...EMPTY_DATA, deadlines: Array.from({ length: 100 }, (_, i) => ({ id: `d${i}`, title: 't', dueDate: '2027-03-01', time: `${String(8 + Math.floor(i / 12)).padStart(2, '0')}:${String((i % 12) * 5).padStart(2, '0')}`, done: false, tentative: false, reminderDates: [] })) }
    const plan = R.plannedDeadlineReminders(data, new Date())
    expect(plan).toHaveLength(300)
    expect(plan[0].at <= plan[299].at).toBe(true)
  })
})

describe('several at the same time', () => {
  const all = () => [...os.pending.values()] as N[]
  it('are one notification, and split up again when one is done', async () => {
    act(() => {
      app.addDeadline({ title: 'Lab file', dueDate: '2027-01-30' }, 'dl_2')
      app.addDeadline({ title: 'Quiz', dueDate: '2027-01-30', time: '09:00' }, 'dl_3')
    })
    await settle()
    expect(armed('dl_1')).toHaveLength(0)
    expect(armed('dl_3')).toHaveLength(8) // its own times
    const both = all().filter((n) => n.title === '⏰ 2 deadlines coming up')
    expect(both).toHaveLength(8)
    expect(both[0].body.split('\n')).toEqual(['10 days left: Report — due 30 Jan · finish by 29 Jan, 11:59 PM', '10 days left: Lab file — due 30 Jan · finish by 29 Jan, 11:59 PM'])
    act(() => app.toggleDeadlineDone('dl_2'))
    await settle()
    expect(all().filter((n) => /coming up/.test(n.title))).toHaveLength(0)
    expect(armed('dl_1')).toHaveLength(8)
  })
  it('5:59 PM (6 hours left) joins the 6 PM day reminders', async () => {
    act(() => app.addDeadline({ title: 'Form', dueDate: '2027-01-27' }, 'dl_2')) // 3-day… of dl_1: 26 Jan 18:00; 6 h of dl_2: 26 Jan 17:59
    await settle()
    expect(all().filter((n) => n.schedule.at.getDate() === 26 && n.schedule.at.getHours() >= 17 && n.schedule.at.getHours() <= 18).map((n) => n.title)).toEqual(['⏰ 2 deadlines coming up'])
  })
})

describe('reminders of deadlines that are gone', () => {
  it('stop when all data is deleted', async () => {
    act(() => app.resetAll())
    await settle()
    expect(armed('dl_1')).toHaveLength(0)
  })
  it('stop when the semester is archived, and come back when it is restored', async () => {
    let id = ''
    act(() => { id = app.archiveSemester()!.id })
    await settle()
    expect(armed('dl_1')).toHaveLength(0)
    expect(app.data.readEmailIds).toEqual(['m1']) // its emails are not read into the new semester
    act(() => { app.restoreArchive(id) })
    await settle()
    expect(armed('dl_1')).toHaveLength(8)
  })
  it('left behind by an older version are cleaned up at start; class notifications stay', async () => {
    const saved = app.data
    unmount()
    os.pending.set(R.notifIdFor('dl_old', 2), {})
    os.pending.set(999_101, {})
    await start(saved)
    expect(armed('dl_old')).toHaveLength(0)
    expect(os.pending.has(999_101)).toBe(true)
    expect(armed('dl_1')).toHaveLength(8)
  })
  it('notifications allowed later: everything is set then', async () => {
    const saved = app.data
    unmount()
    os.pending.clear()
    os.allowed = false
    await start(saved)
    expect(armed('dl_1')).toHaveLength(0)
    os.allowed = true
    await R.syncDeadlineReminders(app.data)
    expect(armed('dl_1')).toHaveLength(8)
  })
})

describe('store', () => {
  it('clearing the email history remembers the emails', () => {
    act(() => app.clearSeenSuggestions())
    expect(app.data.suggestions).toEqual([])
    expect(app.data.readEmailIds).toEqual(['m1'])
  })
  it('the same deadline id is only added once', () => {
    act(() => app.addDeadline({ title: 'Report', dueDate: '2030-01-01' }, 'dl_1'))
    expect(app.data.deadlines).toHaveLength(1)
  })
})
