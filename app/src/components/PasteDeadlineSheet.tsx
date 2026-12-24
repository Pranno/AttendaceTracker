// PasteDeadlineSheet — Modal sheet for pasting college deadline messages (D1–D5).
// Available on Today screen, Calendar, and Quick-add.

import { useState } from 'react'
import { ClipboardPaste, Check } from 'lucide-react'
import { useApp } from '../data/store'
import { Sheet } from './ui/parts'
import type { ExtractedDeadline } from '../logic/deadlines'
import { deadlineReaderOf, readDeadlines } from '../logic/smartDeadlines'
import type { ExtractedHoliday } from '../logic/holidays'
import FoundHolidays from './FoundHolidays'
import FoundDeadlines from './FoundDeadlines'
import { todayStr } from '../logic/dates'

export default function PasteDeadlineSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const { data } = useApp()
  const [text, setText] = useState('')
  const [results, setResults] = useState<ExtractedDeadline[] | null>(null)
  const [savedCount, setSavedCount] = useState<number | null>(null)

  const reader = deadlineReaderOf(data.settings)
  const [reading, setReading] = useState(false)
  const [readerNote, setReaderNote] = useState<string | null>(null)
  const [holidays, setHolidays] = useState<ExtractedHoliday[]>([])

  async function runExtraction() {
    if (!text.trim()) return
    setReading(true)
    setReaderNote(null)
    const { items: res, holidays: hol, fallbackReason } = await readDeadlines(text, todayStr(), data.subjects, reader)
    setHolidays(hol)
    setReading(false)
    if (fallbackReason) setReaderNote(`Smart reader unavailable (${fallbackReason}) — used the Standard reader.`)
    setResults(res)
    setSavedCount(null)
  }

  function handleSaved(count: number) {
    setSavedCount(count)
    setTimeout(() => {
      setResults(null)
      setHolidays([])
      setText('')
      setSavedCount(null)
      onClose()
    }, 900)
  }

  function handleClose() {
    setResults(null)
    setHolidays([])
    setText('')
    setSavedCount(null)
    onClose()
  }

  return (
    <Sheet open={open} onClose={handleClose} title="Paste a college message">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p className="msg" style={{ margin: 0 }}>
          Copy any deadline or notice from WhatsApp or email and paste it below.{' '}
          {reader === 'smart' ? 'Smart AI finds every deadline and holiday in it.' : 'Deadlines and holidays in it are picked out for you to check.'}
        </p>

        <textarea
          rows={4}
          style={{ width: '100%', resize: 'vertical' }}
          placeholder="Paste the message here"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />

        <div className="row" style={{ gap: 8 }}>
          <button
            className="primary big-btn grow"
            disabled={text.trim().length < 4 || reading}
            onClick={() => void runExtraction()}
          >
            <ClipboardPaste size={18} />
            {reading ? 'Reading…' : reader === 'smart' ? '✨ Read with Smart AI' : 'Find deadlines & holidays'}
          </button>
          {results && (
            <button
              className="danger-quiet big-btn"
              onClick={() => {
                setResults(null)
                setHolidays([])
                setText('')
              }}
            >
              Clear
            </button>
          )}
        </div>

        {readerNote && <div className="msg" style={{ color: 'var(--limit)' }}>{readerNote}</div>}

        {savedCount !== null && (
          <div className="card row" style={{ background: 'var(--safe)', color: '#fff', gap: 8 }}>
            <Check size={18} />
            <b>Saved {savedCount} deadline{savedCount === 1 ? '' : 's'} to calendar!</b>
          </div>
        )}

        {results && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {results.length === 0 && holidays.length === 0 && (
              <div className="card msg">
                No deadlines or holidays detected — check that the message has a date and says what it is (a submission, test, registration, holiday…).
              </div>
            )}

            <FoundHolidays items={holidays} />

            <FoundDeadlines items={results} sourceText={text} onSaved={handleSaved} />
          </div>
        )}
      </div>
    </Sheet>
  )
}

