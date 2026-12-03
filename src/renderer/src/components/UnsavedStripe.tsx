import { t } from '@shared/i18n'
import type { ReactNode } from 'react'
import { dismissStripe, fileName, save, useStore } from '../store'
import { stripeFor } from '../unsaved'
import { Glyph } from './Icons'

const mod = window.keestore.platform === 'darwin' ? '⌘' : 'Ctrl+'

/** The stripe above the panes that tells about unsaved changes, or a failed save (CR-025). */
export function UnsavedStripe(): ReactNode {
  const { view, dirty, diskLacks, saveError, stripeDismissed, filePath } = useStore()
  const autoSave = useStore((s) => s.settings.autoSave)
  const stripe = stripeFor({ view, dirty, diskLacks, saveError, stripeDismissed }, autoSave)
  if (!stripe) return null
  const file = fileName(filePath)
  const text =
    stripe.kind === 'failed' ? t('stripe.failed', { file, error: stripe.error }) : stripe.kind === 'disk-lacks' ? t('stripe.diskLacks', { file }) : t('stripe.unsaved')
  // Never take the keyboard focus from where the user is working.
  const keepFocus = (e: { preventDefault: () => void }): void => e.preventDefault()
  return (
    <div className="unsaved-stripe" role="status">
      <span className="unsaved-stripe-icon">
        <Glyph name="warning" size={16} />
      </span>
      <span className="unsaved-stripe-text" title={text}>
        {text}
      </span>
      <button className="button" title={`${t('save')} (${mod}S)`} onMouseDown={keepFocus} onClick={() => void save()}>
        {stripe.kind === 'failed' ? t('stripe.retry') : t('save')}
      </button>
      <button className="icon-button" title={t('close')} aria-label={t('close')} onMouseDown={keepFocus} onClick={dismissStripe}>
        <Glyph name="close" size={14} />
      </button>
    </div>
  )
}
