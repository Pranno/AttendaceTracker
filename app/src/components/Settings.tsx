// Settings — Step 2 design: soft grouped rounded lists; the threshold as a big
// number with a slider and an emoji (F1); assumed past attendance the same way
// (F10); semester dates as two rounded date fields (F5); the theme picker as
// three preview tiles (F9); reminder lead time (F3); delete all data with a
// second tap to confirm (F8).

import { useState, useEffect } from 'react'
import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { hasGeminiKey } from '../logic/gemini'
import { useApp } from '../data/store'
import { exportData, parseBackup } from '../data/storage'
import { SliderField, Toggle } from './ui/parts'
import { useTheme } from '../theme/ThemeProvider'
import type { ThemeChoice } from '../theme/ThemeProvider'
import { THEME_TOKENS } from '../theme/tokens'
import type { ExtractedDeadline } from '../logic/deadlines'
import { AUTO_ADD_DEFAULT, CATEGORY_LABEL, type DeadlineCategory } from '../logic/deadlineCategory'
import { deadlineReaderOf, readDeadlines } from '../logic/smartDeadlines'
import type { ExtractedHoliday } from '../logic/holidays'
import FoundHolidays from './FoundHolidays'
import FoundDeadlines from './FoundDeadlines'
import { todayStr, formatShort } from '../logic/dates'
import { countFromOf } from '../logic/attendance'
import { clock } from '../logic/due'
import { isNative, ensureNotifyPermission, syncDailyNotifications, syncDeadlineReminders } from '../logic/reminders'
import { LocalNotifications } from '@capacitor/local-notifications'
import EmailInbox from './EmailInbox'
import SmartImportSettings from './SmartImportSettings'
import { defaultRedirectUri, loadGmailConfig, saveGmailConfig } from '../logic/gmail'
import { nativeSigningInfo, useNativeGmail } from '../logic/gmailNative'
import { openExternal } from './Locker'

// ------------------------------------------------------------
// Deadline paste extraction (D-series): paste a class-group message,
// preview detected deadlines, edit/select, then save the chosen ones.
// ------------------------------------------------------------
function DeadlinePaste() {
  const { data } = useApp()
  const [text, setText] = useState('')
  const [results, setResults] = useState<ExtractedDeadline[] | null>(null)
  const [savedMsg, setSavedMsg] = useState<string | null>(null)
  const [holidays, setHolidays] = useState<ExtractedHoliday[]>([])

  const reader = deadlineReaderOf(data.settings)
  const [reading, setReading] = useState(false)

  async function run() {
    setReading(true)
    setSavedMsg(null)
    const { items: r, holidays: hol, fallbackReason } = await readDeadlines(text, todayStr(), data.subjects, reader)
    setHolidays(hol)
    setReading(false)
    setResults(r)
    if (fallbackReason) {
      setSavedMsg(`Smart reader unavailable (${fallbackReason}) — used the Standard reader.`)
      return
    }
    setSavedMsg(null)
  }

  function onSaved(n: number) {
    setSavedMsg(n > 0 ? `Saved ${n} deadline${n === 1 ? '' : 's'} ✓` : 'Nothing selected.')
    setResults(null)
    setText('')
  }

  return (
    <div className="paste-box" style={{ marginBottom: 16 }}>
      <textarea
        placeholder="Paste the message here"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="row" style={{ marginTop: 8, gap: 8 }}>
        <button className="secondary big-btn grow" disabled={text.trim().length < 4 || reading} onClick={() => void run()}>
          {reading ? 'Reading…' : reader === 'smart' ? '✨ Read with Smart AI' : 'Find deadlines & holidays'}
        </button>
        {results && (
          <button className="danger-quiet big-btn" onClick={() => { setResults(null); setHolidays([]); setText('') }}>
            Clear
          </button>
        )}
      </div>

      {savedMsg && <div className="msg" style={{ marginTop: 8 }}>{savedMsg}</div>}

      {results && (
        <div style={{ marginTop: 12 }}>
          {results.length === 0 && holidays.length === 0 && (
            <div className="card msg">No deadlines or holidays detected — check the message has a date and says what it is (a submission, test, registration, holiday…).</div>
          )}
          <FoundHolidays items={holidays} />
          <FoundDeadlines items={results} sourceText={text} onSaved={onSaved} />
        </div>
      )}
    </div>
  )
}

function thresholdEmoji(n: number): string {
  if (n >= 90) return '🎯'
  if (n >= 75) return '🙂'
  if (n >= 60) return '😬'
  return '😱'
}

/** Notification-permission status row for the REMINDERS section. On Android
 *  13+ a dismissed/denied system prompt can never be re-triggered from code,
 *  so once denied we point the user at the system settings instead; while
 *  still undetermined the button asks the OS for permission. */
