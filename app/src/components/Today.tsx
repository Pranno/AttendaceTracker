// ============================================================
// Today screen — Step 2 design (section "Screen designs → Today").
// Gradient header (edge to edge), greeting + date, theme button,
// shortcut tiles, paste-pill bar (opens PasteDeadlineSheet),
// overlapping attendance hero card with the big ring,
// THIS MONTH rows (Section J figures), today's class cards with
// B1 choice collapse & Change link, coming-up deadline cards and
// a vivid "revise next" banner.
// ============================================================

import { useMemo, useRef, useState } from 'react'
import { ClipboardPaste, Moon, SunMedium, BookOpenCheck } from 'lucide-react'
import { useApp } from '../data/store'
import type { DateStr, MarkStatus } from '../data/model'
import { newId } from '../data/model'
import { buildReport, freshData, isAfterSemester, slotsForDate, isHoliday, markFor, conversionFor } from '../logic/attendance'
import { addDays, diffDays, formatShort, todayStr, weekdayName, weekdayOf } from '../logic/dates'
import { PercentRing, SectionTitle, StatusPill } from './ui/parts'
import { byDue, dueText, isOver, leftText } from '../logic/due'
import { subjectPalette, subjectTileStyle } from '../theme/tokens'
import { useTheme } from '../theme/ThemeProvider'
import type { Tab } from './NavBar'
import PasteDeadlineSheet from './PasteDeadlineSheet'
import DeadlinesList from './DeadlinesList'
import EmailInbox from './EmailInbox'

