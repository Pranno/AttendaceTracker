// "Last check 25 min ago" under College email — counts checks by the app and
// in the background, updates by itself, says what went wrong, and offers to
// lift Android's battery limits when they may delay the hourly check.

import { useCallback, useEffect, useState } from 'react'
import { useApp } from '../data/store'
import { EMAIL_CHECKED_EVENT, describeChecks, lastAutoStatus, lastGoodStatus } from '../logic/emailCheck'
import { allowBackground, backgroundStatus, openAppSettings, type BackgroundStatus } from '../logic/gmailNative'

const HIDE_KEY = 'at.gmail.hideBatteryTip.v1'

/** Brands that stop background apps with a switch of their own (names differ a little per model). */
function brandTip(maker: string): string | null {
  if (/xiaomi|redmi|poco/.test(maker)) return 'turn on “Autostart” and set Battery saver to “No restrictions”'
  if (/oppo|realme|oneplus/.test(maker)) return 'turn on “Allow auto launch” and “Allow background activity” under Battery usage'
  if (/vivo|iqoo/.test(maker)) return 'turn on “Autostart” and allow high background power use under Battery'
  if (/huawei|honor/.test(maker)) return 'open App launch, choose “Manage manually” and allow all three switches'
  if (/samsung/.test(maker)) return 'set Battery to “Unrestricted” so the app isn’t put to sleep'
  return null
}

export default function EmailCheckStatus({ compact }: { compact: boolean }) {
  const { data } = useApp()
  const [bg, setBg] = useState<BackgroundStatus | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDE_KEY) === '1')

  const refresh = useCallback(() => {
    setNow(Date.now())
    void backgroundStatus().then(setBg)
  }, [])
  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, 30_000)
    window.addEventListener(EMAIL_CHECKED_EVENT, refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener(EMAIL_CHECKED_EVENT, refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [refresh])

  const { line, problem } = describeChecks(lastGoodStatus(), lastAutoStatus(), bg, now)
  const wanted = data.settings.emailBackgroundCheck !== false
  const tip = bg ? brandTip(bg.maker) : null
  return (
    <>
      <p className="msg" style={{ margin: 0, fontSize: 12 }}>{line}</p>
      {problem && <p className="msg danger" style={{ margin: 0, fontSize: 12 }}>{problem}</p>}
      {bg && wanted && !bg.unrestricted && !(compact && hidden) && (
        <div className="msg" style={{ fontSize: 13 }}>
          <b>Your phone may delay the hourly check.</b> Allow the app to run in the background to keep it on time.
          <div className="row" style={{ gap: 8, marginTop: 6 }}>
            <button className="btn small" onClick={() => void allowBackground().then(setBg)}>Allow</button>
            {compact && (
              <button className="btn small ghost" onClick={() => { localStorage.setItem(HIDE_KEY, '1'); setHidden(true) }}>Not now</button>
            )}
          </div>
        </div>
      )}
      {bg && wanted && !compact && tip && (
        <div className="msg" style={{ fontSize: 12 }}>
          If checks still come late on this phone, {tip}.{' '}
          <button className="link-btn" onClick={() => void openAppSettings().then(setBg)}>Open the app’s phone settings</button>
        </div>
      )}
    </>
  )
}