function NotifyPermissionRow() {
  const { data } = useApp()
  const [state, setState] = useState<'unknown' | 'granted' | 'denied' | 'prompt'>('unknown')
  const [busy, setBusy] = useState(false)

  async function refresh() {
    try {
      if (isNative()) {
        const p = await LocalNotifications.checkPermissions()
        setState(p.display === 'granted' ? 'granted' : p.display === 'denied' ? 'denied' : 'prompt')
      } else if ('Notification' in window) {
        setState(Notification.permission === 'granted' ? 'granted' : Notification.permission === 'denied' ? 'denied' : 'prompt')
      }
    } catch {
      /* plugin unavailable — leave as unknown */
    }
  }
  useEffect(() => {
    void refresh()
  }, [])

  async function ask() {
    setBusy(true)
    const ok = await ensureNotifyPermission()
    setBusy(false)
    if (!ok) await refresh() // e.g. the dialog was dismissed → now permanently denied
    else {
      setState('granted')
      void syncDeadlineReminders(data) // set everything that couldn't be set before
      void syncDailyNotifications(data)
    }
  }

  if (state === 'granted') {
    return (
      <div className="card row spread">
        <div>
          <b>Notifications allowed ✅</b>
          <div className="msg">Deadline and evening reminders can reach your notification shade.</div>
        </div>
      </div>
    )
  }
  if (state === 'denied') {
    return (
      <div className="card">
        <b>Notifications are blocked</b>
        <div className="msg">
          Android won’t show the prompt again after a dismissal. Enable it under
          System Settings → Apps → Attendance Tracker → Notifications.
        </div>
      </div>
    )
  }
  return (
    <div className="card row spread">
      <div>
        <b>Allow notifications</b>
        <div className="msg">Needed for deadline & evening reminders on your phone.</div>
      </div>
      <button className="primary big-btn" onClick={() => void ask()} disabled={busy}>
        {busy ? '…' : 'Enable'}
      </button>
    </div>
  )
}

/** "A1" -> "A"; "" -> "". */
function divisionOf(batch: string): string {
  const m = /^([A-Za-z])/.exec(batch.trim())
  return m ? m[1].toUpperCase() : ''
}

/** "A1" -> "1"; "A" -> ""; "" -> "". */
function batchNumberOf(batch: string): string {
  const m = /^[A-Za-z]\s*[-_ ]?(\d+)?$/.exec(batch.trim())
  return m && m[1] ? m[1] : ''
}

/** Effective division letter: the standalone myDivision setting, falling back
 *  to the letter inside myBatch (older saved data only had myBatch). */
function effDivision(s: { myDivision?: string; myBatch: string }): string {
  const d = (s.myDivision ?? '').trim().toUpperCase()
  return d || divisionOf(s.myBatch)
}

/** One Settings section: a card you tap to open, showing a one-line summary
 *  of its current values while closed. Open sections are remembered. */
function Group({ id, icon, title, summary, children }: { id: string; icon: string; title: string; summary: string; children: ReactNode }) {
  const storeKey = `at.settings.open.${id}`
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(storeKey) === '1'
    } catch {
      return false
    }
  })
  function toggle() {
    setOpen((o) => {
      try {
        localStorage.setItem(storeKey, o ? '0' : '1')
      } catch {
        /* ignore */
      }
      return !o
    })
  }
  return (
    <section className={`settings-group${open ? ' open' : ''}`}>
      <button className="settings-group-head" onClick={toggle} aria-expanded={open}>
        <span className="settings-group-icon" aria-hidden>{icon}</span>
        <span className="grow" style={{ minWidth: 0 }}>
          <b>{title}</b>
          {!open && <span className="settings-group-summary">{summary}</span>}
        </span>
        <ChevronDown size={20} className={`subj-chevron ${open ? 'open' : ''}`} />
      </button>
      {open && <div className="settings-group-body">{children}</div>}
    </section>
  )
}

