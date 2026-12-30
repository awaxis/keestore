import { LANGUAGES, t } from '@shared/i18n'
import { missingPresets, uniqueName } from '@shared/suggestedPresets'
import { ImportDialog, ImportDone } from './ImportDialog'
import { CustomizeToolbar } from './CustomizeToolbar'
import { AccountSettings } from './AccountSettings'
import { ExportDialog, ExportDoneDialog } from './ExportDialog'
import { OpenShareDialog, ShareDialog } from './ShareDialogs'
import { PasskeyExport, PasskeyImport, PasskeyTarget } from './PasskeyDialogs'
import { acceleratorOf, defaultPanelShortcut, isReservedShortcut, PANEL_ARG, shortcutLabel, type ShortcutStatus } from '@shared/panel'
import { Children, isValidElement, useEffect, useId, useRef, useState, type FormEvent, type HTMLAttributes, type ReactNode, type RefObject } from 'react'
import { HOME, limitOffset, type Offset } from '../dialogPosition'
import * as K from '../kdbx/database'
import {
  generatorPresets,
  storeGeneratorPresets,
  addCustomIcon,
  addSuggestedIcons,
  addTagToEntries,
  attachFiles,
  namePinnedSearch,
  removeTagFromEntries,
  cancelEdit,
  commitDraft,
  confirmDelete,
  confirmEmptyBin,
  copyValue,
  createNewDatabase,
  deleteCustomIcon,
  errorMessage,
  makeTemplate,
  exportGroupToFile,
  resolveCloseDialog,
  saveGeneratedAsEntry,
  showInspector,
  updateSettings,
  useStore,
  type Modal
} from '../store'
import { hostProblem, parseUrl } from '../kdbx/urls'
import { forgetGenerated, useRecent, type RecentPassword } from '../recentPasswords'
import { customIconUrl, Glyph, KP_ICON_COUNT, KpIcon, toIconPng, type GlyphName } from './Icons'
import { formatSize, StrengthMeter } from './Inspector'
import { DatabaseSettings } from './DatabaseSettings'
import { AttachmentOpen, AttachmentPreview } from './AttachmentDialogs'
import { NotesPreview } from './Notes'
import { Logo } from '../views/StartViews'
import { groupRequest, useKnownTags, useVault } from '../vaultLink'
import type { BinContents, CustomIconView, GroupDetails, ItemInfo, SidebarView, TemplateMenuView } from '@shared/engine'
import type { KeyFileChoice } from '@shared/api'
import { ReleaseNotes, UpdateResultDialog } from './UpdateStripe'
import {
  DEFAULT_PRESET_ID,
  GENERATOR_MAX_LENGTH,
  GENERATOR_MIN_LENGTH,
  PROJECT_URL,
  sanitizeTextSize,
  TEXT_SIZE_MAX,
  TEXT_SIZE_MIN,
  TEXT_SIZES,
  type BrowserExtension,
  type BrowserHostStatus,
  type GeneratorPreset,
  type SshStatus,
  type WindowsAgent
} from '@shared/api'

const close = (): void => useStore.setState({ modal: null })

/** Lets a dialog be dragged by its title. A double click puts it back. */
function useMovable(): { offset: Offset; dialog: RefObject<HTMLDivElement | null>; title: HTMLAttributes<HTMLElement> } {
  const [offset, setOffset] = useState(HOME)
  const dialog = useRef<HTMLDivElement>(null)
  const drag = useRef<{ from: Offset; start: Offset; moving: boolean } | null>(null)

  const limit = (want: Offset): Offset => {
    const el = dialog.current
    const heading = el?.querySelector<HTMLElement>('.modal-head')
    if (!el || !heading) return HOME
    // The layout position: the offset doesn't change it.
    const home = { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, title: heading.offsetHeight }
    return limitOffset(want, home, { width: window.innerWidth, height: window.innerHeight })
  }

  useEffect(() => {
    // A dialog nobody moved stays where the layout puts it.
    const onResize = (): void => setOffset((o) => (o.x || o.y ? limit(o) : o))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const end = (): void => {
    drag.current = null
  }
  return {
    offset,
    dialog,
    title: {
      // Keeps the focus where it is.
      onMouseDown: (e) => e.preventDefault(),
      onPointerDown: (e) => {
        if (e.button !== 0 || !e.isPrimary) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { from: { x: e.clientX, y: e.clientY }, start: offset, moving: false }
      },
      onPointerMove: (e) => {
        const d = drag.current
        if (!d || !e.isPrimary) return
        const x = e.clientX - d.from.x
        const y = e.clientY - d.from.y
        // A click with a shaking hand is not a move.
        if (!d.moving && Math.hypot(x, y) < 4) return
        d.moving = true
        setOffset(limit({ x: d.start.x + x, y: d.start.y + y }))
      },
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
      onDoubleClick: () => setOffset(HOME)
    }
  }
}

/** The dialogs shown, the last on top: Escape closes only the top one (a generator or a QR code over the Share… dialog). */
const openDialogs: object[] = []

export function Dialog(props: { title: string; icon?: GlyphName; children: ReactNode; onClose?: () => void; wide?: boolean; className?: string }): ReactNode {
  const [self] = useState(() => ({}))
  useEffect(() => {
    openDialogs.push(self)
    return () => {
      openDialogs.splice(openDialogs.indexOf(self), 1)
    }
  }, [self])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && openDialogs.at(-1) === self) {
        e.stopPropagation()
        ;(props.onClose ?? close)()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [props.onClose, self])
  const { offset, dialog, title } = useMovable()
  // The buttons row, a direct child, goes below the scrolling content.
  const children = Children.toArray(props.children)
  const isButtons = (c: ReactNode): boolean => isValidElement<{ className?: string }>(c) && c.type === 'div' && !!c.props.className?.split(' ').includes('modal-buttons')
  const buttons = children.filter(isButtons)
  const content = children.filter((c) => !isButtons(c))
  const moved = offset.x !== 0 || offset.y !== 0
  return (
    <div className={`modal-backdrop${moved ? ' moved' : ''}`}>
      <div
        ref={dialog}
        style={moved ? { translate: `${offset.x}px ${offset.y}px` } : undefined}
        className={`modal${props.wide ? ' wide' : ''}${props.className ? ` ${props.className}` : ''}`}
        role="dialog"
        aria-modal
        aria-label={props.title}
      >
        <div className="modal-head" {...title}>
          {props.icon && <span><Glyph name={props.icon} size={24} /></span>}
          <h2>{props.title}</h2>
          {/* Does what Esc does. Its own hit area: pressing it doesn't start a drag. */}
          <button
            className="icon-button modal-close"
            title={t('close')}
            aria-label={t('close')}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => (props.onClose ?? close)()}
          >
            <Glyph name="close" size={14} />
          </button>
        </div>
        {/* Only the content scrolls: the title above and the buttons row below stay in sight. */}
        <div className="modal-body">{content}</div>
        {buttons.length > 0 && <div className="modal-foot">{buttons}</div>}
      </div>
    </div>
  )
}

function UnsavedEdit({ then }: { then: () => void }): ReactNode {
  return (
    <Dialog title={t('ask.edit')}>
      <p>{t('ask.editText')}</p>
      <div className="modal-buttons">
        <button className="button" onClick={close}>
          {t('ask.keepEditing')}
        </button>
        <span className="spacer" />
        <button
          className="button"
          onClick={() => {
            close()
            cancelEdit()
            then()
          }}
        >
          {t('discard')}
        </button>
        <button
          className="button primary"
          autoFocus
          onClick={async () => {
            close()
            await commitDraft()
            then()
          }}
        >
          {t('apply')}
        </button>
      </div>
    </Dialog>
  )
}

