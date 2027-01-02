/** Where a hosted database stands (CR-100): a mark on its tab, a word in the title bar, a stripe when something is to do. */
import { t } from '@shared/i18n'
import { isHostedLocation } from '@shared/hosted'
import { useState, type ReactNode } from 'react'
import { askCopyToAccount, hostedMenu, hostedState, saveAs, useStore } from '../store'
import { hostedStatusText } from '../hostedText'
import { Glyph } from './Icons'

export function HostedMark({ path }: { path: string | null }): ReactNode {
  const state = useStore((s) => hostedState(s.hosted, path))
  if (!path || !isHostedLocation(path)) return null
  return (
    <span className={`hosted-mark${state && state.status === 'saved' && !state.unsent ? '' : ' away'}`} title={state ? hostedStatusText(state).tip : t('hosted.tabName')}>
      <Glyph name="cloud" size={12} />
    </span>
  )
}

/** In the title bar, for the database shown. */
export function HostedStatusText(): ReactNode {
  const state = useStore((s) => (s.view === 'main' ? hostedState(s.hosted, s.filePath) : null))
  const saving = useStore((s) => s.docId !== null && s.writing.has(s.docId))
  if (!state) return null
  const { label, tip } = hostedStatusText(state)
  const menu = (el: HTMLElement): void => {
    const r = el.getBoundingClientRect()
    void hostedMenu(state.location, state.name, { x: r.left, y: r.bottom + 2 })
  }
  return (
    <button className="title-bar-status hosted-status" title={tip} aria-haspopup="menu" onMouseDown={(e) => e.preventDefault()} onClick={(e) => menu(e.currentTarget)}>
      <Glyph name="cloud" size={13} />
      <span role="status">{saving ? t('saving') : label}</span>
    </button>
  )
}

/** Under the other stripes of the database shown: what it needs from the user. */
export function HostedStripe(): ReactNode {
  const state = useStore((s) => hostedState(s.hosted, s.filePath))
  /** Closed for this database and status, until the app starts again. */
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  if (!state) return null
  const key = `${state.location} ${state.status}`
  const needs = state.status === 'gone' || state.status === 'read-only' || state.status === 'refused' || (state.status === 'signed-out' && state.unsent)
  if (!state.older && (!needs || closed.has(key))) return null
  const text = state.older ? t('hosted.older', { ...state.older }) : hostedStatusText(state).tip
  const close = (): void => (state.older ? window.keestore.hostedDismissOlder(state.location) : setClosed(new Set(closed).add(key)))
  return (
    <div className="update-stripe hosted-stripe" role="status">
      <span className="unsaved-stripe-icon">
        <Glyph name={state.older ? 'warning' : 'cloud'} size={16} />
      </span>
      <span className="unsaved-stripe-text" title={text}>
        {text}
      </span>
      {!state.older &&
        (state.status === 'signed-out' ? (
          <button className="button" onClick={() => useStore.setState({ modal: { type: 'preferences', tab: 'account' } })}>
            {t('share.signIn')}
          </button>
        ) : (
          <>
            {state.status === 'gone' && (
              <button className="button" onClick={askCopyToAccount}>
                {t('menu.copyToAccount')}
              </button>
            )}
            <button className="button" onClick={() => void saveAs()}>
              {t('menu.saveAs')}
            </button>
          </>
        ))}
      <button className="icon-button" title={t('close')} aria-label={t('close')} onMouseDown={(e) => e.preventDefault()} onClick={close}>
        <Glyph name="close" size={14} />
      </button>
    </div>
  )
}
