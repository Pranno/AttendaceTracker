// Floating pill navigation (G2) — the signature control of the app.
// - Rounded pill floating 12–16px above the bottom edge, inset from the sides
// - Soft shadow + slight blur so content shows faintly behind it
// - Four items: Today, Calendar, Subjects, Settings (plus Plan deep-link tab)
// - Round gradient quick-add button beside the bar → opens the quick-add sheet
// - Hides on scroll down, returns on scroll up; respects safe area

import { useEffect, useRef, useState } from 'react'
import { Archive, CalendarDays, CalendarRange, LayoutGrid, Plus, Settings2, SunMedium } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Sheet } from './ui/parts'
import { useApp } from '../data/store'
import { slotMatchesBatch, type ClassType, type DateStr } from '../data/model'
import { todayStr } from '../logic/dates'
import PasteDeadlineSheet from './PasteDeadlineSheet'

// Six bottom tabs: Today · Subjects · Timetable · Calendar · Locker · Settings.
// The monthly planner details live inside the Subjects screen (per subject),
// and the timetable editor is its own tab (it used to be a chip under
// Subjects). 'plan' stays as a deep-link alias of Subjects so existing
// go('plan', subjectId) calls keep working.
export type Tab = 'today' | 'subjects' | 'timetable' | 'calendar' | 'plan' | 'locker' | 'settings'

const ITEMS: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: 'today', label: 'Today', icon: SunMedium },
  { id: 'subjects', label: 'Subjects', icon: LayoutGrid },
  { id: 'timetable', label: 'Timetable', icon: CalendarRange },
  { id: 'calendar', label: 'Calendar', icon: CalendarDays },
  { id: 'locker', label: 'Locker', icon: Archive },
  { id: 'settings', label: 'Settings', icon: Settings2 },
]

export default function NavBar({ tab, onChange }: { tab: Tab; onChange: (t: Tab) => void }) {
  const [hidden, setHidden] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const lastY = useRef(window.scrollY)
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const [pillStyle, setPillStyle] = useState<{ left: number; width: number }>({ left: 0, width: 0 })

  // Slide the filled pill behind the active item.
  useEffect(() => {
    const el = itemRefs.current[tab]
    const parent = el?.parentElement
    if (el && parent) {
      const pr = parent.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      setPillStyle({ left: r.left - pr.left, width: r.width })
    }
  }, [tab])

  // Hide on scroll down, return on scroll up.
  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY
      if (y > lastY.current + 12 && y > 80) setHidden(true)
      else if (y < lastY.current - 12) setHidden(false)
      lastY.current = y
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <>
      <div className={`navdock ${hidden ? 'down' : ''}`}>
        <nav className="pillnav" aria-label="Main">
          <span
            className="pillnav-active"
            style={{ left: pillStyle.left, width: pillStyle.width }}
            aria-hidden
          />
          {ITEMS.map((it) => {
            const Icon = it.icon
            const active = it.id === tab
            return (
              <button
                key={it.id}
                ref={(el) => (itemRefs.current[it.id] = el)}
                className={`navitem ${active ? 'on' : ''}`}
                onClick={() => onChange(it.id)}
                aria-current={active ? 'page' : undefined}
              >
                <Icon size={20} strokeWidth={active ? 2.4 : 2} />
                <span>{it.label}</span>
              </button>
            )
          })}
        </nav>
        <button className="fab" onClick={() => setAddOpen(true)} aria-label="Quick add">
          <Plus size={26} strokeWidth={2.6} />
        </button>
      </div>

      <QuickAddSheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onOpenPaste={() => {
          setAddOpen(false)
          setPasteOpen(true)
        }}
      />

      <PasteDeadlineSheet open={pasteOpen} onClose={() => setPasteOpen(false)} />
    </>
  )
}

