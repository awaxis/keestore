import { isExecutable } from '@shared/attachments'
import type { ContextMenuItem } from '@shared/api'
import { formatDate, formatDecimal, t } from '@shared/i18n'
import type { BrowserSite, ChangedPart, CustomFieldView, CustomIconView, EntryView, GroupDetails, PathItem, TextView } from '@shared/engine'
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { DEFAULT_SEQUENCE } from '../kdbx/autotype'
import * as K from '../kdbx/database'
import { EXPIRY_CHOICES, expiryIn, type ExpiryUnit } from '../kdbx/expiry'
import { hasReference, referenceByUuid } from '../kdbx/fieldRefs'
import { RefButton, RefPreview } from './FieldReference'
import { droppedPasskeys, readDropped, useFileDrop } from '../fileDrop'
import { attachFiles, exportPasskey, importPasskeys, beginEdit, cancelEdit, commitDraft, copyFromVault, copyItem, copyValue, deleteVersion, noteUsed, requestDelete, restoreVersion, openAttachment, previewAttachment, previewNotes, setFocus, shareItems, showGroup, showInGroup, showToast, updateDraft, useStore, type Draft, type Multi } from '../store'
import { collapsePath, PATH_SEPARATOR } from '../kdbx/groupPath'
import { arrangeFields } from '../kdbx/templates'
import { isTotpField, usedTotpFields } from '../kdbx/totp'
import { draftPasskey, isPasskeyField, PASSKEY_TAG } from '../kdbx/passkey'
import { isUrlField } from '../kdbx/urls'
import { Glyph, ItemIcon, type GlyphName } from './Icons'
import { attachmentBytes, entryRequest, groupRequest, revealField, useCustomIcons, useVault, useVaultState } from '../vaultLink'
import { CustomFieldEdit, FieldNamesList } from './CustomFieldEdit'
import { nextFieldName } from '../kdbx/fieldNames'
import { ColorsEdit, ReadColors } from './EntryColors'
import { NotesEdit, NotesPreviewButton, NotesText } from './Notes'
import { SequenceEdit } from './SequenceEdit'
import { ReadWindows, WindowsEdit, windowsBlocked } from './WindowsEdit'
import { SshTab } from './SshKey'
import { TagsEdit } from './TagsEdit'
import { TotpEdit, TotpField } from './TotpFields'
import { useShareExclude, GroupShareExclude } from './ShareExclude'
import { SHARE_EXCLUDE_TOTP } from '@shared/share'
import { UrlInput, UrlsEdit } from './UrlFields'
import { BrowserLine, BrowserTab } from './BrowserTab'

const api = window.keestore
/** The share viewer in a browser (pro): read only, without Auto-Type, history or editing. */
const inViewer = api.platform === 'web'
const fmt = (d: Date | number | undefined | null): string => (d ? formatDate(typeof d === 'number' ? new Date(d) : d) : '—')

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

function IconButton(props: { glyph: Parameters<typeof Glyph>[0]['name']; title: string; onClick: () => void; remove?: boolean }): ReactNode {
  return (
    <button className={`icon-button${props.remove ? ' remove' : ''}`} title={props.title} aria-label={props.title} onClick={props.onClick}>
      <Glyph name={props.glyph} size={14} />
    </button>
  )
}

/**
 * A hidden value (a secret the vault kept): `show` asks the vault for it when the user shows or previews it, `copy`
 * has the main process copy it from the vault, without it coming to this page (CR-057 part 3).
 */
export interface HiddenValue {
  show: () => Promise<string | null>
  copy: (label: string) => Promise<void>
}

/** A field of an entry or of one of its versions, as a hidden value. */
const hiddenValue = (doc: string, entry: string, field: string, version: number | null = null): HiddenValue => ({
  show: () => revealField(doc, entry, field, version),
  copy: async (label) => {
    if (await copyFromVault(doc, entry, field, version)) showToast(t('field.copied', { label }))
  }
})

/** By a field's label: the entry its value comes from (CR-068), which a click shows; or that its reference finds none. */
function RefMark({ from }: { from: NonNullable<TextView['ref']> }): ReactNode {
  if (from === 'unresolved') {
    return (
      <span className="ref-mark unresolved" title={t('ref.unresolvedTip')}>
        <Glyph name="warning" size={11} /> <span className="ref-mark-text">{t('ref.unresolved')}</span>
      </span>
    )
  }
  const title = from.title || t('untitled')
  return (
    <button type="button" className="ref-mark" title={t('ref.show', { title })} onClick={() => void showInGroup(from.id)}>
      <Glyph name="reference" size={11} /> <span className="ref-mark-text">{title}</span>
    </button>
  )
}

/**
 * A read-only value with an optional copy button. A hidden value is asked for with `reveal` when the user shows or
 * previews it; copied without being shown, it never comes to the page.
 */
