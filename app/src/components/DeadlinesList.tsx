// Every upcoming deadline in one list, closest first — grouped into
// Overdue · Today · This week · Later, with a collapsed Done group.
// Opened from the home screen's "Deadlines" tile and "See all".

import { useEffect, useState } from 'react'
import { Check, Pencil, Trash2 } from 'lucide-react'
import { useApp } from '../data/store'
import type { Deadline } from '../data/model'
import { byDue, dueText, groupOf, leftText } from '../logic/due'
import { subjectPalette } from '../theme/tokens'
import DeadlineForm from './DeadlineForm'
import { Sheet } from './ui/parts'

export default function DeadlinesList({ open, onClose, startWith }: {
  open: boolean
  onClose: () => void
  /** open this deadline for editing straight away */
  startWith?: string | null
}) {
  const { data, toggleDeadlineDone, deleteDeadline } = useApp()
  const [showDone, setShowDone] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  useEffect(() => setEditId(open ? startWith ?? null : null), [open, startWith])
  const now = new Date()

  const pending = data.deadlines.filter((d) => !d.done).sort(byDue)
  const done = data.deadlines.filter((d) => d.done).sort((a, b) => byDue(b, a))
  const groups: { label: string; items: Deadline[]; tone?: string }[] = [
    { label: 'Overdue', items: pending.filter((d) => groupOf(d, now) === 'over'), tone: 'var(--danger)' },
    { label: 'Today', items: pending.filter((d) => groupOf(d, now) === 'today'), tone: 'var(--limit)' },
    { label: 'This week', items: pending.filter((d) => groupOf(d, now) === 'week') },
    { label: 'Later', items: pending.filter((d) => groupOf(d, now) === 'later') },
  ].filter((g) => g.items.length > 0)

  const subjectIndex = (id?: string) => Math.max(0, data.subjects.findIndex((s) => s.id === id))

  function Row({ d }: { d: Deadline }) {
    const subj = data.subjects.find((s) => s.id === d.subjectId)
    const pal = subjectPalette(subjectIndex(d.subjectId))
    return (
      <div className={`dl-row${d.done ? ' done' : ''}`}>
        <button
          className={`dl-check${d.done ? ' on' : ''}`}
          onClick={() => toggleDeadlineDone(d.id)}
          aria-label={d.done ? `Mark “${d.title}” not done` : `Mark “${d.title}” done`}
        >
          {d.done && <Check size={16} />}
        </button>
        <div className="dl-main" onClick={() => setEditId(d.id)}>
          <span className="dl-title">{d.title}</span>
          <span className="msg">
            {subj && <span className="dl-subj" style={{ background: pal.softBg, color: pal.strong }}>{subj.shortName}</span>}
            {dueText(d, now)}
            {!d.done && ` · ${leftText(d, now)}`}
            {d.tentative ? ' · date unsure' : ''}
          </span>
        </div>
        <button className="icon-btn small" onClick={() => setEditId(d.id)} aria-label={`Edit ${d.title}`}>
          <Pencil size={16} />
        </button>
        <button
          className="icon-btn small"
          onClick={() => { if (window.confirm(`Delete “${d.title}”?`)) deleteDeadline(d.id) }}
          aria-label={`Delete ${d.title}`}
        >
          <Trash2 size={16} />
        </button>
      </div>
    )
  }

  if (open && editId && data.deadlines.some((d) => d.id === editId)) {
    // back to the list — or to where a single deadline was opened from
    const back = () => (editId === startWith ? onClose() : setEditId(null))
    return (
      <Sheet open onClose={onClose} title="Edit deadline">
        <DeadlineForm key={editId} id={editId} onClose={back} />
      </Sheet>
    )
  }

  return (
    <Sheet open={open} onClose={onClose} title={`Deadlines · ${pending.length} to do`}>
      <div className="dl-list">
        {pending.length === 0 && (
          <div className="card empty-card">Nothing due. Paste a college message on the home screen to add deadlines.</div>
        )}
        {groups.map((g) => (
          <div key={g.label}>
            <div className="small-label dl-group" style={g.tone ? { color: g.tone } : undefined}>
              {g.label} · {g.items.length}
            </div>
            {g.items.map((d) => <Row key={d.id} d={d} />)}
          </div>
        ))}
        {done.length > 0 && (
          <>
            <button className="link-btn dl-done-toggle" onClick={() => setShowDone((s) => !s)}>
              {showDone ? 'Hide' : 'Show'} done ({done.length})
            </button>
            {showDone && done.map((d) => <Row key={d.id} d={d} />)}
          </>
        )}
      </div>
    </Sheet>
  )
}
