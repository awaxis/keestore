/**
 * Exports (CR-066): what to export and how, then the file is made by the main process with the vault engine. The window
 * never has the file's content: it learns where the file went. A clear export asks for the master key again; an
 * encrypted one (the default) is a ZIP protected by a password, typed or generated, which can be kept in a new entry.
 */
import { t } from '@shared/i18n'
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import type { KeyFileChoice } from '@shared/api'
import type { CsvStyle, ExportCount, ExportDone, ExportFormat, ExportOptions, GroupView, SettingsView } from '@shared/engine'
import { changedBy, fileName, useStore } from '../store'
import { useVault } from '../vaultLink'
import { Dialog, Generator } from './Modals'

const close = (): void => useStore.setState({ modal: null })

const TITLES: Record<ExportFormat, () => string> = {
  csv: () => t('export.title.csv'),
  xml2: () => t('export.title.xml2'),
  xml1: () => t('export.title.xml1')
}
const STYLES: [CsvStyle, () => string][] = [
  ['keepass', () => t('export.style.keepass')],
  ['keepass1', () => t('export.style.keepass1')],
  ['browser', () => t('export.style.browser')]
]
type Scope = ExportOptions['scope']['kind']

export function ExportDialog({ format }: { format: ExportFormat }): ReactNode {
  const { docId, filePath, selectedGroupId, selectedEntryId, multi } = useStore.getState()
  const doc = docId ?? ''
  const entries = useMemo(() => (multi?.kind === 'entry' ? multi.ids : selectedEntryId ? [selectedEntryId] : []), [multi, selectedEntryId])
  const groups = useVault<GroupView[]>(doc ? { action: 'groups', doc } : null)
  const group = groups?.find((g) => g.id === selectedGroupId) ?? null
  const settings = useVault<SettingsView>(doc ? { action: 'settings', doc } : null)

  const [scope, setScope] = useState<Scope>('database')
  const [recycleBin, setRecycleBin] = useState(false)
  const [style, setStyle] = useState<CsvStyle>('keepass')
  const [more, setMore] = useState({ customFields: true, tags: true, expiry: true, urls: true })
  const [encrypt, setEncrypt] = useState(true)
  const [zipPassword, setZipPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [shown, setShown] = useState(false)
  const [keep, setKeep] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [master, setMaster] = useState('')
  const [keyFile, setKeyFile] = useState<{ name: string; path: string; db: string | null } | null>(null)
  const [touch, setTouch] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const formId = useId()

  useEffect(() => {
    if (!doc) return
    void window.keestore.touchIdReady(doc).then(setTouch)
    // The key file remembered for this database, as when unlocking it.
    if (filePath)
      void window.keestore.keyFileStatus(filePath).then((k) => {
        if (k?.exists) setKeyFile({ name: fileName(k.path), path: k.path, db: filePath })
      })
  }, [doc, filePath])

  const options: ExportOptions = {
    format,
    scope: scope === 'group' && group ? { kind: 'group', group: group.id } : scope === 'entries' && entries.length ? { kind: 'entries', entries } : { kind: 'database' },
    recycleBin: scope !== 'entries' && recycleBin,
    csv: format === 'csv' ? { style, ...(style === 'keepass' ? more : { customFields: false, tags: false, expiry: false, urls: false }) } : null
  }
  const count = useVault<ExportCount>(doc ? { action: 'exportCount', doc, options } : null)

  const typedOk = shown || zipPassword === repeat
  const ready = !!doc && !busy && (count?.entries ?? 0) > 0 && (encrypt ? !!zipPassword && typedOk : !!master || !!keyFile)

  const run = async (auth: 'touch' | 'key'): Promise<void> => {
    setBusy(true)
    setError(null)
    const name = fileName(filePath).replace(/\.kdbx$/i, '')
    const r = await window.keestore.exportFile({
      doc,
      name,
      options,
      zip: encrypt ? { password: zipPassword, keep } : null,
      auth: encrypt ? null : auth === 'touch' ? { touchId: true } : { password: master || null, keyFile: keyFile && { path: keyFile.path, db: keyFile.db } }
    })
    setBusy(false)
    if (r === null) return
    if ('wrongKey' in r) return setError(t('import.wrongKey'))
    if ('touch' in r) return setError(r.touch === 'refused' ? (r.left > 0 ? t('touch.refused') : t('touch.over')) : null)
    if ('error' in r) return setError(r.error)
    if (r.kept) changedBy(doc)
    useStore.setState({ modal: { type: 'export-done', done: r } })
  }
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    if (ready) void run('key')
  }

  return (
    <Dialog title={TITLES[format]()} className="export-dialog" onClose={close}>
      <form id={formId} onSubmit={submit} className="form">
        <label className="field">
          <div className="field-label">{t('export.scope')}</div>
          <select value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
            <option value="database">{t('export.scope.database')}</option>
            {group && !group.recycleBin && group.parent !== null && <option value="group">{t('export.scope.group', { name: group.name })}</option>}
            {entries.length > 0 && <option value="entries">{t('export.scope.entries', { n: entries.length })}</option>}
          </select>
        </label>
        {scope !== 'entries' && (
          <label className="checkbox">
            <input type="checkbox" checked={recycleBin} onChange={(e) => setRecycleBin(e.target.checked)} />
            {t('export.recycleBin')}
          </label>
        )}
        {format === 'csv' && (
          <>
            <label className="field">
              <div className="field-label">{t('export.columns')}</div>
              <select value={style} onChange={(e) => setStyle(e.target.value as CsvStyle)}>
                {STYLES.map(([s, label]) => (
                  <option key={s} value={s}>
                    {label()}
                  </option>
                ))}
              </select>
            </label>
            {style === 'keepass' && (
              <div className="export-more">
                {(
                  [
                    ['customFields', () => t('export.more.customFields')],
                    ['tags', () => t('export.more.tags')],
                    ['expiry', () => t('export.more.expiry')],
                    ['urls', () => t('export.more.urls')]
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="checkbox">
                    <input type="checkbox" checked={more[key]} onChange={(e) => setMore({ ...more, [key]: e.target.checked })} />
                    {label()}
                  </label>
                ))}
              </div>
            )}
          </>
        )}
        {count && <p className="hint">{t('export.count', { entries: t('count.entries', { n: count.entries }) })}</p>}

        <label className="checkbox export-encrypt">
          <input type="checkbox" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} />
          {t('export.encrypt')}
        </label>
        {encrypt ? (
          <div className="export-zip">
            <label className="field">
              <div className="field-label">{t('export.zipPassword')}</div>
              <div className="input-row">
                <input
                  type={shown ? 'text' : 'password'}
                  value={zipPassword}
                  onChange={(e) => setZipPassword(e.target.value)}
                  autoComplete="new-password"
                  spellCheck={false}
                />
                <button type="button" className="button" onClick={() => setShown(!shown)}>
                  {shown ? t('hide') : t('show')}
                </button>
                <button type="button" className="button" onClick={() => setGenerating(true)}>
                  {t('export.generate')}
                </button>
              </div>
            </label>
            {!shown && (
              <label className="field">
                <div className="field-label">{t('key.repeat')}</div>
                <input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" />
              </label>
            )}
            {!typedOk && !!repeat && <div className="error">{t('key.mismatch')}</div>}
            <label className="checkbox">
              <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
              {t('export.keep')}
            </label>
            <p className="hint">{t('export.zipHint')}</p>
          </div>
        ) : (
          <div className="export-clear">
            <p className="import-warning">{t('export.clearWarning')}</p>
            <label className="field">
              <div className="field-label">{t('import.masterPassword')}</div>
              <input type="password" value={master} onChange={(e) => setMaster(e.target.value)} autoFocus />
            </label>
            {settings?.keyFile && (
              <div className="field">
                <div className="field-label">{t('key.fileOptional')}</div>
                <div className="input-row">
                  <span className="keyfile-name">{keyFile?.name ?? t('none')}</span>
                  {keyFile ? (
                    <button type="button" className="button" onClick={() => setKeyFile(null)}>
                      {t('remove')}
                    </button>
                  ) : (
                    <button type="button" className="button" onClick={() => void window.keestore.openKeyFileDialog().then((f: KeyFileChoice | null) => f && setKeyFile({ ...f, db: null }))}>
                      {t('choose')}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
        {error && <div className="error">{error}</div>}
      </form>
      <div className="modal-buttons">
        {!encrypt && touch && (
          <button type="button" className="button" disabled={busy || !count?.entries} onClick={() => void run('touch')}>
            {t('export.touchId')}
          </button>
        )}
        <span className="spacer" />
        <button type="button" className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={!ready}>
          {t('export.button')}
        </button>
      </div>
      {generating && (
        <Generator
          title={t('export.generateTitle')}
          onUse={(pw) => {
            setZipPassword(pw)
            setRepeat(pw)
            setShown(true)
            setKeep(true)
            setGenerating(false)
          }}
          onClose={() => setGenerating(false)}
        />
      )}
    </Dialog>
  )
}

export function ExportDoneDialog({ done }: { done: ExportDone }): ReactNode {
  return (
    <Dialog title={t('export.doneTitle')}>
      <div className="form">
        <p>{t('export.done', { entries: t('count.entries', { n: done.entries }), file: fileName(done.path) })}</p>
        {done.encrypted ? <p>{t('export.doneEncrypted')}</p> : <p className="import-warning">{t('export.doneClear')}</p>}
        {done.kept && <p>{t('export.doneKept')}</p>}
      </div>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button primary" onClick={close} autoFocus>
          {t('ok')}
        </button>
      </div>
    </Dialog>
  )
}