// Quick add: paste a reminder (D1/D2), add a lecture by hand, add a deadline.
function QuickAddSheet({
  open,
  onClose,
  onOpenPaste,
}: {
  open: boolean
  onClose: () => void
  onOpenPaste: () => void
}) {
  const { data, addDeadline, addSlot, updateSettings } = useApp()
  const today: DateStr = todayStr()
  const [kind, setKind] = useState<'reminder' | 'lecture' | 'deadline'>('deadline')

  // lecture mini-form
  const [weekday, setWeekday] = useState(1)
  const [startTime, setStartTime] = useState('09:00')
  const [endTime, setEndTime] = useState('10:00')
  const [type, setType] = useState<ClassType>('lecture')
  const [room, setRoom] = useState('')
  const [teacher, setTeacher] = useState('')
  const [batch, setBatch] = useState('')

  // deadline mini-form
  const [title, setTitle] = useState('')
  const [due, setDue] = useState(today)
  const [subjectId, setSubjectId] = useState('')

  const [lectureMsg, setLectureMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

  function submitLecture() {
    // Every problem used to be silent: the class was saved under the first
    // subject, or saved but hidden (end before start, another batch, Sunday).
    if (!subjectId) return setLectureMsg({ ok: false, text: 'Pick the subject first.' })
    if (!(endTime > startTime)) return setLectureMsg({ ok: false, text: 'The end time must be after the start time.' })
    const b = batch.trim().toUpperCase()
    if (b && !slotMatchesBatch(b, data.settings.myBatch)) {
      return setLectureMsg({ ok: false, text: `Batch ${b} isn’t your batch (${data.settings.myBatch}) — it would be hidden. Leave batch empty for a whole-class lecture.` })
    }
    const dup = data.slots.some((x) => x.weekday === weekday && x.startTime === startTime && x.subjectId === subjectId && x.validUntil === null)
    if (dup) return setLectureMsg({ ok: false, text: `${DAYS[weekday - 1]} ${startTime} already has this class.` })
    addSlot({
      subjectId,
      weekday,
      startTime,
      endTime,
      type,
      room: room.trim(),
      teacher: teacher.trim(),
      batch: b || undefined,
      validFrom: today,
      validUntil: null,
    })
    if (weekday === 7 && !data.settings.sundayClasses) updateSettings({ sundayClasses: true })
    const subj = data.subjects.find((x) => x.id === subjectId)
    setLectureMsg({ ok: true, text: `Added ${subj?.shortName ?? 'class'} every ${DAYS[weekday - 1]} ${startTime}–${endTime}. It’s on the Timetable and Calendar now.` })
  }

  function submitDeadline() {
    if (!title.trim()) return
    addDeadline({
      title: title.trim(),
      dueDate: due,
      subjectId: subjectId || undefined,
      notes: '',
      sourceText: '',
    })
    setTitle('')
    onClose()
  }

  return (
    <Sheet open={open} onClose={onClose} title="Quick add">
      <div className="row" style={{ marginBottom: 12, gap: 8 }}>
        <button className={`chip ${kind === 'deadline' ? 'on' : ''}`} onClick={() => setKind('deadline')}>
          Deadline
        </button>
        <button className={`chip ${kind === 'lecture' ? 'on' : ''}`} onClick={() => setKind('lecture')}>
          Lecture
        </button>
        <button className={`chip ${kind === 'reminder' ? 'on' : ''}`} onClick={() => setKind('reminder')}>
          Paste a message
        </button>
      </div>

      {kind === 'deadline' && (
        <div>
          <label className="small-label">What is due?</label>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Maths worksheet" />
          <div className="field-row">
            <div className="grow">
              <label className="small-label">Due date</label>
              <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
            </div>
            <div className="grow">
              <label className="small-label">Subject (optional)</label>
              <select value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
                <option value="">—</option>
                {data.subjects.map((s) => (
                  <option key={s.id} value={s.id}>{s.shortName}</option>
                ))}
              </select>
            </div>
          </div>
          <button className="primary big-btn" style={{ marginTop: 12 }} onClick={submitDeadline}>
            Add deadline
          </button>
        </div>
      )}

      {kind === 'lecture' && (
        <div className="card">
          <div className="field-row">
            <label>Subject</label>
            <select value={subjectId} onChange={e => setSubjectId(e.target.value)}>
              <option value="">—</option>
              {data.subjects.map(s => (
                <option key={s.id} value={s.id}>{s.shortName} — {s.fullName}</option>
              ))}
            </select>
          </div>
          <div className="field-row">
            <label>Day</label>
            <select value={weekday} onChange={e => setWeekday(Number(e.target.value))}>
              {['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].map((d,i)=> (
                <option key={i+1} value={i+1}>{d}</option>
              ))}
            </select>
          </div>
          <div className="field-row">
            <label>Start</label>
            <input type="time" value={startTime} onChange={e=>setStartTime(e.target.value)} />
            <label>End</label>
            <input type="time" value={endTime} onChange={e=>setEndTime(e.target.value)} />
          </div>
          <div className="field-row">
            <label>Type</label>
            <select value={type} onChange={e=>setType(e.target.value as ClassType)}>
              <option value="lecture">Lecture</option>
              <option value="lab">Lab</option>
              <option value="tutorial">Tutorial</option>
              <option value="online">Online</option>
            </select>
          </div>
          <div className="field-row">
            <label>Room</label>
            <input value={room} onChange={e=>setRoom(e.target.value)} placeholder="B-204" />
            <label>Teacher</label>
            <input value={teacher} onChange={e=>setTeacher(e.target.value)} placeholder="Prof X" />
          </div>
          <div className="field-row">
            <label>Batch</label>
            <input value={batch} onChange={e=>setBatch(e.target.value)} placeholder={data.settings.myBatch || 'A1'} />
          </div>
          {lectureMsg && <div className={`msg ${lectureMsg.ok ? '' : 'danger'}`} style={{ margin: '8px 0' }}>{lectureMsg.text}</div>}
          <button className="primary big-btn" onClick={submitLecture}>Add lecture</button>
        </div>
      )}

      {kind === 'reminder' && (
        <div>
          <div className="msg" style={{ marginBottom: 12 }}>
            Paste any WhatsApp message, email, or college notice to automatically extract dates and subject.
          </div>
          <button className="primary big-btn" onClick={onOpenPaste}>
            Open paste box
          </button>
        </div>
      )}
    </Sheet>
  )
}
