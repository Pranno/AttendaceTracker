import { describe, expect, it, vi } from 'vitest'
import { agoText, describeChecks, type AutoStatus } from './emailCheck'
import type { BackgroundStatus } from './gmailNative'

const NOW = new Date('2026-12-24T18:00:00').getTime()
const H = 3_600_000
const app = (hoursAgo: number, ok = true, text = 'checked 25 emails'): AutoStatus => ({ at: NOW - hoursAgo * H, ok, text })
const bg = (o: Partial<BackgroundStatus>): BackgroundStatus =>
  ({ okAt: 0, okBy: '', okText: '', tryAt: 0, problem: '', unrestricted: true, maker: '', ...o })

describe('"Last check …"', () => {
  it('counts background checks (it said "22 h ago" although email was checked since)', () => {
    const r = describeChecks(app(22), app(22), bg({ okAt: NOW - 0.5 * H, okBy: 'background', okText: 'checked 2 new emails' }), NOW)
    expect(r).toEqual({ line: 'Last check 30 min ago: checked 2 new emails (in the background)', problem: null })
  })
  it('shows the app’s own check when that is newer', () => {
    expect(describeChecks(app(0), app(0), bg({ okAt: NOW - H, okBy: 'background' }), NOW).line).toBe('Last check just now: checked 25 emails')
  })
  it('a failed try doesn’t hide when it last worked', () => {
    const r = describeChecks(app(3), app(1, false, 'offline'), null, NOW)
    expect(r.line).toMatch(/^Last check 3 h ago/)
    expect(r.problem).toBe('The last try (1 h ago) didn’t work: offline')
  })
  it('says why background checks fail, until one works again', () => {
    const failing = bg({ tryAt: NOW - H, problem: 'Google wants you to sign in again' })
    expect(describeChecks(app(22), app(22), failing, NOW).problem).toMatch(/sign in again/)
    expect(describeChecks(app(0), app(0), failing, NOW).problem).toBeNull()
  })
  it('never checked', () => expect(describeChecks(null, null, null, NOW).line).toBe('Not checked yet.'))
  it('time in words', () => {
    expect([0.5, 59, 60, 119, 47 * 60, 72 * 60].map((m) => agoText(NOW - m * 60_000, NOW))).toEqual(
      ['just now', '59 min ago', '1 h ago', '1 h ago', '47 h ago', '3 days ago'])
  })
})

const plugin = vi.hoisted(() => ({ status: vi.fn(), scheduleBackgroundCheck: vi.fn(async () => {}) }))
vi.mock('@capacitor/core', async (orig) => {
  const m = await orig<typeof import('@capacitor/core')>()
  return { ...m, registerPlugin: () => plugin, Capacitor: { ...m.Capacitor, getPlatform: () => 'android' } }
})
describe('keeping the hourly check on', () => {
  it('a hiccup while asking for the account does not switch it off', async () => {
    const { syncBackgroundEmailCheck } = await import('./gmailNative')
    plugin.status.mockRejectedValueOnce(new Error('busy'))
    await syncBackgroundEmailCheck({} as never)
    expect(plugin.scheduleBackgroundCheck).not.toHaveBeenCalled()
    plugin.status.mockResolvedValueOnce({ connected: true, email: 'me@college.ac.in' })
    await syncBackgroundEmailCheck({} as never)
    expect(plugin.scheduleBackgroundCheck).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, sender: expect.stringContaining('college') }))
  })
})