function UnsavedDatabase(): ReactNode {
  return (
    <Dialog title={t('ask.database')} onClose={() => void resolveCloseDialog('cancel')}>
      <p>{t('ask.databaseText')}</p>
      <div className="modal-buttons">
        <button className="button" onClick={() => void resolveCloseDialog('cancel')}>
          {t('cancel')}
        </button>
        <span className="spacer" />
        <button className="button danger" onClick={() => void resolveCloseDialog('discard')}>
          {t('discardChanges')}
        </button>
        <button className="button primary" autoFocus onClick={() => void resolveCloseDialog('save')}>
          {t('save')}
        </button>
      </div>
    </Dialog>
  )
}

function ConfirmDelete({ kind, ids }: { kind: 'entry' | 'group'; ids: string[] }): ReactNode {
  const docId = useStore((s) => s.docId)
  const items = useVault<ItemInfo[]>(docId ? { action: 'itemsInfo', doc: docId, kind, ids } : null)
  if (!items?.length) return null
  const permanent = items.filter((item) => item.permanent).length
  const count = (n: number): string => t(kind === 'entry' ? 'count.entries' : 'count.groups', { n })
  const buttons = (
    <div className="modal-buttons">
      <span className="spacer" />
      <button className="button" onClick={close} autoFocus>
        {t('cancel')}
      </button>
      <button className="button danger" onClick={() => confirmDelete(kind, ids)}>
        {permanent ? t('delete') : t('ask.moveButton')}
      </button>
    </div>
  )
  if (items.length > 1) {
    const some = permanent > 0 && permanent < items.length
    return (
      <Dialog title={t(some ? 'ask.deleteMixed' : permanent ? 'ask.deleteMany' : 'ask.moveMany', { items: count(items.length) })}>
        <p>
          {some && `${t('ask.mixed', { moved: count(items.length - permanent), deleted: count(permanent) })} `}
          {permanent ? t('ask.noUndo') : t('ask.restorableMany')}
          {kind === 'group' && ` ${t('ask.groupsContents')}`}
        </p>
        {buttons}
      </Dialog>
    )
  }
  const { name } = items[0]
  return (
    <Dialog title={t(permanent ? 'ask.delete' : 'ask.move', { name: name || t('untitled') })}>
      <p>
        {permanent ? t('ask.noUndo') : t('ask.restorable')}
        {kind === 'group' && ` ${t('ask.groupContents')}`}
      </p>
      {buttons}
    </Dialog>
  )
}

function MakeTemplate({ entryId, keep }: { entryId: string; keep: boolean }): ReactNode {
  const docId = useStore((s) => s.docId)
  const entry = useVault<ItemInfo[]>(docId ? { action: 'itemsInfo', doc: docId, kind: 'entry', ids: [entryId] } : null)?.[0]
  const group = useVault<TemplateMenuView>(docId ? { action: 'templateMenu', doc: docId, group: null } : null)?.group
  if (!entry || group == null) return null
  const title = entry.name || t('untitled')
  return (
    <Dialog title={t(keep ? 'template.copyTitle' : 'template.convertTitle', { title })}>
      <p>{t(keep ? 'template.copyText' : 'template.convertText', { group })}</p>
      <p>{t('template.values')}</p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button className="button primary" autoFocus onClick={() => makeTemplate(entryId, keep)}>
          {t(keep ? 'template.copyButton' : 'template.convertButton')}
        </button>
      </div>
    </Dialog>
  )
}

function EmptyBin(): ReactNode {
  const docId = useStore((s) => s.docId)
  const bin = useVault<BinContents>(docId ? { action: 'binContents', doc: docId } : null)
  if (!bin) return null
  const { entries: count, groups } = bin
  return (
    <Dialog title={t('ask.empty')}>
      <p>
        {groups > 0
          ? t('ask.emptyBoth', { entries: t('count.entries', { n: count }), groups: t('count.groups', { n: groups }) })
          : t('ask.emptyEntries', { entries: t('count.entries', { n: count }) })}
      </p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close} autoFocus>
          {t('cancel')}
        </button>
        <button className="button danger" onClick={confirmEmptyBin}>
          {t('ask.emptyButton')}
        </button>
      </div>
    </Dialog>
  )
}

function ConfirmAttach({ entryId, files }: { entryId: string; files: K.FileData[] }): ReactNode {
  const size = formatSize(files.reduce((n, f) => n + f.data.byteLength, 0))
  return (
    <Dialog title={t('ask.attachBig')}>
      <p>{t('ask.attachBigText', { size })}</p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close} autoFocus>
          {t('cancel')}
        </button>
        <button className="button primary" onClick={() => void attachFiles(entryId, files, 0, true)}>
          {t('ask.attachButton')}
        </button>
      </div>
    </Dialog>
  )
}

function ConfirmRemoveField({ name, onConfirm }: { name: string; onConfirm: () => void }): ReactNode {
  return (
    <Dialog title={t('ask.removeField')}>
      <p>{t('ask.removeFieldText', { name })}</p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close} autoFocus>
          {t('cancel')}
        </button>
        <button
          className="button danger"
          onClick={() => {
            close()
            onConfirm()
          }}
        >
          {t('inspector.removeField')}
        </button>
      </div>
    </Dialog>
  )
}

/** New Tag…: a tag for entries, with the database's tags as suggestions (CR-053). */
function NewTag({ ids }: { ids: string[] }): ReactNode {
  const known = useKnownTags()
  const [tag, setTag] = useState('')
  const formId = useId()
  const listId = useId()
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    if (tag.trim()) void addTagToEntries(ids, tag)
  }
  return (
    <Dialog title={t('tags.newTitle')}>
      <form id={formId} onSubmit={submit} className="form">
        <p className="hint">{t('tags.newText', { entries: t('count.entries', { n: ids.length }) })}</p>
        <input value={tag} onChange={(e) => setTag(e.target.value.replace(/,/g, ''))} list={listId} autoFocus spellCheck={false} />
        <datalist id={listId}>
          {known.map((tag) => (
            <option key={tag} value={tag} />
          ))}
        </datalist>
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={!tag.trim()}>
          {t('tags.newButton')}
        </button>
      </div>
    </Dialog>
  )
}

/** Remove from All Entries… on a tag (CR-053). */
function ConfirmRemoveTag({ tag, ids }: { tag: string; ids: string[] }): ReactNode {
  return (
    <Dialog title={t('ask.removeTag')}>
      <p>{t('ask.removeTagText', { tag, entries: t('count.entries', { n: ids.length }) })}</p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close} autoFocus>
          {t('cancel')}
        </button>
        <button className="button danger" onClick={() => removeTagFromEntries(ids, tag)}>
          {t('ask.removeTagButton')}
        </button>
      </div>
    </Dialog>
  )
}

/** Sign Out in the avatar's menu (CR-092). */
function ConfirmSignOut({ email }: { email: string }): ReactNode {
  const [busy, setBusy] = useState(false)
  const signOut = async (): Promise<void> => {
    setBusy(true)
    await window.keestore.accountSignOut()
    close()
  }
  return (
    <Dialog title={t('account.signOutAsk')}>
      <p>{email}</p>
      <p className="hint">{t('account.signOutText')}</p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close} autoFocus>
          {t('cancel')}
        </button>
        <button className="button danger" disabled={busy} onClick={() => void signOut()}>
          {t('account.signOut')}
        </button>
      </div>
    </Dialog>
  )
}

/** Rename… on a pinned search (CR-053): a name shown instead of its query. */
function NameSearch({ query }: { query: string }): ReactNode {
  const docId = useStore((s) => s.docId)
  const pinned = useVault<SidebarView>(docId ? { action: 'sidebar', doc: docId, counts: false } : null)?.pinned
  const [name, setName] = useState<string | null>(null)
  // Its name as it is, until something is typed.
  const shown = name ?? pinned?.find((p) => p.query === query)?.name ?? ''
  const formId = useId()
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    void namePinnedSearch(query, shown)
  }
  return (
    <Dialog title={t('sidebar.nameTitle')}>
      <form id={formId} onSubmit={submit} className="form">
        <p className="hint">{t('sidebar.nameText', { query })}</p>
        <input value={shown} onChange={(e) => setName(e.target.value)} placeholder={query} autoFocus spellCheck={false} />
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button type="submit" form={formId} className="button primary">
          {t('ok')}
        </button>
      </div>
    </Dialog>
  )
}

