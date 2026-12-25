/**
 * CR-076: after an unlock, the shares of the database the service says are gone (burned, revoked elsewhere): a
 * stripe names them once, like the update stripe. Dismissed, they are not named again (settings.goneSharesSeen).
 */
import { t } from '@shared/i18n'
import type { ShareGone } from '@shared/share'
import { useEffect, useState, type ReactNode } from 'react'
import { showGroup, showInGroup, updateSettings, useStore } from '../store'
import { Glyph } from './Icons'

const notices = new Map<string, ShareGone[]>()
const listeners = new Set<() => void>()
const emit = (): void => listeners.forEach((l) => l())

/** The shares found gone at a database's unlock: those not said before are shown on its tab. */
export function noteGoneShares(doc: string, gone: readonly ShareGone[]): void {
  const seen = new Set(useStore.getState().settings.goneSharesSeen)
  const fresh = gone.filter((g) => !seen.has(g.id))
  if (!fresh.length) return
  notices.set(doc, fresh)
  emit()
}

const REASONS: Record<NonNullable<ShareGone['reason']>, () => string> = {
  burned: () => t('share.gone.burned'),
  revoked: () => t('share.gone.revoked'),
  expired: () => t('share.gone.expired')
}
const reasonText = (g: ShareGone): string => (g.reason ? REASONS[g.reason]() : t('share.gone.unknown'))

const label = (g: ShareGone): string => `${g.title || t('untitled')} (${reasonText(g)})`

/** The text of the stripe: how many, and each link's title with why it went. */
export function goneText(gone: readonly ShareGone[]): string {
  return `${t('share.goneStripe', { n: gone.length })} ${gone.map(label).join(', ')}`
}

/** Shows what was shared: an entry in its group, or a group in the tree. */
const show = (g: ShareGone): void => {
  if (!g.item) return
  if (g.kind === 'group') showGroup(g.item)
  else void showInGroup(g.item)
}

/** Under the update stripe, in the database's main view. */
export function SharesGoneStripe(): ReactNode {
  const doc = useStore((s) => s.docId)
  const [, setTick] = useState(0)
  useEffect(() => {
    const l = (): void => setTick((n) => n + 1)
    listeners.add(l)
    return () => void listeners.delete(l)
  }, [])
  const gone = doc ? notices.get(doc) : undefined
  if (!doc || !gone?.length) return null
  const text = goneText(gone)
  const dismiss = (): void => {
    notices.delete(doc)
    emit()
    void updateSettings({ goneSharesSeen: [...useStore.getState().settings.goneSharesSeen, ...gone.map((g) => g.id)] })
  }
  return (
    <div className="update-stripe shares-gone-stripe" role="status">
      <span className="unsaved-stripe-icon">
        <Glyph name="share" size={16} />
      </span>
      <span className="unsaved-stripe-text" title={text}>
        {t('share.goneStripe', { n: gone.length })}{' '}
        {gone.map((g, i) => (
          <span key={g.id}>
            {i > 0 && ', '}
            {g.item ? (
              <button type="button" className="link-button" title={t('share.goneShow', { title: g.title || t('untitled') })} onClick={() => show(g)}>
                {g.title || t('untitled')}
              </button>
            ) : (
              g.title || t('untitled')
            )}{' '}
            ({reasonText(g)})
          </span>
        ))}
      </span>
      <button className="icon-button" title={t('close')} aria-label={t('close')} onMouseDown={(e) => e.preventDefault()} onClick={dismiss}>
        <Glyph name="close" size={14} />
      </button>
    </div>
  )
}
