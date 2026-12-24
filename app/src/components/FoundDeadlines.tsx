// Deadlines found in a pasted message: tick, fix title / date / time, save.
// Says when one is already in the list, or is a new date for one that is.
// Used by both paste boxes (home screen sheet and Settings).

import { useEffect, useState } from 'react'
import { useApp } from '../data/store'
import type { ExtractedDeadline } from '../logic/deadlines'
import { dueText } from '../logic/due'
import { findSameDeadline, type Match } from '../logic/sameDeadline'
import { DueInputs } from './DeadlineForm'

export default function FoundDeadlines({ items, sourceText, onSaved }: { items: ExtractedDeadline[]; sourceText: string; onSaved: (count: number) => void }) {
  const { data, addDeadline, updateDeadline } = useApp()
  const [list, setList] = useState(items)
  // what the user chose; undefined = the suggested choice
  const [ticked, setTicked] = useState<Record<number, boolean>>({})
  const [keepBoth, setKeepBoth] = useState<Record<number, boolean>>({})
  useEffect(() => {
    setList(items)
    setTicked({})
    setKeepBoth({})
  }, [items])
  if (list.length === 0) return null

  const subjectOf = (d: ExtractedDeadline) =>
    d.subjectHint
      ? data.subjects.find((s) => s.shortName.toLowerCase() === d.subjectHint!.toLowerCase() || s.fullName.toLowerCase().includes(d.subjectHint!.toLowerCase()))?.id
      : undefined
  const rows = list.map((d, i) => {
    const match: Match | null = findSameDeadline(data, { title: d.title, dueDate: d.dueDate, time: d.time, subjectId: subjectOf(d), source: d.sourceLine })
    // already there with nothing new to say → not ticked
    const newTime = match?.kind === 'same' && !!d.time && d.time !== match.deadline.time && !match.deadline.done
    const on = ticked[i] ?? !(match?.kind === 'same' && !newTime)
    const move = !!match && (newTime || match.kind !== 'same') && !(keepBoth[i] ?? match.kind === 'other-date')
    return { d, match, on, move }
  })
  const chosen = rows.filter((r) => r.on && r.d.dueDate && r.d.title.trim())

  function save() {
    for (const { d, match, move } of chosen) {
      if (match && move) updateDeadline(match.deadline.id, { dueDate: d.dueDate, time: d.time ?? (match.kind === 'same' ? match.deadline.time : undefined), tentative: false })
      else addDeadline({ title: d.title.trim(), dueDate: d.dueDate, time: d.time, subjectId: subjectOf(d), tentative: d.tentative, sourceText: sourceText.slice(0, 500) })
    }
    onSaved(chosen.length)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {rows.map(({ d, match, on, move }, i) => (
        <div key={i} className="card extract-item">
          <button className={`extract-check${on ? ' on' : ''}`} aria-label={on ? 'Skip this one' : 'Include this one'} onClick={() => setTicked((t) => ({ ...t, [i]: !on }))}>
            {on ? '✓' : ''}
          </button>
          <div className="extract-main">
            <input className="extract-title-input" aria-label="Title" value={d.title} onChange={(e) => setList((l) => l.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
            <div className="extract-meta">
              {d.dueDate ? `Due ${dueText(d)}` : 'Pick a date'}
              {d.subjectHint ? ` · ${d.subjectHint}` : ''}
              {d.tentative ? ' · next year?' : ''}
            </div>
            {match && (
              <div className="extract-meta" style={{ color: 'var(--limit)', fontWeight: 700 }}>
                {match.kind === 'same'
                  ? match.deadline.done ? 'You already finished this one.' : move ? `Already in your deadlines — the time will be updated.` : 'Already in your deadlines.'
                  : move ? `Changes “${match.deadline.title}” (was ${dueText(match.deadline)}).` : `You also have “${match.deadline.title}” on ${dueText(match.deadline)}.`}
                {match.kind !== 'same' && (
                  <button type="button" className="link-btn" style={{ fontSize: 12, marginLeft: 6 }} onClick={() => setKeepBoth((k) => ({ ...k, [i]: move }))}>
                    {move ? 'Keep both instead' : 'It’s the same one — change its date'}
                  </button>
                )}
              </div>
            )}
            <DueInputs due={d} onChange={(x) => setList((l) => l.map((y, j) => (j === i ? { ...y, dueDate: x.dueDate, time: x.time, tentative: x.dueDate === y.dueDate && y.tentative } : y)))} />
          </div>
        </div>
      ))}
      <button className="primary big-btn" style={{ marginTop: 6 }} disabled={chosen.length === 0} onClick={save}>
        Save {chosen.length} selected
      </button>
    </div>
  )
}
