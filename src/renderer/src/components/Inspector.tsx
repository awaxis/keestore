import { isExecutable } from '@shared/attachments'
import { formatDate, formatDecimal, t } from '@shared/i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { DEFAULT_SEQUENCE, inheritedSequence } from '../kdbx/autotype'
import * as K from '../kdbx/database'
import { readDropped, useFileDrop } from '../fileDrop'
import { attachFiles, beginEdit, cancelEdit, commitDraft, copyItem, copyValue, deleteVersion, requestDelete, restoreVersion, openAttachment, previewAttachment, previewNotes, setFocus, showGroup, showToast, updateDraft, useStore, type Draft, type Multi } from '../store'
import { collapsePath, groupPath, PATH_SEPARATOR } from '../kdbx/groupPath'
import { arrangeFields, hidesMeta, templateLayout, templateOf } from '../kdbx/templates'
import { isTotpField, readTotp, usedTotpFields } from '../kdbx/totp'
import { draftPasskey, isPasskeyField, PASSKEY_TAG, type PasskeyInfo } from '../kdbx/passkey'
import { isUrlField } from '../kdbx/urls'
import { Glyph, ItemIcon, type GlyphName } from './Icons'
import { useCustomIcons } from '../vaultLink'
import { CustomFieldEdit, FieldNamesList } from './CustomFieldEdit'
import { fieldNamesInUse, nextFieldName } from '../kdbx/fieldNames'
import { ColorsEdit, ReadColors } from './EntryColors'
import { NotesEdit, NotesPreviewButton, NotesText } from './Notes'
import { SequenceEdit } from './SequenceEdit'
import { ReadWindows, WindowsEdit, windowsBlocked } from './WindowsEdit'
import { SshTab } from './SshKey'
import { TagsEdit } from './TagsEdit'
import { TotpEdit, TotpField } from './TotpFields'
import { UrlsEdit } from './UrlFields'

const api = window.keestore
const fmt = (d: Date | undefined | null): string => (d ? formatDate(d) : '—')

