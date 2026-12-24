import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const os = vi.hoisted(() => ({ pending: new Set<number>() }))
vi.mock('@capacitor/core', async (orig) => {
  const m = await orig<typeof import('@capacitor/core')>()
  return { ...m, Capacitor: { ...m.Capacitor, isNativePlatform: () => true, getPlatform: () => 'android' } }
})
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    checkPermissions: async () => ({ display: 'granted' }),
    getPending: async () => ({ notifications: [...os.pending].map((id) => ({ id })) }),
    cancel: async (o: { notifications: { id: number }[] }) => o.notifications.forEach((n) => os.pending.delete(n.id)),
    schedule: async (o: { notifications: { id: number }[] }) => o.notifications.forEach((n) => os.pending.add(n.id)),
  },
}))
import { AppProvider, useApp } from '../data/store'
import { addDays, todayStr } from './dates'
import { notifIdFor, removeOrphanReminders } from './reminders'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let app: ReturnType<typeof useApp>
const Probe = () => { app = useApp(); return null }
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const armed = (id: string) => [0, 1, 2].filter((s) => os.pending.has(notifIdFor(id, s))).length

beforeEach(async () => {
  localStorage.clear()
  os.pending.clear()
  await act(async () => { createRoot(document.createElement('div')).render(createElement(AppProvider, null, createElement(Probe))) })
  act(() => {
    app.addSubject('WAD', 'WAD')
    app.addDeadline({ title: 'Report', dueDate: addDays(todayStr(), 20) }, 'dl_1')
    app.addSuggestions([{ id: 'sug_m1_0', kind: 'deadline', title: 'x', date: null, sourceSnippet: '', cameFrom: 'gmail', messageId: 'm1', status: 'dismissed' }])
  })
  await settle()
  expect(armed('dl_1')).toBe(3)
})

describe('reminders of deadlines that are gone', () => {
  it('stop when all data is deleted', async () => {
    act(() => app.resetAll())
    await settle()
    expect(armed('dl_1')).toBe(0)
  })
  it('stop when the semester is archived, and come back when it is restored', async () => {
    let id = ''
    act(() => { id = app.archiveSemester()!.id })
    await settle()
    expect(armed('dl_1')).toBe(0)
    expect(app.data.readEmailIds).toEqual(['m1']) // its emails are not read into the new semester
    act(() => { app.restoreArchive(id) })
    await settle()
    expect(armed('dl_1')).toBe(3)
  })
  it('left behind by an older version are cleaned up at start', async () => {
    os.pending.add(notifIdFor('dl_old', 2))
    await removeOrphanReminders(() => app.data)
    expect(armed('dl_old')).toBe(0)
    expect(armed('dl_1')).toBe(3)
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
