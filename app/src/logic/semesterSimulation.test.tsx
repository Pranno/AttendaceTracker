// A student uses the app every day for a semester: marks classes (some late,
// some never), edits and moves classes, adds and removes lectures, takes
// holidays, swaps lectures, types college totals, switches the timetable,
// adds / edits / finishes deadlines, and closes and reopens the app.
//
// Next to it runs a LOGBOOK that knows nothing about the app's code: it writes
// down which classes the student had each day and what happened. Every day the
// app must agree with it. Unlike the other tests this one doesn't check cases
// somebody thought of — the days are random (but repeatable, by seed).

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

interface N { id: number; title: string; body: string; schedule: { at: Date } }
const phone = vi.hoisted(() => ({ alarms: new Map<number, unknown>() }))
vi.mock('@capacitor/core', async (orig) => {
  const m = await orig<typeof import('@capacitor/core')>()
  return { ...m, Capacitor: { ...m.Capacitor, isNativePlatform: () => true, getPlatform: () => 'android' } }
})
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    checkPermissions: async () => ({ display: 'granted' }),
    getPending: async () => ({ notifications: [...phone.alarms.keys()].map((id) => ({ id })) }),
    cancel: async (o: { notifications: { id: number }[] }) => o.notifications.forEach((n) => phone.alarms.delete(n.id)),
    schedule: async (o: { notifications: N[] }) => o.notifications.forEach((n) => phone.alarms.set(n.id, n)),
  },
}))
import type { AppData, MarkStatus } from '../data/model'
import { DEFAULT_SETTINGS, EMPTY_DATA } from '../data/model'
import { applyImport } from './applyImport'
import { buildReport, slotsForDate } from './attendance'
import { switchTimetable } from './newTimetable'
import { projectSubjectMonth } from './projection'
import type { ParsedEntry } from './timetableImport'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const START = '2026-08-03'
const END = '2026-11-27' // last day of the semester
const STOP = '2026-12-10' // the student keeps opening the app after it
const SUBJECTS = ['AAA', 'BBB', 'CCC']
// plain calendar arithmetic of its own, on purpose
const day = (s: string, n: number) => new Date(Date.parse(`${s}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const wd = (s: string) => new Date(`${s}T12:00:00Z`).getUTCDay() || 7

interface Class { key: number; subj: string; wd: number; start: string; lab: boolean }
interface Entry { cls: Class; status: MarkStatus | null; swappedTo?: string }

function random(seed: number) {
  let s = seed * 7919 + 17
  const next = () => ((s = (s * 48271) % 2147483647) / 2147483647)
  return { chance: (p: number) => next() < p, pick: <T,>(a: T[]): T => a[Math.floor(next() * a.length)], int: (n: number) => Math.floor(next() * n) }
}

async function semester(seed: number) {
  const R = random(seed)
  vi.setSystemTime(new Date(`${START}T14:00:00`))
  localStorage.clear()
  phone.alarms.clear()
  vi.resetModules() // the app starts fresh
  let api!: ReturnType<typeof import('../data/store').useApp>
  let root: Root | null = null
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)) })
  const openApp = async () => {
    if (root) await act(async () => root!.unmount())
    vi.resetModules()
    const S = await import('../data/store')
    const Probe = () => { api = S.useApp(); return null }
    root = createRoot(document.createElement('div'))
    await act(async () => { root!.render(createElement(S.AppProvider, null, createElement(Probe))) })
    await settle()
  }

  // ---- the timetable the student has, and the logbook ----
  let keys = 0
  let current: Class[] = []
  const book = new Map<string, Entry[]>() // date → what happened
  const off = new Set<string>() // holidays
  const typed = new Map<string, { held: number; attended: number; upTo: string }>()
  const free = (w: number, start: string) => !current.some((c) => c.wd === w && c.start === start)
  const TIMES = ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00']
  for (let i = 0; i < 12; i++) {
    const c = { key: ++keys, subj: R.pick(SUBJECTS), wd: 1 + R.int(5), start: R.pick(TIMES), lab: R.chance(0.2) }
    if (free(c.wd, c.start)) current.push(c)
  }
  const endOf = (c: Class) => `${String(Number(c.start.slice(0, 2)) + 1).padStart(2, '0')}:00`
  const first: AppData = {
    ...structuredClone(EMPTY_DATA),
    subjects: SUBJECTS.map((id) => ({ id, shortName: id, fullName: id, nicknames: [] })),
    slots: current.map((c) => ({ id: `c${c.key}`, subjectId: c.subj, weekday: c.wd, startTime: c.start, endTime: endOf(c), type: c.lab ? 'lab' : 'lecture', room: '', teacher: `T${c.key}`, validFrom: START, validUntil: null })),
    settings: { ...DEFAULT_SETTINGS, onboarded: true, semesterStart: START, semesterEnd: END },
  }
  localStorage.setItem('attendancetracker.data.v1', JSON.stringify(first))
  await openApp()

  const slotOf = (date: string, c: Class) => slotsForDate(api.data, date).find((s) => s.subjectId === c.subj && s.startTime === c.start)
  const did: string[] = []
  const reminded: { at: number; text: string }[] = []
  const tasks: { id: string; name: string; spans: { from: number; to: number; due: number; timed: boolean }[] }[] = []

  for (let today = START; today <= STOP; today = day(today, 1)) {
    // the phone shows what came due since yesterday
    const nowMs = new Date(`${today}T14:00:00`).getTime()
    for (const [id, n] of phone.alarms as Map<number, N>) {
      if (n.schedule.at.getTime() <= nowMs) {
        phone.alarms.delete(id)
        if (/left|coming up/.test(n.title)) reminded.push({ at: n.schedule.at.getTime(), text: `${n.title} ${n.body}` })
      }
    }
    vi.setSystemTime(new Date(nowMs))
    if (R.chance(0.3)) await openApp()
    const log = (s: string) => did.push(`${today} ${s}`)
    const running = today <= END

    // the class keeps its place in the logbook, and any mark it already has today
    const moveClass = (c: Class) => {
      const start = R.pick(TIMES)
      const slot = api.data.slots.find((s) => s.weekday === c.wd && s.startTime === c.start && s.subjectId === c.subj && (!s.validUntil || s.validUntil >= today))!
      if (!free(c.wd, start)) return
      log(`move ${c.subj} ${c.wd} ${c.start} → ${start}`)
      act(() => api.changeSlotFrom(slot.id, { startTime: start, endTime: endOf({ ...c, start }) }, today))
      const moved = { ...c, start }
      current = current.map((x) => (x.key === c.key ? moved : x))
      for (const e of book.get(today) ?? []) if (e.cls.key === c.key) e.cls = moved
    }

    // ---- timetable changes ----
    if (running && today > START) {
      if (R.chance(0.04)) moveClass(R.pick(current))
      if (R.chance(0.04)) { // new lecture
        const c = { key: ++keys, subj: R.pick(SUBJECTS), wd: 1 + R.int(5), start: R.pick(TIMES), lab: false }
        const everFree = free(c.wd, c.start) && ![...book].some(([d, e]) => wd(d) === c.wd && e.some((x) => x.cls.start === c.start))
        if (everFree) {
          const sinceStart = R.chance(0.4)
          log(`add ${c.subj} ${c.wd} ${c.start} ${sinceStart ? 'since start' : 'from today'}`)
          act(() => api.addSlot({ subjectId: c.subj, weekday: c.wd, startTime: c.start, endTime: endOf(c), type: 'lecture', room: '', teacher: `T${c.key}`, validFrom: today, validUntil: null }, { fromExactDate: !sinceStart }))
          current.push(c)
          if (sinceStart) for (const [d, e] of book) if (wd(d) === c.wd) e.push({ cls: c, status: null })
        }
      }
      if (R.chance(0.02) && current.length > 5) { // whole new timetable: one class moves to another day
        const c = R.pick(current)
        const to = { ...c, key: ++keys, wd: (c.wd % 5) + 1, lab: false }
        if (free(to.wd, to.start)) {
          log(`new timetable: ${c.subj} ${c.wd} → ${to.wd} ${c.start}`)
          const next = [...current.filter((x) => x.key !== c.key), to]
          const rows: ParsedEntry[] = next.map((x) => ({ raw: '', subjectShort: x.subj, type: x.lab ? 'lab' : 'lecture', teacher: `T${x.key}`, room: '', weekday: x.wd, startTime: x.start, endTime: endOf(x), needsReview: false }))
          const r = applyImport(api.data, rows, [], today)
          act(() => api.setData((d) => switchTimetable(d, r.newSlots, r.missing, today)))
          current = next
        }
      }
    }

    // ---- today's classes: does the app show exactly those? ----
    const expected = running && !off.has(today) ? current.filter((c) => c.wd === wd(today)) : []
    if (!off.has(today)) book.set(today, running ? current.filter((c) => c.wd === wd(today)).map((cls) => ({ cls, status: null })) : [])
    const show = (l: { subj: string; start: string }[]) => l.map((c) => `${c.start} ${c.subj}`).sort()
    if (!off.has(today)) {
      expect(show(slotsForDate(api.data, today).map((s) => ({ subj: s.subjectId, start: s.startTime }))), `classes on ${today} (seed ${seed})\n${did.slice(-6).join('\n')}`).toEqual(show(expected))
    }

    // ---- marking: today, and sometimes an earlier day ----
    const mark = (date: string) => {
      for (const e of book.get(date) ?? []) {
        if (!R.chance(0.75)) continue
        const slot = slotOf(date, e.cls)
        expect(slot, `${e.cls.subj} ${e.cls.start} on ${date} can be marked (today ${today}, seed ${seed})\n${did.slice(-6).join('\n')}`).toBeDefined()
        const status = R.pick<MarkStatus | null>(['present', 'present', 'present', 'absent', 'absent', 'noclass', 'cancelled', null])
        act(() => api.setMark(date, slot!.id, status))
        e.status = status
        if (status === 'present' && R.chance(0.08)) {
          const other = SUBJECTS.find((s) => s !== e.cls.subj)!
          act(() => api.addConversion(date, slot!.id, other))
          e.swappedTo = other
        }
      }
    }
    if (!off.has(today) && R.chance(0.8)) mark(today)
    if (running && !off.has(today) && R.chance(0.15)) { // edited after marking it
      const c = current.find((x) => x.wd === wd(today))
      if (c) moveClass(c)
    }
    if (R.chance(0.1)) { const d = day(today, -1 - R.int(20)); if (d >= START && !off.has(d)) mark(d) }
    if (R.chance(0.03)) { // a holiday, today or later, 1–4 days
      const from = day(today, R.int(6)), to = day(from, R.int(4))
      log(`holiday ${from} – ${to}`)
      act(() => api.addHoliday({ startDate: from, endDate: to, label: 'Off', isExamDay: false }))
      for (let d = from; d <= to; d = day(d, 1)) off.add(d)
    }
    if (running && R.chance(0.02)) { // college totals
      const s = R.pick(SUBJECTS), held = 20 + R.int(40), attended = held - R.int(15)
      log(`totals ${s} ${attended}/${held}`)
      act(() => api.updateSubject(s, { typedHeld: held, typedAttended: attended, typedAsOf: today }))
      typed.set(s, { held, attended, upTo: today })
    }

    // ---- deadlines ----
    const HOUR = 36e5
    const dueMs = (date: string, time?: string) => (time ? new Date(`${date}T${time}:00`) : new Date(`${day(date, -1)}T23:59:00`)).getTime()
    const newDue = () => ({ dueDate: day(today, 1 + R.int(25)), time: R.chance(0.5) ? R.pick(['09:00', '12:30', '17:00', '23:59']) : undefined })
    if (R.chance(0.12)) {
      const d = newDue(), name = `Task${tasks.length}x`
      act(() => api.addDeadline({ title: name, ...d }, `t${tasks.length}`))
      tasks.push({ id: `t${tasks.length}`, name, spans: [{ from: nowMs, to: Infinity, due: dueMs(d.dueDate, d.time), timed: !!d.time }] })
    }
    if (tasks.length && R.chance(0.1)) {
      const t = R.pick(tasks), last = t.spans[t.spans.length - 1]
      if (last.to === Infinity) {
        last.to = nowMs
        if (R.chance(0.5)) act(() => api.toggleDeadlineDone(t.id))
        else { const d = newDue(); act(() => api.updateDeadline(t.id, d)); t.spans.push({ from: nowMs, to: Infinity, due: dueMs(d.dueDate, d.time), timed: !!d.time }) }
      }
    }
    await settle()

    // ---- the numbers, every day ----
    const report = buildReport(api.data, today, START, today)
    for (const s of SUBJECTS) {
      const base = typed.get(s)
      let held = base?.held ?? 0, attended = base?.attended ?? 0, unmarked = 0
      for (const [date, entries] of book) {
        if (off.has(date) || (base && date <= base.upTo)) continue
        for (const e of entries) {
          if ((e.swappedTo ?? e.cls.subj) !== s || e.status === 'noclass' || e.status === 'cancelled') continue
          if (e.status === null && date === today) continue
          held += 1
          if (e.status === 'present') attended += 1
          if (e.status === null) unmarked += 1
        }
      }
      attended += Math.round(unmarked * 0.8)
      const x = report.bySubject.find((r) => r.subjectId === s)!
      const where = `${s} on ${today} (seed ${seed})\n${did.slice(-8).join('\n')}`
      expect([x.held, x.attended], `subject card: ${where}`).toEqual([held, attended])

      const month = today.slice(0, 7)
      const p = projectSubjectMonth(api.data, s, month, today)
      expect([p.priorHeld + p.presentInMonth + p.absentInMonth + p.unmarkedPast, p.priorAttended + p.presentInMonth + p.unmarkedAttended], `monthly plan: ${where}`).toEqual([held, attended])
      let left = 0
      for (let d = today; d.slice(0, 7) === month && d <= END; d = day(d, 1)) {
        if (off.has(d) || (base && d <= base.upTo)) continue
        const l = d === today ? book.get(d) ?? [] : current.filter((c) => c.wd === wd(d)).map((cls): Entry => ({ cls, status: null }))
        left += l.filter((e) => (e.swappedTo ?? e.cls.subj) === s && e.status === null).length
      }
      expect(p.classesLeft, `classes left: ${where}`).toBe(left)
    }

    // ---- reminders: exactly the right ones since the start ----
    if (today === STOP) {
      for (const t of tasks) {
        const got = reminded.filter((r) => new RegExp(`\\b${t.name}\\b`).test(r.text)).map((r) => r.at).sort((a, b) => a - b)
        const want = t.spans.flatMap(({ from, to, due, timed }) =>
          [240, 168, 72, 24, 12, 6, 2, 1 / 6].map((h) => {
            if (h < 24 || timed) return due - h * HOUR
            const d = new Date(due - h * HOUR); d.setHours(18, 0, 0, 0); return d.getTime()
          }).filter((at) => at > from && at <= Math.min(to, nowMs)))
        expect(got.length, `reminders of ${t.name} (seed ${seed})`).toBe(want.length)
        want.sort((a, b) => a - b).forEach((w, i) => expect(Math.abs(got[i] - w), `${t.name} reminder ${i} on time`).toBeLessThanOrEqual(120_000))
      }
    }
  }
  await act(async () => root!.unmount())
  return { days: book.size, actions: did.length, tasks: tasks.length, reminders: reminded.length }
}

describe('a whole semester, day by day', () => {
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
  afterAll(() => { vi.useRealTimers() })
  const seeds = Number(process.env.SEEDS ?? 6)
  const from = Number(process.env.SEED ?? 1)
  for (let i = from; i < from + seeds; i++) {
    it(`student ${i}`, async () => {
      const r = await semester(i)
      expect(r.days).toBeGreaterThan(80)
    }, 60_000)
  }
})
