// "Since when does this class run?" — asked when a lecture is added by hand
// after the semester began. It used to be backdated to the semester start
// without a word, so a new class instantly had weeks of attendance.

import type { DateStr } from '../data/model'
import { formatShort } from '../logic/dates'

export type Since = 'start' | 'today' | null

export default function RunsSince({ start, today, value, onChange }: { start: DateStr; today: DateStr; value: Since; onChange: (v: Since) => void }) {
  if (start >= today) return null
  return (
    <div style={{ marginTop: 10 }}>
      <label className="small-label">Since when does it run?</label>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
        <button type="button" className={`chip ${value === 'start' ? 'on' : ''}`} onClick={() => onChange('start')}>The start ({formatShort(start)})</button>
        <button type="button" className={`chip ${value === 'today' ? 'on' : ''}`} onClick={() => onChange('today')}>From today</button>
      </div>
      <div className="msg" style={{ marginTop: 4 }}>
        {value === 'start' ? 'Past classes count too — mark them, or they use your assumed attendance.'
          : value === 'today' ? 'Nothing before today is counted for it.'
          : 'Pick one: it decides whether past weeks count.'}
      </div>
    </div>
  )
}