export default function Settings() {
  const { data, setData, updateSettings, resetAll, addHoliday, deleteHoliday } = useApp()
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null)
  const { choice, setChoice } = useTheme()
  const s = data.settings
  const [confirmDelete, setConfirmDelete] = useState(false)

  // Semester dates (F5): local draft so typing one field doesn't clobber the
  // other; applied together by the Save button (or auto when both are valid).
  const [semStart, setSemStart] = useState(s.semesterStart ?? '')
  const [semEnd, setSemEnd] = useState(s.semesterEnd ?? '')
  const [semSaved, setSemSaved] = useState(false)
  const semValid = !!semStart && !!semEnd && semEnd >= semStart
  const semDirty = semStart !== (s.semesterStart ?? '') || semEnd !== (s.semesterEnd ?? '')

  function saveSemesterDates() {
    if (!semValid) return
    updateSettings({ semesterStart: semStart, semesterEnd: semEnd })
    setSemSaved(true)
    window.setTimeout(() => setSemSaved(false), 2500)
  }

  // Holidays & exam days (A12)
  const [holLabel, setHolLabel] = useState('')
  const [holStart, setHolStart] = useState('')
  const [holEnd, setHolEnd] = useState('')
  const [holIsExam, setHolIsExam] = useState(false)

  const themes: { id: ThemeChoice; label: string; tokens: 'sunrise' | 'midnight' | null }[] = [
    { id: 'sunrise', label: 'Sunrise', tokens: 'sunrise' },
    { id: 'midnight', label: 'Midnight', tokens: 'midnight' },
    { id: 'system', label: 'Follow the phone', tokens: null },
  ]

  return (
    <div className="screen pad">
      <h1 style={{ margin: '8px 0 12px' }}>Settings</h1>

      <p className="msg" style={{ margin: '0 0 12px' }}>Tap a section to open it.</p>

      <Group id="attendance" icon="📊" title="Attendance"
        summary={`Target ${s.threshold}% · ${s.ignorePastAttendance ? `counting from ${formatShort(countFromOf(data, todayStr()))}` : 'whole semester'}${s.unmarkedAsPresent ? ' · unmarked = present' : ''}`}>
        <SliderField
          label="Minimum attendance to keep"
          value={s.threshold}
          min={1}
          max={100}
          emojiFor={thresholdEmoji}
          onChange={(n) => updateSettings({ threshold: n })}
          hint="Every warning and “can skip” number uses this."
        />

        <SliderField
          label="Assumed attendance for past unmarked classes"
          value={s.assumedPastAttendance}
          min={0}
          max={100}
          onChange={(n) => updateSettings({ assumedPastAttendance: n })}
          hint={
            s.unmarkedAsPresent
              ? 'Not used right now — “Count unmarked classes as present” is on.'
              : s.ignorePastAttendance
                ? 'Not used right now — “Start counting from today only” is on.'
                : 'Used until you mark a day or type real ERP totals.'
          }
        />

        {/* "Start fresh": mid-semester adopters can ignore everything before today. */}
        <label className={`card row spread toggle-row ${s.ignorePastAttendance ? 'on' : ''}`} style={{ alignItems: 'center' }}>
          <span>
            <b>Start counting from today only</b>
            <div className="class-meta">
              {s.ignorePastAttendance
                ? `Counting only the classes you mark from ${formatShort(countFromOf(data, todayStr()), true)} — nothing before, no assumed attendance. Uncheck to go back to the whole semester.`
                : 'Off: everything since the semester start counts (your marks + assumed attendance for the rest).'}
            </div>
          </span>
          <input
            type="checkbox"
            checked={s.ignorePastAttendance}
            onChange={(e) => updateSettings({ ignorePastAttendance: e.target.checked })}
          />
        </label>
        {s.ignorePastAttendance && (
          <label className="card row spread" style={{ alignItems: 'center' }}>
            <span className="msg" style={{ color: 'var(--text)' }}>Count from</span>
            <input
              type="date"
              value={countFromOf(data, todayStr())}
              max={todayStr()}
              min={s.semesterStart ?? undefined}
              onChange={(e) => e.target.value && updateSettings({ countFromDate: e.target.value })}
              style={{ width: 'auto' }}
              aria-label="Count attendance from"
            />
          </label>
        )}

        {/* B14: what an unmarked class means */}
        <label className={`card row spread toggle-row ${s.unmarkedAsPresent ? 'on' : ''}`} style={{ alignItems: 'center' }}>
          <span>
            <b>Count unmarked classes as present</b>
            <div className="class-meta">
              {s.unmarkedAsPresent
                ? 'On: any class you don’t mark counts as attended (today’s too). Mark Absent when you miss one.'
                : 'Off: past unmarked classes use the assumed % above; today’s count once you mark them.'}
            </div>
          </span>
          <input
            type="checkbox"
            checked={!!s.unmarkedAsPresent}
            onChange={(e) => updateSettings({ unmarkedAsPresent: e.target.checked })}
          />
        </label>


          <div className="settings-sub">Real totals from the college ERP</div>
        <div className="msg" style={{ marginBottom: 8 }}>
          The totals replace the app’s figures up to the day you choose. Classes after that day are added from your marks.
        </div>
        {data.subjects.length === 0 && <div className="card msg">No subjects yet.</div>}
        {data.subjects.map((sub) => (
          <ErpRow key={sub.id} id={sub.id} short={sub.shortName} attended={sub.typedAttended} held={sub.typedHeld} asOf={sub.typedAsOf} />
        ))}


      </Group>

      <Group id="semester" icon="🎓" title="Semester &amp; classes"
        summary={[s.semesterStart && s.semesterEnd ? `${formatShort(s.semesterStart)} – ${formatShort(s.semesterEnd, true)}` : 'Semester dates not set', s.myBatch ? `batch ${s.myBatch}` : 'no batch chosen', `${data.holidays.length} holiday${data.holidays.length === 1 ? '' : 's'}`].join(' · ')}>
          <div className="settings-sub">Semester</div>
        <div className="card">
          <label className="small-label">Semester name</label>
          <input
            value={s.semesterName}
            onChange={(e) => updateSettings({ semesterName: e.target.value })}
            placeholder="Semester name"
          />
          <div className="field-row">
            <div className="grow">
              <label className="small-label">Start date</label>
              <input
                type="date"
                className="fill"
                value={semStart}
                onChange={(e) => {
                  setSemStart(e.target.value)
                  setSemSaved(false)
                }}
              />
            </div>
            <div className="grow">
              <label className="small-label">Tentative end</label>
              <input
                type="date"
                className="fill"
                value={semEnd}
                min={semStart || undefined}
                onChange={(e) => {
                  setSemEnd(e.target.value)
                  setSemSaved(false)
                }}
              />
            </div>
          </div>
          <button
            className="primary big-btn"
            style={{ width: '100%', marginTop: 10 }}
            disabled={!semValid || !semDirty}
            onClick={saveSemesterDates}
          >
            {semSaved ? '✓ Saved!' : semDirty ? 'Save semester dates' : 'Semester dates saved ✓'}
          </button>
          <div className="msg">
            Classes only appear inside this range; the monthly plan needs both. Saving re-dates your timetable to the
            start date so Today, Calendar and the Plan update immediately.
          </div>
        </div>

        {/* Batch rule (doc T8 + user requirement): div A has batches A1/A2/A3.
            The app shows only slots tagged with my batch or untagged (whole class). */}

          <div className="settings-sub">Class &amp; batch</div>
        <div className="card">
          <label className="small-label">Division</label>
          {/* Division is a chip row so it can be changed with one tap (and
              re-tapped to deselect) — same pattern as the batch picker. */}
          <div className="batch-grid" role="radiogroup" aria-label="Division">
            {(['', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const).map((d) => {
              const on = effDivision(s) === d
              return (
                <button
                  key={d || 'none'}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={`batch-opt ${on ? 'on' : ''}`}
                  onClick={() => updateSettings({ myDivision: on ? '' : d })}
                >
                  {d === '' ? 'Not set' : `Division ${d}`}
                </button>
              )
            })}
          </div>
          <label className="small-label" style={{ marginTop: 8 }}>Batch</label>
          <div className="batch-grid" role="radiogroup" aria-label="Batch">
            {(['', '1', '2', '3'] as const).map((b) => {
              const division = effDivision(s)
              const on = division !== '' && batchNumberOf(s.myBatch) === b
              return (
                <button
                  key={b || 'all'}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={division === ''}
                  className={`batch-opt ${on ? 'on' : ''}`}
                  onClick={() => updateSettings({ myBatch: `${division}${b}` })}
                >
                  {b === '' ? 'Whole division' : `Batch ${division}${b}`}
                </button>
              )
            })}
          </div>
          <div className="msg" style={{ marginTop: 8 }}>
            Your timetable is filtered by this: classes marked for other batches are hidden;
            classes with no batch tag (like a plain “A SDC (L)”) belong to everyone.
          </div>
        </div>


        <div className="card row spread">
          <div>
            <b>Sunday classes</b>
            <div className="msg">Sunday is off by default.</div>
          </div>
          <Toggle
            checked={s.sundayClasses}
            onChange={(v) => updateSettings({ sundayClasses: v })}
            label="Sunday classes"
          />
        </div>


          <div className="settings-sub">Holidays &amp; exam days</div>
        <div className="msg" style={{ marginBottom: 8 }}>
          Holidays hide that day’s classes; exam days are marked on the calendar but still count normally (A12).
        </div>
        {data.holidays.length === 0 && <div className="card msg">No holidays or exam days yet.</div>}
        {data.holidays.map((h) => (
          <div className="card row spread" key={h.id}>
            <div>
              <b>{h.isExamDay ? '📝' : '🎉'} {h.label}</b>
              <div className="msg">
                {formatShort(h.startDate)}
                {h.endDate !== h.startDate ? ` → ${formatShort(h.endDate)}` : ''} ·{' '}
                {h.isExamDay ? 'exam day' : 'holiday'}
              </div>
            </div>
            <button onClick={() => deleteHoliday(h.id)}>Remove</button>
          </div>
        ))}
        <div className="card">
          <label>Label</label>
          <input value={holLabel} onChange={(e) => setHolLabel(e.target.value)} placeholder="Holiday name" />
          <div className="field-row">
            <div className="grow">
              <label className="small-label">From</label>
              <input type="date" value={holStart} onChange={(e) => setHolStart(e.target.value)} />
            </div>
            <div className="grow">
              <label className="small-label">To</label>
              <input type="date" value={holEnd || holStart} onChange={(e) => setHolEnd(e.target.value)} />
            </div>
          </div>
          <div className="card row spread" style={{ marginTop: 6 }}>
            <div>
              <b>Exam day</b>
              <div className="msg">Off by mistake? No — exam days keep counting for attendance.</div>
            </div>
            <Toggle checked={holIsExam} onChange={setHolIsExam} label="Exam day" />
          </div>
          <div style={{ marginTop: 10 }}>
            <button
              className="primary"
              disabled={!holLabel.trim() || !holStart}
              onClick={() => {
                const start = holStart
                const end = holEnd && holEnd >= holStart ? holEnd : holStart
                addHoliday({ label: holLabel.trim(), startDate: start, endDate: end, isExamDay: holIsExam })
                setHolLabel('')
                setHolStart('')
                setHolEnd('')
                setHolIsExam(false)
              }}
            >
              Add {holIsExam ? 'exam day' : 'holiday'}
            </button>
          </div>
        </div>


      </Group>

      <Group id="notifications" icon="🔔" title="Notifications"
        summary={`Deadlines from 10 days to 10 minutes before · tomorrow’s classes ${s.classPreviewOn === false ? 'off' : `at ${clock(s.classPreviewTime ?? s.notificationTime)}`} · evening reminder ${s.eveningReminderOn ? `at ${clock(s.eveningReminderTime)}` : 'off'}`}>

        {/* Escape hatch: if the user dismissed the Android 13+ permission prompt
            (or denied it), requestPermissions() never re-prompts — this button
            gives them a way to trigger the system dialog again. */}
        <NotifyPermissionRow />

        <div className="card">
          <b>Deadline reminders</b>
          <div className="msg">
            10, 7, 3 and 1 days, 12, 6 and 2 hours, and 10 minutes before — until you tick the deadline off. A deadline without a time counts as 11:59 PM the day before.
          </div>
          <label className="small-label" style={{ marginTop: 10, display: 'block' }}>Day reminders, if no time is given</label>
          <input
            type="time"
            value={s.notificationTime}
            onChange={(e) => updateSettings({ notificationTime: e.target.value || '18:00' })}
          />
          <div className="msg">Deadlines with an exact time get theirs exactly 10, 7, 3 and 1 days before it.</div>
        </div>

        <div className="card row spread">
          <div>
            <b>Tomorrow’s classes</b>
            <div className="msg">The day before: which classes to attend and which you can skip.</div>
          </div>
          <Toggle checked={s.classPreviewOn !== false} onChange={(v) => updateSettings({ classPreviewOn: v })} label="Tomorrow’s classes" />
        </div>
        {s.classPreviewOn !== false && (
          <div className="field-row">
            <label className="small-label">At time</label>
            <input
              type="time"
              value={s.classPreviewTime ?? s.notificationTime}
              onChange={(e) => updateSettings({ classPreviewTime: e.target.value || undefined })}
            />
          </div>
        )}

        {/* F4: evening "mark your attendance" nudge (B11) */}
        <div className="card row spread">
          <div>
            <b>Evening mark reminder</b>
            <div className="msg">Nudges you if today’s classes aren’t all marked.</div>
          </div>
          <Toggle
            checked={s.eveningReminderOn}
            onChange={(v) => updateSettings({ eveningReminderOn: v })}
            label="Evening mark reminder"
          />
        </div>
        {s.eveningReminderOn && (
          <div className="field-row">
            <label className="small-label">At time</label>
            <input
              type="time"
              value={s.eveningReminderTime}
              onChange={(e) => updateSettings({ eveningReminderTime: e.target.value || '20:00' })}
            />
          </div>
        )}


      </Group>

      <Group id="smart" icon="✨" title="Smart import (AI)"
        summary={`${hasGeminiKey() ? 'Gemini key added' : 'No Gemini key yet'} · deadlines read by ${deadlineReaderOf(s) === 'smart' ? 'Smart AI' : 'Standard'}`}>
        <SmartImportSettings />


      </Group>

      <Group id="deadlines" icon="📬" title="Deadlines &amp; email"
        summary="Paste a college message · connect Gmail">
          <div className="settings-sub">Paste a deadline message</div>
        <DeadlinePaste />


          <div className="settings-sub">College email</div>
        <GmailSetup />
        <EmailInbox />

          <div className="settings-sub">Automatic email check</div>
        <div className="card">
          <div className="msg">{hasGeminiKey() ? 'Gemini reads each new email once.' : 'Add a Gemini key (Smart import) and AI reads your emails; until then a simple reader does.'} Gmail is checked every hour — in the background on Android, and when you open the app. Deadlines in the ticked kinds are added straight away; everything else (scholarships, internships, competitions…) waits above for you to add.</div>
          <label className="row spread"><b>Add important deadlines automatically</b>
            <Toggle checked={s.emailAutoAdd !== false} onChange={(v) => updateSettings({ emailAutoAdd: v })} label="Auto-add" /></label>
          {(Object.keys(CATEGORY_LABEL) as DeadlineCategory[]).filter((c) => c !== 'other').map((c) => {
            const cats = s.emailAutoAddCategories ?? AUTO_ADD_DEFAULT
            return (
              <label key={c} className="row">
                <input type="checkbox" checked={cats.includes(c)} disabled={s.emailAutoAdd === false}
                  onChange={(e) => updateSettings({ emailAutoAddCategories: e.target.checked ? [...cats, c] : cats.filter((x) => x !== c) })} />
                <span>{CATEGORY_LABEL[c]}</span>
              </label>
            )
          })}
          <label className="row spread"><span><b>Only from my college's email</b><div className="msg">Mail from anyone else is never added by itself — it waits for you to review.</div></span>
            <Toggle checked={s.emailCollegeOnly !== false} onChange={(v) => updateSettings({ emailCollegeOnly: v })} label="College only" /></label>
          {s.emailCollegeOnly !== false && (
            <label className="row spread" style={{ gap: 10 }}>
              <span><b>College mail domain</b><div className="msg">The part after @ in your college’s emails. Leave empty if you connected your college account.</div></span>
              <input value={s.emailCollegeDomain ?? ''} placeholder="Domain" autoCapitalize="none" autoCorrect="off" spellCheck={false} style={{ width: 150 }}
                onChange={(e) => updateSettings({ emailCollegeDomain: e.target.value })} />
            </label>
          )}
          <label className="row spread"><span><b>Read attached PDFs and photos</b><div className="msg">Of your college’s emails, by Gemini (needs your Gemini key). They are sent to Google together with the email.</div></span>
            <Toggle checked={s.emailAttachments !== false} onChange={(v) => updateSettings({ emailAttachments: v })} label="Read attachments" /></label>
          <label className="row spread"><span><b>Check in the background</b><div className="msg">Android: about every hour, even with the app closed — adds important deadlines and tells you how many new emails need review.</div></span>
            <Toggle checked={s.emailBackgroundCheck !== false} onChange={(v) => updateSettings({ emailBackgroundCheck: v })} label="Background check" /></label>
        </div>


      </Group>

      <Group id="appearance" icon="🎨" title="Appearance"
        summary={`${choice === 'system' ? 'Follows the phone' : choice === 'midnight' ? 'Midnight' : 'Sunrise'} theme`}>
        <div className="theme-tiles">
          {themes.map((t) => (
            <button
              key={t.id}
              className={`theme-tile ${choice === t.id ? 'on' : ''}`}
              onClick={() => setChoice(t.id)}
              aria-pressed={choice === t.id}
            >
              {t.tokens ? (
                <span
                  className="theme-preview"
                  style={{
                    background: THEME_TOKENS[t.tokens].bg,
                    borderTop: `8px solid ${THEME_TOKENS[t.tokens].headerTo}`,
                  }}
                >
                  <i style={{ background: THEME_TOKENS[t.tokens].card }} />
                  <i style={{ background: THEME_TOKENS[t.tokens].primary }} />
                  <i style={{ background: THEME_TOKENS[t.tokens].safe }} />
                </span>
              ) : (
                <span className="theme-preview auto">🌗</span>
              )}
              <b>{t.label}</b>
            </button>
          ))}
        </div>


        {/* F13 / F14 display toggles */}
        <div className="card row spread">
          <div>
            <b>Show room &amp; teacher</b>
            <div className="msg">On subject cards and class lists.</div>
          </div>
          <Toggle
            checked={s.showRoomTeacher}
            onChange={(v) => updateSettings({ showRoomTeacher: v })}
            label="Show room and teacher"
          />
        </div>
        <div className="card row spread">
          <div>
            <b>Quick actions</b>
            <div className="msg">Mark-all and add-deadline buttons on the day screen.</div>
          </div>
          <Toggle
            checked={s.showQuickActions}
            onChange={(v) => updateSettings({ showQuickActions: v })}
            label="Quick actions"
          />
        </div>


        <button className="secondary" style={{ width: '100%', marginTop: 8 }} onClick={() => updateSettings({ onboarded: false })}>
          Replay the welcome tour
        </button>
      </Group>

      <Group id="data" icon="💾" title="Backup &amp; data"
        summary="Export, restore, archive a semester, delete">
        <div className="card row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <button className="secondary big-btn grow" onClick={() => {
              setRestoreMsg(null)
              exportData(data).catch((err: unknown) => setRestoreMsg(err instanceof Error ? `Export failed: ${err.message}` : 'Export failed.'))
            }}>
            Export my data
          </button>
          {/* F7b: restore a previously exported backup (e.g. after changing phones). */}
          <label className="file-btn big-btn grow">
            Restore backup
            <input
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={async (e) => {
                const f = e.target.files?.[0]
                e.target.value = '' // allow picking the same file again
                if (!f) return
                try {
                  const restored = parseBackup(await f.text())
                  const summary = `${restored.subjects.length} subjects, ${restored.slots.length} classes, ${restored.marks.length} marks`
                  if (!window.confirm(`Replace ALL current data with this backup (${summary})? This cannot be undone.`)) return
                  setData(() => restored)
                  setRestoreMsg(`Backup restored: ${summary}.`)
                } catch (err) {
                  setRestoreMsg(err instanceof Error ? err.message : 'Could not read that backup.')
                }
              }}
            />
          </label>
          {confirmDelete ? (
            <button
              className="danger big-btn grow"
              onClick={() => {
                resetAll()
                setConfirmDelete(false)
              }}
            >
              Tap again to confirm
            </button>
          ) : (
            <button className="danger-quiet big-btn grow" onClick={() => setConfirmDelete(true)}>
              Delete all my data
            </button>
          )}
        </div>
        {restoreMsg && <div className="card msg">{restoreMsg}</div>}

          <div className="settings-sub">Semester archive</div>
        <ArchiveSection />


      </Group>
    </div>
  )
}

