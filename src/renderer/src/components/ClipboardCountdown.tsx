import { nextTick, secondsLeft } from '@shared/clipboardClear'
import { t } from '@shared/i18n'
import { useEffect, useState, type ReactNode } from 'react'
import { clearClipboard, useStore } from '../store'

const RADIUS = 5
const LENGTH = 2 * Math.PI * RADIUS

/** A ring that empties until the copied secret is cleared. A click clears it at once. */
export function ClipboardCountdown(): ReactNode {
  const clear = useStore((s) => s.clipboardClear)
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!clear) return
    let timer: ReturnType<typeof setTimeout>
    const tick = (): void => {
      redraw((n) => n + 1)
      timer = setTimeout(tick, nextTick(clear, Date.now()))
    }
    timer = setTimeout(tick, nextTick(clear, Date.now()))
    return () => clearTimeout(timer)
  }, [clear])
  if (!clear) return null
  const left = secondsLeft(clear, Date.now())
  return (
    <button
      className="footer-countdown"
      title={t('list.clipboardTip')}
      aria-label={t('list.clipboardTip')}
      onMouseDown={(e) => e.preventDefault() /* The list keeps the keyboard. */}
      onClick={() => void clearClipboard()}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <circle className="ring-track" cx="7" cy="7" r={RADIUS} />
        <circle className="ring-left" cx="7" cy="7" r={RADIUS} transform="rotate(-90 7 7)" strokeDasharray={`${((left * 1000) / clear.total) * LENGTH} ${LENGTH}`} />
      </svg>
      {t('list.clipboardSeconds', { n: left })}
    </button>
  )
}
