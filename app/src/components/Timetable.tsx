// Timetable tab — hand entry (A10), subjects created from them (A6),
// weekly repeat (A7), edit/remove from today onward (A8).
// Batch rule: each class can be tagged with a batch (A1/A2/A3…); untagged = whole class.
// The weekly grid shows only your batch's classes + whole-class ones (Settings → Class & batch).

import { useEffect, useState } from 'react'
import { useApp } from '../data/store'
import { applyImport } from '../logic/applyImport'
import { switchTimetable } from '../logic/newTimetable'
import { timetableStartOf } from '../logic/timetableStart'
import RunsSince, { type Since } from './RunsSince'
import type { ClassType, DateStr, Slot } from '../data/model'
import { slotMatchesBatch } from '../data/model'
import { formatShort, monthKey, todayStr, weekdayName } from '../logic/dates'
import { parseTimetableText, parseTimetablePages, filterByBatch, distinctBatches, keepOnlyBatch } from '../logic/timetableImport'
import type { GridParseResult, ImportResult, ParsedEntry } from '../logic/timetableImport'
import type { TextItemLike } from '../logic/pdfText'
import { hasGeminiKey } from '../logic/gemini'
import { isSmartReadable, smartReadTimetable } from '../logic/smartImport'
import SyllabusImport from './SyllabusImport'

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7]