function ReadField(props: {
  label: string
  value: string | TextView
  secret?: boolean
  reveal?: HiddenValue
  copy?: boolean
  link?: boolean
  multiline?: boolean
  monospace?: boolean
  hideLabel?: boolean
  onPreview?: (value: string) => void
  /** By the label: the "excluded from share" mark (CR-077). */
  labelExtra?: ReactNode
  /** The reference to this field, to copy (CR-068). */
  reference?: string
}): ReactNode {
  const text: TextView = typeof props.value === 'string' ? { value: props.value, hidden: false, filled: props.value !== '' } : props.value
  /** The value while shown; for a hidden one, as the vault gave it. */
  const [revealed, setRevealed] = useState<string | null>(null)
  const { label, copy = true, link, multiline } = props
  const secret = !!props.secret || text.hidden
  const open = revealed !== null
  const shown = secret && !open ? (text.filled ? '••••••••••••' : '') : text.hidden ? (revealed ?? '') : text.value
  const get = async (): Promise<string | null> => (text.hidden ? (revealed ?? (await props.reveal?.show()) ?? null) : text.value)
  const toggle = async (): Promise<void> => {
    if (open) return setRevealed(null)
    const v = await get()
    if (v !== null) setRevealed(v)
  }
  const copyIt = async (): Promise<void> => {
    if (text.hidden && revealed === null) return void (await props.reveal?.copy(label))
    const v = await get()
    if (!v) return
    await copyValue(v, secret, t('field.copied', { label }))
    noteUsed()
  }
  const copyReference = props.reference !== undefined && text.filled && (
    <IconButton glyph="reference" title={t('ref.copy', { label })} onClick={() => void copyValue(props.reference!, false, t('ref.copied', { label }))} />
  )
  const preview = async (): Promise<void> => {
    const v = await get()
    if (v !== null) props.onPreview?.(v)
  }
  return (
    <div className={`field${props.hideLabel ? ' follows' : ''}`}>
      {!props.hideLabel && (
        <div className={`field-label${props.onPreview && text.filled ? ' with-button' : ''}`}>
          {props.labelExtra ? (
            <span className="field-label-text">
              {label}
              {props.labelExtra}
            </span>
          ) : (
            label
          )}
          {text.ref && <RefMark from={text.ref} />}
          {/* Notes: the buttons go by the label, so the text takes the whole width (CR-039). */}
          {props.onPreview && text.filled && (
            <span className="field-label-actions">
              <NotesPreviewButton onClick={() => void preview()} />
              {copy && <IconButton glyph="copy" title={t('field.copy', { label })} onClick={() => void copyIt()} />}
              {copyReference}
            </span>
          )}
        </div>
      )}
      <div className={`field-value${multiline ? ' multiline' : ''}${props.monospace ? ' code' : ''}${secret && open ? ' monospace' : ''}`}>
        <span className={`field-text${text.filled ? '' : ' placeholder'}`} data-secret={secret && open ? true : undefined}>{multiline && shown ? <NotesText text={shown} /> : shown || t('none')}</span>
        {text.filled && !props.onPreview && (
          <span className="field-actions">
            {secret && <IconButton glyph={open ? 'eye-off' : 'eye'} title={open ? t('hide') : t('show')} onClick={() => void toggle()} />}
            {link && /^https?:\/\//i.test(shown) && <IconButton glyph="link" title={t('field.open')} onClick={() => (window.open(shown), noteUsed())} />}
            {copy && <IconButton glyph="copy" title={t('field.copy', { label })} onClick={() => void copyIt()} />}
            {copyReference}
          </span>
        )}
      </div>
    </div>
  )
}

/** An entry's passkey: what it is for, never its private key. */
function PasskeyFields({ info, onRemove, entryId }: { info: { relyingParty: string; username: string; credentialId: string }; onRemove?: () => void; entryId?: string }): ReactNode {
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
          <button className="button add-row remove-passkey" onClick={() => setConfirming(true)}>
            <Glyph name="delete" size={12} /> {t('passkey.remove')}
          </button>
        ))}
      {entryId && (
        <div className="passkey-buttons">
          <button className="button" onClick={() => exportPasskey(entryId)}>
            {t('passkey.export')}
          </button>
          <button className="button" onClick={() => void importPasskeys(null, entryId)}>
            {t('passkey.import')}
          </button>
        </div>
      )}
    </div>
  )
}

/** The additional URLs, under one label. Nothing when there are none. */
function ReadUrls({ fields, link, reveal }: { fields: CustomFieldView[]; link?: boolean; reveal: (key: string) => HiddenValue }): ReactNode {
  return fields
    .filter((f) => isUrlField(f.key) && (f.hidden ? f.filled : f.value.trim()))
    .map((f, i) => <ReadField key={f.key} label={t('urls.label')} hideLabel={i > 0} value={f} reveal={reveal(f.key)} link={link} />)
}

function EditField(props: { label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean; url?: boolean; select?: boolean; labelExtra?: ReactNode; /** The entry and the field, for references (CR-068): none for a group. */ refers?: { entry: string; field: string } }): ReactNode {
  const selected = useRef(false)
  const input = useRef<HTMLInputElement | null>(null)
  const id = useId()
  const selectOnce = (el: HTMLInputElement | null): void => {
    input.current = el
    if (!el || !props.select || selected.current) return
    selected.current = true
    el.select()
  }
  return (
    <div className="field">
      {/* The tick stays out of the label: not part of the field's name. */}
      <div className="field-label">
        <label htmlFor={id}>{props.label}</label>
        {props.labelExtra}
      </div>
      <div className={`field-box${props.refers ? ' one' : ''}`}>
        {props.url ? (
          <UrlInput id={id} ref={input} value={props.value} onChange={props.onChange} />
        ) : (
          <input id={id} type="text" ref={selectOnce} value={props.value} onChange={(e) => props.onChange(e.target.value)} autoFocus={props.autoFocus} spellCheck={false} />
        )}
        {props.refers && (
          <span className="field-box-buttons">
            <RefButton target={input} {...props.refers} value={props.value} onChange={props.onChange} />
          </span>
        )}
      </div>
      {props.refers && <RefPreview {...props.refers} text={props.value} />}
    </div>
  )
}