/** Password, repeat and optional key file: the master key of a new database. */
function MasterKeyFields(props: {
  password: string
  repeat: string
  keyFile: KeyFileChoice | null
  onChange: (p: { password?: string; repeat?: string; keyFile?: KeyFileChoice | null }) => void
  autoFocus?: boolean
}): ReactNode {
  const newKeyFile = async (): Promise<void> => {
    const made = await window.keestore.createKeyFile()
    if (made) props.onChange({ keyFile: made })
  }
  return (
    <>
      <label className="field">
        <div className="field-label">{t('key.master')}</div>
        <input type="password" value={props.password} onChange={(e) => props.onChange({ password: e.target.value })} autoComplete="new-password" autoFocus={props.autoFocus} />
        <StrengthMeter password={props.password} />
      </label>
      <label className="field">
        <div className="field-label">{t('key.repeat')}</div>
        <input type="password" value={props.repeat} onChange={(e) => props.onChange({ repeat: e.target.value })} autoComplete="new-password" />
      </label>
      {/* The share viewer (CR-072) runs in a browser: no key files there. */}
      {window.keestore.platform !== 'web' && (
        <div className="field">
          <div className="field-label">{t('key.fileOptional')}</div>
          <div className="input-row">
            <span className="keyfile-name">{props.keyFile?.name ?? t('none')}</span>
            {props.keyFile ? (
              <button type="button" className="button" onClick={() => props.onChange({ keyFile: null })}>
                {t('remove')}
              </button>
            ) : (
              <>
                <button type="button" className="button" onClick={() => void window.keestore.openKeyFileDialog().then((f) => f && props.onChange({ keyFile: f }))}>
                  {t('choose')}
                </button>
                <button type="button" className="button" onClick={() => void newKeyFile()}>
                  {t('createMore')}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}

function ExportGroup({ groupId }: { groupId: string }): ReactNode {
  const docId = useStore((s) => s.docId)
  const group = useVault<GroupDetails>(docId ? groupRequest(docId, groupId) : null)
  const busy = useStore((s) => s.busy)
  const [key, setKey] = useState<{ password: string; repeat: string; keyFile: KeyFileChoice | null }>({
    password: '',
    repeat: '',
    keyFile: null
  })
  // In the share viewer (CR-072) the copy is downloaded, never opened: the viewer stays read only.
  const web = window.keestore.platform === 'web'
  const [open, setOpen] = useState(!web)
  const [error, setError] = useState<string | null>(null)
  const formId = useId()
  if (!group) return null
  const entries = group.allEntries

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (!key.password && !key.keyFile) return setError(t('key.needed'))
    if (key.password !== key.repeat) return setError(t('key.mismatch'))
    setError(null)
    try {
      if (await exportGroupToFile(groupId, key.password, key.keyFile && { path: key.keyFile.path, db: null }, open)) close()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return (
    <Dialog title={t('export.title', { name: group.name || t('untitled') })}>
      <form id={formId} onSubmit={submit} className="form">
        <p className="hint">
          {t('export.text', { entries: t('count.entries', { n: entries }) })}
        </p>
        <MasterKeyFields {...key} onChange={(p) => setKey({ ...key, ...p })} autoFocus />
        {!web && (
          <label className="checkbox">
            <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />
            {t('export.open')}
          </label>
        )}
        {error && <div className="error">{error}</div>}
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={!!busy}>
          {busy ?? t('export.button')}
        </button>
      </div>
    </Dialog>
  )
}

function NewDatabase(): ReactNode {
  const [name, setName] = useState(() => t('new.database'))
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [keyFile, setKeyFile] = useState<KeyFileChoice | null>(null)
  const [suggest, setSuggest] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const busy = useStore((s) => s.busy)
  const formId = useId()

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (!password && !keyFile) return setError(t('key.needed'))
    if (password !== repeat) return setError(t('key.mismatch'))
    setError(null)
    try {
      if (await createNewDatabase(name.trim() || t('new.database'), password, keyFile && { path: keyFile.path, db: null }, suggest)) close()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const newKeyFile = async (): Promise<void> => {
    const made = await window.keestore.createKeyFile()
    if (made) setKeyFile(made)
  }

  return (
    <Dialog title={t('newdb.title')}>
      <form id={formId} onSubmit={submit} className="form">
        <label className="field">
          <div className="field-label">{t('name')}</div>
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <label className="field">
          <div className="field-label">{t('key.master')}</div>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          <StrengthMeter password={password} />
        </label>
        <label className="field">
          <div className="field-label">{t('key.repeat')}</div>
          <input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" />
        </label>
        <div className="field">
          <div className="field-label">{t('key.fileOptional')}</div>
          <div className="input-row">
            <span className="keyfile-name">{keyFile?.name ?? t('none')}</span>
            {keyFile ? (
              <button type="button" className="button" onClick={() => setKeyFile(null)}>
                {t('remove')}
              </button>
            ) : (
              <>
                <button type="button" className="button" onClick={() => void window.keestore.openKeyFileDialog().then((f) => f && setKeyFile(f))}>
                  {t('choose')}
                </button>
                <button type="button" className="button" onClick={() => void newKeyFile()}>
                  {t('createMore')}
                </button>
              </>
            )}
          </div>
        </div>
        <label className="checkbox" title={t('newdb.suggestTip')}>
          <input type="checkbox" checked={suggest} onChange={(e) => setSuggest(e.target.checked)} />
          {t('newdb.suggest')}
        </label>
        <p className="hint">{t('newdb.text')}</p>
        {error && <div className="error">{error}</div>}
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={!!busy}>
          {busy ?? t('createMore')}
        </button>
      </div>
    </Dialog>
  )
}

/** The Default preset's name is the interface's, not the user's. */
const presetName = (p: GeneratorPreset): string => (p.id === DEFAULT_PRESET_ID ? t('gen.default') : p.name)

/**
 * The password generator: presets on the left (Default first, always there), the
 * selected preset's options on the right. Changes to a preset are saved as you make them.
 * With `onClose`, the generator belongs to someone else (the browser): it closes through that.
 */
export function Generator(props: { onUse?: (pw: string) => void; onClose?: () => void; title?: string }): ReactNode {
  // Whose presets they are is decided once, when the generator opens (CR-026): it shows once they are known.
  const [initial, setInitial] = useState<Awaited<ReturnType<typeof generatorPresets>> | null>(null)
  useEffect(() => {
    let live = true
    void generatorPresets().then((p) => live && setInitial(p))
    return () => {
      live = false
    }
  }, [])
  return initial ? <GeneratorDialog {...props} initial={initial} /> : null
}

function GeneratorDialog({
  onUse,
  onClose,
  title,
  initial
}: {
  onUse?: (pw: string) => void
  onClose?: () => void
  title?: string
  initial: Awaited<ReturnType<typeof generatorPresets>>
}): ReactNode {
  const done = onClose ?? close
  // A local copy, so typing a name doesn't wait for the settings round trip.
  const [presets, setPresets] = useState<GeneratorPreset[]>(initial.presets)
  const [startId, setStartId] = useState(initial.start)
  const [selectedId, setSelectedId] = useState(startId)
  const preset = presets.find((p) => p.id === selectedId) ?? presets[0]
  const [pw, setPw] = useState(() => K.generatePassword(preset))
  const nameInput = useRef<HTMLInputElement>(null)
  const [focusName, setFocusName] = useState(false)

  useEffect(() => {
    if (!focusName) return
    nameInput.current?.focus()
    nameInput.current?.select()
    setFocusName(false)
  }, [focusName])

  const store = (list: GeneratorPreset[], start = startId): void => {
    setPresets(list)
    setStartId(start)
    storeGeneratorPresets(initial.owner, list, start)
  }
  const select = (p: GeneratorPreset): void => {
    setSelectedId(p.id)
    setPw(K.generatePassword(p))
  }
  const edit = (patch: Partial<GeneratorPreset>): void => {
    const next = { ...preset, ...patch }
    store(presets.map((p) => (p.id === next.id ? next : p)))
    if (!('name' in patch)) setPw(K.generatePassword(next))
  }
  const add = (): void => {
    const p: GeneratorPreset = { ...preset, id: crypto.randomUUID(), name: uniqueName(t('new.preset'), presets) }
    store([...presets, p])
    select(p)
    setFocusName(true)
  }
  const remove = (): void => {
    if (preset.id === DEFAULT_PRESET_ID) return
    const i = presets.indexOf(preset)
    const list = presets.filter((p) => p !== preset)
    // The preset the generator opened with is gone: Default takes over.
    store(list, startId === preset.id ? DEFAULT_PRESET_ID : startId)
    select(list[Math.min(i, list.length - 1)])
  }

  const isDefault = preset.id === DEFAULT_PRESET_ID
  const missing = missingPresets(presets)
  const sets = [
    ['upper', 'A–Z'],
    ['lower', 'a–z'],
    ['digits', '0–9'],
    ['symbols', '!#$%…']
  ] as const

  return (
    <Dialog title={title ?? t('gen.title')} icon="dice" onClose={done} className="generator-dialog">
      <div className="generator">
        <div className="preset-sidebar">
          <div className="preset-list" role="listbox" aria-label={t('gen.presets')}>
            {presets.map((p) => (
              <button
                key={p.id}
                role="option"
                aria-selected={p.id === preset.id}
                className={`preset-row${p.id === preset.id ? ' selected' : ''}`}
                title={presetName(p) || t('untitled')}
                onClick={() => select(p)}
              >
                <span className="preset-name">{presetName(p) || <span className="preset-untitled">{t('untitled')}</span>}</span>
                {p.id === startId && (
                  <span className="preset-start" title={t('gen.start')} aria-label={t('gen.start')}>
                    <Glyph name="check" size={12} />
                  </span>
                )}
              </button>
            ))}
          </div>
          <div className="list-controls">
            <button className="list-control" title={t('gen.addTip')} aria-label={t('gen.add')} onClick={add}>
              <Glyph name="plus" size={13} />
            </button>
            <button
              className="list-control"
              title={isDefault ? t('gen.defaultTip') : t('gen.removeTip')}
              aria-label={t('gen.remove')}
              disabled={isDefault}
              onClick={remove}
            >
              <Glyph name="minus" size={13} />
            </button>
            {missing.length > 0 && (
              <button
                className="list-control list-control-end"
                title={initial.owner.readOnly ? t('db.readOnly') : t('gen.suggestTip', { names: missing.map((p) => p.name).join(', ') })}
                aria-label={t('gen.suggest')}
                disabled={initial.owner.readOnly}
                onClick={() => store([...presets, ...missing])}
              >
                <Glyph name="rocket" size={13} />
              </button>
            )}
          </div>
          <div className="preset-owner" title={initial.owner.name ?? undefined}>
            {initial.owner.name ? t('gen.ownerDatabase', { name: initial.owner.name }) : t('gen.ownerComputer')}
          </div>
        </div>
        <div className="preset-details">
          <div className="generator-output">
            <span className="monospace selectable" data-secret>{pw || '—'}</span>
            <button className="icon-button" title={t('gen.another')} onClick={() => setPw(K.generatePassword(preset))}>
              <Glyph name="dice" size={16} />
            </button>
          </div>
          <StrengthMeter password={pw} />
          <div className="form">
            <label className="field">
              <div className="field-label">{t('name')}</div>
              <input
                ref={nameInput}
                type="text"
                value={presetName(preset)}
                maxLength={60}
                disabled={isDefault}
                placeholder={t('untitled')}
                onChange={(e) => edit({ name: e.target.value })}
              />
            </label>
            <label className="field">
              <div className="field-label">{t('gen.length', { n: preset.length })}</div>
              <input
                type="range"
                min={GENERATOR_MIN_LENGTH}
                max={GENERATOR_MAX_LENGTH}
                value={preset.length}
                onChange={(e) => edit({ length: Number(e.target.value) })}
              />
            </label>
            <div className="checkbox-row">
              {sets.map(([k, label]) => (
                <label key={k} className="checkbox">
                  <input type="checkbox" checked={preset[k]} onChange={(e) => edit({ [k]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </div>
            <label className="checkbox">
              <input type="checkbox" checked={preset.excludeAmbiguous} onChange={(e) => edit({ excludeAmbiguous: e.target.checked })} />
              {t('gen.lookAlike')}
            </label>
            <label className="field">
              <div className="field-label">{t('gen.include')}</div>
              <input type="text" className="monospace" value={preset.include} maxLength={100} placeholder={t('gen.includeExample')} spellCheck={false} onChange={(e) => edit({ include: e.target.value })} />
            </label>
            <label className="checkbox preset-start-option">
              <input
                type="checkbox"
                checked={preset.id === startId}
                // Unchecking hands the role back to Default; Default itself can't be unchecked.
                disabled={isDefault && startId === DEFAULT_PRESET_ID}
                onChange={(e) => store(presets, e.target.checked ? preset.id : DEFAULT_PRESET_ID)}
              />
              {t('gen.select')}
            </label>
          </div>
        </div>
      </div>
      {!onUse && <NotSavedYet />}
      <div className="modal-buttons">
        <button className="button" onClick={() => void copyValue(pw, true, t('toast.password'))}>
          {t('copy')}
        </button>
        <span className="spacer" />
        <button className="button" onClick={done}>
          {onUse ? t('cancel') : t('close')}
        </button>
        {onUse && (
          <button
            className="button primary"
            disabled={!pw}
            onClick={() => {
              onUse(pw)
              if (!onClose) close()
            }}
          >
            {t('gen.use')}
          </button>
        )}
      </div>
    </Dialog>
  )
}

/** Passwords generated for the browser that no login holds yet (CR-050). */
function NotSavedYet(): ReactNode {
  const list = useRecent((s) => s.list)
  const canSave = useStore((s) => !!s.db && !s.readOnly && !s.draft)
  if (!list.length) return null
  return (
    <section className="not-saved">
      <h3>{t('gen.notSaved')}</h3>
      <p className="hint">{t('gen.notSavedHint')}</p>
      <ul>
        {list.map((p) => (
          <NotSavedRow key={p.id} p={p} canSave={canSave} />
        ))}
      </ul>
    </section>
  )
}

function NotSavedRow({ p, canSave }: { p: RecentPassword; canSave: boolean }): ReactNode {
  const [shown, setShown] = useState(false)
  const time = new Date(p.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return (
    <li>
      <span className="not-saved-time">{time}</span>
      <span className={`not-saved-value${shown ? ' monospace selectable' : ''}`} data-secret={shown || undefined}>
        {shown ? p.value.getText() : '••••••••••••'}
      </span>
      <button className="icon-button" title={shown ? t('hide') : t('show')} aria-label={shown ? t('hide') : t('show')} onClick={() => setShown(!shown)}>
        <Glyph name={shown ? 'eye-off' : 'eye'} size={14} />
      </button>
      <button className="icon-button" title={t('copy')} aria-label={t('copy')} onClick={() => void copyValue(p.value.getText(), true, t('toast.password'))}>
        <Glyph name="copy" size={14} />
      </button>
      <button className="button" disabled={!canSave} title={canSave ? undefined : t('gen.saveAsEntryOff')} onClick={() => saveGeneratedAsEntry(p.id)}>
        {t('gen.saveAsEntry')}
      </button>
      <button className="icon-button" title={t('gen.forget')} aria-label={t('gen.forget')} onClick={() => forgetGenerated(p.id)}>
        <Glyph name="minus" size={14} />
      </button>
    </li>
  )
}

/** Which browsers KeeStore answers, for each extension: KeePassXC-Browser, and KeePassHelper (CR-087). */
function BrowserHosts(): ReactNode {
  const [hosts, setHosts] = useState<BrowserHostStatus[] | null>(null)
  const [chosen, setChosen] = useState<BrowserExtension | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void window.keestore.getBrowserHosts().then(setHosts)
  }, [])
  const toggle = async (id: string, on: boolean, extension: BrowserExtension): Promise<void> => {
    setError(null)
    try {
      setHosts(await window.keestore.setBrowserHost(id, on, extension))
    } catch (err) {
      setError(errorMessage(err))
    }
  }
  if (!hosts) return null
  const shown = hosts.filter((h) => h.available || h.keepassxc.installed || h.helper.installed)
  // Both may be registered: the list only chooses which one the card is about.
  const mode = chosen ?? (hosts.some((h) => h.helper.installed) && !hosts.some((h) => h.keepassxc.installed) ? 'helper' : 'keepassxc')
  return (
    <>
      <Choice<BrowserExtension>
        label={t('prefs.extension')}
        value={mode}
        options={[
          ['keepassxc', t('prefs.extensionKeepassxc')],
          ['helper', t('prefs.extensionHelper')]
        ]}
        onChange={setChosen}
      />
      <div className="field">
        <div className="field-label">{t('prefs.browsers')}</div>
        <div className="browser-card">
          {shown.length === 0 && <p className="hint">{t('prefs.noBrowser')}</p>}
          {shown.map((h) => {
            const r = h[mode]
            return (
              <div key={h.id}>
                <label className="checkbox">
                  <input type="checkbox" checked={r.installed} onChange={(e) => void toggle(h.id, e.target.checked, mode)} />
                  {h.name}
                </label>
                {r.otherHost && <p className="hint browser-note">{t('prefs.otherHost', { name: h.name })}</p>}
                {r.otherKeeStore && <p className="hint browser-note">{t('prefs.otherKeeStore', { name: h.name })}</p>}
              </div>
            )
          })}
        </div>
        {mode === 'helper' && <p className="hint">{t('prefs.helperText')}</p>}
        {error && <div className="error">{error}</div>}
      </div>
    </>
  )
}

type PrefTab = 'general' | 'security' | 'browser' | 'ssh' | 'account'

const PREF_TABS: [PrefTab, GlyphName][] = [
  ['general', 'sliders'],
  ['security', 'lock'],
  ['browser', 'globe'],
  ['ssh', 'key'],
  ['account', 'user']
]

const prefTabName = (id: PrefTab): string => t(id === 'ssh' ? 'ssh.title' : id === 'account' ? 'account.tab' : id)

function Choice<T extends string>(props: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void }): ReactNode {
  return (
    <label className="field">
      <div className="field-label">{props.label}</div>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
        {props.options.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  )
}

function Check(props: { label: string; value: boolean; onChange: (value: boolean) => void }): ReactNode {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={props.value} onChange={(e) => props.onChange(e.target.checked)} />
      {props.label}
    </label>
  )
}

/** Settings → Text size (CR-060): a preset, or a size of one's own in percent. */
function TextSize(): ReactNode {
  const size = useStore((s) => s.settings.textSize)
  const preset = (Object.keys(TEXT_SIZES) as (keyof typeof TEXT_SIZES)[]).find((k) => TEXT_SIZES[k] === size)
  const [custom, setCustom] = useState(!preset)
  const [typed, setTyped] = useState(String(size))
  const choice = custom ? 'custom' : (preset ?? 'custom')
  const labels = { small: t('prefs.textSmall'), normal: t('prefs.textNormal'), large: t('prefs.textLarge') }
  const apply = (value: string): void => {
    const n = Number(value)
    if (value.trim() && Number.isFinite(n)) void updateSettings({ textSize: sanitizeTextSize(n) })
  }
  return (
    <div className="field">
      <div className="field-label">{t('prefs.textSize')}</div>
      <div className="input-row">
        <select
          value={choice}
          onChange={(e) => {
            const next = e.target.value
            if (next === 'custom') {
              setCustom(true)
              setTyped(String(size))
              return
            }
            setCustom(false)
            void updateSettings({ textSize: TEXT_SIZES[next as keyof typeof TEXT_SIZES] })
          }}
        >
          {(Object.keys(TEXT_SIZES) as (keyof typeof TEXT_SIZES)[]).map((k) => (
            <option key={k} value={k}>
              {labels[k]}
            </option>
          ))}
          <option value="custom">{t('prefs.textCustom')}</option>
        </select>
        {choice === 'custom' && (
          <>
            <input
              className="text-size-input"
              type="number"
              min={TEXT_SIZE_MIN}
              max={TEXT_SIZE_MAX}
              step={5}
              value={typed}
              aria-label={t('prefs.textSize')}
              onChange={(e) => setTyped(e.target.value)}
              onBlur={() => {
                apply(typed)
                setTyped(String(sanitizeTextSize(Number(typed) || size)))
              }}
              onKeyDown={(e) => e.key === 'Enter' && apply(typed)}
            />
            <span className="hint">%</span>
          </>
        )}
      </div>
      <p className="hint">{t('prefs.textSizeText', { min: TEXT_SIZE_MIN, max: TEXT_SIZE_MAX })}</p>
    </div>
  )
}

/** Whether the system's agent answers, while its tab is shown. */
function SshState(): ReactNode {
  const [status, setStatus] = useState<SshStatus | null>(null)
  const rev = useStore((s) => s.sshRev)
  useEffect(() => {
    let current = true
    const show = (s: SshStatus): void => {
      if (current) setStatus(s)
    }
    const ask = (): void => void window.keestore.sshStatus().then(show, (err: unknown) => show({ ok: false, message: errorMessage(err) }))
    ask()
    const timer = setInterval(ask, 3000)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [rev])
  if (!status) return null
  return <p className={status.ok ? 'hint' : 'error'}>{status.ok ? t('ssh.connected', { n: status.keys }) : status.message}</p>
}

/** The global shortcut of the search panel (CR-020): click, then type it. */
function PanelShortcut(): ReactNode {
  const chosen = useStore((s) => s.settings.panelShortcut)
  const platform = window.keestore.platform
  const mac = platform === 'darwin'
  const current = chosen === null ? defaultPanelShortcut(platform) : chosen
  const [recording, setRecording] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [status, setStatus] = useState<ShortcutStatus>('ok')
  useEffect(() => void window.keestore.panelShortcutStatus().then(setStatus), [chosen])

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!recording) return
    if (e.key === 'Tab') return setRecording(false)
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') return setRecording(false)
    if (['Meta', 'Control', 'Alt', 'Shift', 'AltGraph', 'CapsLock'].includes(e.key)) return
    const accelerator = acceleratorOf(e.nativeEvent, mac)
    if (!accelerator) return setProblem(t('prefs.panelInvalid', { mod: mac ? '⌘, ⌃' : 'Ctrl' }))
    if (isReservedShortcut(accelerator)) return setProblem(t('prefs.panelReserved'))
    setProblem(null)
    setRecording(false)
    void updateSettings({ panelShortcut: accelerator })
  }

  return (
    <>
      <div className="section-title">{t('prefs.panel')}</div>
      <div className="field">
        <div className="field-label">{t('prefs.panelShortcut')}</div>
        <div className="input-row">
          <button
            className={`button shortcut-field${recording ? ' recording' : ''}`}
            onClick={() => {
              setProblem(null)
              setRecording(!recording)
            }}
            onKeyDown={onKeyDown}
            onBlur={() => setRecording(false)}
          >
            {recording ? t('prefs.panelPress') : current ? shortcutLabel(current, mac) : t('none')}
          </button>
          <button className="button" disabled={chosen === null} onClick={() => void updateSettings({ panelShortcut: null })}>
            {t('prefs.panelDefault')}
          </button>
          <button className="button" disabled={current === ''} onClick={() => void updateSettings({ panelShortcut: '' })}>
            {t('none')}
          </button>
        </div>
        {problem ? (
          <p className="error">{problem}</p>
        ) : status === 'taken' ? (
          <p className="error">{t('prefs.panelTaken')}</p>
        ) : status === 'unsupported' ? (
          <p className="hint">{t('prefs.panelUnsupported', { command: `keestore ${PANEL_ARG}` })}</p>
        ) : null}
      </div>
      <p className="hint">{t('prefs.panelText')}</p>
    </>
  )
}

function Preferences({ initial }: { initial?: PrefTab }): ReactNode {
  const settings = useStore((s) => s.settings)
  const [tab, setTab] = useState<PrefTab>(() => initial ?? ((sessionStorage.getItem('keestore.prefTab') as PrefTab) || 'general'))
  const choose = (t: PrefTab): void => {
    setTab(t)
    sessionStorage.setItem('keestore.prefTab', t)
  }
  const keyFileCount = Object.keys(settings.keyFiles).length
  const decisionCount = Object.keys(settings.browserDecisions ?? {}).length
  const [touchId, setTouchId] = useState(false)
  useEffect(() => void window.keestore.touchIdAvailable().then(setTouchId), [])
  return (
    <Dialog title={t('settings')} icon="gear" className="settings-dialog">
      <div className="pref-layout">
        <div className="pref-tabs" role="tablist" aria-orientation="vertical">
          {PREF_TABS.map(([id, icon]) => (
            <button key={id} role="tab" aria-selected={tab === id} title={prefTabName(id)} className={`pref-tab${tab === id ? ' on' : ''}`} onClick={() => choose(id)}>
              <Glyph name={icon} size={20} />
              <span>{prefTabName(id)}</span>
            </button>
          ))}
        </div>
        {/* Keyed by category: each page opens scrolled to its top. */}
        <div className="pref-page" role="tabpanel" key={tab}>
          {tab === 'general' && (
            <div className="form">
              <div className="section-title">{t('prefs.startup')}</div>
              <Check label={t('prefs.launchAtStartup')} value={settings.launchAtStartup} onChange={(launchAtStartup) => void updateSettings({ launchAtStartup })} />
              <Check
                label={t(window.keestore.platform === 'darwin' ? 'prefs.launchMinimizedMac' : 'prefs.launchMinimized')}
                value={settings.launchMinimized}
                onChange={(launchMinimized) => void updateSettings({ launchMinimized })}
              />
              <Check label={t('prefs.reopen')} value={settings.reopenLast} onChange={(reopenLast) => void updateSettings({ reopenLast })} />
              <Check label={t('prefs.minimizeAfterUnlock')} value={settings.minimizeAfterUnlock} onChange={(minimizeAfterUnlock) => void updateSettings({ minimizeAfterUnlock })} />
              <Check label={t('prefs.hideAfterCopy')} value={settings.hideAfterCopy} onChange={(hideAfterCopy) => void updateSettings({ hideAfterCopy })} />
              <Choice
                label={t('prefs.autoSave')}
                value={settings.autoSave}
                options={[
                  ['off', t('prefs.autoSaveOff')],
                  ['change', t('prefs.autoSaveChange')]
                ]}
                onChange={(autoSave) => void updateSettings({ autoSave })}
              />
              <Check label={t('prefs.confirmOpenFile')} value={settings.confirmOpenFile} onChange={(confirmOpenFile) => void updateSettings({ confirmOpenFile })} />
              <label className="checkbox" title={t('prefs.updateCheckTip')}>
                <input type="checkbox" checked={settings.updateCheck === true} onChange={(e) => void updateSettings({ updateCheck: e.target.checked })} />
                {t('prefs.updateCheck')}
              </label>

              <div className="section-title">{t('prefs.interface')}</div>
              <Choice
                label={t('prefs.language')}
                value={settings.language}
                options={[['system', t('prefs.system')], ...LANGUAGES]}
                onChange={(language) => void updateSettings({ language })}
              />
              <Choice
                label={t('prefs.theme')}
                value={settings.theme}
                options={[
                  ['system', t('prefs.system')],
                  ['light', t('prefs.light')],
                  ['dark', t('prefs.dark')]
                ]}
                onChange={(theme) => void updateSettings({ theme })}
              />
              <Choice
                label={t('prefs.inspectorPosition')}
                value={settings.inspectorPosition}
                options={[
                  ['right', t('prefs.inspectorRight')],
                  ['bottom', t('prefs.inspectorBottom')]
                ]}
                onChange={(inspectorPosition) => void updateSettings({ inspectorPosition })}
              />
              <Check label={t('prefs.showInspector')} value={settings.showInspector} onChange={showInspector} />
              <TextSize />

              <div className="section-title">{t('prefs.newEntries')}</div>
              <Check label={t('prefs.confirmTrash')} value={settings.confirmTrash} onChange={(confirmTrash) => void updateSettings({ confirmTrash })} />
              <p className="hint">{t('prefs.confirmTrashText')}</p>
              <Check label={t('prefs.newEntryPassword')} value={settings.newEntryPassword} onChange={(newEntryPassword) => void updateSettings({ newEntryPassword })} />
              <Check label={t('prefs.newEntryGroupIcon')} value={settings.newEntryGroupIcon} onChange={(newEntryGroupIcon) => void updateSettings({ newEntryGroupIcon })} />

              <PanelShortcut />
              <label className="checkbox">
                <input type="checkbox" checked={settings.panelTotp} onChange={(e) => void updateSettings({ panelTotp: e.target.checked })} />
                {t('prefs.panelTotp')}
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={settings.panelKeepSearch} onChange={(e) => void updateSettings({ panelKeepSearch: e.target.checked })} />
                {t('prefs.panelKeepSearch')}
              </label>
              <label className="checkbox" title={t('prefs.matchWindowTitlesTip')}>
                <input type="checkbox" checked={settings.matchWindowTitles} onChange={(e) => void updateSettings({ matchWindowTitles: e.target.checked })} />
                {t('prefs.matchWindowTitles')}
              </label>
            </div>
          )}
          {tab === 'security' && (
            <div className="form">
              <label className="field">
                <div className="field-label">{t('prefs.clear')}</div>
                <select value={settings.clipboardClearSeconds} onChange={(e) => void updateSettings({ clipboardClearSeconds: Number(e.target.value) })}>
                  {[10, 20, 30, 60, 120, 0].map((s) => (
                    <option key={s} value={s}>
                      {s ? t('prefs.seconds', { n: s }) : t('never')}
                    </option>
                  ))}
                </select>
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={settings.clipboardClearOnQuit} onChange={(e) => void updateSettings({ clipboardClearOnQuit: e.target.checked })} />
                {t('prefs.clearOnQuit')}
              </label>
              {window.keestore.platform === 'darwin' && (
                <>
                  <label className="checkbox">
                    <input type="checkbox" checked={settings.clipboardThisMacOnly} onChange={(e) => void updateSettings({ clipboardThisMacOnly: e.target.checked })} />
                    {t('prefs.thisMac')}
                  </label>
                  <p className="hint">{t('prefs.thisMacText')}</p>
                </>
              )}
              <label className="field">
                <div className="field-label">{t('prefs.idle')}</div>
                <select value={settings.lockAfterIdleMinutes} onChange={(e) => void updateSettings({ lockAfterIdleMinutes: Number(e.target.value) })}>
                  {[1, 5, 10, 15, 30, 60, 0].map((m) => (
                    <option key={m} value={m}>
                      {m ? t('prefs.minutes', { n: m }) : t('never')}
                    </option>
                  ))}
                </select>
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={settings.lockOnSleep} onChange={(e) => void updateSettings({ lockOnSleep: e.target.checked })} />
                {t('prefs.sleep')}
              </label>
              <Check label={t('prefs.hideTotp')} value={settings.hideTotp} onChange={(hideTotp) => void updateSettings({ hideTotp })} />
              {(touchId || settings.touchId) && (
                <>
                  <label className="checkbox">
                    <input type="checkbox" checked={settings.touchId} onChange={(e) => void updateSettings({ touchId: e.target.checked })} />
                    {t('prefs.touchId')}
                  </label>
                  <p className="hint">{t('prefs.touchIdText')}</p>
                </>
              )}
              <div className="section-title">{t('prefs.keyFiles')}</div>
              <label className="checkbox">
                <input type="checkbox" checked={settings.rememberKeyFiles} onChange={(e) => void updateSettings({ rememberKeyFiles: e.target.checked })} />
                {t('prefs.remember')}
              </label>
              <p className="hint">{t('prefs.rememberText')}</p>
              <div className="input-row">
                <button
                  className="button"
                  disabled={keyFileCount === 0}
                  onClick={() => void window.keestore.forgetAllKeyFiles().then((s) => useStore.setState({ settings: s }))}
                >
                  {t('prefs.forgetKeyFiles')}
                </button>
                <span className="hint">{keyFileCount === 0 ? t('prefs.noneStored') : t('prefs.stored', { n: keyFileCount })}</span>
              </div>
            </div>
          )}
          {tab === 'browser' && (
            <div className="form">
              <label className="checkbox">
                <input type="checkbox" checked={settings.browserIntegration} onChange={(e) => void updateSettings({ browserIntegration: e.target.checked })} />
                {t('prefs.integration')}
              </label>
              {settings.browserIntegration && <BrowserHosts />}
              <Check label={t('prefs.browserAllDatabases')} value={settings.browserAllDatabases} onChange={(browserAllDatabases) => void updateSettings({ browserAllDatabases })} />
              <p className="hint">{t('prefs.browserAllDatabasesText')}</p>
              <Check label={t('prefs.browserExpired')} value={settings.browserExpired} onChange={(browserExpired) => void updateSettings({ browserExpired })} />
              <Check label={t('prefs.browserAutoAllow')} value={settings.browserAutoAllow} onChange={(browserAutoAllow) => void updateSettings({ browserAutoAllow })} />
              <p className={settings.browserAutoAllow ? 'hint warning' : 'hint'}>{t('prefs.browserAutoAllowText')}</p>
              {settings.browserAutoAllow && (
                <Check label={t('prefs.systemNotifications')} value={settings.systemNotifications} onChange={(systemNotifications) => void updateSettings({ systemNotifications })} />
              )}
              <div className="field">
                <div className="field-label">{t('prefs.access')}</div>
                <div className="input-row">
                  <button className="button" disabled={decisionCount === 0} onClick={() => void updateSettings({ browserDecisions: {} })}>
                    {t('prefs.forgetDecisions')}
                  </button>
                  <span className="hint">{decisionCount === 0 ? t('prefs.noneRemembered') : t('prefs.remembered', { n: decisionCount })}</span>
                </div>
                <p className="hint">{t('prefs.decisionsText')}</p>
              </div>
              <p className="hint">
                {t('prefs.browserText')}
              </p>
            </div>
          )}
          {tab === 'ssh' && (
            <div className="form">
              <label className="checkbox">
                <input type="checkbox" checked={settings.sshAgent} onChange={(e) => void updateSettings({ sshAgent: e.target.checked })} />
                {t('ssh.enable')}
              </label>
              {window.keestore.platform === 'win32' && (
                <label className="field">
                  <div className="field-label">{t('ssh.windowsAgent')}</div>
                  <select value={settings.sshWindowsAgent} onChange={(e) => void updateSettings({ sshWindowsAgent: e.target.value as WindowsAgent })}>
                    <option value="openssh">{t('ssh.agentOpenSsh')}</option>
                    <option value="pageant">{t('ssh.agentPageant')}</option>
                    <option value="both">{t('ssh.agentBoth')}</option>
                  </select>
                </label>
              )}
              {settings.sshAgent && <SshState />}
              <p className="hint">{t('ssh.enableText')}</p>
            </div>
          )}
          {tab === 'account' && <AccountSettings />}
        </div>
      </div>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button primary" onClick={close} autoFocus>
          {t('done')}
        </button>
      </div>
    </Dialog>
  )
}

/** The host Load from URL asks: null when there is no web address. */
function iconHost(url: string): string | null {
  const parsed = parseUrl(url)
  return parsed && /^https?:$/.test(parsed.url.protocol) && !hostProblem(parsed.url.hostname) ? parsed.url.host : null
}

function IconPicker(props: { current: number; currentCustom: string | null; url?: string; onPick: (n: number, customIcon: string | null) => void }): ReactNode {
  const docId = useStore((s) => s.docId)
  const list = useVault<CustomIconView[]>(docId ? { action: 'icons', doc: docId } : null)
  const missing = useVault<string[]>(docId ? { action: 'missingIcons', doc: docId } : null) ?? []
  const readOnly = useStore((s) => s.readOnly)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
      window.keestore.cancelSiteIcon()
    }
  }, [])
  // A click chooses; OK (or a double-click) applies the choice (CR-049).
  const [chosen, setChosen] = useState<{ n: number; custom: string | null }>({ n: props.current, custom: props.currentCustom })
  const usage = useVault<number>(docId && confirming ? { action: 'iconUsage', doc: docId, id: confirming } : null) ?? 0
  if (!docId) return null
  const custom = list ?? []
  const host = iconHost(props.url ?? '')
  const apply = (n: number, customIcon: string | null): void => {
    props.onPick(n, customIcon)
    close()
  }

  const addImage = async (): Promise<void> => {
    setError(null)
    try {
      const file = await window.keestore.openImageDialog()
      if (!file) return
      const png = await toIconPng(file.data)
      const id = await addCustomIcon(png, file.name.replace(/\.[^.]+$/, ''))
      if (id) setChosen({ n: props.current, custom: id })
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const loadFromUrl = async (): Promise<void> => {
    if (!host) return
    setError(null)
    setLoading(true)
    try {
      const data = await window.keestore.loadSiteIcon(props.url ?? '')
      if (!open.current) return
      if (!data) return setError(t('icons.none', { host }))
      const png = await toIconPng(data)
      if (!open.current) return
      const id = await addCustomIcon(png, host, true)
      if (id && open.current) setChosen({ n: props.current, custom: id })
    } catch (err) {
      if (open.current) setError(errorMessage(err))
    } finally {
      if (open.current) setLoading(false)
    }
  }

  return (
    <Dialog title={t('icons.title')} className="icon-picker">
      {/* One page (CR-049): the standard icons, then the database's own under them. */}
      <div className="icon-grid standard">
        {Array.from({ length: KP_ICON_COUNT }, (_, n) => (
          <button
            key={n}
            className={`icon-cell${n === chosen.n && !chosen.custom ? ' on' : ''}`}
            aria-pressed={n === chosen.n && !chosen.custom}
            onClick={() => setChosen({ n, custom: null })}
            onDoubleClick={() => apply(n, null)}
          >
            <KpIcon n={n} size={24} />
          </button>
        ))}
      </div>

      <h3 className="icon-section">
        {t('icons.custom')} {custom.length > 0 && <span className="tab-count">{custom.length}</span>}
        {missing.length > 0 && (
          <button
            type="button"
            className="icon-button"
            title={readOnly ? t('db.readOnly') : t('icons.suggestTip', { names: missing.join(', ') })}
            aria-label={t('icons.suggest')}
            disabled={readOnly}
            onClick={() => void addSuggestedIcons()}
          >
            <Glyph name="rocket" size={13} />
          </button>
        )}
      </h3>
      {custom.length === 0 ? (
        <p className="hint">{t('icons.empty')}</p>
      ) : (
        <div className="icon-grid custom">
          {custom.map((icon) => (
            <button
              key={icon.id}
              className={`icon-cell${icon.id === chosen.custom ? ' on' : ''}${icon.id === confirming ? ' marked' : ''}`}
              aria-pressed={icon.id === chosen.custom}
              title={t('icons.tip', { name: icon.name || t('icons.unnamed') })}
              onClick={() => setChosen({ n: chosen.n, custom: icon.id })}
              onDoubleClick={() => apply(chosen.n, icon.id)}
              onContextMenu={(e) => {
                e.preventDefault()
                void window.keestore
                  .showContextMenu([{ id: 'delete', label: t('icons.delete') }])
                  .then((choice) => choice === 'delete' && setConfirming(icon.id))
              }}
            >
              <img src={customIconUrl(icon.data)} width={24} height={24} alt={icon.name} draggable={false} className="custom-icon" />
            </button>
          ))}
        </div>
      )}
      {confirming && (
        <div className="confirm-bar">
          <span>
            {t('icons.confirm')} {usage > 0 ? t('icons.used', { n: usage }) : t('icons.unused')}
          </span>
          <button className="button" onClick={() => setConfirming(null)}>
            {t('cancel')}
          </button>
          <button
            className="button danger"
            onClick={() => {
              void deleteCustomIcon(confirming)
              if (chosen.custom === confirming) setChosen({ n: chosen.n, custom: null })
              setConfirming(null)
            }}
          >
            {t('delete')}
          </button>
        </div>
      )}

      {error && <div className="error">{error}</div>}
      <div className="modal-buttons">
        <button className="button" disabled={loading} onClick={() => void addImage()}>
          {t('icons.add')}
        </button>
        {props.url !== undefined && (
          <button className="button" disabled={!host || loading} title={host ? t('icons.loadTip', { host }) : t('icons.badUrl')} onClick={() => void loadFromUrl()}>
            {loading ? t('icons.loading') : t('icons.load')}
          </button>
        )}
        <span className="spacer" />
        <button className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button className="button primary" onClick={() => apply(chosen.n, chosen.custom)}>
          {t('ok')}
        </button>
      </div>
    </Dialog>
  )
}

function AutoTypePermission(): ReactNode {
  return (
    <Dialog title={t('autotype.permission')}>
      <p>{t('autotype.permissionText')}</p>
      <p>{t('autotype.permissionThen')}</p>
      <div className="modal-buttons">
        <button className="button" onClick={close}>
          {t('cancel')}
        </button>
        <span className="spacer" />
        <button
          className="button primary"
          onClick={() => {
            close()
            void window.keestore.autoTypePermission()
          }}
        >
          {t('autotype.openSettings')}
        </button>
      </div>
    </Dialog>
  )
}

/** What KeeStore builds on, as in the README's credits: name, address, what it gives. */
const CREDITS: [string, string, () => string][] = [
  ['Font Awesome Free', 'https://fontawesome.com', () => t('about.credit.icons')],
  ['kdbxweb', 'https://github.com/keeweb/kdbxweb', () => t('about.credit.kdbx')],
  ['hash-wasm', 'https://github.com/Daninet/hash-wasm', () => t('about.credit.argon2')],
  ['koffi', 'https://koffi.dev', () => t('about.credit.koffi')],
  ['bcrypt-pbkdf', 'https://github.com/joyent/node-bcrypt-pbkdf', () => t('about.credit.bcrypt')],
  ['TweetNaCl.js', 'https://github.com/dchest/tweetnacl-js', () => t('about.credit.nacl')],
  ['jsQR', 'https://github.com/cozmo/jsQR', () => t('about.credit.qr')],
  ['KeePassXC-Browser', 'https://github.com/keepassxreboot/keepassxc-browser', () => t('about.credit.browser')],
  ['MacPass', 'https://github.com/MacPass/MacPass', () => t('about.credit.macpass')]
]

/** About KeeStore: the application menu on macOS, the Help menu elsewhere. */
function About(): ReactNode {
  return (
    <Dialog title={t('menu.about', { app: 'KeeStore' })} icon="info" className="about" wide>
      <Logo size={48} />
      <p className="about-name">KeeStore</p>
      <p>{t('about.version', { version: window.keestore.version })}</p>
      <p className="about-description">{t('about.description')}</p>
      <p>{t('about.license')}</p>
      <p>
        <a href={PROJECT_URL} target="_blank" rel="noreferrer">
          {t('about.website')}
        </a>
      </p>
      <section className="about-credits">
        <h3>{t('about.credits')}</h3>
        <ul>
          {CREDITS.map(([name, url, what]) => (
            <li key={name}>
              <a href={url} target="_blank" rel="noreferrer">
                {name}
              </a>
              {' — '}
              {what()}
            </li>
          ))}
        </ul>
      </section>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button primary" onClick={close} autoFocus>
          {t('close')}
        </button>
      </div>
    </Dialog>
  )
}

export function Modals(): ReactNode {
  const modal: Modal | null = useStore((s) => s.modal)
  if (!modal) return null
  switch (modal.type) {
    case 'unsaved':
      return <UnsavedEdit then={modal.then} />
    case 'unsaved-database':
      return <UnsavedDatabase />
    case 'confirm-delete':
      return <ConfirmDelete {...modal.ids} />
    case 'new-database':
      return <NewDatabase />
    case 'generator':
      return <Generator onUse={modal.onUse} />
    case 'preferences':
      return <Preferences initial={modal.tab} />
    case 'customize-toolbar':
      return <CustomizeToolbar />
    case 'about':
      return <About />
    case 'update-notes':
      return <ReleaseNotes release={modal.release} />
    case 'update-result':
      return <UpdateResultDialog text={modal.text} />
    case 'database-settings':
      return <DatabaseSettings />
    case 'autotype-permission':
      return <AutoTypePermission />
    case 'template':
      return <MakeTemplate entryId={modal.entryId} keep={modal.keep} />
    case 'empty-bin':
      return <EmptyBin />
    case 'confirm-attach':
      return <ConfirmAttach entryId={modal.entryId} files={modal.files} />
    case 'confirm-remove-field':
      return <ConfirmRemoveField name={modal.name} onConfirm={modal.onConfirm} />
    case 'new-tag':
      return <NewTag ids={modal.ids} />
    case 'confirm-remove-tag':
      return <ConfirmRemoveTag tag={modal.tag} ids={modal.ids} />
    case 'confirm-sign-out':
      return <ConfirmSignOut email={modal.email} />
    case 'name-search':
      return <NameSearch query={modal.query} />
    case 'export-group':
      return <ExportGroup groupId={modal.groupId} />
    case 'export':
      return <ExportDialog format={modal.format} />
    case 'share':
      return <ShareDialog doc={modal.doc} kind={modal.kind} ids={modal.ids} />
    case 'open-share':
      return <OpenShareDialog link={modal.link} />
    case 'export-done':
      return <ExportDoneDialog done={modal.done} />
    case 'import':
      return <ImportDialog loaded={modal.loaded} />
    case 'import-summary':
      return <ImportDone summary={modal.summary} name={modal.name} />
    case 'passkey-import':
      return <PasskeyImport loaded={modal.loaded} doc={modal.doc} entryId={modal.entryId} replaces={modal.replaces} />
    case 'passkey-export':
      return <PasskeyExport doc={modal.doc} entryId={modal.entryId} />
    case 'passkey-target':
      return <PasskeyTarget entries={modal.entries} />
    case 'notes-preview':
      return <NotesPreview title={modal.title} notes={modal.notes} monospace={modal.monospace} />
    case 'attachment-preview':
      return <AttachmentPreview name={modal.name} data={modal.data} />
    case 'attachment-open':
      return <AttachmentOpen name={modal.name} data={modal.data} />
    case 'icon-picker':
      return <IconPicker current={modal.current} currentCustom={modal.currentCustom} url={modal.url} onPick={modal.onPick} />
  }
}
