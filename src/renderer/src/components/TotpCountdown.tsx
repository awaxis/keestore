import { t } from '@shared/i18n'
import type { ReactNode } from 'react'

const RADIUS = 5
const LENGTH = 2 * Math.PI * RADIUS

/**
 * A ring that empties until the one-time code changes, as the clipboard's countdown (ClipboardCountdown). Red for
 * its last seconds; the seconds left are in its tooltip.
 */
export function TotpCountdown({ left, period }: { left: number; period: number }): ReactNode {
  const label = t('totp.left', { n: left })
  const share = period > 0 ? Math.max(0, Math.min(1, left / period)) : 0
  return (
    <span className={`totp-ring${left <= 5 ? ' ending' : ''}`} title={label} role="img" aria-label={label}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <circle className="ring-track" cx="7" cy="7" r={RADIUS} />
        <circle className="ring-left" cx="7" cy="7" r={RADIUS} transform="rotate(-90 7 7)" strokeDasharray={`${share * LENGTH} ${LENGTH}`} />
      </svg>
    </span>
  )
}