function PasswordEdit(props: { value: string; onChange: (v: string) => void; labelExtra?: ReactNode; entry: string }): ReactNode {
  const input = useRef<HTMLInputElement>(null)
  const [revealed, setRevealed] = useState(false)
  return (
    <div className="field">
      <div className="field-label">
        {t('password')}
        {props.labelExtra}
      </div>
      <div className="field-box three">
        <input ref={input} data-secret type={revealed ? 'text' : 'password'} className="monospace" value={props.value} onChange={(e) => props.onChange(e.target.value)} spellCheck={false} autoComplete="off" />
        <span className="field-box-buttons">
          <IconButton glyph={revealed ? 'eye-off' : 'eye'} title={revealed ? t('hide') : t('show')} onClick={() => setRevealed(!revealed)} />
          <IconButton glyph="dice" title={t('field.generate')} onClick={() => useStore.setState({ modal: { type: 'generator', onUse: props.onChange } })} />
          <RefButton target={input} entry={props.entry} field="Password" value={props.value} onChange={props.onChange} replace />
        </span>
      </div>
      <RefPreview entry={props.entry} field="Password" text={props.value} hidden />
      {/* A reference's own text says nothing of the password it brings. */}
      {!hasReference(props.value) && <StrengthMeter password={props.value} />}
    </div>
  )
}

/** `bits`: when it is known how the password was made, rather than guessed from its characters. */
export function StrengthMeter({ password, bits: known }: { password: string; bits?: number }): ReactNode {
  const bits = known ?? K.passwordEntropy(password)
  const level = bits >= 100 ? 4 : bits >= 75 ? 3 : bits >= K.WEAK_BITS ? 2 : bits > 0 ? 1 : 0
  return (
    <div className="strength" title={t('key.strength', { n: bits })}>
      <div className={`strength-bar level-${level}`} style={{ width: `${Math.min(100, bits)}%` }} />
    </div>
  )
}

const EXPIRY_LABEL = { days: 'expiry.days', weeks: 'expiry.weeks', months: 'expiry.months', years: 'expiry.years' } as const

