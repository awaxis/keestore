/**
 * File → Import → CSV File… (CR-063). The vault engine holds the file and reads it; this dialog sets how
 * (encoding, separator, quotes), what each column becomes, and where the entries go: any writable database
 * open in this window, under any of its groups. The preview shows secrets as dots.
 */
import { t } from '@shared/i18n'
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import type { KeyFileChoice } from '@shared/api'
import type { ColumnTarget, CsvEncoding, CsvOptions, CsvPreview, GroupView, ImportContents, ImportField, ImportLoaded, ImportSummary } from '@shared/engine'
import { DEFAULT_CSV_OPTIONS, FORMAT_NAMES } from '../kdbx/csvImport'
import { dropImport, importTargets, runImport, useStore } from '../store'
import { useVault, vaultRequest } from '../vaultLink'
import { Dialog } from './Modals'

const close = (): void => useStore.setState({ modal: null })

const ENCODINGS: Exclude<CsvEncoding, 'auto'>[] = ['utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'iso-8859-15', 'macintosh']
const ENCODING_NAMES: Record<Exclude<CsvEncoding, 'auto'>, string> = {
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16 LE',
  'utf-16be': 'UTF-16 BE',
  'windows-1252': 'Windows-1252 (Latin-1)',
  'iso-8859-15': 'ISO-8859-15 (Latin-9)',
  macintosh: 'Mac Roman'
}
const SEPARATORS: [string, 'import.sep.comma' | 'import.sep.semicolon' | 'import.sep.tab' | 'import.sep.pipe'][] = [
  [',', 'import.sep.comma'],
  [';', 'import.sep.semicolon'],
  ['\t', 'import.sep.tab'],
  ['|', 'import.sep.pipe']
]
/** What a column can become, in the order offered. */
const FIELDS: [ImportField, () => string][] = [
  ['title', () => t('import.to.title')],
  ['username', () => t('import.to.username')],
  ['email', () => t('import.to.email')],
  ['password', () => t('import.to.password')],
  ['url', () => t('import.to.url')],
  ['notes', () => t('import.to.notes')],
  ['group', () => t('import.to.group')],
  ['tags', () => t('import.to.tags')],
  ['totp', () => t('import.to.totp')],
  ['created', () => t('import.to.created')],
  ['modified', () => t('import.to.modified')],
  ['expires', () => t('import.to.expires')],
  ['icon', () => t('import.to.icon')],
  ['fields', () => t('import.to.fields')]
]

/** A column's choice, as the select names it. */
const keyOf = (m: ColumnTarget): string => (m.kind === 'ignore' ? 'ignore' : m.kind === 'field' ? m.field : m.protected ? 'custom-protected' : 'custom')

function targetOf(key: string, name: string): ColumnTarget {
  if (key === 'ignore') return { kind: 'ignore' }
  if (key === 'custom' || key === 'custom-protected') return { kind: 'custom', name, protected: key === 'custom-protected' }
  return { kind: 'field', field: key as ImportField }
}

/** The groups of a database as "Parent / Child" paths, root first, without the recycle bin. */
function groupPaths(groups: GroupView[]): { id: string; path: string; root: boolean }[] {
  const byId = new Map(groups.map((g) => [g.id, g]))
  const pathOf = (g: GroupView): string[] => {
    const names: string[] = []
    for (let p = g.parent ? byId.get(g.parent) : undefined; p?.parent; p = byId.get(p.parent)) names.unshift(p.name)
    return [...names, g.name]
  }
  return groups.filter((g) => !g.inRecycleBin).map((g) => ({ id: g.id, root: !g.parent, path: g.parent ? pathOf(g).join(' / ') : g.name }))
}

/** Where the import goes: a database of this window, a group of it (CR-063). */
function useDestination(): { doc: string; group: string | null; view: (name: string) => ReactNode } {
  const targets = useMemo(importTargets, [])
  const [doc, setDoc] = useState(targets[0]?.doc ?? '')
  const [group, setGroup] = useState<string | null>(null)
  const groups = useVault<GroupView[]>(doc ? { action: 'groups', doc } : null)
  const paths = useMemo(() => (groups ? groupPaths(groups) : []), [groups])
  const view = (name: string): ReactNode => (
    <>
      <div className="import-into">
        <label className="field">
          <div className="field-label">{t('import.database')}</div>
          <select
            value={doc}
            onChange={(e) => {
              setDoc(e.target.value)
              setGroup(null)
            }}
          >
            {targets.map((d) => (
              <option key={d.doc} value={d.doc}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <div className="field-label">{t('import.group')}</div>
          <select value={group ?? ''} onChange={(e) => setGroup(e.target.value || null)}>
            {paths.map((p) => (
              <option key={p.id} value={p.root ? '' : p.id}>
                {p.path}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="hint">{t('import.newGroup', { name })}</p>
    </>
  )
  return { doc, group, view }
}

/** The dialog for a file loaded for import: a CSV file, or another app's export. */
export function ImportDialog({ loaded }: { loaded: ImportLoaded }): ReactNode {
  return loaded.kind === 'csv' ? <ImportCsv loaded={loaded} /> : <ImportApp loaded={loaded} />
}

function ImportCsv({ loaded }: { loaded: ImportLoaded }): ReactNode {
  const [options, setOptions] = useState<CsvOptions>(DEFAULT_CSV_OPTIONS)
  /** The mapping changed by hand; null: the one suggested for the file. */
  const [mapping, setMapping] = useState<ColumnTarget[] | null>(null)
  const [preview, setPreview] = useState<CsvPreview | null>(null)
  const { doc, group, view: destination } = useDestination()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const formId = useId()

  useEffect(() => {
    let live = true
    void vaultRequest({ action: 'importPreview', token: loaded.token, options, mapping }).then((r) => {
      if (!live) return
      if (!r.ok) return setError(t('import.unreadable', { name: loaded.name }))
      const p = r.value as CsvPreview
      setPreview(p)
      setError(null)
      // Other columns now (another separator): the mapping is suggested again.
      if (mapping && mapping.length !== p.width) setMapping(null)
    })
    return () => {
      live = false
    }
  }, [loaded, options, mapping])

  const cancel = (): void => {
    dropImport(loaded.token)
    close()
  }
  const set = (patch: Partial<CsvOptions>): void => setOptions({ ...options, ...patch })
  const columnName = (i: number): string => preview?.headers?.[i]?.trim() || t('import.column', { n: i + 1 })
  const choose = (i: number, key: string): void => {
    if (!preview) return
    setMapping(preview.mapping.map((m, j) => (j === i ? targetOf(key, columnName(i)) : m)))
  }

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (!preview || !doc || busy) return
    setBusy(true)
    try {
      await runImport(loaded, doc, group, { options, mapping: preview.mapping })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  const detected = preview?.options
  const known = SEPARATORS.some(([s]) => s === options.separator)
  const sepName = (s: string): string => {
    const named = SEPARATORS.find(([x]) => x === s)
    return named ? t(named[1]) : `“${s}”`
  }

  return (
    <Dialog title={t('import.title', { name: loaded.name })} wide className="import-dialog" onClose={cancel}>
      <form id={formId} onSubmit={submit} className="form import-form">
        <div className="import-options">
          <label className="field">
            <div className="field-label">{t('import.encoding')}</div>
            <select value={options.encoding} onChange={(e) => set({ encoding: e.target.value as CsvEncoding })}>
              <option value="auto">{t('import.auto', { value: detected ? ENCODING_NAMES[detected.encoding as Exclude<CsvEncoding, 'auto'>] : '…' })}</option>
              {ENCODINGS.map((enc) => (
                <option key={enc} value={enc}>
                  {ENCODING_NAMES[enc]}
                </option>
              ))}
            </select>
          </label>
          <div className="field">
            <div className="field-label">{t('import.separator')}</div>
            <div className="input-row">
              <select value={known || !options.separator ? options.separator : 'other'} onChange={(e) => set({ separator: e.target.value === 'other' ? ':' : e.target.value })}>
                <option value="">{t('import.auto', { value: detected ? sepName(detected.separator) : '…' })}</option>
                {SEPARATORS.map(([s, label]) => (
                  <option key={label} value={s}>
                    {t(label)}
                  </option>
                ))}
                <option value="other">{t('import.sep.other')}</option>
              </select>
              {!known && options.separator && (
                <input className="import-sep" value={options.separator} maxLength={1} onChange={(e) => e.target.value && set({ separator: e.target.value })} aria-label={t('import.sep.other')} />
              )}
            </div>
          </div>
          <label className="field">
            <div className="field-label">{t('import.qualifier')}</div>
            <select value={options.qualifier} onChange={(e) => set({ qualifier: e.target.value as CsvOptions['qualifier'] })}>
              <option value={'"'}>{t('import.quote.double')}</option>
              <option value={"'"}>{t('import.quote.single')}</option>
            </select>
          </label>
          <label className="field">
            <div className="field-label">{t('import.escape')}</div>
            <select value={options.escape} onChange={(e) => set({ escape: e.target.value as CsvOptions['escape'] })}>
              <option value="double">{t('import.escape.double')}</option>
              <option value="backslash">{t('import.escape.backslash')}</option>
            </select>
          </label>
          <label className="field">
            <div className="field-label">{t('import.dates')}</div>
            <select value={options.dateOrder} onChange={(e) => set({ dateOrder: e.target.value as CsvOptions['dateOrder'] })}>
              <option value="auto">{t('import.auto', { value: t('import.fromValues') })}</option>
              <option value="dmy">{t('import.dates.dmy')}</option>
              <option value="mdy">{t('import.dates.mdy')}</option>
              <option value="ymd">{t('import.dates.ymd')}</option>
            </select>
          </label>
          <label className="field">
            <div className="field-label">{t('import.groupSeparator')}</div>
            <select value={options.groupSeparator} onChange={(e) => set({ groupSeparator: e.target.value as CsvOptions['groupSeparator'] })}>
              <option value="/">/</option>
              <option value="\">\</option>
              <option value=".">.</option>
            </select>
          </label>
        </div>
        <div className="import-checks">
          <label className="checkbox">
            <input type="checkbox" checked={detected?.header ?? false} onChange={(e) => set({ header: e.target.checked })} />
            {t('import.header')}
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={options.trim} onChange={(e) => set({ trim: e.target.checked })} />
            {t('import.trim')}
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={options.skipEmpty} onChange={(e) => set({ skipEmpty: e.target.checked })} />
            {t('import.skipEmpty')}
          </label>
        </div>

        {preview && (
          <>
            <p className="hint import-format">
              {preview.format ? t('import.format', { format: FORMAT_NAMES[preview.format] ?? preview.format }) : preview.headers ? t('import.formatUnknown') : t('import.formatNoHeader')}
            </p>
            <div className="import-table" role="region" aria-label={t('import.columns')}>
              <table>
                <thead>
                  <tr>
                    {Array.from({ length: preview.width }, (_, i) => (
                      <th key={i}>
                        <div className="import-column-name" title={columnName(i)}>
                          {columnName(i)}
                        </div>
                        <select value={keyOf(preview.mapping[i] ?? { kind: 'ignore' })} onChange={(e) => choose(i, e.target.value)} aria-label={t('import.mapColumn', { name: columnName(i) })}>
                          <option value="ignore">{t('import.to.ignore')}</option>
                          {FIELDS.map(([f, label]) => (
                            <option key={f} value={f}>
                              {label()}
                            </option>
                          ))}
                          <option value="custom">{t('import.to.custom')}</option>
                          <option value="custom-protected">{t('import.to.customProtected')}</option>
                        </select>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row, r) => (
                    <tr key={r}>
                      {Array.from({ length: preview.width }, (_, i) => (
                        <td key={i} className={preview.mapping[i]?.kind === 'ignore' ? 'ignored' : undefined} title={row[i]}>
                          {row[i] ?? ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="hint">
              {t('import.rows', { n: preview.total })}
              {preview.total > preview.rows.length && ` · ${t('import.previewOf', { n: preview.rows.length })}`} · {t('import.dots')}
            </p>
          </>
        )}

        {destination(loaded.name)}
        {error && <div className="error">{error}</div>}
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={cancel}>
          {t('cancel')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={!preview || !doc || busy || preview.total === 0}>
          {t('import.button')}
        </button>
      </div>
    </Dialog>
  )
}

const KIND_NAMES: Record<Exclude<ImportLoaded['kind'], 'csv'>, () => string> = {
  '1pux': () => t('import.kind.1pux'),
  opvault: () => t('import.kind.opvault'),
  bitwarden: () => t('import.kind.bitwarden'),
  proton: () => t('import.kind.proton'),
  'keepass-xml': () => t('import.kind.keepass-xml'),
  kdb: () => t('import.kind.kdb'),
  kdbx: () => t('import.kind.kdbx')
}

/** KeePass databases: opened with a master password and/or a key file (CR-065). */
const KEYED = new Set<ImportLoaded['kind']>(['kdb', 'kdbx'])

/** Why an export is refused, as said to the user. */
function refusal(c: ImportContents): string {
  switch (c.refusal) {
    case 'account-encrypted':
      return t('import.refused.account-encrypted')
    case 'pgp':
      return t('import.refused.pgp')
    case 'twofish':
      return t('import.refused.twofish')
    case 'damaged':
      return t('import.refused.damaged', { detail: '' })
    default:
      return t('import.refused.not-format')
  }
}

/** Another app's export (CR-064): its password if it has one, what it holds, where it goes. */
function ImportApp({ loaded }: { loaded: ImportLoaded }): ReactNode {
  const kind = loaded.kind as Exclude<ImportLoaded['kind'], 'csv'>
  const [contents, setContents] = useState<ImportContents | null>(null)
  const [password, setPassword] = useState('')
  const [keyFile, setKeyFile] = useState<KeyFileChoice | null>(null)
  const keyed = KEYED.has(kind)
  const [reading, setReading] = useState(true)
  const { doc, group, view: destination } = useDestination()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const formId = useId()

  const read = async (pw: string | null): Promise<void> => {
    setReading(true)
    // A key file's bytes are added by the main process: the window only names it.
    const r = keyed
      ? await window.keestore.vaultKeyed({ action: 'importRead', token: loaded.token, password: pw, keyFile: keyFile && { path: keyFile.path, db: null } })
      : await vaultRequest({ action: 'importRead', token: loaded.token, password: pw, keyFile: null })
    setReading(false)
    if ('touch' in r || !r.ok) return setError(t('import.unreadable', { name: loaded.name }))
    setError(null)
    setContents(r.value as ImportContents)
  }
  useEffect(() => {
    void read(null)
  }, [loaded])

  const cancel = (): void => {
    dropImport(loaded.token)
    close()
  }
  const locked = contents?.state === 'needs-password' || contents?.state === 'wrong-password'
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy || reading) return
    if (locked) return void read(keyed && !password ? null : password)
    if (contents?.state !== 'ready' || !doc) return
    setBusy(true)
    try {
      await runImport(loaded, doc, group, null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  return (
    <Dialog title={t('import.title', { name: loaded.name })} className="import-app" onClose={cancel}>
      <form id={formId} onSubmit={submit} className="form">
        <p className="hint">{KIND_NAMES[kind]()}</p>
        {!contents && reading && <p>{t('import.reading')}</p>}
        {locked && (
          <label className="field">
            <div className="field-label">{kind === 'opvault' ? t('import.passwordOpvault') : keyed ? t('import.masterPassword') : t('import.password')}</div>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus disabled={reading} />
          </label>
        )}
        {locked && keyed && (
          <div className="field">
            <div className="field-label">{t('key.fileOptional')}</div>
            <div className="input-row">
              <span className="keyfile-name">{keyFile?.name ?? t('none')}</span>
              {keyFile ? (
                <button type="button" className="button" onClick={() => setKeyFile(null)}>
                  {t('remove')}
                </button>
              ) : (
                <button type="button" className="button" onClick={() => void window.keestore.openKeyFileDialog().then((f) => f && setKeyFile(f))}>
                  {t('choose')}
                </button>
              )}
            </div>
          </div>
        )}
        {contents?.state === 'wrong-password' && !reading && <div className="error">{keyed ? t('import.wrongKey') : t('import.wrongPassword')}</div>}
        {contents?.state === 'refused' && <div className="error">{refusal(contents)}</div>}
        {contents?.state === 'ready' && (
          <>
            <div className="import-contents">
              {contents.kinds.length > 0 ? (
                <>
                  <p>{t('import.contents', { entries: t('count.entries', { n: contents.entries }) })}</p>
                  <ul>
                    {contents.kinds.map((k) => (
                      <li key={k.kind}>{t('import.kindLine', { kind: k.kind, n: k.n })}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p>{t('import.contentsGroups', { entries: t('count.entries', { n: contents.entries }), groups: t('count.groups', { n: contents.groups }) })}</p>
              )}
              {contents.left.archived + contents.left.deleted > 0 && <p className="hint">{t('import.left', { n: contents.left.archived + contents.left.deleted })}</p>}
              {contents.lost.attachments > 0 && <p className="hint">{t('import.lostAttachments', { n: contents.lost.attachments })}</p>}
              {contents.lost.passkeys > 0 && <p className="hint">{t('import.lostPasskeys', { n: contents.lost.passkeys })}</p>}
            </div>
            {destination(loaded.name)}
          </>
        )}
        {error && <div className="error">{error}</div>}
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={cancel}>
          {t('cancel')}
        </button>
        {locked ? (
          <button type="submit" form={formId} className="button primary" disabled={reading || (!password && !(keyed && keyFile))}>
            {reading ? t('import.reading') : t('import.open')}
          </button>
        ) : (
          <button type="submit" form={formId} className="button primary" disabled={contents?.state !== 'ready' || !doc || busy || contents.entries === 0}>
            {t('import.button')}
          </button>
        )}
      </div>
    </Dialog>
  )
}

export function ImportDone({ summary, name }: { summary: ImportSummary; name: string }): ReactNode {
  return (
    <Dialog title={t('import.doneTitle')}>
      <div className="form">
        <p>{t('import.done', { entries: t('count.entries', { n: summary.entries }), group: t('import.groupName', { name }) })}</p>
        {summary.groups > 0 && <p>{t('import.doneGroups', { n: summary.groups })}</p>}
        {summary.skipped.length > 0 && <p>{t('import.skipped', { n: summary.skipped.length })}</p>}
        {summary.duplicates > 0 && <p>{t('import.duplicates', { n: summary.duplicates })}</p>}
        {summary.inClear && <p className="import-warning">{t('import.deleteFile', { name })}</p>}
      </div>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button primary" onClick={close} autoFocus>
          {t('ok')}
        </button>
      </div>
    </Dialog>
  )
}