export default function Today({ go }: { go: (t: Tab, subjectId?: string) => void }) {
  const { data, setData, setMark, addConversion, removeConversion } = useApp()
  const { active, choice, setChoice } = useTheme()
  const [undoMsg, setUndoMsg] = useState<string | null>(null)
  const [dateOverride, setDateOverride] = useState<DateStr | null>(null)
  const undoRef = useRef<(() => void) | null>(null)
  const undoTimer = useRef<number | undefined>(undefined)
  /** Show the undo bar for 4 s. The previous timer is cleared first — it used
   *  to hide a NEWER message early when two classes were marked quickly. */
  function showUndo(msg: string, undo: (() => void) | null) {
    undoRef.current = undo
    setUndoMsg(msg)
    window.clearTimeout(undoTimer.current)
    undoTimer.current = window.setTimeout(() => setUndoMsg(null), 4000)
  }
  const [popSlot, setPopSlot] = useState<string | null>(null)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [deadlinesOpen, setDeadlinesOpen] = useState(false)
  const [editDeadline, setEditDeadline] = useState<string | null>(null)
  // Stretch #5: the class card whose "Converted into…" picker is open.
  const [convertSlot, setConvertSlot] = useState<string | null>(null)

  const today = todayStr()
  // Week strip (stretch): 'week' shows the current Mon–Sun row of day chips;
  // 'day' is the single-day ◀ ▶ stepper.
  const [stripMode, setStripMode] = useState<'week' | 'day'>('week')
  const viewDate = dateOverride ?? today
  const isPast = viewDate < today

  const rangeStart = useMemo<DateStr>(() => {
    if (data.settings.semesterStart) return data.settings.semesterStart
    if (data.slots.length === 0) return today
    return data.slots.reduce((min, s) => (s.validFrom < min ? s.validFrom : min), today)
  }, [data.settings.semesterStart, data.slots, today])

  /** First-time setup nudge: once the timetable exists but nothing has been
   *  recorded yet, invite the user to mark today and fill semester details. */
  const showWelcome =
    data.slots.length > 0 &&
    data.marks.length === 0 &&
    data.deadlines.length === 0 &&
    localStorage.getItem('at.welcomed') !== '1'
  function dismissWelcome() {
    localStorage.setItem('at.welcomed', '1')
    if (data.settings.semesterName === '') go('settings')
    else setDateOverride(today)
  }

  const report = useMemo(
    () => buildReport(freshData(data), today, rangeStart, today),
    [data, today, rangeStart],
  )

  const holiday = isHoliday(data, viewDate)
  const daySlots = useMemo(() => {
    if (holiday) return []
    return slotsForDate(data, viewDate).sort((a, b) => a.startTime.localeCompare(b.startTime))
  }, [data, viewDate, holiday])

  // Overall status for the hero ring colour (J10 tones).
  const overallTone: 'safe' | 'limit' | 'below' | 'nodata' =
    report.bySubject.every((s) => s.held === 0)
      ? 'nodata'
      : report.overall >= data.settings.threshold + 5
        ? 'safe'
        : report.overall >= data.settings.threshold
          ? 'limit'
          : 'below'

  const totalCanSkip = report.bySubject.reduce((a, s) => a + s.canMiss, 0)
  const heroLine =
    overallTone === 'nodata'
      ? 'Add your timetable to start tracking.'
      : isAfterSemester(data, today)
        ? `Semester finished on ${formatShort(data.settings.semesterEnd!)}.`
      : overallTone === 'safe'
        ? `You're safe! You can skip ${totalCanSkip} more ${totalCanSkip === 1 ? 'class' : 'classes'}`
        : overallTone === 'limit'
          ? "At the limit. Don't miss the next class"
          : `Below ${data.settings.threshold}% — attend the next classes to get back on track`

  // Coming-up deadlines (next 3 weeks).
  const upcoming = useMemo(
    () =>
      data.deadlines
        .filter((dl) => !dl.done && !isOver(dl) && diffDays(today, dl.dueDate) <= 21)
        .sort(byDue)
        .slice(0, 6),
    [data.deadlines, today],
  )

  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'

  function mark(slotId: string, status: MarkStatus | null) {
    const prev = markFor(data, viewDate, slotId)
    setMark(viewDate, slotId, status)
    setPopSlot(slotId)
    setTimeout(() => setPopSlot(null), 450)
    if (status !== null) {
      showUndo(
        `Marked ${status === 'noclass' ? 'No class' : status === 'cancelled' ? 'Cancelled' : status === 'converted' ? 'Converted' : status}.`,
        () => setMark(viewDate, slotId, prev),
      )
      // Light haptic feedback where supported.
      navigator.vibrate?.(10)
    }
  }

  /** Stretch #5: this period was really another subject's lecture
   *  ("WAD became FE"). Attendance for the day then counts toward that
   *  subject and the class counts as attended here. */
  function convertTo(slotId: string, subjectId: string) {
    addConversion(viewDate, slotId, subjectId)
    setMark(viewDate, slotId, 'present')
    setConvertSlot(null)
    const name = data.subjects.find((s) => s.id === subjectId)?.shortName ?? ''
    showUndo(`Converted to ${name} — marked present.`, null)
  }

  function unconvert(convId: string, slotId: string) {
    removeConversion(convId)
    setMark(viewDate, slotId, null)
  }

  const shownSlots = daySlots

  const HOME_HOLIDAY_LABEL = 'Day off'
  /** The single-day holiday on the viewed date, if one exists (so it can be undone). */
  const dayHoliday = data.holidays.find(
    (h) => !h.isExamDay && h.startDate === viewDate && h.endDate === viewDate,
  )

  /** Mark every still-unmarked class of the viewed day Present (one tap). */
  function markAllPresent() {
    const unmarked = shownSlots.filter((sl) => markFor(data, viewDate, sl.id) === null).map((sl) => sl.id)
    if (unmarked.length === 0) return
    setData((d) => ({
      ...d,
      marks: [
        ...d.marks.filter((m) => !(m.date === viewDate && unmarked.includes(m.slotId))),
        ...unmarked.map((slotId) => ({ id: `${viewDate}_${slotId}`, date: viewDate, slotId, status: 'present' as const })),
      ],
    }))
    navigator.vibrate?.(10)
    showUndo(`Marked ${unmarked.length} class${unmarked.length === 1 ? '' : 'es'} present.`, () =>
      setData((d) => ({ ...d, marks: d.marks.filter((m) => !(m.date === viewDate && unmarked.includes(m.slotId))) })),
    )
  }

  /** Turn the viewed day into a holiday: its classes count in neither held nor attended. */
  function markDayHoliday() {
    const hol = { id: newId('hol'), startDate: viewDate, endDate: viewDate, label: HOME_HOLIDAY_LABEL, isExamDay: false }
    setData((d) => ({ ...d, holidays: [...d.holidays, hol] }))
    showUndo(`${formatShort(viewDate)} marked as a holiday.`, () =>
      setData((d) => ({ ...d, holidays: d.holidays.filter((h) => h.id !== hol.id) })),
    )
  }

  function removeDayHoliday(id: string) {
    setData((d) => ({ ...d, holidays: d.holidays.filter((h) => h.id !== id) }))
  }

  /** Small "can skip / at the limit / must attend" tag for a subject. */
  function subjectTag(subjectId: string) {
    const s = report.bySubject.find((x) => x.subjectId === subjectId)
    if (!s || s.status === 'nodata' || s.held === 0) return null
    if (s.status === 'below') return <StatusPill tone="below">must attend</StatusPill>
    if (s.status === 'limit') return <StatusPill tone="limit">at the limit</StatusPill>
    return <StatusPill tone="safe">can skip {s.canMiss}</StatusPill>
  }

  const subjectIndex = (id: string) => Math.max(0, data.subjects.findIndex((s) => s.id === id))

  return (
    <div className="screen home">
      {/* ---------- gradient header, edge to edge ---------- */}
      <header className="hero-header">
        <div className="header-blob" aria-hidden />
        <div className="row spread header-top">
          <div>
            <div className="greeting">{greeting},</div>
            <div className="header-date num">
              {weekdayName(weekdayOf(viewDate))}, {formatShort(viewDate, true)}
            </div>
          </div>
          <button
            className="icon-btn light"
            onClick={() => setChoice(active === 'sunrise' ? 'midnight' : 'sunrise')}
            aria-label="Toggle theme"
          >
            {active === 'sunrise' ? <Moon size={20} /> : <SunMedium size={20} />}
          </button>
        </div>

        {/* shortcut tiles */}
        <div className="row shortcuts">
          <button className="shortcut" onClick={() => go('calendar')}>
            <span className="shortcut-ico" style={{ background: subjectPalette(3).softBg, color: subjectPalette(3).strong }}>🗓️</span>
            Calendar
          </button>
          <button className="shortcut" onClick={() => go('subjects')}>
            <span className="shortcut-ico" style={{ background: subjectPalette(2).softBg, color: subjectPalette(2).strong }}>📚</span>
            Subjects
          </button>
          <button className="shortcut" onClick={() => setDeadlinesOpen(true)}>
            <span className="shortcut-ico" style={{ background: subjectPalette(5).softBg, color: subjectPalette(5).strong }}>⏰</span>
            Deadlines
          </button>
        </div>

        {/* paste pill bar (D1: opens paste modal) */}
        <button className="paste-pill" onClick={() => setPasteOpen(true)}>
          <ClipboardPaste size={18} />
          <span>Paste a college message…</span>
        </button>

        {/* hero card overlapping the header */}
        <div className="hero-card card">
          <PercentRing
            percent={report.overall}
            color={`var(--${overallTone === 'below' ? 'danger' : overallTone === 'limit' ? 'limit' : overallTone === 'safe' ? 'safe' : 'soft'})`}
            label={`target ${data.settings.threshold}%`}
          />
          <div className="grow">
            <div className="hero-line"><b>{heroLine}</b></div>
            <div className="msg">
              {report.warnings.length > 0
                ? `Below target: ${report.warnings.map((w) => w.shortName).join(', ')}`
                : 'All subjects at or above your minimum.'}
            </div>
          </div>
        </div>
      </header>

      {choice === 'system' && null /* follow-the-phone handled by provider */}

      {/* ---------- day / week strip (sticky under the header so only the
            list below scrolls when you swipe days/weeks) ---------- */}
      {stripMode === 'week' ? (
        <div className="row daystrip sticky week" data-no-tab-swipe>
          <button className="icon-btn" onClick={() => setDateOverride(addDays(viewDate, -7))} aria-label="Previous week">◀</button>
          {Array.from({ length: 7 }, (_, i) => {
            // Monday of the week being viewed — ◀/▶ used to change the selected
            // day while the strip kept showing the current week's dates.
            const monday = addDays(viewDate, 1 - weekdayOf(viewDate))
            const ds = addDays(monday, i) as DateStr
            const count = isHoliday(data, ds) ? 0 : slotsForDate(data, ds).length
            return (
              <button
                key={ds}
                className={`chip${ds === viewDate ? ' on' : ''}`}
                style={{ textAlign: 'center', position: 'relative' }}
                onClick={() => setDateOverride(ds > today ? today : ds)}
              >
                <div className="small-label">{weekdayName(weekdayOf(ds)).slice(0, 3)}</div>
                <b>{ds.slice(8)}</b>
                {count > 0 && <span className="dot" style={{ width: 5, height: 5, borderRadius: '50%', background: 'var(--accent)', display: 'inline-block' }} />}
              </button>
            )
          })}
          <button className="icon-btn" onClick={() => setDateOverride(addDays(viewDate, 7) > today ? today : addDays(viewDate, 7))} aria-label="Next week">▶</button>
          <button className="chip" onClick={() => setStripMode('day')}>Day</button>
        </div>
      ) : (
      <div className="row daystrip sticky" data-no-tab-swipe>
        <button className="icon-btn" onClick={() => setDateOverride(addDays(viewDate, -1))} aria-label="Previous day">◀</button>
        <div className="grow" style={{ textAlign: 'center' }}>
          <b>{viewDate === today ? 'Today' : formatShort(viewDate)}</b>
          <div className="small-label">{isPast ? 'past day · marks editable' : 'upcoming'}</div>
        </div>
        <button
          className="icon-btn"
          onClick={() => setDateOverride(addDays(viewDate, 1) > today ? today : addDays(viewDate, 1))}
          aria-label="Next day"
        >
          ▶
        </button>
        {dateOverride && <button className="chip" onClick={() => setDateOverride(null)}>Back to today</button>}
        <button className="chip" onClick={() => setStripMode('week')}>Week</button>
      </div>
      )}

      {showWelcome && (
        <div className="card" style={{ borderLeft: '6px solid var(--accent)' }}>
          <b>Welcome aboard 👋</b>
          <div className="msg" style={{ marginTop: 4 }}>
            Your timetable is in. Three quick steps: ① mark today's classes below, ② set your semester name & dates in Settings, ③ paste any deadline notice into Today → "+".
          </div>
          <div className="row" style={{ marginTop: 8, gap: 8 }}>
            <button className="primary grow" onClick={dismissWelcome}>Got it</button>
            <button className="chip" onClick={() => localStorage.setItem('at.welcomed', '1')}>Skip</button>
          </div>
        </div>
      )}

      {undoMsg && (
        <div className="card undo-card row spread">
          <span className="msg">{undoMsg}</span>
          {undoRef.current && <button
            className="primary"
            onClick={() => {
              undoRef.current?.()
              setUndoMsg(null)
            }}
          >
            Undo
          </button>}
        </div>
      )}

      {/* ---------- today's classes (B1: Present / Absent / No class) ---------- */}
      <SectionTitle>CLASSES · {formatShort(viewDate)}</SectionTitle>
      {holiday && (
        <div className="card empty-card">
          🎉 <b>Holiday.</b>{' '}
          <span className="msg">
            {data.holidays.find((h) => !h.isExamDay && viewDate >= h.startDate && viewDate <= h.endDate)?.label ?? 'No class today.'}
          </span>
          {dayHoliday && (
            <div style={{ marginTop: 8 }}>
              <button className="link-btn" onClick={() => removeDayHoliday(dayHoliday.id)}>
                Not a holiday — show classes
              </button>
            </div>
          )}
        </div>
      )}
      {!holiday && shownSlots.length > 0 && (
        <div className="row day-actions">
          {shownSlots.some((sl) => markFor(data, viewDate, sl.id) === null) && (
            <button className="chip grow" onClick={markAllPresent}>✓ All present</button>
          )}
          <button className="chip grow" onClick={markDayHoliday}>🎉 Holiday</button>
        </div>
      )}
      {!holiday && shownSlots.length === 0 && (
        isAfterSemester(data, viewDate) ? (
          <div className="card empty-card">
            🎓 <b>Semester finished on {formatShort(data.settings.semesterEnd!)}.</b>{' '}
            <span className="msg">Classes after that day aren’t counted.</span>
            <div style={{ marginTop: 8 }}>
              <button className="link-btn" onClick={() => go('settings')}>Change the end date, or archive the semester</button>
            </div>
          </div>
        ) : (
          <div className="card empty-card">No classes on {formatShort(viewDate)}. Enjoy!</div>
        )
      )}

      {!holiday &&
        shownSlots.map((slot) => {
          const subj = data.subjects.find((s) => s.id === slot.subjectId)
          const status = markFor(data, viewDate, slot.id)
          const conv = conversionFor(data, viewDate, slot.id)
          const convSubj = conv ? data.subjects.find((s) => s.id === conv.subjectId) : undefined
          const idx = subjectIndex(slot.subjectId)
          return (
            <div
              className={`class-card card-like ${popSlot === slot.id ? 'pop' : ''}`}
              key={slot.id}
              style={subjectTileStyle(idx, active)}
            >
              <div className="row spread">
                <div>
                  <button
                    className="subj-link"
                    style={{ color: 'var(--subj-strong)' }}
                    onClick={() => go('subjects', slot.subjectId)}
                    aria-label={`Open ${subj?.shortName ?? 'subject'}`}
                  >
                    {subj?.shortName}
                  </button>
                  {!status && subjectTag(conv ? conv.subjectId : slot.subjectId) && (
                    <span style={{ marginLeft: 8 }}>{subjectTag(conv ? conv.subjectId : slot.subjectId)}</span>
                  )}
                  {conv && (
                    <>
                      {' → '}
                      <b style={{ color: 'var(--subj-strong)' }}>{convSubj?.shortName ?? '?'}</b>
                    </>
                  )}
                  <div className="class-meta">
                    {slot.startTime}–{slot.endTime} · {slot.type}
                    {slot.room ? ` · ${slot.room}` : ''}
                  </div>
                </div>
                {status && (
                  <span className="tick" style={{ background: 'var(--subj-strong)', color: 'var(--subj-on)' }} aria-hidden>
                    ✓
                  </span>
                )}
              </div>

              {/* B1: A marked class shows only its choice, with a Change link to switch */}
              {status ? (
                <div className="row mark-row spread" style={{ marginTop: 8 }}>
                  <span className={`status-chip ${status}`}>
                    {status === 'cancelled' ? 'Cancelled' : status === 'noclass' ? 'No class' : status === 'present' ? 'Present' : status === 'converted' ? 'Converted' : 'Absent'}
                  </span>
                  <button className="link-btn" onClick={() => mark(slot.id, null)}>
                    Change
                  </button>
                </div>
              ) : (
                <div className="row mark-row">
                  <button className="mark present" onClick={() => mark(slot.id, 'present')}>
                    Present
                  </button>
                  <button className="mark absent" onClick={() => mark(slot.id, 'absent')}>
                    Absent
                  </button>
                  <button className="mark noclass" onClick={() => mark(slot.id, 'noclass')}>
                    No class
                  </button>
                </div>
              )}

              {/* Stretch #5: "this lecture was converted into…" picker */}
              {conv ? (
                <div className="convert-box">
                  <span>
                    Converted into <b>{convSubj?.shortName ?? '?'}</b> — counts toward it.
                  </span>
                  <button className="link-btn" onClick={() => unconvert(conv.id, slot.id)}>
                    Undo
                  </button>
                </div>
              ) : convertSlot === slot.id ? (
                <div className="convert-box">
                  <span>Counts as:</span>
                  <select
                    defaultValue=""
                    onChange={(e) => e.target.value && convertTo(slot.id, e.target.value)}
                  >
                    <option value="" disabled>
                      Pick subject…
                    </option>
                    {data.subjects
                      .filter((s) => s.id !== slot.subjectId)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.shortName}
                        </option>
                      ))}
                  </select>
                  <button className="link-btn" onClick={() => setConvertSlot(null)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="row" style={{ marginTop: 6 }}>
                  <button className="link-btn" onClick={() => setConvertSlot(slot.id)}>
                    Converted into… (teacher swap)
                  </button>
                </div>
              )}
            </div>
          )
        })}

      {/* ---------- coming up ---------- */}
      {upcoming.length > 0 && (
        <>
          <div className="section-title-row">
            <SectionTitle>COMING UP</SectionTitle>
            <button className="link-btn" onClick={() => setDeadlinesOpen(true)}>See all</button>
          </div>
          <div className="hscroll">
            {upcoming.map((dl) => {
              const idx = dl.subjectId ? subjectIndex(dl.subjectId) : 0
              const pal = subjectPalette(idx)
              const dark = active === 'midnight'
              return (
                <div
                  className="deadline-card card-like"
                  key={dl.id}
                  role="button"
                  aria-label={`Edit ${dl.title}`}
                  onClick={() => { setEditDeadline(dl.id); setDeadlinesOpen(true) }}
                  style={dark ? { background: `color-mix(in srgb, ${pal.strong} 25%, #2A1E3A)` } : { background: pal.softBg }}
                >
                  <span className="deal-tag" style={{ background: pal.strong }}>
                    {leftText(dl)}
                  </span>
                  <b>{dl.title}</b>
                  <div className="class-meta">{dueText(dl)}</div>
                </div>
              )
            })}
          </div>
        </>
      )}

      {/* ---------- revise next banner ---------- */}
      <div className="banner card-like">
        <BookOpenCheck size={30} />
        <div className="grow">
          <b>Revise next</b>
          <div className="banner-sub">Study progress arrives in Step 6 — until then, plan your own revision.</div>
        </div>
        <button className="pill-btn light" onClick={() => go('subjects')}>
          Open
        </button>
      </div>

      {/* Subject percentages live in the dedicated Subjects tab — not repeated here. */}

      {/* I5: pending email suggestions, compact view on Today */}
      <EmailInbox compact />

      {/* Every deadline, closest first */}
      <DeadlinesList open={deadlinesOpen} startWith={editDeadline} onClose={() => { setDeadlinesOpen(false); setEditDeadline(null) }} />

      {/* Paste Deadline Sheet (D1) */}
      <PasteDeadlineSheet open={pasteOpen} onClose={() => setPasteOpen(false)} />
    </div>
  )
}
