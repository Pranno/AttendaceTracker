import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { shouldAutoAdd } from './emailCheck'
import type { Suggestion } from '../data/model'

const base = { id: 's1', title: 'End sem exam form', date: '2026-12-01', status: 'new', category: 'form', from: 'Exam Cell <exam@vupune.ac.in>' } as unknown as Suggestion
beforeAll(() => { vi.useFakeTimers({ now: new Date('2026-11-20T10:00:00'), toFake: ['Date'] }) })
afterAll(() => { vi.useRealTimers() })
const settings = {} as never

describe('email auto-add', () => {
  it('adds official forms from the college domain', () => {
    expect(shouldAutoAdd(base, settings, 'vupune.ac.in')).toBe(true)
  })
  it('keeps scholarships / other as suggestions', () => {
    expect(shouldAutoAdd({ ...base, category: 'other' }, settings, 'vupune.ac.in')).toBe(false)
  })
  it('ignores outside senders when college-only is on', () => {
    expect(shouldAutoAdd({ ...base, from: 'x@unstop.com' }, settings, 'vupune.ac.in')).toBe(false)
    expect(shouldAutoAdd({ ...base, from: 'x@unstop.com' }, { emailCollegeOnly: false } as never, 'vupune.ac.in')).toBe(true)
  })
  it('respects the off switch and needs a date', () => {
    expect(shouldAutoAdd(base, { emailAutoAdd: false } as never, 'vupune.ac.in')).toBe(false)
    expect(shouldAutoAdd({ ...base, date: null }, settings, 'vupune.ac.in')).toBe(false)
  })
})

describe('older suggestions', () => {
  it('a suggestion without a known sender is not blocked by college-only', () => {
    expect(shouldAutoAdd({ ...base, from: undefined }, settings, 'vupune.ac.in')).toBe(true)
  })
})

import { whyNotAutoAdded } from './emailCheck'
describe('why not added', () => {
  it('explains each case', () => {
    expect(whyNotAutoAdded(base, settings, 'vupune.ac.in')).toBeNull()
    expect(whyNotAutoAdded({ ...base, date: null }, settings, 'vupune.ac.in')).toBe('no date found')
    expect(whyNotAutoAdded({ ...base, category: 'other' }, settings, 'vupune.ac.in')).toMatch(/not an exam/)
    expect(whyNotAutoAdded({ ...base, from: 'a@unstop.com' }, settings, 'vupune.ac.in')).toMatch(/outside your college \(unstop.com\)/)
  })
})