// Stretch #4: multi-semester archive. End a semester → snapshot stays here
// read-only (totals + per-subject attendance); start fresh next semester.
// Restoring an archived semester swaps it back in (the current one is
// auto-archived first, so nothing is ever lost).
function ArchiveSection() {
  const { data, archiveSemester, archivedSemesters, deleteArchived, restoreArchive } = useApp()
  const [archives, setArchives] = useState(() => archivedSemesters())
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const hasLive = data.subjects.length > 0 || data.slots.length > 0

  const refresh = () => setArchives(archivedSemesters())

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="msg" style={{ margin: 0 }}>
        Semester finished? Archive it — the totals are kept and you start the new semester clean. You can restore any
        archived semester later to view or continue it.
      </div>
      {done && <div className="msg" style={{ margin: 0, color: 'var(--ok, #2e7d32)' }}>{done}</div>}
      <button
        className="secondary big-btn grow"
        disabled={!hasLive}
        onClick={() => {
          try {
            const entry = archiveSemester()
            setDone(entry ? `Archived “${entry.label}”. Start the new timetable when ready.` : 'Nothing to archive yet.')
          } catch (err) {
            setDone(err instanceof Error ? err.message : 'Could not archive.')
          }
          refresh()
        }}
      >
        {hasLive
          ? `Archive “${data.settings.semesterName || 'current semester'}” & start fresh`
          : 'No active semester to archive'}
      </button>

      {archives.length === 0 ? (
        <div className="msg" style={{ margin: 0 }}>
          No archived semesters yet.
        </div>
      ) : (
        archives.map((a) => (
          <div key={a.id} className="card" style={{ background: 'var(--bg, rgba(0,0,0,0.03))' }}>
            <b>{a.label}</b>
            <div className="msg" style={{ margin: '2px 0' }}>
              {a.startDate ?? '?'} → {a.endDate ?? 'archived'} · saved {a.archivedOn}
            </div>
            <div className="msg" style={{ margin: '2px 0' }}>
              {a.summary.join(' · ') || 'No subjects recorded.'}
            </div>
            <div className="row" style={{ marginTop: 6, gap: 8 }}>
              {confirmId === a.id ? (
                <button
                  className="danger big-btn grow"
                  onClick={() => {
                    try {
                      if (restoreArchive(a.id)) setDone(`Restored “${a.label}”. The previous data was archived for you.`)
                    } catch (err) {
                      setDone(err instanceof Error ? err.message : 'Could not restore.')
                    }
                    setConfirmId(null)
                    refresh()
                  }}
                >
                  Tap again to confirm restore
                </button>
              ) : (
                <button className="secondary big-btn grow" onClick={() => setConfirmId(a.id)}>
                  Restore
                </button>
              )}
              <button
                className="danger-quiet big-btn grow"
                onClick={() => {
                  deleteArchived(a.id)
                  refresh()
                }}
              >
                Delete
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  )
}

// I1/I2: one-time Google Cloud OAuth setup. The user creates an "OAuth client
// ID (Web application)" in their own Google Cloud project, enables the Gmail
// API, and pastes the client ID here — no secrets bundled in the app.
/** Android app: the Google Cloud steps for native sign-in, with this app's
 *  package name and signing SHA-1 read from the phone (copy buttons). */
function GmailSetupAndroid() {
  const [info, setInfo] = useState<{ packageName: string; sha1: string } | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  useEffect(() => {
    void nativeSigningInfo().then(setInfo)
  }, [])
  const copy = (label: string, v: string) =>
    navigator.clipboard.writeText(v).then(() => {
      setCopied(label)
      setTimeout(() => setCopied(null), 1500)
    }).catch(() => {})
  return (
    <div className="card gmail-setup">
      <b>Set up Gmail once (about 10 minutes)</b>
      <ol className="smart-guide">
        <li>
          Open <b>Google Cloud Console</b> and sign in with any Google account:
          <button className="secondary smart-guide-btn" onClick={() => void openExternal('https://console.cloud.google.com/')}>Open Google Cloud</button>
        </li>
        <li>Create a project (top bar → <b>New project</b>), then in <b>APIs &amp; Services → Library</b> enable the <b>Gmail API</b>.</li>
        <li>
          <b>OAuth consent screen</b>: choose <b>External</b>, fill in an app name and your email, and under <b>Test users</b> add the
          Gmail address you’ll connect.
        </li>
        <li>
          <b>Credentials → Create credentials → OAuth client ID</b> → type <b>Android</b>, and enter exactly:
          <div className="gmail-id-row"><span>Package name</span><code>{info?.packageName ?? '…'}</code>
            {info && <button className="link-btn" onClick={() => copy('pkg', info.packageName)}>{copied === 'pkg' ? 'Copied' : 'Copy'}</button>}</div>
          <div className="gmail-id-row"><span>SHA-1</span><code>{info?.sha1 || '…'}</code>
            {info?.sha1 && <button className="link-btn" onClick={() => copy('sha', info.sha1)}>{copied === 'sha' ? 'Copied' : 'Copy'}</button>}</div>
          Then <b>Create</b>. Nothing needs to be pasted back into the app.
        </li>
        <li>Come back and tap <b>Connect Gmail &amp; fetch</b> in the College email card below, then pick your account and allow read-only access.</li>
      </ol>
      <div className="msg" style={{ margin: 0 }}>
        The SHA-1 belongs to the APK you installed — if you later install a copy built on another computer, add its SHA-1 too.
        While the Google project is in “Testing”, Google may ask you to sign in again after about a week.
      </div>
    </div>
  )
}

export function GmailSetup() {
  const [clientId, setClientId] = useState(loadGmailConfig()?.clientId ?? '')
  const [saved, setSaved] = useState<string | null>(null)
  if (useNativeGmail()) return <GmailSetupAndroid />

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="msg" style={{ margin: 0 }}>
        To let the app read your college emails automatically: create a project at console.cloud.google.com → enable
        the Gmail API → OAuth consent screen (External) → Credentials → “OAuth client ID” of type Web application →
        add this app’s URL as an Authorized redirect URI → paste the Client ID below. Nothing leaves your phone except
        the standard Google sign-in; the app only ever reads mail titles/bodies (gmail.readonly).
      </div>
      <label className="small-label">Google Cloud Client ID</label>
      <input
        value={clientId}
        onChange={(e) => {
          setClientId(e.target.value)
          setSaved(null)
        }}
        placeholder="Client ID"
        spellCheck={false}
      />
      <div className="msg" style={{ margin: 0 }}>
        Redirect URI to authorize: <code>{defaultRedirectUri()}</code>
      </div>
      <div>
        <button
          className="btn small"
          disabled={!clientId.trim().endsWith('.apps.googleusercontent.com')}
          onClick={() => {
            saveGmailConfig(clientId)
            setSaved('Saved. You can now connect Gmail above.')
          }}
        >
          Save Client ID
        </button>
        {saved && <span className="msg" style={{ marginLeft: 8 }}>{saved}</span>}
      </div>
    </div>
  )
}

function ErpRow({ id, short, attended, held, asOf }: { id: string; short: string; attended?: number; held?: number; asOf?: string }) {
  const { setData } = useApp()

  function set(a: string, h: string) {
    setData((d) => ({
      ...d,
      subjects: d.subjects.map((sub) => {
        if (sub.id !== id) return sub
        const next = { ...sub }
        if (h.trim() === '') {
          delete next.typedHeld
          delete next.typedAttended
          delete next.typedAsOf
        } else {
          next.typedAsOf = todayStr() // new numbers are up to today, unless changed below
          next.typedHeld = Math.max(0, Number(h) || 0)
          next.typedAttended = Math.max(0, Number(a) || 0)
        }
        return next
      }),
    }))
  }

  return (
    <div className="card">
      <b>{short}</b>
      <div className="row wrap" style={{ marginTop: 6 }}>
        <div className="grow">
          <label className="small-label">Attended</label>
          <input type="number" min={0} value={attended ?? ''} onChange={(e) => set(e.target.value, String(held ?? ''))} />
        </div>
        <div className="grow">
          <label className="small-label">Held</label>
          <input type="number" min={0} value={held ?? ''} onChange={(e) => set(String(attended ?? ''), e.target.value)} />
        </div>
        {(held !== undefined || attended !== undefined) && (
          <button className="chip" onClick={() => set('', '')}>Clear</button>
        )}
      </div>
      {held !== undefined && (
        <div style={{ marginTop: 6 }}>
          <label className="small-label">Up to (last day in these numbers)</label>
          <input type="date" value={asOf ?? ''} max={todayStr()}
            onChange={(e) => e.target.value && setData((d) => ({ ...d, subjects: d.subjects.map((x) => (x.id === id ? { ...x, typedAsOf: e.target.value } : x)) }))} />
          <div className="msg">Classes after this day are added from your marks.</div>
        </div>
      )}
    </div>
  )
}
