import { isExecutable, previewOf } from '@shared/attachments'
import { t } from '@shared/i18n'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { openAttachment, showToast, updateSettings, useStore } from '../store'
import { formatSize } from './Inspector'
import { Dialog } from './Modals'

const close = (): void => useStore.setState({ modal: null })

/** A blob URL for the time the dialog is shown. */
function useBlobUrl(data: ArrayBuffer, mime: string | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!mime) return
    const u = URL.createObjectURL(new Blob([data], { type: mime }))
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [data, mime])
  return url
}

/**
 * Shows an attachment inside KeeStore (CR-029): text as plain text, images, audio and video.
 * The content stays in memory; nothing is written to disk.
 */
export function AttachmentPreview({ name, data }: { name: string; data: ArrayBuffer }): ReactNode {
  const preview = useMemo(() => previewOf(name, data), [name, data])
  const url = useBlobUrl(data, preview.mime)
  const [actual, setActual] = useState(false)
  const [broken, setBroken] = useState(false)
  const runnable = isExecutable(name)
  const save = (): void => void window.keestore.saveAttachment(name, data).then((ok) => ok && showToast(t('toast.attachment')))

  let body: ReactNode
  if (broken || preview.kind === 'other') body = <div className="preview-none">{t('file.cantShow')}</div>
  else if (preview.kind === 'text')
    body = (
      <>
        <pre className="preview-text selectable">{preview.text}</pre>
        {preview.cut && <div className="preview-note">{t('file.cut', { size: formatSize(1024 * 1024) })}</div>}
      </>
    )
  else if (!url) body = null
  else if (preview.kind === 'image')
    body = (
      <div className={`preview-image${actual ? ' actual' : ''}`}>
        <img src={url} alt={name} title={actual ? t('file.fit') : t('file.actualSize')} onClick={() => setActual(!actual)} onError={() => setBroken(true)} />
      </div>
    )
  else if (preview.kind === 'audio') body = <audio className="preview-media" src={url} controls onError={() => setBroken(true)} />
  else body = <video className="preview-media" src={url} controls onError={() => setBroken(true)} />

  return (
    <Dialog title={name} className="preview-dialog">
      <div className="preview-size">{formatSize(data.byteLength)}</div>
      <div className="preview-body">{body}</div>
      <div className="modal-buttons">
        <button className="button" disabled={runnable} title={runnable ? t('file.refused') : t('file.openTip')} onClick={() => openAttachment(name, data)}>
          {t('file.open')}
        </button>
        <button className="button" onClick={save}>
          {t('inspector.saveFile')}
        </button>
        <span className="spacer" />
        <button className="button primary" onClick={close} autoFocus>
          {t('close')}
        </button>
      </div>
    </Dialog>
  )
}

/** Asked before an attachment is written to a temporary file to open it elsewhere (CR-029). */
export function AttachmentOpen({ name, data }: { name: string; data: ArrayBuffer }): ReactNode {
  const [never, setNever] = useState(false)
  const open = (): void => {
    if (never) void updateSettings({ confirmOpenFile: false })
    close()
    openAttachment(name, data, true)
  }
  return (
    <Dialog title={t('file.openTitle')}>
      <p>{t('file.openText', { name })}</p>
      <label className="checkbox">
        <input type="checkbox" checked={never} onChange={(e) => setNever(e.target.checked)} />
        {t('file.dontAsk')}
      </label>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close} autoFocus>
          {t('cancel')}
        </button>
        <button className="button primary" onClick={open}>
          {t('file.open')}
        </button>
      </div>
    </Dialog>
  )
}
