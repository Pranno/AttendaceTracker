// Shown on every screen while the phone refuses to save the app's data. It
// used to fail without a sign: everything looked fine until the app was closed.

import { useState } from 'react'
import { useApp } from '../data/store'
import { exportData } from '../data/storage'

export default function SaveWarning({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { data, saveFailed, retrySave } = useApp()
  const [msg, setMsg] = useState<string | null>(null)
  if (!saveFailed) return null
  return (
    <div className="save-warning" role="alert">
      <b>Your changes are not being saved</b>
      <div>The app’s storage is full. If you close the app now, your latest changes are lost. Export a backup first, then delete old archived semesters in Settings → Backup &amp; data.</div>
      <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <button className="btn small" onClick={() => exportData(data).then(() => setMsg('Backup ready.')).catch(() => setMsg('The export didn’t work.'))}>Export backup</button>
        <button className="btn small" onClick={onOpenSettings}>Open Settings</button>
        <button className="btn small" onClick={() => setMsg(retrySave() ? null : 'Still not enough space.')}>Try again</button>
      </div>
      {msg && <div style={{ marginTop: 6 }}>{msg}</div>}
    </div>
  )
}