/** Date ↔ value of an <input type="datetime-local">. */
function toLocalInput(d: Date | null): string {
  const v = d ?? new Date(Date.now() + 90 * 86400_000)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}T${pad(v.getHours())}:${pad(v.getMinutes())}`
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return t('size.bytes', { n: bytes })
  if (bytes < 1024 * 1024) return t('size.kilo', { n: formatDecimal(bytes / 1024) })
  return t('size.mega', { n: formatDecimal(bytes / 1024 / 1024) })
}

// ---------------------------------------------------------------- shared pieces

function IconButton(props: { glyph: Parameters<typeof Glyph>[0]['name']; title: string; onClick: () => void }): ReactNode {
  return (
    <button className="icon-button" title={props.title} aria-label={props.title} onClick={props.onClick}>
      <Glyph name={props.glyph} size={14} />
    </button>
  )
}

/** A read-only value with an optional copy button. */
function ReadField(props: { label: string; value: string; secret?: boolean; copy?: boolean; link?: boolean; multiline?: boolean; monospace?: boolean; hideLabel?: boolean; onPreview?: () => void }): ReactNode {
  const [revealed, setRevealed] = useState(false)
  const { label, value, secret, copy = true, link, multiline } = props
  const shown = secret && !revealed ? (value ? '••••••••••••' : '') : value
  return (
    <div className={`field${props.hideLabel ? ' follows' : ''}`}>
      {!props.hideLabel && (
        <div className={`field-label${props.onPreview && value ? ' with-button' : ''}`}>
          {label}
          {/* Notes: the buttons go by the label, so the text takes the whole width (CR-039). */}
          {props.onPreview && value && (
            <span className="field-label-actions">
              <NotesPreviewButton onClick={props.onPreview} />
              {copy && <IconButton glyph="copy" title={t('field.copy', { label })} onClick={() => void copyValue(value, !!secret, t('field.copied', { label }))} />}
            </span>
          )}
        </div>
      )}
      <div className={`field-value${multiline ? ' multiline' : ''}${props.monospace ? ' code' : ''}${secret && revealed ? ' monospace' : ''}`}>
        <span className={`field-text${value ? '' : ' placeholder'}`} data-secret={secret && revealed ? true : undefined}>{multiline && shown ? <NotesText text={shown} /> : shown || t('none')}</span>
        {value && !props.onPreview && (
          <span className="field-actions">
            {secret && <IconButton glyph={revealed ? 'eye-off' : 'eye'} title={revealed ? t('hide') : t('show')} onClick={() => setRevealed(!revealed)} />}
            {link && /^https?:\/\//i.test(value) && <IconButton glyph="link" title={t('field.open')} onClick={() => window.open(value)} />}
            {copy && <IconButton glyph="copy" title={t('field.copy', { label })} onClick={() => void copyValue(value, !!secret, t('field.copied', { label }))} />}
          </span>
        )}
      </div>
    </div>
  )
}

/** An entry's passkey: what it is for, never its private key. */
function PasskeyFields({ info, onRemove }: { info: PasskeyInfo; onRemove?: () => void }): ReactNode {
  const [confirming, setConfirming] = useState(false)
  return (
    <div className="passkey-fields">
      <ReadField label={t('passkey.site')} value={info.relyingParty} />
      <ReadField label={t('username')} value={info.username} />
      <ReadField label={t('passkey.credentialId')} value={info.credentialId} monospace copy={false} />
      {onRemove &&
        (confirming ? (
          <div className="field">
            <p className="hint">{t('passkey.removeText', { site: info.relyingParty })}</p>
            <div className="modal-buttons">
              <button className="button" onClick={() => setConfirming(false)}>
                {t('cancel')}
              </button>
              <button className="button danger" onClick={onRemove}>
                {t('passkey.removeConfirm')}
              </button>
            </div>
          </div>
        ) : (
          <button className="button add-row" onClick={() => setConfirming(true)}>
            <Glyph name="minus" size={12} /> {t('passkey.remove')}
          </button>
        ))}
    </div>
  )
}

/** The additional URLs, under one label. Nothing when there are none. */
function ReadUrls({ fields, link }: { fields: K.CustomField[]; link?: boolean }): ReactNode {
  return fields
    .filter((f) => f.url && f.value.trim())
    .map((f, i) => <ReadField key={f.key} label={t('urls.label')} hideLabel={i > 0} value={f.value} link={link} />)
}

function EditField(props: { label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean; placeholder?: string; select?: boolean }): ReactNode {
  const selected = useRef(false)
  const selectOnce = (el: HTMLInputElement | null): void => {
    if (!el || !props.select || selected.current) return
    selected.current = true
    el.select()
  }
  return (
    <label className="field">
      <div className="field-label">{props.label}</div>
      <input type="text" ref={selectOnce} value={props.value} onChange={(e) => props.onChange(e.target.value)} autoFocus={props.autoFocus} placeholder={props.placeholder} spellCheck={false} />
    </label>
  )
}

function PasswordEdit(props: { value: string; onChange: (v: string) => void }): ReactNode {
  const [revealed, setRevealed] = useState(false)
  return (
    <div className="field">
      <div className="field-label">{t('password')}</div>
      <div className="input-row">
        <input data-secret type={revealed ? 'text' : 'password'} className="monospace" value={props.value} onChange={(e) => props.onChange(e.target.value)} spellCheck={false} autoComplete="off" />
        <IconButton glyph={revealed ? 'eye-off' : 'eye'} title={revealed ? t('hide') : t('show')} onClick={() => setRevealed(!revealed)} />
        <IconButton glyph="dice" title={t('field.generate')} onClick={() => useStore.setState({ modal: { type: 'generator', onUse: props.onChange } })} />
      </div>
      <StrengthMeter password={props.value} />
    </div>
  )
}

export function StrengthMeter({ password }: { password: string }): ReactNode {
  const bits = K.passwordEntropy(password)
  const level = bits >= 100 ? 4 : bits >= 75 ? 3 : bits >= K.WEAK_BITS ? 2 : bits > 0 ? 1 : 0
  return (
    <div className="strength" title={t('key.strength', { n: bits })}>
      <div className={`strength-bar level-${level}`} style={{ width: `${Math.min(100, bits)}%` }} />
    </div>
  )
}

function ExpiryEdit(props: { expires: boolean; expiryTime: Date | null; onChange: (p: { expires: boolean; expiryTime: Date | null }) => void }): ReactNode {
  return (
    <div className="field">
      <label className="checkbox">
        <input type="checkbox" checked={props.expires} onChange={(e) => props.onChange({ expires: e.target.checked, expiryTime: props.expiryTime ?? new Date(toLocalInput(null)) })} />
        {t('expires')}
      </label>
      {props.expires && (
        <input type="datetime-local" value={toLocalInput(props.expiryTime)} onChange={(e) => props.onChange({ expires: true, expiryTime: e.target.value ? new Date(e.target.value) : null })} />
      )}
    </div>
  )
}

/**
 * Where an item is: its groups from the root's child down, separated by PATH_SEPARATOR (CR-027). When it does not fit,
 * the middle groups give way to "…"; the whole path is the tooltip. Each group selects it, unless editing.
 */
function GroupPath({ groups, clickable }: { groups: K.Group[]; clickable: boolean }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState(false)
  const down = useRef<{ x: number; y: number } | null>(null)
  const key = groups.map((g) => g.uuid.id).join('/')
  const full = groups.map((g) => g.name ?? '').join(PATH_SEPARATOR)
  // A new path, or a new width, is first shown whole, then collapsed if it overflows.
  useLayoutEffect(() => setCollapsed(false), [key, full])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (!collapsed && el.scrollWidth > el.clientWidth) setCollapsed(true)
  })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let width = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      setCollapsed(false)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const shown = collapsed ? collapsePath(groups) : groups
  return (
    <div className="header-subtitle group-path" ref={ref} title={full}>
      {shown.map((g, i) => (
        <span key={g ? g.uuid.id : 'more'} className="group-path-part">
          {i > 0 && <span className="group-path-sep">{PATH_SEPARATOR}</span>}
          {!g ? (
            <span className="group-path-more">…</span>
          ) : clickable ? (
            <button
              className="group-path-link"
              onMouseDown={(e) => (down.current = { x: e.clientX, y: e.clientY })}
              onClick={(e) => {
                // A click only if the mouse barely moved, so selecting the text does not leave the item.
                const d = down.current
                down.current = null
                if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 4) return
                showGroup(g.uuid.id)
              }}
            >
              {g.name ?? ''}
            </button>
          ) : (
            <span>{g.name ?? ''}</span>
          )}
        </span>
      ))}
    </div>
  )
}

function Header(props: {
  icon: number
  customIcon: string | null
  title: string
  /** Text, or the groups of a path (CR-027). */
  subtitle: string | K.Group[]
  editing: boolean
  onIcon?: (n: number, customIcon: string | null) => void
  /** Where Load from URL finds the icon. Entries only. */
  iconUrl?: string
  /** Why the edit cannot be applied yet. */
  blocked?: string
}): ReactNode {
  const icons = useCustomIcons()
  const readOnly = useStore((s) => s.readOnly)
  const pickIcon = (): void => {
    if (props.editing && props.onIcon) {
      useStore.setState({ modal: { type: 'icon-picker', current: props.icon, currentCustom: props.customIcon, url: props.iconUrl, onPick: props.onIcon } })
    }
  }
  return (
    <div className="inspector-header">
      <button className={`header-icon${props.editing ? ' editable' : ''}`} onClick={pickIcon} disabled={!props.editing} title={props.editing ? t('inspector.changeIcon') : undefined}>
        <ItemIcon icons={icons} n={props.icon} custom={props.customIcon} size={32} />
      </button>
      <div className="header-text">
        <div className="header-title">{props.title || t('untitled')}</div>
        {typeof props.subtitle === 'string' ? <div className="header-subtitle">{props.subtitle}</div> : <GroupPath groups={props.subtitle} clickable={!props.editing} />}
      </div>
      <div className="header-actions">
        {props.editing ? (
          <>
            <button className="button" onClick={cancelEdit}>
              {t('cancel')}
            </button>
            <button className="button primary" disabled={!!props.blocked} title={props.blocked} onClick={() => void commitDraft()}>
              {t('done')}
            </button>
          </>
        ) : (
          <button
            className="button"
            onClick={beginEdit}
            disabled={readOnly}
            title={readOnly ? t('db.readOnly') : `${t('edit')} (${api.platform === 'darwin' ? '⌘' : 'Ctrl+'}E)`}
          >
            {t('edit')}
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * The inspector's tabs as icon buttons, drawn like the toolbar's (CR-054): the name in the tooltip, a count as a badge,
 * a warning mark when the tab's content has a problem. The labels are hidden in this layout.
 */
function Tabs<T extends string>(props: { tabs: { id: T; label: string; icon: GlyphName; count?: number; warning?: string }[]; value: T; onChange: (t: T) => void }): ReactNode {
  return (
    <div className="inspector-tabs" role="tablist">
      {props.tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={t.id === props.value}
          aria-label={t.label}
          title={t.warning ? `${t.label}: ${t.warning}` : t.label}
          className={`tab-button${t.id === props.value ? ' on' : ''}`}
          onClick={() => props.onChange(t.id)}
          onMouseDown={(e) => e.preventDefault() /* keep keyboard focus where it was */}
        >
          <span className="tab-icon">
            <Glyph name={t.icon} size={18} />
            {!!t.count && <span className="tab-badge">{t.count}</span>}
            {t.warning && <span className="tool-dot tab-warning" />}
          </span>
          <span className="tab-label">{t.label}</span>
          {!!t.count && <span className="tab-badge tab-badge-end">{t.count}</span>}
        </button>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- entry

/**
 * The Autotype tab, read-only (CR-054): on or off, the sequence (the entry's own or the one it inherits), the windows.
 * `brief` (a version in the history): only what differs from the usual.
 */
function ReadAutoType({ entry, draft, brief }: { entry: K.Entry; draft: K.EntryDraft; brief?: boolean }): ReactNode {
  const sequence = brief ? draft.autoTypeSeq : draft.autoTypeSeq || inheritedSequence(entry)
  return (
    <>
      {(!brief || !draft.autoType) && <ReadField label={t('group.autotype')} value={draft.autoType ? t('group.enabled') : t('group.disabled')} copy={false} />}
      {draft.autoType && sequence && <ReadField label={t('autotype.sequence')} value={sequence} monospace copy={false} />}
      {draft.autoType && <ReadWindows windows={draft.windows} />}
    </>
  )
}

/**
 * The inspector's width from which Notes and the dates get their own column (CR-055): wider than the fields' 760 px
 * and the body's padding. The tab's content then shrinks to 60 % and the column takes 40 %.
 */
const SIDE_COLUMN_FROM = 760 + 28

/** The width of an element, followed as it changes. */
function useWidth(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

type EntryTab = 'general' | 'custom' | 'autotype' | 'passkey' | 'ssh' | 'files' | 'history'

/** The tab last chosen: another entry opens on it too, for the session. */
let lastEntryTab: EntryTab = 'general'

function EntryInspector({ entry, draft }: { entry: K.Entry; draft: K.EntryDraft | null }): ReactNode {
  const [chosen, setChosen] = useState<EntryTab>(() => lastEntryTab)
  const setTab = (tab: EntryTab): void => {
    lastEntryTab = tab
    setChosen(tab)
  }
  const ssh = useStore((s) => s.settings.sshAgent)
  const editing = !!draft
  const d = draft ?? K.entryDraft(entry)
  const passkey = draftPasskey(d.custom)
  // While editing, the tab stays after Remove until Done, so the change can be seen.
  const passkeyTab = !!passkey || (editing && !!draftPasskey(K.customFields(entry)))
  // A tab this entry doesn't have shows General; the choice stays for the next entry.
  const tab = (chosen === 'ssh' && !ssh) || (chosen === 'passkey' && !passkeyTab) ? 'general' : chosen
  const set = (p: Partial<K.EntryDraft>): void => updateDraft<K.EntryDraft>(p)
  const group = entry.parentGroup
  const totp = readTotp(d.custom)
  // The additional URLs and the fields of a one-time password appear in General. One that cannot be read stays here as it is.
  // While editing, a field typed in Custom stays there: only those General already handles are left out.
  const handled = usedTotpFields(editing && d.totpText === undefined ? K.customFields(entry) : d.custom)
  const db = useStore((s) => s.db)
  const rev = useStore((s) => s.rev)
  const selectTitle = useStore((s) => s.draft?.kind === 'entry' && !!s.draft.selectTitle)
  const layout = useMemo(() => {
    const template = db && templateOf(db, entry)
    return template ? templateLayout(template) : []
  }, [db, entry, rev])
  const noMeta = hidesMeta(entry)
  const isMeta = (f: K.CustomField): boolean => noMeta && !f.typed && K.isMetaField(f.key)
  const shownHere = (f: K.CustomField): boolean => !f.url && !handled.has(f.key) && !isMeta(f) && !isPasskeyField(f.key)
  const totpProblem = K.invalidTotp(d) ? t('inspector.totpInvalid') : undefined
  const windowsProblem = windowsBlocked(d.windows)
  const arranged = arrangeFields(layout, d.custom, shownHere)
  // The field just added starts with its name being edited.
  const [justAdded, setJustAdded] = useState<number | null>(null)
  if (!editing && justAdded !== null) setJustAdded(null)
  const fieldNames = useMemo(() => (editing && db ? fieldNamesInUse(db) : []), [editing, db, rev])
  // Under the list and wide enough (CR-055): Notes and the dates go to a column of their own, whatever the tab.
  const atBottom = useStore((s) => s.settings.inspectorPosition === 'bottom')
  const [bodyRef, bodyWidth] = useWidth()
  const side = atBottom && bodyWidth >= SIDE_COLUMN_FROM
  const notesField = editing ? (
    <NotesEdit value={d.notes} monospace={d.notesMonospace} onChange={set} />
  ) : (
    <ReadField label={t('notes')} value={d.notes} monospace={d.notesMonospace} multiline onPreview={() => previewNotes(d.title, d.notes, d.notesMonospace)} />
  )
  const audit = (
    <div className="meta-grid">
      <span>{t('created')}</span>
      <span>{fmt(entry.times.creationTime)}</span>
      <span>{t('modified')}</span>
      <span>{fmt(entry.times.lastModTime)}</span>
      <span>{t('uuid')}</span>
      <span className="monospace selectable uuid" title={K.formatUuid(entry.uuid)}>
        {K.formatUuid(entry.uuid)}
      </span>
    </div>
  )

  return (
    <>
      <Header
        icon={d.icon}
        customIcon={d.customIcon}
        title={d.title}
        subtitle={group ? groupPath(group) : ''}
        editing={editing}
        iconUrl={d.url}
        onIcon={(icon, customIcon) => set({ icon, customIcon })}
        blocked={totpProblem ?? windowsProblem}
      />
      <Tabs<EntryTab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'general', label: t('general'), icon: 'id-card', warning: totpProblem },
          { id: 'custom', label: t('inspector.custom'), icon: 'custom-fields', count: d.custom.filter(shownHere).length },
          { id: 'autotype', label: t('group.autotype'), icon: 'keyboard', warning: windowsProblem },
          ...(passkeyTab ? [{ id: 'passkey' as const, label: t('passkey.title'), icon: 'passkey' as const }] : []),
          ...(ssh ? [{ id: 'ssh' as const, label: t('ssh.tab'), icon: 'terminal' as const }] : []),
          { id: 'files', label: t('files'), icon: 'paperclip', count: d.attachments.length },
          { id: 'history', label: t('history'), icon: 'recent', count: entry.history.length }
        ]}
      />
      <div className={`inspector-body${side ? ' with-side' : ''}`} ref={bodyRef}>
        <div className="inspector-main">
        {tab === 'general' &&
          (editing ? (
            <>
              <EditField label={t('title')} value={d.title} onChange={(title) => set({ title })} autoFocus select={selectTitle} />
              <EditField label={t('username')} value={d.username} onChange={(username) => set({ username })} />
              <PasswordEdit value={d.password} onChange={(password) => set({ password })} />
              <TotpEdit draft={d} />
              <EditField label={t('history.url')} value={d.url} onChange={(url) => set({ url })} placeholder="https://" />
              <UrlsEdit draft={d} />
              <TagsEdit tags={d.tags} onChange={(tags) => set({ tags })} />
              <ExpiryEdit expires={d.expires} expiryTime={d.expiryTime} onChange={set} />
              {!side && notesField}
            </>
          ) : (
            <>
              <ReadField label={t('username')} value={d.username} />
              <ReadField label={t('password')} value={d.password} secret />
              {totp && <TotpField entry={entry} totp={totp} />}
              {d.tags.length > 0 && (
                <div className="field">
                  <div className="field-label">{t('tags')}</div>
                  <div className="tags">
                    {d.tags.map((t) => (
                      <span key={t} className="tag">
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <ReadField label={t('history.url')} value={d.url} link />
              <ReadUrls fields={d.custom} link />
              {d.expires && (
                <div className="field">
                  <div className="field-label">{t('expires')}</div>
                  <div className={`field-value${K.isExpired(entry) ? ' expired-text' : ''}`}>{fmt(d.expiryTime)}</div>
                </div>
              )}
              {!side && notesField}
              {!side && audit}
            </>
          ))}

        {tab === 'autotype' &&
          (editing ? (
            <>
              <div className="field">
                <label className="checkbox">
                  <input type="checkbox" checked={d.autoType} onChange={(e) => set({ autoType: e.target.checked })} />
                  {t('group.autotype')}
                </label>
              </div>
              {d.autoType && <SequenceEdit label={t('autotype.sequence')} value={d.autoTypeSeq} inherited={inheritedSequence(entry)} custom={d.custom.filter((f) => !isMeta(f))} onChange={(autoTypeSeq) => set({ autoTypeSeq })} />}
              {d.autoType && (
                <WindowsEdit windows={d.windows} sequence={d.autoTypeSeq || inheritedSequence(entry)} custom={d.custom.filter((f) => !isMeta(f))} onChange={(windows) => set({ windows })} />
              )}
            </>
          ) : (
            <ReadAutoType entry={entry} draft={d} />
          ))}

        {tab === 'passkey' &&
          (passkey ? (
            <PasskeyFields
              info={passkey}
              onRemove={editing ? () => set({ custom: d.custom.filter((f) => !isPasskeyField(f.key)), tags: d.tags.filter((x) => x !== PASSKEY_TAG) }) : undefined}
            />
          ) : (
            <div className="empty-note">{t('passkey.removed')}</div>
          ))}

        {tab === 'files' && (
          <div className="list">
            {d.attachments.length === 0 && <div className="empty-note">{t('inspector.noFiles')}</div>}
            {d.attachments.map((a) => (
              <div key={a.name} className="list-row" onDoubleClick={editing ? undefined : () => previewAttachment(a.name, a.data)}>
                <span className="list-main">{a.name}</span>
                <span className="list-dim">{formatSize(a.data.byteLength)}</span>
                {editing ? (
                  <IconButton glyph="minus" title={t('remove')} onClick={() => set({ attachments: d.attachments.filter((x) => x !== a) })} />
                ) : (
                  <>
                    <IconButton glyph="eye" title={t('file.preview')} onClick={() => previewAttachment(a.name, a.data)} />
                    {isExecutable(a.name) ? (
                      <button className="icon-button" disabled title={t('file.refused')} aria-label={t('file.refused')}>
                        <Glyph name="export" size={14} />
                      </button>
                    ) : (
                      <IconButton glyph="export" title={t('file.openTip')} onClick={() => openAttachment(a.name, a.data)} />
                    )}
                    <IconButton glyph="download" title={t('inspector.saveFile')} onClick={() => void api.saveAttachment(a.name, a.data).then((ok) => ok && showToast(t('toast.attachment')))} />
                  </>
                )}
              </div>
            ))}
            {editing && (
              <button
                className="button add-row"
                onClick={async () => {
                  const f = await api.openAttachmentDialog()
                  if (!f) return
                  set({ attachments: K.withAttachments(d.attachments, [f]) })
                }}
              >
                <Glyph name="plus" size={12} /> {t('inspector.addFile')}
              </button>
            )}
          </div>
        )}

        {tab === 'custom' && (
          <div className="list">
            {editing ? <ColorsEdit fgColor={d.fgColor} bgColor={d.bgColor} onChange={set} /> : <ReadColors fgColor={d.fgColor} bgColor={d.bgColor} />}
            {!d.custom.some(shownHere) && !editing && <div className="empty-note">{t('inspector.noCustom')}</div>}
            {arranged.map((item) => {
              if ('divider' in item) return <div key={`divider-${item.divider}`} className="custom-divider">{item.divider}</div>
              const { index: i, label } = item
              const f = d.custom[i]
              if (!editing) return <ReadField key={f.key} label={label ?? f.key} value={f.value} secret={f.protected} multiline={f.value.includes('\n')} />
              return (
                <CustomFieldEdit
                  key={i}
                  field={f}
                  fixedLabel={label}
                  others={d.custom.filter((_, j) => j !== i).map((x) => x.key)}
                  editName={i === justAdded}
                  onChange={(p) => set({ custom: d.custom.map((x, j) => (j === i ? { ...x, ...p } : x)) })}
                  onRemove={() => {
                    // Asked in a dialog first: the draft is read again, it may be another entry's by then.
                    const now = useStore.getState().draft
                    if (now?.kind !== 'entry' || now.id !== entry.uuid.id) return
                    setJustAdded(null)
                    set({ custom: now.data.custom.filter((_, j) => j !== i) })
                  }}
                />
              )
            })}
            {editing && (
              <>
                <button
                  className="button add-row"
                  onClick={() => {
                    setJustAdded(d.custom.length)
                    set({ custom: [...d.custom, { key: nextFieldName(t('field.newName'), d.custom.map((x) => x.key)), value: '', protected: false, typed: true }] })
                  }}
                >
                  <Glyph name="plus" size={12} /> {t('inspector.addField')}
                </button>
                <FieldNamesList names={fieldNames.filter((n) => !d.custom.some((x) => x.key === n))} />
              </>
            )}
          </div>
        )}

        {tab === 'ssh' && <SshTab entry={entry} draft={d} editing={editing} />}

        {tab === 'history' && <HistoryTab entry={entry} editing={editing} />}
        </div>
        {side && (
          <aside className="inspector-side">
            {notesField}
            {audit}
          </aside>
        )}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- history

/** What differs between a version and the one after it, for the history list. */
function changedFields(version: K.Entry, next: K.Entry): string {
  const labels: [string, string][] = [
    ['Title', t('history.title')],
    ['UserName', t('history.username')],
    ['Password', t('history.password')],
    ['URL', t('history.url')],
    ['Notes', t('history.notes')]
  ]
  const changed = labels.filter(([k]) => K.fieldText(version, k) !== K.fieldText(next, k)).map(([, label]) => label)
  const urlsOf = (e: K.Entry): string => JSON.stringify(K.customFields(e).filter((f) => isUrlField(f.key)))
  if (urlsOf(version) !== urlsOf(next)) changed.push(t('history.urls'))
  const totpOf = (e: K.Entry): string => JSON.stringify(K.customFields(e).filter((f) => isTotpField(f.key)))
  if (totpOf(version) !== totpOf(next)) changed.push(t('history.totp'))
  const passkeyOf = (e: K.Entry): string => JSON.stringify(K.customFields(e).filter((f) => isPasskeyField(f.key)))
  if (passkeyOf(version) !== passkeyOf(next)) changed.push(t('history.passkey'))
  const autoTypeOf = (e: K.Entry): string => JSON.stringify([e.autoType.enabled, e.autoType.defaultSequence || '', K.associations(e)])
  if (autoTypeOf(version) !== autoTypeOf(next)) changed.push(t('history.autotype'))
  if (version.binaries.size !== next.binaries.size) changed.push(t('history.files'))
  if ((version.fgColor ?? '') !== (next.fgColor ?? '') || (version.bgColor ?? '') !== (next.bgColor ?? '')) changed.push(t('history.colors'))
  return changed.length ? t('history.changed', { list: changed.join(', ') }) : t('history.other')
}

function HistoryTab({ entry, editing }: { entry: K.Entry; editing: boolean }): ReactNode {
  const icons = useCustomIcons()
  /** Index into entry.history of the version being viewed. */
  const [selected, setSelected] = useState<number | null>(null)
  const [confirming, setConfirming] = useState(false)
  const version = selected !== null ? entry.history[selected] : undefined

  if (!version) {
    if (entry.history.length === 0) return <div className="empty-note">{t('history.none')}</div>
    // Newest first. Each row says what the following edit changed.
    return (
      <div className="list">
        {entry.history
          .map((h, i) => ({ h, i }))
          .reverse()
          .map(({ h, i }) => (
            <button key={i} className="list-row history-row" onClick={() => setSelected(i)}>
              <ItemIcon icons={icons} n={h.icon ?? 0} custom={h.customIcon?.id} />
              <span className="list-main">
                <span className="history-date">{fmt(h.times.lastModTime)}</span>
                <span className="list-dim">{changedFields(h, entry.history[i + 1] ?? entry)}</span>
              </span>
              <Glyph name="chevron" size={10} />
            </button>
          ))}
      </div>
    )
  }

  const v = K.entryDraft(version)
  return (
    <div className="history-version">
      <div className="history-bar">
        <button className="button" onClick={() => (setSelected(null), setConfirming(false))}>
          ‹ {t('history.all')}
        </button>
        <span className="list-dim">{fmt(version.times.lastModTime)}</span>
      </div>
      <ReadField label={t('title')} value={v.title} />
      <ReadField label={t('username')} value={v.username} />
      <ReadField label={t('password')} value={v.password} secret />
      <ReadField label={t('history.url')} value={v.url} />
      <ReadUrls fields={v.custom} />
      <ReadAutoType entry={entry} draft={v} brief />
      <ReadField label={t('notes')} value={v.notes} monospace={v.notesMonospace} multiline />
      {draftPasskey(v.custom) && <ReadField label={t('passkey.title')} value={draftPasskey(v.custom)!.relyingParty} />}
      {v.custom.filter((f) => !f.url && !isPasskeyField(f.key) && !(hidesMeta(version) && K.isMetaField(f.key))).map((f) => (
        <ReadField key={f.key} label={f.key} value={f.value} secret={f.protected || isTotpField(f.key)} />
      ))}
      {v.attachments.length > 0 && (
        <div className="field">
          <div className="field-label">{t('files')}</div>
          <div className="field-value">{v.attachments.map((a) => a.name).join(', ')}</div>
        </div>
      )}
      {confirming ? (
        <div className="confirm-bar">
          <span>{t('history.confirm')}</span>
          <button className="button" onClick={() => setConfirming(false)}>
            {t('cancel')}
          </button>
          <button
            className="button danger"
            onClick={() => {
              deleteVersion(entry, selected!)
              setSelected(null)
              setConfirming(false)
            }}
          >
            {t('delete')}
          </button>
        </div>
      ) : (
        <div className="history-actions">
          <button
            className="button primary"
            disabled={editing}
            title={editing ? t('history.finishFirst') : t('history.kept')}
            onClick={() => {
              restoreVersion(entry, selected!)
              setSelected(null)
            }}
          >
            {t('history.restore')}
          </button>
          <button className="button" disabled={editing} onClick={() => setConfirming(true)}>
            {t('delete')}
          </button>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- group

type Tri = boolean | null
const triLabel = (v: Tri): string => (v === null ? t('group.inherit') : v ? t('group.enabled') : t('group.disabled'))

function TriSelect(props: { label: string; value: Tri; onChange: (v: Tri) => void }): ReactNode {
  return (
    <label className="field">
      <div className="field-label">{props.label}</div>
      <select value={String(props.value)} onChange={(e) => props.onChange(e.target.value === 'null' ? null : e.target.value === 'true')}>
        <option value="null">{t('group.inherit')}</option>
        <option value="true">{t('group.enabled')}</option>
        <option value="false">{t('group.disabled')}</option>
      </select>
    </label>
  )
}

function GroupInspector({ db, group, draft }: { db: K.Kdbx; group: K.Group; draft: K.GroupDraft | null }): ReactNode {
  const editing = !!draft
  const d = draft ?? K.groupDraft(group)
  const set = (p: Partial<K.GroupDraft>): void => updateDraft<K.GroupDraft>(p)
  const isBin = group === K.recycleBin(db)
  const allEntries = [...group.allEntries()].length

  return (
    <>
      <Header
        icon={isBin ? 43 : d.icon}
        customIcon={d.customIcon}
        title={d.name}
        subtitle={group.parentGroup ? groupPath(group.parentGroup) : t('group.root')}
        editing={editing}
        onIcon={(icon, customIcon) => set({ icon, customIcon })}
      />
      <div className="inspector-body">
        {editing ? (
          <>
            <EditField label={t('name')} value={d.name} onChange={(name) => set({ name })} autoFocus />
            <ExpiryEdit expires={d.expires} expiryTime={d.expiryTime} onChange={set} />
            <TriSelect label={t('group.autotype')} value={d.enableAutoType} onChange={(enableAutoType) => set({ enableAutoType })} />
            <SequenceEdit label={t('group.sequence')} value={d.defaultAutoTypeSeq} inherited={DEFAULT_SEQUENCE} onChange={(defaultAutoTypeSeq) => set({ defaultAutoTypeSeq })} />
            <TriSelect label={t('group.search')} value={d.enableSearching} onChange={(enableSearching) => set({ enableSearching })} />
            <NotesEdit value={d.notes} monospace={d.notesMonospace} onChange={set} />
          </>
        ) : (
          <>
            <div className="stats">
              <div>
                <strong>{group.entries.length}</strong>
                <span>{t('group.entriesHere')}</span>
              </div>
              <div>
                <strong>{group.groups.length}</strong>
                <span>{t('group.subgroups')}</span>
              </div>
              <div>
                <strong>{allEntries}</strong>
                <span>{t('group.entriesTotal')}</span>
              </div>
            </div>
            {d.expires && (
              <div className="field">
                <div className="field-label">{t('expires')}</div>
                <div className={`field-value${K.isExpired(group) ? ' expired-text' : ''}`}>{fmt(d.expiryTime)}</div>
              </div>
            )}
            <div className="field">
              <div className="field-label">{t('group.autotype')}</div>
              <div className="field-value">{triLabel(d.enableAutoType)}</div>
            </div>
            {d.defaultAutoTypeSeq && <ReadField label={t('group.sequence')} value={d.defaultAutoTypeSeq} copy={false} />}
            <div className="field">
              <div className="field-label">{t('group.search')}</div>
              <div className="field-value">{triLabel(d.enableSearching)}</div>
            </div>
            <ReadField label={t('notes')} value={d.notes} monospace={d.notesMonospace} multiline copy={false} onPreview={() => previewNotes(d.name, d.notes, d.notesMonospace)} />
            <div className="meta-grid">
              <span>{t('created')}</span>
              <span>{fmt(group.times.creationTime)}</span>
              <span>{t('modified')}</span>
              <span>{fmt(group.times.lastModTime)}</span>
              <span>{t('uuid')}</span>
              <span className="monospace selectable uuid" title={K.formatUuid(group.uuid)}>{K.formatUuid(group.uuid)}</span>
            </div>
          </>
        )}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- several items

function MultiInspector({ db, multi }: { db: K.Kdbx; multi: Multi }): ReactNode {
  const permanent = K.itemsOf(db, multi.kind, multi.ids).every((item) => K.deletesPermanently(db, item))
  const run = (action: () => void) => () => {
    setFocus(multi.kind)
    action()
  }
  return (
    <aside className="inspector">
      <div className="inspector-many">
        <strong>{t(multi.kind === 'entry' ? 'many.entries' : 'many.groups', { n: multi.ids.length })}</strong>
        {multi.kind === 'entry' && (
          <button className="button" onClick={run(copyItem)}>
            {t('many.copy')}
          </button>
        )}
        <button className="button" onClick={run(requestDelete)}>
          {permanent ? t('deleteMore') : t('menu.moveToBin')}
        </button>
      </div>
    </aside>
  )
}

// ---------------------------------------------------------------- container

export function Inspector(): ReactNode {
  const { db, rev, focus, multi, selectedEntryId, selectedGroupId, draft, search } = useStore()
  void rev
  if (!db) return null
  if (multi && (multi.kind === focus || multi.kind === 'group')) return <MultiInspector db={db} multi={multi} />
  const entry = focus === 'entry' ? K.findEntry(db, selectedEntryId) : undefined
  const group = !entry && !search ? K.findGroup(db, selectedGroupId) : undefined
  const entryDraft = (draft?.kind === 'entry' && entry && draft.id === entry.uuid.id ? draft.data : null) as K.EntryDraft | null
  const groupDraft = (draft?.kind === 'group' && group && draft.id === group.uuid.id ? draft.data : null) as K.GroupDraft | null

  return (
    <EntryDropZone entryId={entry?.uuid.id ?? null} className={`inspector${draft ? ' editing' : ''}`}>
      {entry ? (
        <EntryInspector key={entry.uuid.id} entry={entry} draft={entryDraft} />
      ) : group ? (
        <GroupInspector key={group.uuid.id} db={db} group={group} draft={groupDraft} />
      ) : (
        <div className="inspector-empty">{t('inspector.none')}</div>
      )}
    </EntryDropZone>
  )
}

/** The inspector: files dropped on it are attached to the entry it shows (CR-051). */
function EntryDropZone({ entryId, className, children }: { entryId: string | null; className: string; children: ReactNode }): ReactNode {
  const drop = useFileDrop((dt) => {
    if (!entryId) return
    void readDropped(dt).then(({ files, folders }) => attachFiles(entryId, files, folders))
  })
  return (
    <aside className={`${className}${drop.over && entryId ? ' file-over' : ''}`} {...(entryId ? drop.handlers : {})}>
      {children}
    </aside>
  )
}

export type { Draft }
