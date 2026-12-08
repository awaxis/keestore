/** Update check (CR-022): the light-blue stripe, the notes dialog and the answer to Check for Updates…. */
import { t } from '@shared/i18n'
import { noteBlocks, type NoteSpan, type Release, type UpdateNotice } from '@shared/updates'
import { useEffect, useState, type ReactNode } from 'react'
import { useStore } from '../store'
import { Glyph } from './Icons'
import { Dialog } from './Modals'

const api = window.keestore
const close = (): void => useStore.setState({ modal: null })

let current: UpdateNotice = null
const listeners = new Set<(n: UpdateNotice) => void>()

/** Follows what the main process offers. Started once, by App. */
export function startUpdateNotices(): () => void {
  const set = (n: UpdateNotice): void => {
    current = n
    listeners.forEach((l) => l(n))
  }
  void api.updateNotice().then(set)
  return api.onUpdateNotice(set)
}

function useUpdateNotice(): UpdateNotice {
  const [notice, setNotice] = useState(current)
  useEffect(() => {
    setNotice(current)
    listeners.add(setNotice)
    return () => void listeners.delete(setNotice)
  }, [])
  return notice
}

export const showReleaseNotes = (release: Release): void => useStore.setState({ modal: { type: 'update-notes', release } })

/** Check for Updates…: always answers, in a dialog. */
export async function checkForUpdates(): Promise<void> {
  const result = await api.checkForUpdates()
  if (useStore.getState().modal) return
  if (result.status === 'available') return showReleaseNotes(result.release)
  const text = result.status === 'latest' ? t('update.latest', { version: result.version }) : t('update.failed', { error: result.error })
  useStore.setState({ modal: { type: 'update-result', text } })
}

/** Under the unsaved-changes stripe, in every view. */
export function UpdateStripe(): ReactNode {
  const notice = useUpdateNotice()
  if (!notice) return null
  // Never take the keyboard focus from where the user is working.
  const keepFocus = (e: { preventDefault: () => void }): void => e.preventDefault()
  const ask = notice.kind === 'ask'
  const text = ask ? t('update.ask') : t('update.available', { version: notice.release.version })
  return (
    <div className="update-stripe" role="status">
      <span className="unsaved-stripe-icon">
        <Glyph name={ask ? 'inspector' : 'download'} size={16} />
      </span>
      <span className="unsaved-stripe-text" title={text}>
        {text}
      </span>
      {ask ? (
        <>
          <button className="button" onMouseDown={keepFocus} onClick={() => api.answerUpdateCheck(true)}>
            {t('update.askYes')}
          </button>
          <button className="button" onMouseDown={keepFocus} onClick={() => api.answerUpdateCheck(false)}>
            {t('update.askNo')}
          </button>
        </>
      ) : (
        <>
          <button className="button" onMouseDown={keepFocus} onClick={() => showReleaseNotes(notice.release)}>
            {t('update.whatsNew')}
          </button>
          <button className="button" onMouseDown={keepFocus} onClick={() => api.openReleasePage(notice.release.page)}>
            {t('update.download')}
          </button>
          <button className="button" onMouseDown={keepFocus} onClick={() => api.skipUpdate(notice.release.version)}>
            {t('update.skip')}
          </button>
        </>
      )}
      <button
        className="icon-button"
        title={ask ? t('update.askNo') : t('update.later')}
        aria-label={t('close')}
        onMouseDown={keepFocus}
        onClick={() => (ask ? api.answerUpdateCheck(false) : api.dismissUpdate())}
      >
        <Glyph name="close" size={14} />
      </button>
    </div>
  )
}

function Spans(props: { spans: NoteSpan[] }): ReactNode {
  return props.spans.map((s, i) => (s.style === 'bold' ? <strong key={i}>{s.text}</strong> : s.style === 'code' ? <code key={i}>{s.text}</code> : <span key={i}>{s.text}</span>))
}

/** What's New: the release notes as text. No links, no images, no HTML. */
export function ReleaseNotes(props: { release: Release }): ReactNode {
  const { release } = props
  const blocks = noteBlocks(release.notes)
  const rows: ReactNode[] = []
  let items: ReactNode[] = []
  const flushItems = (): void => {
    if (items.length) rows.push(<ul key={`l${rows.length}`}>{items}</ul>)
    items = []
  }
  blocks.forEach((b, i) => {
    if (b.type === 'item') return void items.push(<li key={i}><Spans spans={b.spans} /></li>)
    flushItems()
    rows.push(b.type === 'heading' ? <h3 key={i}><Spans spans={b.spans} /></h3> : <p key={i}><Spans spans={b.spans} /></p>)
  })
  flushItems()
  return (
    <Dialog title={t('update.notesTitle', { version: release.version })} className="update-notes" wide>
      <div className="update-notes-body">{rows.length ? rows : <p>{t('update.noNotes')}</p>}</div>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close}>
          {t('close')}
        </button>
        <button
          className="button primary"
          autoFocus
          onClick={() => {
            api.openReleasePage(release.page)
            close()
          }}
        >
          {t('update.download')}
        </button>
      </div>
    </Dialog>
  )
}

/** The answer to Check for Updates… when there is nothing to download. */
export function UpdateResultDialog(props: { text: string }): ReactNode {
  return (
    <Dialog title={t('update.checkTitle')}>
      <p>{props.text}</p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button primary" onClick={close} autoFocus>
          {t('close')}
        </button>
      </div>
    </Dialog>
  )
}
