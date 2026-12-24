// One deadline found in a pasted message: tick, fix title / date / time, save.
// Used by both paste boxes (home screen sheet and Settings).

import type { ExtractedDeadline } from '../logic/deadlines'
import { dueText } from '../logic/due'
import { DueInputs } from './DeadlineForm'

export default function FoundDeadline({
  item,
  checked,
  onToggle,
  onChange,
}: {
  item: ExtractedDeadline
  checked: boolean
  onToggle: () => void
  onChange: (d: ExtractedDeadline) => void
}) {
  return (
    <div className="card extract-item">
      <button className={`extract-check${checked ? ' on' : ''}`} aria-label={checked ? 'Skip this one' : 'Include this one'} onClick={onToggle}>
        {checked ? '✓' : ''}
      </button>
      <div className="extract-main">
        <input className="extract-title-input" aria-label="Title" value={item.title} onChange={(e) => onChange({ ...item, title: e.target.value })} />
        <div className="extract-meta">
          {item.dueDate ? `Due ${dueText(item)}` : 'Pick a date'}
          {item.subjectHint ? ` · ${item.subjectHint}` : ''}
          {item.tentative ? ' · next year?' : ''}
        </div>
        <DueInputs due={item} onChange={(d) => onChange({ ...item, dueDate: d.dueDate, time: d.time, tentative: d.dueDate === item.dueDate && item.tentative })} />
      </div>
    </div>
  )
}