export default function Timetable() {
  const { data, setData, addSubject, removeSubject, addSlot, deleteSlot, changeSlotFrom } = useApp()
  const [lectureMsg, setLectureMsg] = useState<string | null>(null)
  const today = todayStr()
  const myBatch = data.settings.myBatch

  // ---- import flow (A1–A5) ----
  const [importOpen, setImportOpen] = useState(false);
  const [editSlotId, setEditSlotId] = useState<string | null>(null);
  const [editStart, setEditStart] = useState('');
  const [editEnd, setEditEnd] = useState('');
  const [editRoom, setEditRoom] = useState('');
  const [editTeacher, setEditTeacher] = useState('');
  const [importText, setImportText] = useState('')
  const [parsed, setParsed] = useState<ParsedEntry[] | null>(null)
  const [allParsed, setAllParsed] = useState<ParsedEntry[]>([]) // pre-filter, for the batch prompt (A3)
  const [parseWarn, setParseWarn] = useState<string[]>([])
  const [hiddenOther, setHiddenOther] = useState(0)
  // Legend subjects (short → full name) read from the uploaded PDF's
  // abbreviation table; used when confirming the import.
  const [legendSubjects, setLegendSubjects] = useState<{ short: string; full: string }[]>([])
  // Reader choice (Standard = offline rule-based, Smart = Gemini AI).
  const [importMode, setImportMode] = useState<'standard' | 'smart'>(() => (hasGeminiKey() ? 'smart' : 'standard'))
  const [smartBusy, setSmartBusy] = useState(false)

  async function onSmartFilePicked(f: File | undefined) {
    if (!f) return
    if (!isSmartReadable(f)) {
      setParseWarn(['Smart import reads PDFs and photos (JPG/PNG). For text or CSV, use the Standard reader.'])
      return
    }
    setSmartBusy(true)
    setParseWarn([])
    setParsed(null)
    try {
      const res = await smartReadTimetable(f)
      applyParsed(res, res.subjects)
    } catch (err) {
      setParseWarn([err instanceof Error ? err.message : 'Smart import failed.'])
    } finally {
      setSmartBusy(false)
    }
  }

  // After saving: what could NOT be added automatically (shown, not dropped).
  const [importResult, setImportResult] = useState<string | null>(null)

  function applyParsed(res: ImportResult | GridParseResult, legend?: { short: string; full: string }[]) {
    setImportResult(null)
    setAllParsed(res.entries)
    const mine = filterByBatch(res.entries, myBatch)
    setHiddenOther(res.entries.length - mine.length)
    setParseWarn(res.warnings)
    setParsed(mine.length > 0 ? mine : res.entries)
    setLegendSubjects(legend ?? [])
  }

  function runParse(text: string) {
    const res = parseTimetableText(text)
    if (res.entries.length > 0 || !/\([A-F][1-9]?\)/.test(text)) {
      applyParsed(res)
      return
    }
    // The paste contains class codes but the line reader found nothing —
    // it's PDF text that lost its column layout (one cell per line).
    // Rebuild a synthetic grid from the code legend and day/time lines so
    // the positioned grid reader can still recover most of the timetable.
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    const DAYNAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    const timeRe = /^(\d{1,2}[:.]\d{2})\s*[-–—]\s*(\d{1,2}[:.]\d{2})$/
    const times = new Set<string>()
    for (const l of lines) if (timeRe.test(l)) times.add(l.replace(/\./g, ':'))
    const codeRe = /^[A-Z]{2,6}(?:-[IVX]+)?\(([LPT])\)(?:\(([A-C][1-9]?)\))?/
    const codes = new Map<string, string[]>()
    for (const l of lines) {
      const m = codeRe.exec(l)
      if (m && !codes.has(m[0])) codes.set(m[0], [])
    }
    const items: TextItemLike[] = []
    let y = 0
    const add = (x: number, s: string) => { items.push({ str: s, transform: [1, 0, 0, 1, x, --y] }); }
    DAYNAMES.forEach((d, i) => add(80 + i * 70, d))
    const tl = [...times].sort().reverse()
    for (const t of tl) {
      const tm = timeRe.exec(t)!
      add(10, `${tm[1]} - ${tm[2]}`)
      let ci = 0
      for (const key of codes.keys()) {
        add(80 + (ci % 6) * 70, key)
        ci++
      }
    }
    const grid = parseTimetablePages([items])
    if (grid.entries.length > 0) {
      applyParsed(grid, grid.subjects)
      return
    }
    applyParsed(res)
  }

  // A3: if the pasted timetable contains batches and none is chosen yet, ask now.
  const importBatches = parsed && !myBatch ? distinctBatches(allParsed) : []

  function chooseImportBatch(b: string) {
    setData((d) => ({ ...d, settings: { ...d.settings, myBatch: b } }))
    const kept = keepOnlyBatch(allParsed, b)
    setHiddenOther(allParsed.length - kept.length)
    setParsed(kept)
  }

  // True if the text looks like a grid timetable (day names + time ranges)
  // rather than PDF binary junk — used to decide whether the plain-text
  // fallback after a failed pdfjs load is worth parsing.
  function looksLikeTimetable(text: string): boolean {
    const dayRe = /^(mon|tue|wed|thu|fri|sat|sun)(day|nesday|rsday|urday)?\b/mi
    const timeRe = /\b\d{1,2}[:.]\d{2}\s*[-–—]\s*\d{1,2}[:.]\d{2}/
    return dayRe.test(text) && timeRe.test(text)
  }

  async function onFilePicked(f: File | undefined) {
    if (!f) return
    const nameLower = f.name.toLowerCase()
    const isPdf = nameLower.endsWith('.pdf') || nameLower.endsWith('.htm') || nameLower.endsWith('.html')
    let text = ''
    try {
      text = await f.text()
    } catch {
      text = ''
    }
    // A1: real PDFs must be read with pdfjs so every text item keeps its
    // x/y position — that's what makes the weekday-columns/time-rows grid
    // recoverable. Reading a PDF as plain text yields binary junk and used
    // to produce "Couldn't find weekday columns or time rows".
    //
    // Robustness: some browsers/extensions hand out PDF files whose *name*
    // lost the ".pdf" suffix (e.g. saved as "timetable.pdf.txt") or whose
    // MIME is mislabelled. Detect the %PDF magic bytes in the content itself
    // so those still take the positioned-grid path.
    const looksBinaryPdf = text.startsWith('%PDF') || /%PDF-\d/.test(text.slice(0, 1024))
    if (isPdf || looksBinaryPdf) {
      try {
        const pdfjs = await import('pdfjs-dist')
        // Bundle the worker locally: vite rewrites this literal import with
        // the `?url` suffix into a real file URL at build time. No CDN
        // dependency, works offline.
        // @ts-ignore -- vite-only "?url" import suffix
        const workerMod = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url" as string)) as unknown as { default?: string }
        pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default ?? ''
        const data = new Uint8Array(await f.arrayBuffer())
        // PDFs that are actually mislabeled text (HTML/print exports saved
        // with a .pdf name) have no %PDF header — parse them as text.
        if (!(data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46)) {
          const t = new TextDecoder().decode(data)
          setImportText(t)
          runParse(t)
          return
        }
        const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise
        const pages: TextItemLike[][] = []
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i)
          const tc = await page.getTextContent()
          pages.push(tc.items as unknown as TextItemLike[])
        }
        const res = parseTimetablePages(pages)
        if (res.entries.length > 0) {
          applyParsed(res, res.subjects)
          setImportText('')
          return
        }
        // Grid reader found nothing usable. Before showing a hard error,
        // give the line-based reader one chance on any readable text we
        // have (some "PDFs" are actually text exports wearing a PDF mask).
        if (looksLikeTimetable(text)) {
          const tr = parseTimetableText(text)
          if (tr.entries.length > 0) {
            applyParsed(tr)
            setImportText(text)
            return
          }
        }
        // Grid reader found nothing usable — show its warnings, or a clear
        // generic one, and stop (never silently fall into the text-paste
        // error which confuses users about what actually went wrong).
        setParseWarn(res.warnings.length
          ? res.warnings
          : ['The PDF grid could not be read. Try pasting the table as text instead (open the PDF, Ctrl/Cmd+A → Copy).'])
        setParsed(null)
        setAllParsed([])
        return
      } catch {
        // pdfjs failed (corrupt file / unsupported encoding). Last resort:
        // regex-extract class codes from whatever raw text we got.
        const strings = Array.from(
          new Set(text.match(/\(([A-F][1-9]?)\)\s*[A-Z]{2,6}\s*\d{0,4}/g) ?? []),
        )
        if (strings.length >= 3) {
          setParseWarn([
            `Extracted ${strings.length} class codes from the PDF’s text layer — paste the full table (open it, Ctrl/Cmd+A → Copy) for days and times.`,
          ])
          setParsed(null)
          setAllParsed([])
          setLegendSubjects([])
          setImportText(strings.join('\n'))
          return
        }
        if (looksLikeTimetable(text)) {
          // e.g. the user picked a .txt that starts with %PDF by mistake,
          // or an export that is actually text — give the text parser a shot.
          setImportText(text)
          runParse(text)
          return
        }
        setParseWarn(['This PDF has no readable text layer. Open it, press Ctrl/Cmd+A → Copy, then paste here.'])
        setParsed(null)
        return
      }
    }
    // Plain-text / CSV upload path. If it doesn't look like a timetable at
    // all, say so plainly instead of running the grid heuristic and showing
    // its confusing "weekday columns" message.
    if (text && !looksLikeTimetable(text) && !/\(/.test(text)) {
      setParseWarn(['That file does not look like a timetable. Upload the PDF directly, or open it and paste the table as text (Ctrl/Cmd+A → Copy).'])
      setParsed(null)
      setAllParsed([])
      setImportText(text)
      return
    }
    setImportText(text)
    runParse(text)
  }

  /** An entry the importer could not read fully (no day/time, or flagged). */
  const isProblem = (e: ParsedEntry) => e.needsReview || !e.weekday || !e.startTime
  // The import differs from the timetable in use: ask whether it replaces it.
  const [askReplace, setAskReplace] = useState<{ missing: Slot[] } | null>(null)
  const [replaceFrom, setReplaceFrom] = useState<DateStr>(today)
  useEffect(() => setAskReplace(null), [parsed])
  function confirmImport(answer?: 'replace' | 'add') {
    if (!parsed) return
    // Everything is computed up front from the current data so we know what
    // was NOT saved — those entries used to be dropped without a word.
    const { subjects, newSlots, notSaved, alreadyThere, missing } = applyImport(data, parsed, legendSubjects, today)
    if (!answer && missing.length > 0 && newSlots.length + alreadyThere > 0) {
      setAskReplace({ missing })
      return
    }
    setAskReplace(null)
    const from = /^\d{4}-\d{2}-\d{2}$/.test(replaceFrom) ? replaceFrom : today
    // J2: the monthly plan starts from the month after the timetable was
    // first confirmed. Set once — re-imports later don't move it back.
    const nextMonthMk = (() => {
      const d = new Date()
      d.setDate(1)
      d.setMonth(d.getMonth() + 1)
      return monthKey(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01` as DateStr)
    })()
    setData((d) => ({
      ...(answer === 'replace' ? switchTimetable(d, newSlots, missing, from) : { ...d, slots: [...d.slots, ...newSlots] }),
      // existing subjects (possibly with enriched full names) + newly created ones
      subjects: [
        ...d.subjects.map((s) => subjects.find((x) => x.id === s.id) ?? s),
        ...subjects.filter((x) => !d.subjects.some((s) => s.id === x.id)),
      ],
      settings: d.settings.planStartMonth ? d.settings : { ...d.settings, planStartMonth: nextMonthMk },
    }))
    setImportText('')
    const dupNote = alreadyThere ? ` ${alreadyThere} were already in your timetable and were not added again.` : ''
    if (notSaved.length > 0) {
      // Keep the panel open on just the entries that still need attention.
      setParsed(notSaved)
      setAllParsed(notSaved)
      setParseWarn([])
      setImportResult(
        `Saved ${newSlots.length} classes.${dupNote} ${notSaved.length} could not be added automatically — they are listed below. ` +
          'Add them by hand under “Add a lecture”, then remove them here.',
      )
      return
    }
    setImportResult(dupNote ? `Saved ${newSlots.length} classes.${dupNote}` : null)
    setParsed(null)
    if (!dupNote) setImportOpen(false)
  }

  // ---- new subject form ----
  const [shortName, setShortName] = useState('')
  const [fullName, setFullName] = useState('')

  // ---- new lecture form ----
  const [subjectId, setSubjectId] = useState(data.subjects[0]?.id ?? '')
  const [startTime, setStartTime] = useState('09:00')
  const [endTime, setEndTime] = useState('10:00')
  const [type, setType] = useState<ClassType>('lecture')
  const [room, setRoom] = useState('')
  const [teacher, setTeacher] = useState('')
  const [batch, setBatch] = useState('')
  // Day chips: every highlighted day gets this lecture when you press Add.
  // Tapping a day that already has a matching lecture (added by mistake)
  // removes it right away — no need to hunt for it and delete it later.
  const [selectedDays, setSelectedDays] = useState<number[]>([1])
  const [since, setSince] = useState<Since>(null)
  const startDay = timetableStartOf(data, today)

  function submitSubject() {
    if (!shortName.trim()) return
    addSubject(shortName.trim().toUpperCase(), fullName.trim() || shortName.trim().toUpperCase())
    setShortName('')
    setFullName('')
  }

  const enabledWeekdays = WEEKDAYS.filter((w) => w !== 7 || data.settings.sundayClasses)

  /** A slot "matches" the form when it's the same subject at the same start
   *  time on that weekday — i.e. exactly what adding would duplicate. */
  function matchingSlotOn(wd: number) {
    const sid = subjectId || data.subjects[0]?.id
    if (!sid) return undefined
    // declared below (allActiveSlots) — function declarations hoist, and this
    // only runs during render after that const has been initialised.
    return allActiveSlots.find(
      (s) => s.weekday === wd && s.subjectId === sid && s.startTime === startTime,
    )
  }

  /** Hard-remove a lecture slot. If attendance was already marked for it,
   *  ask first so the user knows those marks go too; otherwise delete
   *  instantly — no "ends on this day" half-state to clean up later. */
  function hardRemoveSlot(id: string) {
    const marked = data.marks.some((m) => m.slotId === id)
    if (marked && !window.confirm('This class has attendance you marked. Remove it and its marks?')) return
    deleteSlot(id)
  }

  function toggleDay(wd: number) {
    const existing = matchingSlotOn(wd)
    if (existing) {
      // Already has this lecture: tapping the day removes it — but ask first,
      // a stray tap used to delete a class without any warning.
      const name = data.subjects.find((s) => s.id === existing.subjectId)?.shortName ?? 'this class'
      if (!window.confirm(`${weekdayName(wd)} already has ${name} at ${existing.startTime}. Remove it from the timetable?`)) return
      hardRemoveSlot(existing.id)
      setSelectedDays((sel) => sel.filter((x) => x !== wd))
      return
    }
    setSelectedDays((sel) => (sel.includes(wd) ? sel.filter((x) => x !== wd) : [...sel, wd]))
  }

  function submitLecture() {
    const sid = subjectId || data.subjects[0]?.id
    if (!sid || selectedDays.length === 0) return
    // An end time before the start (e.g. 02:00 typed for 2 PM after a 13:00
    // start) made the class silently disappear from Today/Calendar.
    if (!startTime || !endTime || endTime <= startTime) {
      setLectureMsg('The end time must be after the start time (use 24-hour time: 2 PM = 14:00).')
      return
    }
    if (startDay < today && !since) {
      setLectureMsg('Choose since when this class runs.')
      return
    }
    const skipped: string[] = []
    let added = 0
    for (const wd of selectedDays) {
      // Skip days that already carry this class (belt & braces — the chip
      // tap normally handles those by removing instead of adding).
      if (matchingSlotOn(wd)) { skipped.push(weekdayName(wd)); continue }
      added += 1
      addSlot({
        subjectId: sid,
        weekday: wd,
        startTime,
        endTime,
        type,
        room: room.trim(),
        teacher: teacher.trim(),
        batch: batch.trim().toUpperCase() || undefined,
        validFrom: today,
        validUntil: null,
      }, { fromExactDate: startDay < today && since === 'today' })
    }
    const b = batch.trim().toUpperCase()
    const hidden = b && !slotMatchesBatch(b, myBatch)
    setLectureMsg(
      [
        added ? `Added ${added} class${added === 1 ? '' : 'es'}.` : '',
        skipped.length ? `${skipped.join(', ')} already had it.` : '',
        // a class tagged with another batch is saved but never shown to you
        hidden ? `Note: batch ${b} isn’t your batch (${myBatch}), so it won’t show on Today or the Calendar.` : '',
      ].filter(Boolean).join(' '),
    )
  }

  const allActiveSlots = data.slots.filter((s) => s.validUntil === null || s.validUntil >= today)
  const activeSlots = allActiveSlots.filter((s) => slotMatchesBatch(s.batch, myBatch))
  const hiddenCount = allActiveSlots.length - activeSlots.length

  return (
    <div>
      {/* The Timetable tab header is rendered by App.tsx — no h1 here, or the
          section title would appear twice on screen. */}
      <div className="card msg">
        Hand entry below. Every class repeats weekly until you change it.
        {myBatch && (
          <>
            {' '}Showing batch <b>{myBatch}</b> + whole-class items
            {hiddenCount > 0 ? ` · ${hiddenCount} other-batch class${hiddenCount === 1 ? '' : 'es'} hidden` : ''}.
          </>
        )}
      </div>

      {/* ---- Import timetable (A1–A5) ---- */}
      {!importOpen ? (
        <button className="primary" style={{ marginBottom: 12 }} onClick={() => setImportOpen(true)}>
          Import from file / paste
        </button>
      ) : (
        <div className="card">
          <b>Import your timetable</b>
          <div className="reader-choice" role="radiogroup" aria-label="Reader">
            <button
              role="radio"
              aria-checked={importMode === 'standard'}
              className={`reader-opt${importMode === 'standard' ? ' on' : ''}`}
              onClick={() => setImportMode('standard')}
            >
              <b>Standard</b>
              <span>Offline · reads this college’s PDF grid, text or CSV</span>
            </button>
            <button
              role="radio"
              aria-checked={importMode === 'smart'}
              className={`reader-opt${importMode === 'smart' ? ' on' : ''}`}
              onClick={() => setImportMode('smart')}
            >
              <b>✨ Smart (AI)</b>
              <span>Online · Gemini reads any PDF or photo</span>
            </button>
          </div>
          <div className="msg" style={{ margin: '6px 0' }}>
            {myBatch ? `Only batch ${myBatch} + whole-class classes will be kept.` : 'Set your batch in Settings to filter batches.'}
          </div>

          {importMode === 'standard' ? (
            <>
              <div className="msg" style={{ marginBottom: 6 }}>
                Upload a .txt/.csv/PDF export, or open the PDF, press Ctrl/Cmd+A → Copy, and paste below.
              </div>
              <input
                type="file"
                accept=".txt,.csv,application/pdf,.pdf,text/plain,text/csv"
                onChange={(e) => onFilePicked(e.target.files?.[0])}
              />
              <textarea
                rows={6}
                style={{ width: '100%', marginTop: 8 }}
                placeholder="Paste the timetable text or CSV here"
                value={importText}
                onChange={(e) => { setImportText(e.target.value); runParse(e.target.value) }}
              />
            </>
          ) : !hasGeminiKey() ? (
            <div className="card msg" style={{ color: 'var(--danger)' }}>
              Smart import needs your Gemini API key. Add it in <b>Settings → Smart import (AI)</b> — there’s a step-by-step guide there.
            </div>
          ) : (
            <>
              <div className="msg" style={{ marginBottom: 6 }}>
                Upload the timetable PDF or a clear photo of it. Gemini reads it; you check everything before saving.
              </div>
              <input
                type="file"
                accept="application/pdf,.pdf,image/*"
                disabled={smartBusy}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  void onSmartFilePicked(f)
                }}
              />
              {smartBusy && <div className="smart-busy">Reading with Gemini… this can take up to a minute.</div>}
            </>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            <button onClick={() => { setParsed(null); setImportResult(null); setImportOpen(false) }}>Cancel</button>
            {importMode === 'standard' && <button className="secondary" onClick={() => runParse(importText)}>Preview</button>}
          </div>

          {parseWarn.map((w, i) => (
            <div key={i} className="msg" style={{ marginTop: 8, color: 'var(--danger)' }}>{w}</div>
          ))}

          {importResult && (
            <div className="card msg" style={{ marginTop: 8, color: 'var(--danger)' }}>{importResult}</div>
          )}

          {parsed && parsed.length > 0 && (
            <>
              <h3 style={{ marginTop: 12 }}>{importResult ? 'Not added yet' : 'Review before saving (nothing saved yet)'}</h3>
              {importBatches.length > 0 && (
                <div className="card msg" style={{ marginTop: 6 }}>
                  Which batch is yours? Pick it to keep only your classes.
                  <div className="row" style={{ flexWrap: 'wrap', marginTop: 6 }}>
                    {importBatches.map((b) => (
                      <button key={b} className="chip" onClick={() => chooseImportBatch(b)}>
                        {b}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {hiddenOther > 0 && (
                <div className="msg">{hiddenOther} class entries from other batches were hidden.</div>
              )}
              {WEEKDAYS.filter((w) => w !== 7).map((w) => {
                const dayEntries = parsed
                  .filter((e) => e.weekday === w)
                  .sort((a, b) => a.startTime.localeCompare(b.startTime))
                if (dayEntries.length === 0) return null
                return (
                  <div key={w} className="card" style={{ marginTop: 6 }}>
                    <b>{weekdayName(w)}</b>
                    {dayEntries.map((e) => (
                      <div className="row spread" key={`${e.weekday}_${e.startTime}_${e.batch ?? ''}_${e.subjectShort}`} style={{ marginTop: 4 }}>
                        <span className="msg">
                          {e.startTime || '--:--'} {e.batch ? `${e.batch} ` : ''}
                          <b style={{ color: 'var(--text)' }}>{e.subjectShort}</b> ({e.type}){' '}
                          {e.teacher}{e.room ? ` · ${e.room}` : ''}
                          {e.needsReview ? ' ⚠️' : ''}
                        </span>
                        <button
                          onClick={() => setParsed(parsed.filter((x) => x !== e))}
                          aria-label="Remove this entry"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                )
              })}
              {(() => {
                // Entries with no readable day/time never showed in the day
                // lists above, so they were invisible — list them here.
                const noDay = parsed.filter((e) => !e.weekday || !e.startTime)
                if (noDay.length === 0) return null
                return (
                  <div className="card" style={{ marginTop: 6 }}>
                    <b>Day or time unreadable</b>
                    {noDay.map((e, i) => (
                      <div className="row spread" key={`nd_${i}`} style={{ marginTop: 4 }}>
                        <span className="msg">{e.raw || e.subjectShort} ⚠️</span>
                        <button onClick={() => setParsed(parsed.filter((x) => x !== e))} aria-label="Remove this entry">✕</button>
                      </div>
                    ))}
                  </div>
                )
              })()}
              {askReplace && !importResult ? (
                <div className="card" style={{ marginTop: 10 }}>
                  <b>Is this a new timetable?</b>
                  <div className="msg" style={{ marginTop: 4 }}>
                    {askReplace.missing.length} of your current classes {askReplace.missing.length === 1 ? 'is' : 'are'} not in it:{' '}
                    {askReplace.missing.slice(0, 4).map((x) => `${data.subjects.find((y) => y.id === x.subjectId)?.shortName ?? '?'} ${weekdayName(x.weekday)} ${x.startTime}`).join(', ')}
                    {askReplace.missing.length > 4 ? ` and ${askReplace.missing.length - 4} more` : ''}.
                  </div>
                  <label className="small-label" style={{ display: 'block', marginTop: 8 }}>New timetable starts on</label>
                  <input type="date" value={replaceFrom} onChange={(e) => setReplaceFrom(e.target.value)} />
                  <div className="msg">Attendance before that day stays as it is.</div>
                  <button className="primary big-btn" style={{ marginTop: 8, width: '100%' }} onClick={() => confirmImport('replace')}>Replace the old timetable</button>
                  <button className="secondary big-btn" style={{ marginTop: 8, width: '100%' }} onClick={() => confirmImport('add')}>Keep the old classes too</button>
                </div>
              ) : importResult ? (
                <div className="row" style={{ marginTop: 10 }}>
                  <button className="secondary grow" onClick={() => { setParsed(null); setImportResult(null); setImportOpen(false) }}>
                    Done
                  </button>
                </div>
              ) : (
                <div className="row" style={{ marginTop: 10 }}>
                  <button className="primary grow" onClick={() => confirmImport()}>
                    Confirm &amp; save {parsed.filter((e) => !isProblem(e)).length} classes
                  </button>
                </div>
              )}
              {!importResult && parsed.some(isProblem) && (
                <div className="msg" style={{ marginTop: 6 }}>
                  ⚠️ {parsed.filter(isProblem).length} entries couldn’t be read cleanly and won’t be saved — you’ll be shown them after saving.
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ---- Import syllabus (Smart AI only) — shown per subject on the Subjects tab ---- */}
      <SyllabusImport />

      <h2>Subjects</h2>
      {data.subjects.map((s) => (
        <div className="card row spread" key={s.id}>
          <div>
            <b>{s.shortName}</b> <span className="msg">{s.fullName}</span>
          </div>
          <button
            onClick={() => {
              if (window.confirm(`Remove ${s.shortName} with all its classes, marks, deadlines, syllabus, notes and files?`)) removeSubject(s.id)
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="card">
        <label>Short name (e.g. SDC)</label>
        <input value={shortName} onChange={(e) => setShortName(e.target.value)} placeholder="Short name" />
        <label>Full name</label>
        <input
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="Full subject name"
        />
        <div style={{ marginTop: 10 }}>
          <button className="primary" onClick={submitSubject}>
            Add subject
          </button>
        </div>
      </div>

      <h2>Add a lecture</h2>
      <div className="card">
        <label>Subject</label>
        <select value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
          {data.subjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.shortName} — {s.fullName}
            </option>
          ))}
        </select>

        <label>Days{data.settings.sundayClasses ? '' : ' (Sunday off — turn on in Settings)'}</label>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {enabledWeekdays.map((w) => {
            const has = !!matchingSlotOn(w)
            const sel = selectedDays.includes(w)
            return (
              <button
                key={w}
                className={has ? 'day-chip has on' : sel ? 'day-chip on' : 'day-chip'}
                onClick={() => toggleDay(w)}
                title={
                  has
                    ? 'This lecture already runs here — tap to remove it'
                    : sel
                      ? 'Selected — tap to deselect'
                      : 'Tap to also add this lecture here'
                }
              >
                {weekdayName(w)}
                {has ? ' ✓' : ''}
              </button>
            )
          })}
        </div>
        <div className="msg" style={{ marginTop: 6 }}>
          Highlighted days get this lecture. A day with ✓ already has it — tap it
          to remove that copy, tap again to add it back.
        </div>

        <div className="field-row">
          <div className="grow">
            <label>Start</label>
            <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
          </div>
          <div className="grow">
            <label>End</label>
            <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
          </div>
        </div>

        <label>Type</label>
        <select value={type} onChange={(e) => setType(e.target.value as ClassType)}>
          <option value="lecture">Lecture</option>
          <option value="lab">Lab</option>
          <option value="tutorial">Tutorial</option>
          <option value="online">Online</option>
        </select>

        <div className="row">
          <div className="grow">
            <label>Room</label>
            <input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="Room no." />
          </div>
          <div className="grow">
            <label>Teacher</label>
            <input value={teacher} onChange={(e) => setTeacher(e.target.value)} placeholder="Teacher" />
          </div>
        </div>

        <label>Batch (leave empty = whole class)</label>
        <input
          value={batch}
          onChange={(e) => setBatch(e.target.value)}
          placeholder="Batch (optional)"
        />

        <RunsSince start={startDay} today={today} value={since} onChange={setSince} />
        <div style={{ marginTop: 12 }}>
          <button
            className="primary"
            onClick={submitLecture}
            disabled={data.subjects.length === 0 || selectedDays.length === 0}
          >
            Add lecture{selectedDays.length > 0 ? ` (${selectedDays.map(weekdayName).join(', ')})` : ''}
          </button>
        </div>
        {lectureMsg && <div className="msg" style={{ marginTop: 8 }}>{lectureMsg}</div>}
      </div>

      <h2>Weekly timetable</h2>
      {activeSlots.length === 0 && <div className="card msg">No classes yet.</div>}
      {WEEKDAYS.filter((w) => w !== 7 || data.settings.sundayClasses).map((w) => {
        const daySlots = activeSlots
          .filter((s) => s.weekday === w)
          .sort((a, b) => a.startTime.localeCompare(b.startTime))
        if (daySlots.length === 0) return null
        return (
          <div className="card" key={w}>
            <b>{weekdayName(w)}</b>
            {daySlots.map((s) => {
              const subj = data.subjects.find((x) => x.id === s.subjectId)
              return (
                <div className="row spread" key={s.id} style={{ marginTop: 6 }}>
                  <span>
                    {s.startTime}–{s.endTime} <b>{subj?.shortName}</b>{' '}
                    <span className="msg">
                      {s.type}
                      {s.batch ? ` · ${s.batch}` : ''}
                      {s.room ? ` · ${s.room}` : ''}
                      {s.validUntil && s.validUntil !== null && s.validUntil <= today
                        ? ` · ends ${formatShort(s.validUntil)}`
                        : ''}
                    </span>
                  </span>
                  {editSlotId === s.id ? (
                    <div className="edit-form card" style={{ marginTop: 6 }}>
                      <div className="field-row">
                        <label>Start</label>
                        <input type="time" value={editStart} onChange={e => setEditStart(e.target.value)} />
                        <label>End</label>
                        <input type="time" value={editEnd} onChange={e => setEditEnd(e.target.value)} />
                      </div>
                      <div className="field-row">
                        <label>Room</label>
                        <input value={editRoom} onChange={e => setEditRoom(e.target.value)} placeholder="Room no." />
                        <label>Teacher</label>
                        <input value={editTeacher} onChange={e => setEditTeacher(e.target.value)} placeholder="Teacher" />
                      </div>
                      <button className="primary" onClick={() => {
                        if (!editStart || !editEnd || editEnd <= editStart) {
                          window.alert('The end time must be after the start time (24-hour time: 2 PM = 14:00).')
                          return
                        }
                        // The change applies from today; past days keep the old time.
                        changeSlotFrom(s.id, { startTime: editStart, endTime: editEnd, room: editRoom.trim(), teacher: editTeacher.trim() }, today);
                        setEditSlotId(null);
                      }}>Save</button>
                      <button className="secondary" onClick={() => setEditSlotId(null)}>Cancel</button>
                    </div>
                  ) : (
                    <>
                      <button onClick={() => {
                        setEditSlotId(s.id);
                        setEditStart(s.startTime);
                        setEditEnd(s.endTime);
                        setEditRoom(s.room);
                        setEditTeacher(s.teacher);
                      }}>Edit</button>
                      <button onClick={() => hardRemoveSlot(s.id)}>Remove</button>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
