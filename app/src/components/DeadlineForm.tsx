// Add or edit a deadline / reminder — title, date, exact time, subject, notes,
// linked courses. The one form used by quick add, the calendar, the deadlines
// list and the home screen.

import { useState } from 'react'
import { useApp } from '../data/store'
import type { DateStr } from '../data/model'
import { addDays, todayStr } from '../logic/dates'
import { clock, dueText, hasTime, isOver, reminderTimes, type Due } from '../logic/due'
import { formatShort } from '../logic/dates'
import { findSameDeadline } from '../logic/sameDeadline'

/** Date + optional exact time. */
export function DueInputs({ due, onChange }: { due: Due; onChange: (d: Due) => void }) {
  return (
    <div className="field-row">
      <div className="grow">
        <label className="small-label">Date</label>
        <input type="date" aria-label="Date" value={due.dueDate} onChange={(e) => onChange({ ...due, dueDate: e.target.value })} />
      </div>
      <div className="grow">
        <div className="row spread" style={{ gap: 4 }}>
          <label className="small-label">{due.time ? 'Time' : 'Time (optional)'}</label>
          {due.time && (
            <button type="button" className="link-btn" style={{ padding: 0, minHeight: 0, fontSize: 12 }} onClick={() => onChange({ ...due, time: undefined })}>Remove</button>
          )}
        </div>
        <input type="time" aria-label="Time" value={due.time ?? ''} onChange={(e) => onChange({ ...due, time: e.target.value || undefined })} />
      </div>
    </div>
  )
}

const validDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)

/** What the chosen date and time mean, and which reminders are still to come. */
function DueHint({ due, dayTime }: { due: Due; dayTime: string }) {
  if (!validDate(due.dueDate)) return null
  const now = new Date()
  const next = reminderTimes(due, dayTime).filter((r) => r.at > now)
  const what = hasTime(due)
    ? `Due ${dueText(due, now)}.`
    : `No time given, so it counts as ${formatShort(addDays(due.dueDate, -1))}, 11:59 PM.`
  if (next.length === 0) {
    return (
      <div className="msg danger">
        {what} {isOver(due, now) ? 'That is already over' : 'That is too close'}, so no reminders will come. Pick a later date{hasTime(due) ? ' or time' : ' or add the exact time'}.
      </div>
    )
  }
  const first = next[0].at
  const firstDay = `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, '0')}-${String(first.getDate()).padStart(2, '0')}`
  return (
    <div className="msg">
      {what} {next.length} reminder{next.length === 1 ? '' : 's'}, {next.length === 1 ? 'on' : 'the first on'} {formatShort(firstDay)},{' '}
      {clock(`${String(first.getHours()).padStart(2, '0')}:${String(first.getMinutes()).padStart(2, '0')}`)}.
    </div>
  )
}

export default function DeadlineForm({
  id,
  defaultDate,
  onClose,
}: {
  /** the deadline to edit; missing = add a new one */
  id?: string
  defaultDate?: DateStr
  onClose: () => void
}) {
  const { data, addDeadline, updateDeadline, setDeadlineCourseLinks } = useApp()
  const old = id ? data.deadlines.find((d) => d.id === id) : undefined
  const [title, setTitle] = useState(old?.title ?? '')
  const [due, setDue] = useState<Due>({ dueDate: old?.dueDate ?? defaultDate ?? addDays(todayStr(), 1), time: old?.time })
  const [subjectId, setSubjectId] = useState(old?.subjectId ?? '')
  const [notes, setNotes] = useState(old?.notes ?? '')
  // H8: attached course links ("WAD certificates: 6 of 10 done")
  const [links, setLinks] = useState<string[]>(old?.courseLinkIds ?? [])
  const courses = data.courseLinks.filter((c) => (subjectId ? c.subjectId === subjectId : !!old && links.includes(c.id)))
  const match = title.trim() && validDate(due.dueDate) ? findSameDeadline(data, { title, dueDate: due.dueDate, subjectId: subjectId || undefined }, id) : null
  const valid = title.trim().length > 0 && validDate(due.dueDate)

  function save() {
    if (!valid) return
    const patch = { title: title.trim(), dueDate: due.dueDate, time: due.time, subjectId: subjectId || undefined, notes: notes.trim() || undefined }
    const keep = links.filter((l) => courses.some((c) => c.id === l))
    if (old) {
      const moved = old.dueDate !== due.dueDate || old.time !== due.time
      updateDeadline(old.id, moved ? { ...patch, tentative: false } : patch)
      if (keep.join() !== (old.courseLinkIds ?? []).join()) setDeadlineCourseLinks(old.id, keep)
    } else {
      const newId = `dl-${crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36)}`
      addDeadline(patch, newId)
      if (keep.length) setDeadlineCourseLinks(newId, keep)
    }
    onClose()
  }

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div>
        <label className="small-label">What is due?</label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" aria-label="Title" />
      </div>
      <DueInputs due={due} onChange={setDue} />
      <DueHint due={due} dayTime={data.settings.notificationTime} />
      {match && (
        <div className="msg" style={{ color: 'var(--limit)' }}>
          You already have “{match.deadline.title}” on {dueText(match.deadline)}{match.deadline.done ? ' (done)' : ''}.
        </div>
      )}
      {data.subjects.length > 0 && (
        <div>
          <label className="small-label">Subject (optional)</label>
          <select value={subjectId} aria-label="Subject" onChange={(e) => setSubjectId(e.target.value)}>
            <option value="">—</option>
            {data.subjects.map((s) => <option key={s.id} value={s.id}>{s.shortName}</option>)}
          </select>
        </div>
      )}
      <div>
        <label className="small-label">Notes (optional)</label>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes" aria-label="Notes" />
      </div>
      {courses.length > 0 && (
        <div>
          <label className="small-label">Linked special courses ({courses.filter((c) => links.includes(c.id)).length} selected)</label>
          <div style={{ display: 'grid', gap: 4, maxHeight: 140, overflowY: 'auto' }}>
            {courses.map((c) => (
              <label key={c.id} className="row" style={{ gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={links.includes(c.id)}
                  onChange={() => setLinks((l) => (l.includes(c.id) ? l.filter((x) => x !== c.id) : [...l, c.id]))} />
                <span>{c.name} <span className="msg">· {c.status}</span></span>
              </label>
            ))}
          </div>
        </div>
      )}
      <div className="row" style={{ gap: 8 }}>
        <button className="secondary big-btn grow" onClick={onClose}>Cancel</button>
        <button className="primary big-btn grow" disabled={!valid} onClick={save}>{old ? 'Save' : 'Add'}</button>
      </div>
    </div>
  )
}