function ExpiryEdit(props: { expires: boolean; expiryTime: Date | null; onChange: (p: { expires: boolean; expiryTime: Date | null }) => void }): ReactNode {
  // Each choice with its date (CR-095).
  const choose = async (): Promise<void> => {
    const now = new Date()
    const items = EXPIRY_CHOICES.flatMap(([unit, counts], i): ContextMenuItem[] => [
      ...(i ? [{ type: 'separator' } as const] : []),
      ...counts.map((n) => ({ id: `${unit} ${n}`, label: `${t(EXPIRY_LABEL[unit], { n })}  —  ${formatDate(expiryIn(unit, n, now))}` }))
    ])
    const [unit, n] = (await api.showContextMenu(items))?.split(' ') ?? []
    if (unit) props.onChange({ expires: true, expiryTime: expiryIn(unit as ExpiryUnit, Number(n)) })
  }
  return (
    <div className="field">
      <div className="expiry-head">
        <label className="checkbox">
          <input type="checkbox" checked={props.expires} onChange={(e) => props.onChange({ expires: e.target.checked, expiryTime: props.expiryTime ?? new Date(toLocalInput(null)) })} />
          {t('expires')}
        </label>
        {props.expires && <IconButton glyph="calendar" title={t('expiry.choose')} onClick={() => void choose()} />}
      </div>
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
function GroupPath({ groups, clickable }: { groups: PathItem[]; clickable: boolean }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState(false)
  const down = useRef<{ x: number; y: number } | null>(null)
  const key = groups.map((g) => g.id).join('/')
  const full = groups.map((g) => g.name).join(PATH_SEPARATOR)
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
        <span key={g ? g.id : 'more'} className="group-path-part">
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
                showGroup(g.id)
              }}
            >
              {g.name}
            </button>
          ) : (
            <span>{g.name}</span>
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
  subtitle: string | PathItem[]
  editing: boolean
  onIcon?: (n: number, customIcon: string | null) => void
  /** Where Load from URL finds the icon. Entries only. */
  iconUrl?: string
  /** Why the edit cannot be applied yet. */
  blocked?: string
  /** Share… (CR-072): absent where it can't be shared (the recycle bin). */
  onShare?: () => void
}): ReactNode {
  const saved = useCustomIcons()
  // An icon of a set just chosen: the database gets it when the edit ends (CR-091).
  const offered = useVault<CustomIconView | null>(props.editing && props.customIcon && saved && !saved.has(props.customIcon) ? { action: 'offeredIcon', id: props.customIcon } : null)
  const icons = offered ? new Map([[offered.id, offered.data]]) : saved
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
          <>
          {props.onShare && !readOnly && (
            <button className="icon-button header-share" title={t('menu.share')} aria-label={t('menu.share')} onClick={props.onShare}>
              <Glyph name="share" size={16} />
            </button>
          )}
          {!inViewer && (
            <button
              className="icon-button header-edit"
              onClick={() => void beginEdit()}
              disabled={readOnly}
              title={readOnly ? t('db.readOnly') : `${t('edit')} (${api.platform === 'darwin' ? '⌘' : 'Ctrl+'}E)`}
              aria-label={t('edit')}
            >
              <Glyph name="edit" size={16} />
            </button>
          )}
          </>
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
function ReadAutoType(props: { autoType: boolean; sequence: string; windows: K.WindowAssociation[]; brief?: boolean }): ReactNode {
  const { autoType, sequence, windows, brief } = props
  return (
    <>
      {(!brief || !autoType) && <ReadField label={t('group.autotype')} value={autoType ? t('group.enabled') : t('group.disabled')} copy={false} />}
      {autoType && sequence && <ReadField label={t('autotype.sequence')} value={sequence} monospace copy={false} />}
      {autoType && <ReadWindows windows={windows} />}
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
  // Measured before the first paint, so Notes don't show below first and then move to the side column.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

type EntryTab = 'general' | 'custom' | 'autotype' | 'passkey' | 'browser' | 'ssh' | 'files' | 'history'

/** The tab last chosen: another entry opens on it too, for the session. */
let lastEntryTab: EntryTab = 'general'

/** A field of the entry shown: its view, an additional URL marked as such (as in a draft). */
type ShownField = CustomFieldView & { url?: true; typed?: true }

/**
 * An entry, as the vault shows it (`v`), or being edited (`draft`, held in the window while editing). Hidden values
 * are asked of the vault when the user shows or copies them.
 */
function EntryInspector({ doc, v, draft }: { doc: string; v: EntryView; draft: K.EntryDraft | null }): ReactNode {
  const [chosen, setChosen] = useState<EntryTab>(() => lastEntryTab)
  const setTab = (tab: EntryTab): void => {
    lastEntryTab = tab
    setChosen(tab)
  }
  const ssh = useStore((s) => s.settings.sshAgent)
  // The browser extension's access to this entry (CR-070): with browser integration on.
  const browser = useStore((s) => s.settings.browserIntegration)
  const decisions = useStore((s) => s.settings.browserDecisions)
  const sites = useVault<BrowserSite[]>(browser ? { action: 'browserSites', doc, entry: v.id, decisions } : null, v.modified) ?? []
  const editing = !!draft
  const reveal = (field: string): HiddenValue => hiddenValue(doc, v.id, field)
  const passkey = draft ? draftPasskey(draft.custom) : v.passkey
  // While editing, the tab stays after Remove until Done, so the change can be seen.
  const passkeyTab = !!passkey || (editing && !!v.passkey)
  // A tab this entry doesn't have shows General; the choice stays for the next entry.
  const tab =
    (chosen === 'ssh' && !ssh) || (chosen === 'passkey' && !passkeyTab) || (chosen === 'browser' && !browser) || (inViewer && (chosen === 'autotype' || chosen === 'history')) ? 'general' : chosen
  const set = (p: Partial<K.EntryDraft>): void => updateDraft<K.EntryDraft>(p)
  // CR-077: the "exclude from share" ticks (editing) and marks (view mode); none in the viewer.
  const exclusion = useShareExclude(v, draft)
  const exclude = (kind: 'fields' | 'files', name: string): ReactNode => (inViewer ? null : exclusion.extra(kind, name))
  const readFields = useMemo<ShownField[]>(() => v.custom.map((f) => (isUrlField(f.key) ? { ...f, url: true } : f)), [v])
  const fields: (K.CustomField | ShownField)[] = draft ? draft.custom : readFields
  // The additional URLs and the fields of a one-time password appear in General. One that cannot be read stays here as it is.
  // While editing, a field typed in Custom stays there: only those General already handles are left out.
  const handled = !draft || draft.totpText === undefined ? new Set(v.totpFields) : usedTotpFields(draft.custom)
  // A new entry's title is selected, so typing replaces it.
  const selectTitle = useStore((s) => s.draft?.kind === 'entry' && !!s.draft.fresh)
  const isMeta = (f: { key: string; typed?: true }): boolean => v.hidesMeta && !f.typed && K.isMetaField(f.key)
  const shownHere = (f: { key: string; url?: true; typed?: true }): boolean => !f.url && !handled.has(f.key) && !isMeta(f) && !isPasskeyField(f.key)
  const totpProblem = draft && K.invalidTotp(draft) ? t('inspector.totpInvalid') : undefined
  const windowsProblem = windowsBlocked(draft ? draft.windows : v.windows)
  const arranged = arrangeFields(v.layout, fields, shownHere)
  // The field just added starts with its name being edited.
  const [justAdded, setJustAdded] = useState<number | null>(null)
  if (!editing && justAdded !== null) setJustAdded(null)
  const fieldNames = useVault<string[]>(editing ? { action: 'fieldNames', doc } : null) ?? []
  // Under the list and wide enough (CR-055): Notes and the dates go to a column of their own, whatever the tab.
  const atBottom = useStore((s) => s.settings.inspectorPosition === 'bottom')
  const [bodyRef, bodyWidth] = useWidth()
  const side = atBottom && bodyWidth >= SIDE_COLUMN_FROM
  /** None from the recycle bin, where it would not be found, nor from a share, for another database. */
  const reference = (field: string): string | undefined => (inViewer || v.inRecycleBin ? undefined : referenceByUuid(v.uuid, field))
  const notesField = draft ? (
    <NotesEdit value={draft.notes} monospace={draft.notesMonospace} onChange={set} labelExtra={exclude('fields', 'Notes')} entry={v.id} />
  ) : (
    <ReadField
      label={t('notes')}
      value={v.notes}
      reveal={reveal('Notes')}
      labelExtra={exclude('fields', 'Notes')}
      reference={reference('Notes')}
      monospace={v.notesMonospace}
      multiline
      onPreview={(notes) => previewNotes(v.title.value, notes, v.notesMonospace)}
    />
  )
  const audit = (
    <div className="meta-grid">
      <span>{t('created')}</span>
      <span>{fmt(v.created)}</span>
      <span>{t('modified')}</span>
      <span>{fmt(v.modified)}</span>
      <span>{t('uuid')}</span>
      <span className="monospace selectable uuid" title={v.uuid}>
        {v.uuid}
      </span>
    </div>
  )
  const withData = (name: string, then: (data: ArrayBuffer) => void) => (): void =>
    void attachmentBytes(doc, v.id, name).then((data) => data && then(data))
  // An attachment row: a click selects it, Space previews it.
  const [fileChosen, setFileChosen] = useState<string | null>(null)
  const fileRow = (name: string, preview: () => void) => ({
    className: `list-row file-row${fileChosen === name ? ' selected' : ''}`,
    tabIndex: 0,
    'aria-selected': fileChosen === name,
    onClick: (e: MouseEvent) => {
      // Its buttons do their own thing.
      if (!(e.target as HTMLElement).closest('button')) setFileChosen(name)
    },
    onFocus: () => setFileChosen(name),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== ' ' || e.target !== e.currentTarget) return
      e.preventDefault()
      preview()
    }
  })

  return (
    <>
      <Header
        icon={draft ? draft.icon : v.icon}
        customIcon={draft ? draft.customIcon : v.customIcon}
        title={draft ? draft.title : v.title.value}
        subtitle={v.path}
        editing={editing}
        iconUrl={draft ? draft.url : v.url.value}
        onIcon={(icon, customIcon) => set({ icon, customIcon })}
        blocked={totpProblem ?? windowsProblem}
        onShare={() => shareItems('entry', [v.id])}
      />
      <Tabs<EntryTab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'general', label: t('general'), icon: 'id-card', warning: totpProblem },
          { id: 'custom', label: t('inspector.custom'), icon: 'custom-fields', count: fields.filter(shownHere).length },
          ...(inViewer ? [] : [{ id: 'autotype' as const, label: t('group.autotype'), icon: 'keyboard' as const, warning: windowsProblem }]),
          ...(passkeyTab ? [{ id: 'passkey' as const, label: t('passkey.title'), icon: 'passkey' as const }] : []),
          ...(browser ? [{ id: 'browser' as const, label: t('browser.tab'), icon: 'globe' as const, count: sites.length || undefined }] : []),
          ...(ssh ? [{ id: 'ssh' as const, label: t('ssh.tab'), icon: 'terminal' as const }] : []),
          { id: 'files', label: t('files'), icon: 'paperclip', count: draft ? draft.attachments.length : v.attachments.length },
          ...(inViewer ? [] : [{ id: 'history' as const, label: t('history'), icon: 'recent' as const, count: v.history.length }])
        ]}
      />
      <div className={`inspector-body${side ? ' with-side' : ''}`} ref={bodyRef}>
        {/* Shown again from scratch after every change, so no value revealed before stays. */}
        <div className="inspector-main" key={editing ? 'editing' : v.modified}>
        {tab === 'general' &&
          (draft ? (
            <>
              <EditField label={t('title')} value={draft.title} onChange={(title) => set({ title })} autoFocus select={selectTitle} refers={{ entry: v.id, field: 'Title' }} />
              <EditField label={t('username')} value={draft.username} onChange={(username) => set({ username })} labelExtra={exclude('fields', 'UserName')} refers={{ entry: v.id, field: 'UserName' }} />
              <PasswordEdit value={draft.password} onChange={(password) => set({ password })} labelExtra={exclude('fields', 'Password')} entry={v.id} />
              <TotpEdit draft={draft} labelExtra={exclude('fields', SHARE_EXCLUDE_TOTP)} />
              <EditField label={t('history.url')} value={draft.url} onChange={(url) => set({ url })} url labelExtra={exclude('fields', 'URL')} refers={{ entry: v.id, field: 'URL' }} />
              <UrlsEdit draft={draft} entry={v.id} />
              <TagsEdit tags={draft.tags} onChange={(tags) => set({ tags })} />
              <ExpiryEdit expires={draft.expires} expiryTime={draft.expiryTime} onChange={set} />
              {!side && notesField}
            </>
          ) : (
            <>
              <ReadField label={t('username')} value={v.username} reveal={reveal('UserName')} labelExtra={exclude('fields', 'UserName')} reference={reference('UserName')} />
              <ReadField label={t('password')} value={v.password} reveal={reveal('Password')} secret labelExtra={exclude('fields', 'Password')} reference={reference('Password')} />
              {v.hasTotp && <TotpField doc={doc} entry={v.id} labelExtra={exclude('fields', SHARE_EXCLUDE_TOTP)} />}
              {v.tags.length > 0 && (
                <div className="field">
                  <div className="field-label">{t('tags')}</div>
                  <div className="tags">
                    {v.tags.map((t) => (
                      <span key={t} className="tag">
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <ReadField label={t('history.url')} value={v.url} reveal={reveal('URL')} link labelExtra={exclude('fields', 'URL')} reference={reference('URL')} />
              <ReadUrls fields={v.custom} reveal={reveal} link />
              {browser && <BrowserLine v={v} sites={sites} onManage={() => setTab('browser')} />}
              {v.expires !== null && (
                <div className="field">
                  <div className="field-label">{t('expires')}</div>
                  <div className={`field-value${v.expired ? ' expired-text' : ''}`}>{fmt(v.expires)}</div>
                </div>
              )}
              {!side && notesField}
              {!side && audit}
            </>
          ))}

        {tab === 'autotype' &&
          (draft ? (
            <>
              <div className="field">
                <label className="checkbox">
                  <input type="checkbox" checked={draft.autoType} onChange={(e) => set({ autoType: e.target.checked })} />
                  {t('group.autotype')}
                </label>
              </div>
              {draft.autoType && (
                <SequenceEdit label={t('autotype.sequence')} value={draft.autoTypeSeq} inherited={v.inheritedSequence} custom={draft.custom.filter((f) => !isMeta(f))} onChange={(autoTypeSeq) => set({ autoTypeSeq })} />
              )}
              {draft.autoType && (
                <WindowsEdit windows={draft.windows} sequence={draft.autoTypeSeq || v.inheritedSequence} custom={draft.custom.filter((f) => !isMeta(f))} onChange={(windows) => set({ windows })} />
              )}
            </>
          ) : (
            <ReadAutoType autoType={v.autoType} sequence={v.autoTypeSeq || v.inheritedSequence} windows={v.windows} />
          ))}

        {tab === 'browser' && <BrowserTab entry={v.id} v={v} sites={sites} draft={draft} set={set} />}

        {tab === 'passkey' &&
          (passkey ? (
            <PasskeyFields
              info={passkey}
              onRemove={draft ? () => set({ custom: draft.custom.filter((f) => !isPasskeyField(f.key)), tags: draft.tags.filter((x) => x !== PASSKEY_TAG) }) : undefined}
              entryId={draft ? undefined : v.id}
            />
          ) : (
            <div className="empty-note">{t('passkey.removed')}</div>
          ))}

        {tab === 'files' &&
          (draft ? (
            <div className="list">
              {draft.attachments.length === 0 && <div className="empty-note">{t('inspector.noFiles')}</div>}
              {draft.attachments.map((a) => (
                <div key={a.name} {...fileRow(a.name, () => previewAttachment(a.name, a.data))}>
                  <span className="list-main">{a.name}</span>
                  <span className="list-dim">{formatSize(a.data.byteLength)}</span>
                  {exclude('files', a.name)}
                  <IconButton glyph="delete" remove title={t('remove')} onClick={() => set({ attachments: draft.attachments.filter((x) => x !== a) })} />
                </div>
              ))}
              <button
                className="button add-row"
                onClick={async () => {
                  const f = await api.openAttachmentDialog()
                  if (!f) return
                  set({ attachments: K.withAttachments(draft.attachments, [f]) })
                }}
              >
                <Glyph name="plus" size={12} /> {t('inspector.addFile')}
              </button>
            </div>
          ) : (
            <div className="list">
              {v.attachments.length === 0 && <div className="empty-note">{t('inspector.noFiles')}</div>}
              {v.attachments.map((a) => (
                <div key={a.name} {...fileRow(a.name, withData(a.name, (data) => previewAttachment(a.name, data)))} onDoubleClick={withData(a.name, (data) => previewAttachment(a.name, data))}>
                  <span className="list-main">{a.name}</span>
                  <span className="list-dim">{formatSize(a.size)}</span>
                  {exclude('files', a.name)}
                  <IconButton glyph="eye" title={t('file.preview')} onClick={withData(a.name, (data) => previewAttachment(a.name, data))} />
                  {isExecutable(a.name) ? (
                    <button className="icon-button" disabled title={t('file.refused')} aria-label={t('file.refused')}>
                      <Glyph name="export" size={14} />
                    </button>
                  ) : (
                    <IconButton glyph="export" title={t('file.openTip')} onClick={withData(a.name, (data) => openAttachment(a.name, data))} />
                  )}
                  <IconButton
                    glyph="download"
                    title={t('inspector.saveFile')}
                    onClick={withData(a.name, (data) => void api.saveAttachment(a.name, data).then((ok) => ok && showToast(t('toast.attachment'))))}
                  />
                </div>
              ))}
            </div>
          ))}

        {tab === 'custom' && (
          <div className="list">
            {draft ? <ColorsEdit fgColor={draft.fgColor} bgColor={draft.bgColor} onChange={set} /> : <ReadColors fgColor={v.fgColor} bgColor={v.bgColor} />}
            {!fields.some(shownHere) && !editing && <div className="empty-note">{t('inspector.noCustom')}</div>}
            {arranged.map((item) => {
              if ('divider' in item) return <div key={`divider-${item.divider}`} className="custom-divider">{item.divider}</div>
              const { index: i, label } = item
              if (!draft) {
                const f = readFields[i]
                return <ReadField key={f.key} label={label ?? f.key} value={f} reveal={reveal(f.key)} secret={f.protected} multiline={f.value.includes('\n')} labelExtra={exclude('fields', f.key)} />
              }
              const f = draft.custom[i]
              return (
                <CustomFieldEdit
                  key={i}
                  entry={v.id}
                  field={f}
                  fixedLabel={label}
                  others={draft.custom.filter((_, j) => j !== i).map((x) => x.key)}
                  editName={i === justAdded}
                  labelExtra={exclude('fields', f.key)}
                  onChange={(p) => set({ custom: draft.custom.map((x, j) => (j === i ? { ...x, ...p } : x)), ...(p.key !== undefined ? exclusion.rename(f.key, p.key) : {}) })}
                  onRemove={() => {
                    // Asked in a dialog first: the draft is read again, it may be another entry's by then.
                    const now = useStore.getState().draft
                    if (now?.kind !== 'entry' || now.id !== v.id) return
                    setJustAdded(null)
                    set({ custom: now.data.custom.filter((_, j) => j !== i) })
                  }}
                />
              )
            })}
            {draft && (
              <>
                <button
                  className="button add-row"
                  onClick={() => {
                    setJustAdded(draft.custom.length)
                    set({ custom: [...draft.custom, { key: nextFieldName(t('field.newName'), draft.custom.map((x) => x.key)), value: '', protected: false, typed: true }] })
                  }}
                >
                  <Glyph name="plus" size={12} /> {t('inspector.addField')}
                </button>
                <FieldNamesList names={fieldNames.filter((n) => !draft.custom.some((x) => x.key === n))} />
              </>
            )}
          </div>
        )}

        {tab === 'ssh' && <SshTab entryId={v.id} draft={draft} />}

        {tab === 'history' && <HistoryTab doc={doc} v={v} editing={editing} />}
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


function changedLabel(part: ChangedPart): string {
  switch (part) {
    case 'title':
      return t('history.title')
    case 'username':
      return t('history.username')
    case 'password':
      return t('history.password')
    case 'url':
      return t('history.url')
    case 'notes':
      return t('history.notes')
    case 'urls':
      return t('history.urls')
    case 'totp':
      return t('history.totp')
    case 'passkey':
      return t('history.passkey')
    case 'autotype':
      return t('history.autotype')
    case 'files':
      return t('history.files')
    case 'colors':
      return t('history.colors')
  }
}

/** What the edit after a version changed, for the history list. */
const changedText = (parts: ChangedPart[]): string => (parts.length ? t('history.changed', { list: parts.map(changedLabel).join(', ') }) : t('history.other'))

function HistoryTab({ doc, v, editing }: { doc: string; v: EntryView; editing: boolean }): ReactNode {
  const icons = useCustomIcons()
  /** Index into the entry's history of the version being viewed. */
  const [selected, setSelected] = useState<number | null>(null)
  const [confirming, setConfirming] = useState(false)
  const asked = useVaultState<EntryView>(selected !== null ? { action: 'version', doc, entry: v.id, index: selected } : null)
  const version = asked.value

  if (selected === null || (asked.settled && !version)) {
    if (v.history.length === 0) return <div className="empty-note">{t('history.none')}</div>
    // Newest first. Each row says what the following edit changed.
    return (
      <div className="list">
        {v.history
          .map((h, i) => ({ h, i }))
          .reverse()
          .map(({ h, i }) => (
            <button key={i} className="list-row history-row" onClick={() => setSelected(i)}>
              <ItemIcon icons={icons} n={h.icon} custom={h.customIcon} />
              <span className="list-main">
                <span className="history-date">{fmt(h.modified)}</span>
                <span className="list-dim">{changedText(h.changed)}</span>
              </span>
              <Glyph name="chevron" size={10} />
            </button>
          ))}
      </div>
    )
  }
  if (!version) return null

  const reveal = (field: string): HiddenValue => hiddenValue(doc, v.id, field, selected)
  return (
    <div className="history-version">
      <div className="history-bar">
        <button className="button" onClick={() => (setSelected(null), setConfirming(false))}>
          ‹ {t('history.all')}
        </button>
        <span className="list-dim">{fmt(version.modified)}</span>
      </div>
      <ReadField label={t('title')} value={version.title} reveal={reveal('Title')} />
      <ReadField label={t('username')} value={version.username} reveal={reveal('UserName')} />
      <ReadField label={t('password')} value={version.password} reveal={reveal('Password')} secret />
      <ReadField label={t('history.url')} value={version.url} reveal={reveal('URL')} />
      <ReadUrls fields={version.custom} reveal={reveal} />
      <ReadAutoType autoType={version.autoType} sequence={version.autoTypeSeq} windows={version.windows} brief />
      <ReadField label={t('notes')} value={version.notes} reveal={reveal('Notes')} monospace={version.notesMonospace} multiline />
      {version.passkey && <ReadField label={t('passkey.title')} value={version.passkey.relyingParty} />}
      {version.custom
        .filter((f) => !isUrlField(f.key) && !isPasskeyField(f.key) && !(version.hidesMeta && K.isMetaField(f.key)))
        .map((f) => (
          <ReadField key={f.key} label={f.key} value={f} reveal={reveal(f.key)} secret={f.protected || isTotpField(f.key)} />
        ))}
      {version.attachments.length > 0 && (
        <div className="field">
          <div className="field-label">{t('files')}</div>
          <div className="field-value">{version.attachments.map((a) => a.name).join(', ')}</div>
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
              deleteVersion(v.id, selected)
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
              restoreVersion(v.id, selected)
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

function GroupInspector({ g, draft }: { g: GroupDetails; draft: K.GroupDraft | null }): ReactNode {
  const editing = !!draft
  const set = (p: Partial<K.GroupDraft>): void => updateDraft<K.GroupDraft>(p)
  // A new group's name is selected, so typing replaces it.
  const fresh = useStore((s) => s.draft?.kind === 'group' && !!s.draft.fresh)

  return (
    <>
      <Header
        icon={g.recycleBin ? 43 : draft ? draft.icon : g.icon}
        customIcon={draft ? draft.customIcon : g.customIcon}
        title={draft ? draft.name : g.name}
        subtitle={g.path ?? t('group.root')}
        editing={editing}
        onIcon={(icon, customIcon) => set({ icon, customIcon })}
        onShare={g.inRecycleBin ? undefined : () => shareItems('group', [g.id])}
      />
      <div className="inspector-body">
        {draft ? (
          <>
            <EditField label={t('name')} value={draft.name} onChange={(name) => set({ name })} autoFocus select={fresh} />
            <ExpiryEdit expires={draft.expires} expiryTime={draft.expiryTime} onChange={set} />
            <TriSelect label={t('group.autotype')} value={draft.enableAutoType} onChange={(enableAutoType) => set({ enableAutoType })} />
            <SequenceEdit label={t('group.sequence')} value={draft.defaultAutoTypeSeq} inherited={DEFAULT_SEQUENCE} onChange={(defaultAutoTypeSeq) => set({ defaultAutoTypeSeq })} />
            <TriSelect label={t('group.search')} value={draft.enableSearching} onChange={(enableSearching) => set({ enableSearching })} />
            <NotesEdit value={draft.notes} monospace={draft.notesMonospace} onChange={set} />
            <GroupShareExclude g={g} draft={draft} />
          </>
        ) : (
          <>
            <div className="stats">
              <div>
                <strong>{g.entries}</strong>
                <span>{t('group.entriesHere')}</span>
              </div>
              <div>
                <strong>{g.groups}</strong>
                <span>{t('group.subgroups')}</span>
              </div>
              <div>
                <strong>{g.allEntries}</strong>
                <span>{t('group.entriesTotal')}</span>
              </div>
            </div>
            {g.expires !== null && (
              <div className="field">
                <div className="field-label">{t('expires')}</div>
                <div className={`field-value${g.expired ? ' expired-text' : ''}`}>{fmt(g.expires)}</div>
              </div>
            )}
            {!inViewer && (
              <div className="field">
                <div className="field-label">{t('group.autotype')}</div>
                <div className="field-value">{triLabel(g.enableAutoType)}</div>
              </div>
            )}
            {!inViewer && g.defaultAutoTypeSeq && <ReadField label={t('group.sequence')} value={g.defaultAutoTypeSeq} copy={false} />}
            <div className="field">
              <div className="field-label">{t('group.search')}</div>
              <div className="field-value">{triLabel(g.enableSearching)}</div>
            </div>
            <ReadField label={t('notes')} value={g.notes} monospace={g.notesMonospace} multiline copy={false} onPreview={(notes) => previewNotes(g.name, notes, g.notesMonospace)} />
            {!inViewer && <GroupShareExclude g={g} draft={null} />}
            <div className="meta-grid">
              <span>{t('created')}</span>
              <span>{fmt(g.created)}</span>
              <span>{t('modified')}</span>
              <span>{fmt(g.modified)}</span>
              <span>{t('uuid')}</span>
              <span className="monospace selectable uuid" title={g.uuid}>{g.uuid}</span>
            </div>
          </>
        )}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- several items

function MultiInspector({ doc, multi }: { doc: string; multi: Multi }): ReactNode {
  const permanent = useVault<boolean>({ action: 'deletesPermanently', doc, kind: multi.kind, ids: multi.ids }) ?? false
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
        <button className="button" onClick={run(() => requestDelete())}>
          {permanent ? t('deleteMore') : t('menu.moveToBin')}
        </button>
      </div>
    </aside>
  )
}

// ---------------------------------------------------------------- container

type Shown = { doc: string; entry: EntryView } | { doc: string; group: GroupDetails } | null

export function Inspector(): ReactNode {
  const { docId, focus, multi, selectedEntryId, selectedGroupId, draft, search } = useStore()
  // A new item being edited is shown whatever is selected: it isn't in the database yet.
  const fresh = draft?.fresh ? draft : null
  const many = !fresh && !!multi && (multi.kind === focus || multi.kind === 'group')
  const askEntry = !docId || many ? null : fresh ? (fresh.kind === 'entry' ? entryRequest(docId, fresh.id) : null) : focus === 'entry' && selectedEntryId ? entryRequest(docId, selectedEntryId) : null
  const entry = useVaultState<EntryView>(askEntry)
  // No entry to show (none selected, or gone): the selected group, outside a search.
  const groupAsked = fresh?.kind === 'group' ? fresh.id : !fresh && !search && (!askEntry || (entry.settled && !entry.value)) ? selectedGroupId : null
  const askGroup = docId && !many && groupAsked ? groupRequest(docId, groupAsked) : null
  const group = useVaultState<GroupDetails>(askGroup)
  // While the vault answers about a new selection, what was shown stays, so nothing flickers.
  const last = useRef<Shown>(null)
  let shown: Shown = null
  if (docId && entry.value) shown = { doc: docId, entry: entry.value }
  else if (docId && group.value) shown = { doc: docId, group: group.value }
  else if ((askEntry && !entry.settled) || (askGroup && !group.settled)) shown = last.current?.doc === docId ? last.current : null
  last.current = shown
  if (!docId) return null
  if (multi && many) return <MultiInspector doc={docId} multi={multi} />
  const shownEntry = shown && 'entry' in shown ? shown.entry : null
  const shownGroup = shown && 'group' in shown ? shown.group : null
  const entryDraft = (draft?.kind === 'entry' && shownEntry && draft.id === shownEntry.id ? draft.data : null) as K.EntryDraft | null
  const groupDraft = (draft?.kind === 'group' && shownGroup && draft.id === shownGroup.id ? draft.data : null) as K.GroupDraft | null

  return (
    <EntryDropZone entryId={shownEntry?.id ?? null} className={`inspector${draft ? ' editing' : ''}`}>
      {shownEntry ? (
        <EntryInspector key={shownEntry.id} doc={docId} v={shownEntry} draft={entryDraft} />
      ) : shownGroup ? (
        <GroupInspector key={shownGroup.id} g={shownGroup} draft={groupDraft} />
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
    const passkeys = droppedPasskeys(dt)
    if (passkeys) return void importPasskeys(passkeys, entryId)
    void readDropped(dt).then(({ files, folders }) => attachFiles(entryId, files, folders))
  })
  return (
    <aside className={`${className}${drop.over && entryId ? ' file-over' : ''}`} {...(entryId ? drop.handlers : {})}>
      {children}
    </aside>
  )
}

export type { Draft }
