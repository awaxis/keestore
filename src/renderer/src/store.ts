import { fileMark } from './fileMark'
import { copyBackground } from './background'
import type { ClipboardClear } from '@shared/clipboardClear'
import { currentLanguage, setLanguage, t } from '@shared/i18n'
import { create } from 'zustand'
import type { TypeResult } from '@shared/autotype'
import { DEFAULT_PRESET_ID, defaultGeneratorPreset, defaultSettings, type UsedEntry, type TabHandoff, type KeyFileRef, type KeyedRequest, type ContextMenuItem, type GeneratorPreset, type MenuAt, type Settings } from '@shared/api'
import * as K from './kdbx/database'
import { isExecutable } from '@shared/attachments'
import * as Q from './kdbx/search'
import * as Tpl from './kdbx/templates'
import * as T from './kdbx/treeState'
import type { PresetList } from './kdbx/generatorPresets'
import { generateFor } from './wordLists'
import { withSuggested } from '@shared/suggestedPresets'
import { totpCode, type Totp } from './kdbx/totp'
import { inspected, prune, type Rows, type Selection } from './selection'
import { AUTO_SAVE_DELAY, STRIPE_RETURN, TabTimers, autoSaveDue } from './unsaved'
import { KeepsChangingError, writeChecked } from './saveFlow'
import { clearGenerated, forgetGenerated, useRecent } from './recentPasswords'
import { DROP_ASK_ABOVE } from './fileDrop'
import type { Added, BrowserSite, ColumnTarget, CsvOptions, ExportDone, ExportFormat, ImportKind, ImportLoaded, ImportSummary, PasskeysImported, PasskeysLoaded, BinContents, CopyMenuFacts, Created, DocInfo, EngineRequest, Merged, Unlocked, EntryMenuFacts, EntryRow, GroupDetails, GroupMenuFacts, ItemInfo, Pasted, RefField, SidebarView, TemplateMenuView, Undone } from '@shared/engine'
import { readPredefined, SECTIONS_KEY } from './predefined'
import { noteGoneShares } from './components/SharesGoneStripe'
import { entryRequest, groupRequest, prepareView, refreshViews, vaultRequest } from './vaultLink'
import type { EngineResult } from '@shared/api'
import type { Release } from '@shared/updates'
import { parseTags, spelled } from './kdbx/tags'
import { isShareLocation } from '@shared/share'
import { hostedName, isHostedLocation, parseVersion, type HostedOverview, type HostedState } from '@shared/hosted'
import { hostedProblemText } from './hostedText'

export type Focus = 'group' | 'entry'

export type Modal =
  | { type: 'unsaved'; then: () => void }
  | { type: 'confirm-delete'; ids: { kind: 'entry' | 'group'; ids: string[] } }
  | { type: 'unsaved-database'; then: () => void }
  | { type: 'new-database' }
  /** Hosted databases (CR-100): those of the account, and a copy of an open one sent to it. */
  | { type: 'open-hosted' }
  | { type: 'copy-to-account'; doc: string }
  | { type: 'hosted-versions' | 'hosted-rename' | 'hosted-delete'; location: string; name: string; /** Shown again after. */ back?: Modal }
  | { type: 'generator'; onUse?: (pw: string) => void }
  /** `tab`: the one to show (Share… sends to Account). */
  /** `back`: the dialog shown again when Settings closes. */
  | { type: 'preferences'; tab?: 'account' | 'icon-sets'; back?: Modal }
  /** Sign Out in the avatar's menu (CR-092). */
  | { type: 'confirm-sign-out'; email: string }
  /** Forgetting the entries used last (CR-096); `settings`: asked from Settings, which come back. */
  | { type: 'clear-used'; settings: boolean }
  /** The background of the Overview page (CR-097). */
  | { type: 'overview-background'; settings?: boolean }
  | { type: 'customize-toolbar' }
  | { type: 'about' }
  /** Update check (CR-022): the notes of a newer release, and the answer to Check for Updates…. */
  | { type: 'update-notes'; release: Release }
  | { type: 'update-result'; text: string }
  | { type: 'database-settings' }
  | { type: 'autotype-permission' }
  | { type: 'export-group'; groupId: string }
  /** Share… (CR-072): entries, or one group, of a database. */
  | { type: 'share'; doc: string; kind: 'entry' | 'group'; ids: string[] }
  /** Open Shared Link…: `link` when one was pasted on the welcome screen. */
  | { type: 'open-share'; link: string | null }
  | { type: 'export'; format: ExportFormat }
  | { type: 'export-done'; done: ExportDone }
  | { type: 'import'; loaded: ImportLoaded }
  | { type: 'import-summary'; summary: ImportSummary; name: string }
  /** .passkey files (CR-067): some can't be read, or the one read would replace an entry's passkey. */
  | { type: 'passkey-import'; loaded: PasskeysLoaded; doc: string; entryId: string | null; replaces: boolean }
  /** Export Passkey…: the file holds the private key, said before it is written. */
  | { type: 'passkey-export'; doc: string; entryId: string }
  /** Import Passkey… with several entries selected: which one gets it. */
  | { type: 'passkey-target'; doc: string; entries: ItemInfo[] }
  | { type: 'template'; entryId: string; keep: boolean }
  | { type: 'empty-bin' }
  /** Files dropped on an entry, more than the size attachments are meant for (CR-051). */
  | { type: 'confirm-attach'; entryId: string; files: K.FileData[] }
  /** Removing a custom field while editing an entry (BUG-017). */
  | { type: 'confirm-remove-field'; name: string; onConfirm: () => void }
  | { type: 'attachment-preview'; name: string; data: ArrayBuffer }
  /** A long note, larger (CR-039). Closed with the other dialogs when the database locks. */
  /** For the entry edited (`entry`): `field` is offered first (CR-068). */
  | { type: 'insert-reference'; entry: string; field: RefField; onInsert: (text: string) => void }
  | { type: 'notes-preview'; title: string; notes: string; monospace: boolean }
  | { type: 'attachment-open'; name: string; data: ArrayBuffer }
  /** Tags from the Searches & Tags panel (CR-053): a new tag for entries, removing a tag from all, naming a pinned search. */
  | { type: 'new-tag'; ids: string[] }
  | { type: 'confirm-remove-tag'; tag: string; ids: string[] }
  | { type: 'name-search'; query: string }
  | { type: 'icon-picker'; current: number; currentCustom: string | null; url?: string; onPick: (icon: number, customIcon: string | null) => void }

/** A question from the browser extension. Kept apart from `modal`, so it never replaces the user's own dialog. */
/**
 * An unlocked database, as the window knows it: the vault holds the database itself (CR-057). A new object at each
 * unlock, so code that waited can tell the database it started with from one locked and unlocked again since.
 */
export interface Unlock {
  /** Its root group. */
  readonly root: string
}

/** A password to generate for the browser extension (CR-069: its other questions have their own window). */
export type BrowserPrompt = { type: 'generate'; resolve: (password: string | null) => void }

/**
 * The item being edited. `fresh`: a new item, held by the vault apart from the database until Done (into `group`);
 * Cancel leaves no trace of it. `generated`: the browser password it was made for (CR-050).
 */
export type Draft =
  | { kind: 'entry'; id: string; data: K.EntryDraft; fresh?: { group: string; generated?: string } }
  | { kind: 'group'; id: string; data: K.GroupDraft; fresh?: { group: string } }

/** A database tab, for the tab bar. */
export interface Tab {
  id: string
  filePath: string | null
  dirty: boolean
  locked: boolean
  /** Its location can be read but not written (CR-047). */
  readOnly: boolean
}

/** The items of a multiple selection, in the order shown. */
export interface Multi {
  kind: Focus
  ids: string[]
  anchor: string | null
}

interface State {
  settings: Settings
  /** Hosted databases (CR-100), as the main process last told. */
  hosted: HostedOverview
  /** Open databases, in tab order. The active one's state is the fields below. */
  tabs: Tab[]
  /** The window's title, shown in the title bar KeeStore draws (CR-061). */
  title: string
  docId: string | null
  view: 'welcome' | 'unlock' | 'main'
  /** The database's location: a file path, or another storage provider's address (CR-047). */
  filePath: string | null
  /** The location can be read but not written: nothing can be changed or saved there (CR-047). */
  readOnly: boolean
  /** The tab's database is unlocked: the vault holds it (CR-057). */
  db: Unlock | null
  /** Bumped after every change of the database so components re-render. */
  rev: number
  /** Bumped when keys were added to the SSH agent or removed from it. */
  sshRev: number
  dirty: boolean
  /** The last change came from a merge and the file on disk lacks it (8.4): the stripe says so. */
  diskLacks: boolean
  /** Why the last save failed, until a save succeeds. Shown in the stripe; stops auto-save. */
  saveError: string | null
  /** The unsaved changes stripe was closed: it comes back at the next change or after a while. */
  stripeDismissed: boolean
  selectedGroupId: string | null
  selectedEntryId: string | null
  /** Several items selected: at least two. The selected entry or group above is one of them. */
  multi: Multi | null
  focus: Focus
  /** The Overview page takes the place of the list and the inspector (CR-096). Choosing a group, an entry or a search leaves it. */
  overview: boolean
  expanded: Set<string>
  search: string
  searchOptions: Q.SearchOptions
  /** The search options panel under the search field. */
  searchPanelOpen: boolean
  /** The search bar shown above the entries list by Search or Find, the toolbar having none (CR-071). */
  listSearch: boolean
  draft: Draft | null
  draftChanged: boolean
  modal: Modal | null
  browserPrompts: BrowserPrompt[]
  /** The entries used last on this computer (CR-096), last used first. */
  used: readonly UsedEntry[]
  toast: string | null
  clipboardClear: ClipboardClear | null
  busy: string | null
  /** The tabs being unlocked now: an unlock goes on in its tab while another one is shown. */
  unlocking: ReadonlySet<string>
  /** The databases being written to disk now, by tab id (CR-041). */
  writing: ReadonlySet<string>
  /**
   * The entries the list showed before their tags changed (CR-053): it keeps showing them, so they can be tagged
   * again, until another search or group is chosen. `tag`: the tag the search was for, kept in the Tags list meanwhile.
   */
  held: { db: Unlock; search: string; groupId: string | null; ids: string[]; tag: string | null } | null
}

const api = window.keestore

export const useStore = create<State>(() => ({
  settings: defaultSettings,
  tabs: [],
  title: 'KeeStore',
  docId: null,
  view: 'welcome',
  filePath: null,
  readOnly: false,
  db: null,
  rev: 0,
  dirty: false,
  diskLacks: false,
  saveError: null,
  stripeDismissed: false,
  selectedGroupId: null,
  selectedEntryId: null,
  multi: null,
  focus: 'group',
  overview: false,
  expanded: new Set(),
  search: '',
  searchOptions: loadSearchOptions(),
  searchPanelOpen: false,
  listSearch: false,
  draft: null,
  draftChanged: false,
  modal: null,
  sshRev: 0,
  browserPrompts: [],
  used: [],
  toast: null,
  hosted: { offered: false, databases: [] },
  clipboardClear: null,
  busy: null,
  unlocking: new Set(),
  writing: new Set(),
  held: null
}))

const get = useStore.getState
const set = useStore.setState

// The search panel searches with the same options.
useStore.subscribe((s, prev) => {
  if (s.searchOptions !== prev.searchOptions) syncDocumentState()
})

// The held list (CR-053) ends with another search, group, search options or tab.
useStore.subscribe((s, prev) => {
  if (s.held && (s.search !== prev.search || s.selectedGroupId !== prev.selectedGroupId || s.searchOptions !== prev.searchOptions || s.db !== prev.db)) set({ held: null })
})

// ---------------------------------------------------------------- helpers

/** The names of hosted databases seen in this session: a tab keeps its name when the copy is gone (signed out). */
const hostedNames = new Map<string, string>()

export function fileName(path: string | null): string {
  if (isShareLocation(path)) return t('share.tabName')
  if (path && isHostedLocation(path)) return hostedNames.get(path) ?? t('hosted.tabName')
  const version = parseVersion(path)
  if (version) return t('hosted.versionName', { name: fileName(version.database), n: version.n })
  return path ? path.split(/[\\/]/).pop()! : t('untitled')
}

/** Where a hosted database stands (CR-100); null for a file, or one with no copy here any more. */
export const hostedState = (hosted: HostedOverview, path: string | null): HostedState | null => hosted.databases.find((d) => d.location === path) ?? null

/** What is shown of a location under its name: a file's path, or the account of a hosted database. */
export function placeText(hosted: HostedOverview, path: string | null): string {
  if (parseVersion(path)) return t('hosted.versionPlace')
  if (!path || !isHostedLocation(path)) return path ?? ''
  const account = hostedState(hosted, path)?.account
  return account ? t('hosted.in', { account }) : t('hosted.tabName')
}

/** The main process told where the hosted databases stand. */
export function hostedChanged(hosted: HostedOverview): void {
  for (const d of hosted.databases) hostedNames.set(d.location, d.name)
  set({ hosted })
  for (const id of tabOrder) {
    const d = docOf(id)
    const state = hostedState(hosted, d?.filePath ?? null)
    const readOnly = state?.status === 'read-only' || state?.status === 'gone'
    if (d?.db && state && d.readOnly !== readOnly) patchDoc(id, { readOnly })
  }
  syncDocumentState()
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
export function showToast(message: string, ms = 2500): void {
  clearTimeout(toastTimer)
  set({ toast: message })
  toastTimer = setTimeout(() => set({ toast: null }), ms)
}

/** A read-only database can't be changed (CR-047): says so, and returns true. */
function refusedReadOnly(): boolean {
  const { readOnly, filePath, db } = get()
  if (readOnly && db) showToast(t('toast.readOnly', { file: fileName(filePath) }))
  return readOnly && !!db
}

/** The database was edited while a later version was read. */
class ChangedError extends Error {}

/** A refusal of the vault as the error the window used to get from the database code. */
function vaultError(r: EngineResult): Error {
  if (r.ok) return new Error()
  switch (r.error) {
    case 'wrong-key':
      return new K.WrongKeyError(t('error.wrongKey'))
    case 'not-keepass':
      return new K.NotKeePassError(t('error.notKeePass'))
    case 'changed':
      return new ChangedError()
    case 'other-key':
      return new K.OtherMasterKeyError(t('error.otherKey'))
    default:
      return new Error(r.detail ?? r.error)
  }
}

/** Asks the vault; its refusal is thrown. */
export async function fromVault<T>(request: EngineRequest): Promise<T> {
  const r = await vaultRequest(request)
  if (!r.ok) throw vaultError(r)
  return r.value as T
}

function errorMessage(err: unknown): string {
  // Electron adds its own (English) words to an error from the main process.
  return (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
}

// ---------------------------------------------------------------- documents (tabs)

/** The per-database part of the state. The active tab's lives in the store; the others are parked here. */
type DocFields = Pick<
  State,
  | 'view'
  | 'filePath'
  | 'readOnly'
  | 'db'
  | 'dirty'
  | 'diskLacks'
  | 'saveError'
  | 'stripeDismissed'
  | 'selectedGroupId'
  | 'selectedEntryId'
  | 'multi'
  | 'focus'
  | 'overview'
  | 'expanded'
  | 'search'
  | 'draft'
  | 'draftChanged'
>

/** Bookkeeping that never needs a re-render. */
interface DocMeta {
  /** SHA-256 of the file as last read or written, to notice changes made elsewhere. */
  diskHash: string | null
  /** The stored copy's version as last read or written: a save over a newer copy is refused (CR-047). */
  diskVersion: string | null
  /** Bumped on every change, so a save knows whether edits happened while it ran. */
  changes: number
  /** A version on disk that could not be merged; reported once. */
  failedHash: string | null
  /** When it was last unlocked (or created), in this session. */
  unlockedAt: number | null
  /** Its master key was changed since: the new one must be typed once. */
  keyChanged: boolean
  /** The tree when it was locked, for the next unlock. */
  tree: T.TreeState | null
  /** The vault letting it go after a lock: the tree is known when it is done. */
  locking: Promise<void> | null
}

const parked = new Map<string, DocFields>()
const docMeta = new Map<string, DocMeta>()
let tabOrder: string[] = []
let nextDocId = 1
/** The first window's databases are doc1, doc2…; another window's wN-doc1… (CR-059): no two windows use the same name. */
const docPrefix = api.windowSerial > 1 ? `w${api.windowSerial}-` : ''
const newDocId = (): string => `${docPrefix}doc${nextDocId++}`

function snapshot(): DocFields {
  const s = get()
  return {
    view: s.view,
    filePath: s.filePath,
    readOnly: s.readOnly,
    db: s.db,
    dirty: s.dirty,
    diskLacks: s.diskLacks,
    saveError: s.saveError,
    stripeDismissed: s.stripeDismissed,
    selectedGroupId: s.selectedGroupId,
    selectedEntryId: s.selectedEntryId,
    multi: s.multi,
    focus: s.focus,
    overview: s.overview,
    expanded: s.expanded,
    search: s.search,
    draft: s.draft,
    draftChanged: s.draftChanged
  }
}

function blankDoc(filePath: string | null, view: DocFields['view'] = 'unlock'): DocFields {
  return {
    view,
    filePath,
    readOnly: false,
    db: null,
    dirty: false,
    diskLacks: false,
    saveError: null,
    stripeDismissed: false,
    selectedGroupId: null,
    selectedEntryId: null,
    multi: null,
    focus: 'group',
    overview: false,
    expanded: new Set(),
    search: '',
    draft: null,
    draftChanged: false
  }
}

/** A document's current state, whether it is the active tab or not. */
function docOf(id: string): DocFields | undefined {
  return id === get().docId ? snapshot() : parked.get(id)
}

function patchDoc(id: string, patch: Partial<DocFields>): void {
  if (id === get().docId) set(patch)
  else {
    const d = parked.get(id)
    if (d) parked.set(id, { ...d, ...patch })
  }
}

const metaOf = (id: string): DocMeta => {
  let m = docMeta.get(id)
  if (!m) docMeta.set(id, (m = { diskHash: null, diskVersion: null, changes: 0, failedHash: null, unlockedAt: null, keyChanged: false, tree: null, locking: null }))
  return m
}

/** Unlocked databases, active one first. */
export function openDocs(): { id: string; db: Unlock; filePath: string | null; readOnly: boolean }[] {
  const active = get().docId
  const ids = active ? [active, ...tabOrder.filter((id) => id !== active)] : tabOrder
  return ids.flatMap((id) => {
    const d = docOf(id)
    return d?.db ? [{ id, db: d.db, filePath: d.filePath, readOnly: d.readOnly }] : []
  })
}

/**
 * Shows another tab. Each tab keeps its selection, search and any edit in progress.
 * Switching tabs from the UI waits until any open dialog is closed.
 */
export function switchTab(id: string): void {
  if (!get().modal) showTab(id)
}

/** Makes a tab the active one, even while a dialog (such as the one that created it) is open. */
function showTab(id: string): void {
  const { docId } = get()
  if (id === docId || !parked.has(id)) return
  if (docId) parked.set(docId, snapshot())
  const next = parked.get(id)!
  parked.delete(id)
  set({ ...next, docId: id, searchPanelOpen: false, rev: get().rev + 1 })
  syncDocumentState()
}

export function switchTabBy(step: number): void {
  const { docId } = get()
  if (tabOrder.length < 2 || !docId) return
  const i = tabOrder.indexOf(docId)
  switchTab(tabOrder[(i + step + tabOrder.length) % tabOrder.length])
}

/** Opens a new tab and shows it. */
function openTab(fields: DocFields, id = newDocId(), at = tabOrder.length): string {
  tabOrder = [...tabOrder.slice(0, at), id, ...tabOrder.slice(at)]
  parked.set(id, fields)
  metaOf(id)
  showTab(id)
  return id
}

/** How many tabs this window has. */
export const tabCount = (): number => tabOrder.length

/** Moves a tab to another place in this window's tab bar. */
export function moveTabTo(id: string, index: number): void {
  if (!tabOrder.includes(id)) return
  const rest = tabOrder.filter((x) => x !== id)
  const at = Math.max(0, Math.min(rest.length, index))
  tabOrder = [...rest.slice(0, at), id, ...rest.slice(at)]
  syncDocumentState()
}

/**
 * Lets another window have a tab (CR-059): applies an edit in progress and waits for saves under way, then removes
 * the tab without locking its database: the vault engine keeps it for the window it goes to. Null if it must stay.
 */
export async function releaseTab(id: string): Promise<TabHandoff | null> {
  if (!tabOrder.includes(id) || (id === get().docId && get().modal)) return null
  await commitDraftOf(id)
  // Saves and merges under way finish first.
  await enqueue(async () => undefined)
  const meta = metaOf(id)
  await meta.locking
  const d = docOf(id)
  if (!d || d.draft || !tabOrder.includes(id) || (id === get().docId && get().modal)) return null
  const tab: TabHandoff = {
    doc: id,
    filePath: d.filePath,
    readOnly: d.readOnly,
    root: d.db?.root ?? null,
    dirty: d.dirty,
    diskLacks: d.diskLacks,
    saveError: d.saveError,
    stripeDismissed: d.stripeDismissed,
    selectedGroupId: d.selectedGroupId,
    selectedEntryId: d.selectedEntryId,
    focus: d.focus,
    overview: d.overview,
    expanded: [...d.expanded],
    search: d.search,
    diskHash: meta.diskHash,
    diskVersion: meta.diskVersion,
    failedHash: meta.failedHash,
    unlockedAt: meta.unlockedAt,
    keyChanged: meta.keyChanged,
    tree: meta.tree && { expanded: [...meta.tree.expanded], known: [...meta.tree.known] }
  }
  detachTab(id)
  return tab
}

/** A tab from another window (CR-059): its database is this window's now, as it was there. */
export function adoptTab(tab: TabHandoff, index: number | null): void {
  if (tabOrder.includes(tab.doc)) return
  const fields: DocFields = {
    ...blankDoc(tab.filePath, tab.root ? 'main' : 'unlock'),
    readOnly: tab.readOnly,
    db: tab.root ? { root: tab.root } : null,
    dirty: tab.dirty,
    diskLacks: tab.diskLacks,
    saveError: tab.saveError,
    stripeDismissed: tab.stripeDismissed,
    selectedGroupId: tab.selectedGroupId ?? tab.root,
    selectedEntryId: tab.selectedEntryId,
    focus: tab.focus,
    overview: tab.overview,
    expanded: new Set(tab.expanded),
    search: tab.search
  }
  const meta = metaOf(tab.doc)
  meta.diskHash = tab.diskHash
  meta.diskVersion = tab.diskVersion
  meta.failedHash = tab.failedHash
  meta.unlockedAt = tab.unlockedAt
  meta.keyChanged = tab.keyChanged
  meta.tree = tab.tree && { expanded: new Set(tab.tree.expanded), known: new Set(tab.tree.known) }
  const at = index === null ? tabOrder.length : Math.max(0, Math.min(tabOrder.length, index))
  // A dialog open here: the tab waits behind it.
  if (get().modal) {
    tabOrder = [...tabOrder.slice(0, at), tab.doc, ...tabOrder.slice(at)]
    parked.set(tab.doc, fields)
    set({ rev: get().rev + 1 })
  } else openTab(fields, tab.doc, at)
  if (tab.dirty) scheduleAutoSave(tab.doc)
  syncDocumentState()
}

/** Removes a tab whose database another window takes: nothing is locked or released. */
function detachTab(id: string): void {
  const i = tabOrder.indexOf(id)
  tabOrder = tabOrder.filter((x) => x !== id)
  docMeta.delete(id)
  forgetTimers(id)
  if (get().docId !== id) {
    parked.delete(id)
    set({ rev: get().rev + 1 })
  } else {
    const nextId = tabOrder[Math.min(i, tabOrder.length - 1)]
    if (nextId) {
      const next = parked.get(nextId)!
      parked.delete(nextId)
      set({ ...next, docId: nextId, modal: null, rev: get().rev + 1 })
    } else {
      set({ ...blankDoc(null, 'welcome'), docId: null, modal: null, rev: get().rev + 1 })
    }
  }
  // Secrets: not kept while no database is unlocked here (CR-050).
  if (!openDocs().length) clearGenerated()
  syncDocumentState()
}

/** Removes the active tab and shows its neighbour, or the welcome screen. */
function closeActiveTab(): void {
  const { docId } = get()
  if (!docId) return
  const i = tabOrder.indexOf(docId)
  tabOrder = tabOrder.filter((id) => id !== docId)
  docMeta.delete(docId)
  // Its database, undo steps and new items go.
  void vaultRequest({ action: 'lock', doc: docId })
  forgetTimers(docId)
  api.sshRelease(docId)
  api.forgetOpenedFiles(docId)
  api.touchIdForget(docId)
  if (!openDocs().some((d) => d.id !== docId)) clearGenerated()
  const nextId = tabOrder[Math.min(i, tabOrder.length - 1)]
  if (nextId) {
    const next = parked.get(nextId)!
    parked.delete(nextId)
    set({ ...next, docId: nextId, modal: null, rev: get().rev + 1 })
  } else {
    set({ ...blankDoc(null, 'welcome'), docId: null, modal: null, rev: get().rev + 1 })
  }
  syncDocumentState()
}

/** Undo or Redo from the Edit menu: the text being typed, or else the last change to the database (CR-048). */
export function undoOrRedo(which: 'undo' | 'redo'): void {
  const el = document.activeElement
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement | null)?.isContentEditable) {
    // The system's own undo of the text, as the menu did before.
    document.execCommand(which)
    return
  }
  void undoInVault(which)
}

let undoing = false

async function undoInVault(which: 'undo' | 'redo'): Promise<void> {
  const { db, docId, draft, readOnly, modal } = get()
  // While editing, Cancel gives up the edit.
  if (!db || !docId || draft || readOnly || modal || undoing) return
  undoing = true
  try {
    const r = await vaultRequest({ action: 'undo', doc: docId, redo: which === 'redo' })
    const undone = r.ok ? (r.value as Undone) : null
    if (!undone?.done) return
    // The item the step changed is shown, unless another tab came to the front meanwhile.
    if (!changedBy(docId) || !undone.shown) return
    const { kind, id, group, ancestors } = undone.shown
    for (const g of ancestors) toggleExpanded(g, true)
    set({ selectedGroupId: group, selectedEntryId: kind === 'entry' ? id : null, multi: null, focus: kind, search: '' })
  } finally {
    undoing = false
  }
}

function touch(dirty = true): void {
  const { docId } = get()
  if (docId) metaOf(docId).changes++
  set((s) => ({ rev: s.rev + 1, dirty: s.dirty || dirty }))
  if (dirty && docId) changed(docId)
  syncDocumentState()
}

/** A change to a document that may not be the active tab (browser requests, merges). */
/** A change the vault made to a database: marks it changed. Says whether it is still the active tab. */
export function changedBy(id: string): boolean {
  touchDoc(id)
  return get().docId === id
}

function touchDoc(id: string): void {
  if (id === get().docId) return touch()
  metaOf(id).changes++
  patchDoc(id, { dirty: true })
  changed(id)
  set({ rev: get().rev + 1 })
  syncDocumentState()
}

// ---------------------------------------------------------------- unsaved changes stripe and auto-save (CR-025)

const autoSaver = new TabTimers(AUTO_SAVE_DELAY, (id) => {
  const d = docOf(id)
  if (d && autoSaveDue({ ...d, hasDb: !!d.db, draft: !!d.draft }, get().settings.autoSave)) void enqueueSave(id, false, true)
})
const stripeReturn = new TabTimers(STRIPE_RETURN, (id) => patchDoc(id, { stripeDismissed: false }))

/** An applied change: the stripe shows again, and auto-save starts counting. */
function changed(id: string): void {
  patchDoc(id, { diskLacks: false, stripeDismissed: false })
  stripeReturn.cancel(id)
  scheduleAutoSave(id)
}

function scheduleAutoSave(id: string): void {
  if (get().settings.autoSave === 'change' && docOf(id)?.saveError === null) autoSaver.restart(id)
}

function forgetTimers(id: string): void {
  autoSaver.cancel(id)
  stripeReturn.cancel(id)
}

/** Closes the stripe of the active tab until the next change, or for a while. */
export function dismissStripe(): void {
  const { docId } = get()
  if (!docId) return
  set({ stripeDismissed: true })
  stripeReturn.restart(docId)
}

// Auto-save waits for an open draft: once it is applied or dropped, the database may be due.
useStore.subscribe((s, prev) => {
  if (s.docId && s.docId === prev.docId && prev.draft && !s.draft && s.dirty) scheduleAutoSave(s.docId)
})

// Turning auto-save on saves what is pending; turning it off stops what was about to be saved.
useStore.subscribe((s, prev) => {
  if (s.settings.autoSave === prev.settings.autoSave) return
  for (const id of tabOrder) {
    if (s.settings.autoSave === 'off') autoSaver.cancel(id)
    else if (docOf(id)?.dirty) scheduleAutoSave(id)
  }
})

let watched = ''

/** Whether any tab has an edit that was not applied yet. */
const editInProgress = (): boolean =>
  tabOrder.some((id) => {
    const d = docOf(id)
    return !!d?.draft && d.draftChanged
  })

export function syncDocumentState(): void {
  const { filePath, dirty, view, docId, readOnly, db } = get()
  // The sidebar's choice of predefined searches applies to the search panel too.
  const predefined = readPredefined(localStorage.getItem(SECTIONS_KEY))
  const tabs: Tab[] = tabOrder.map((id) => {
    const d = docOf(id)!
    return { id, filePath: d.filePath, dirty: d.dirty, locked: !d.db, readOnly: d.readOnly }
  })
  const prev = get().tabs
  if (tabs.length !== prev.length || tabs.some((t, i) => JSON.stringify(t) !== JSON.stringify(prev[i]))) set({ tabs })
  const file = view === 'welcome' || !docId ? 'KeeStore' : fileName(filePath)
  // The tab bar only shows with two databases open: the title says read only in every case.
  const name = readOnly && db && view !== 'welcome' ? t('titleReadOnly', { name: file }) : file
  // An edit in progress is lost on closing too, so it counts.
  const anyDirty = tabs.some((t) => t.dirty) || editInProgress()
  void showUndoLabels(docId)
  const title = dirty ? t('edited', { name }) : name
  if (get().title !== title) set({ title })
  api.setDocumentState({
    title,
    edited: anyDirty,
    open: tabs.some((t) => !t.locked),
    browserDoc: openDocs()[0]?.id ?? null,
    // The browser relay and the search panel ask the vault about these databases themselves (CR-057 part 4).
    tabs: tabs.map((tab) => ({ id: tab.id, name: fileName(tab.filePath), path: tab.filePath, locked: tab.locked, readOnly: tab.readOnly })),
    active: docId,
    searchOptions: { ...get().searchOptions },
    hidePredefined: predefined.allHidden,
    hiddenSearches: predefined.hidden
  })
  // Watch the files of unlocked databases for changes made elsewhere.
  const paths = [...new Set(tabs.filter((t) => !t.locked && t.filePath).map((t) => t.filePath!))].sort()
  const key = paths.join('\n')
  if (key !== watched) {
    watched = key
    api.watchFiles(paths)
  }
}

let labelsAsked = 0

/** The Undo and Redo menu items name the vault's next steps for the active database. */
async function showUndoLabels(docId: string | null): Promise<void> {
  const asked = ++labelsAsked
  const r = docId ? await vaultRequest({ action: 'undoLabels', doc: docId }) : null
  // Only the latest answer counts.
  if (asked !== labelsAsked) return
  api.setUndoLabels(r?.ok ? (r.value as { undo: string | null; redo: string | null }) : { undo: null, redo: null })
}

// Edits start and end in many places: keep the main process, which asks before closing, up to date.
let knownEdit = false
useStore.subscribe((s, prev) => {
  if (s.draft === prev.draft && s.draftChanged === prev.draftChanged) return
  const edit = editInProgress()
  if (edit === knownEdit) return
  knownEdit = edit
  syncDocumentState()
})

// ---------------------------------------------------------------- browser prompts

/** Queues a question from the browser and brings KeeStore to the front. */
export function askBrowser<T>(make: (resolve: (value: T) => void) => BrowserPrompt): Promise<T> {
  return new Promise<T>((resolve) => {
    const prompt = make((value: T) => {
      set((s) => ({ browserPrompts: s.browserPrompts.filter((p) => p !== prompt) }))
      resolve(value)
    })
    set((s) => ({ browserPrompts: [...s.browserPrompts, prompt] }))
    api.focusWindow()
  })
}

/** Answers every open browser question with "no", for example when the database locks. */
function cancelBrowserPrompts(): void {
  for (const p of get().browserPrompts) {
    p.resolve(null)
  }
  set({ browserPrompts: [] })
}

/** Makes an old version of an entry current. The current one goes into the history. */
export async function restoreVersion(entryId: string, index: number): Promise<void> {
  if (refusedReadOnly()) return
  const { docId, draft } = get()
  if (!docId || draft) return
  const r = await vaultRequest({ action: 'restoreVersion', doc: docId, entry: entryId, index })
  if (!r.ok) return
  changedBy(docId)
  showToast(t('toast.restored'))
}

export async function deleteVersion(entryId: string, index: number): Promise<void> {
  if (refusedReadOnly()) return
  const { docId, draft } = get()
  if (!docId || draft) return
  const r = await vaultRequest({ action: 'deleteVersion', doc: docId, entry: entryId, index })
  if (r.ok) changedBy(docId)
}

/** The browser changed a database: save it, unless the user is in the middle of an edit there. */
export function browserChanged(id: string): void {
  // Never undone (CR-048): the site now expects what the browser saved. Undoing an earlier change to the
  // same entry could also bring back an old password, so the database's earlier steps go too.
  void vaultRequest({ action: 'dropUndo', doc: id })
  touchDoc(id)
  const d = docOf(id)
  if (d && !d.draft && d.filePath) void enqueueSave(id, false)
}

// ---------------------------------------------------------------- settings

/** Before the views hear of the change, so that they are drawn in the new language. */
useStore.subscribe((s, before) => {
  if (s.settings.language === before.settings.language) return
  applyLanguage()
})

function applyLanguage(): void {
  setLanguage(get().settings.language, api.systemLocale)
  document.documentElement.lang = currentLanguage()
  // The vault words undo steps, search errors and default names in it too.
  void vaultRequest({ action: 'language', setting: get().settings.language, systemLocale: api.systemLocale })
  syncDocumentState()
}

export async function loadSettings(): Promise<void> {
  set({ settings: await api.getSettings() })
  applyLanguage()
}

export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  const { sshAgent: before, touchId } = get().settings
  set({ settings: await api.setSettings(patch) })
  if (!before && get().settings.sshAgent) for (const { id, db } of openDocs()) void addSshKeys(id, db)
  if (!touchId && get().settings.touchId) {
    // Not those whose master key changed since they were unlocked: it must be typed first.
    const docs = openDocs().flatMap(({ id }) => {
      const meta = metaOf(id)
      return meta.keyChanged || meta.unlockedAt === null ? [] : [{ doc: id, unlockedAt: meta.unlockedAt }]
    })
    void api.vaultKeepKeys(docs).catch(() => showToast(t('touch.notKept'), 6000))
  }
}

// ---------------------------------------------------------------- generator presets (CR-026)

/** Whose presets the generator shows: a database's, or this computer's (`doc` null). */
export interface PresetOwner {
  doc: string | null
  name: string | null
  readOnly: boolean
}

/**
 * The presets the generator opens with: those of the active database, or of the first unlocked
 * one (the one the browser uses), else this computer's. A database without presets yet shows
 * this computer's, and gets them at the first change.
 */
export async function generatorPresets(): Promise<{ owner: PresetOwner; presets: GeneratorPreset[]; start: string }> {
  const { settings } = get()
  const doc = openDocs()[0]
  const local = { presets: settings.generatorPresets, start: settings.generatorStartPreset }
  const r = doc ? await vaultRequest({ action: 'presets', doc: doc.id }) : null
  const stored = r?.ok ? (r.value as PresetList | null) : null
  const list = stored ?? local
  return {
    owner: doc ? { doc: doc.id, name: fileName(doc.filePath), readOnly: doc.readOnly } : { doc: null, name: null, readOnly: false },
    presets: list.presets,
    start: list.presets.some((p) => p.id === list.start) ? list.start : DEFAULT_PRESET_ID
  }
}

/** A password from the generator's start preset: the database's own presets, else this computer's (CR-060). */
async function startPassword(doc: string): Promise<string> {
  const { settings } = get()
  const r = await vaultRequest({ action: 'presets', doc })
  const list = (r.ok ? (r.value as PresetList | null) : null) ?? { presets: settings.generatorPresets, start: settings.generatorStartPreset }
  const preset = list.presets.find((p) => p.id === list.start) ?? list.presets[0]
  // A pattern that can't be read makes nothing: Default's own password then, never an empty one.
  return (await generateFor(preset)).text || K.generatePassword(defaultGeneratorPreset)
}

/** Keeps the generator's presets where they came from. A database's change marks it as edited. */
export function storeGeneratorPresets(owner: PresetOwner, presets: GeneratorPreset[], start: string): void {
  const doc = owner.doc ? docOf(owner.doc) : undefined
  if (doc?.readOnly) return showToast(t('toast.readOnly', { file: fileName(doc.filePath) }))
  const id = owner.doc
  if (id && doc?.db) {
    void vaultRequest({ action: 'setPresets', doc: id, presets, start }).then((r) => r.ok && touchDoc(id))
  } else if (!id) void updateSettings({ generatorPresets: presets, generatorStartPreset: start })
  // A database locked or closed meanwhile: the change has nowhere to go.
}

// ---------------------------------------------------------------- edit guard

/**
 * Runs `action` unless the inspector is in edit mode with unsaved changes,
 * in which case the user is asked to save, discard, or stay.
 */
export function guard(action: () => void): void {
  // Done is being applied: the edit closes in a moment.
  if (committing) return
  const { draft, draftChanged } = get()
  if (!draft) return action()
  if (!draftChanged) {
    dropDraft()
    return action()
  }
  set({ modal: { type: 'unsaved', then: action } })
}

// ---------------------------------------------------------------- lifecycle

/** Opens a database file in a tab, or shows its tab when it is already open. */
export function showOpenFile(path: string): void {
  const existing = tabOrder.find((id) => docOf(id)?.filePath === path)
  if (existing) return switchTab(existing)
  if (get().modal) return
  // Open in another window (CR-059): that window and tab come to the front instead.
  void api.openElsewhere(path).then((elsewhere) => {
    if (elsewhere || get().modal) return
    const shown = tabOrder.find((id) => docOf(id)?.filePath === path)
    if (shown) switchTab(shown)
    else openTab(blankDoc(path))
  })
}

export async function chooseAndOpen(): Promise<void> {
  const path = await api.openDatabaseDialog()
  if (path) showOpenFile(path)
}

/** Runs `action` once pending edits and unsaved database changes (of the active tab) are dealt with. */
function guardClose(action: () => void): void {
  guard(() => {
    if (get().dirty) set({ modal: { type: 'unsaved-database', then: action } })
    else action()
  })
}

/** Called by the "unsaved database" dialog. */
export async function resolveCloseDialog(choice: 'save' | 'discard' | 'cancel'): Promise<void> {
  const { modal } = get()
  set({ modal: null })
  if (choice === 'cancel' || modal?.type !== 'unsaved-database') return
  if (choice === 'save' && !(await save())) return
  modal.then()
}

/** Unlocks the active tab; `keyFile`: named only, the main process reads it (CR-057 part 3). */
export async function unlock(password: string, keyFile: KeyFileRef | null): Promise<void> {
  await openLocked({ password, keyFile, touchId: false })
}

/** Unlocks the active database with a fingerprint. False if the user cancelled. */
export async function unlockWithTouchId(): Promise<boolean> {
  try {
    return await openLocked({ password: null, keyFile: null, touchId: true })
  } catch (err) {
    // The key kept for this database doesn't open the file any more.
    if (err instanceof K.WrongKeyError) throw new Error(t('touch.otherKey'))
    throw err
  }
}

/** A database has a new master key: it must be typed at the next unlock. */
function masterKeyChanged(docId: string): void {
  metaOf(docId).keyChanged = true
  api.touchIdForget(docId)
}

/** The database settings dialog's changes, applied by the vault at once. Its refusal is thrown. */
export async function applyDatabaseSettings(
  doc: string,
  change: { settings: K.DatabaseSettings; upgrade: boolean; disconnect: string[]; connect: string[]; key: { password: string; keyFile: KeyFileRef | null | 'keep' } | null }
): Promise<void> {
  if (refusedReadOnly()) return
  if (change.key) masterKeyChanged(doc)
  try {
    await keyed({ action: 'applySettings', doc, ...change })
  } finally {
    // Some of it may have been applied before a refusal (a key that can't be set).
    changedBy(doc)
  }
}

/** A request with a key file or a master key, through the main process; its refusal is thrown. */
async function keyed<T>(request: KeyedRequest): Promise<T> {
  const r = await api.vaultKeyed(request)
  if ('touch' in r) throw new Error(r.touch === 'refused' ? (r.left > 0 ? t('touch.refused') : t('touch.over')) : '')
  if (!r.ok) throw vaultError(r)
  return r.value as T
}

/** What the active tab's unlock screen shows on its button while busy: the window's work, or its own unlock. */
export const unlockBusy = (s: State): string | null => s.busy ?? (s.docId && s.unlocking.has(s.docId) ? t('unlock.unlocking') : null)

const setUnlocking = (doc: string, on: boolean): void =>
  useStore.setState((s) => {
    const unlocking = new Set(s.unlocking)
    if (on) unlocking.add(doc)
    else unlocking.delete(doc)
    return { unlocking }
  })

/**
 * The vault unlocks the active tab's file with these credentials (with Touch ID, the key the main process keeps).
 * Another tab may come to the front meanwhile: the unlock goes on in its own tab. False if the fingerprint prompt
 * was cancelled, or the tab was closed meanwhile.
 */
async function openLocked(credentials: { password: string | null; keyFile: KeyFileRef | null; touchId: boolean }): Promise<boolean> {
  const { filePath, docId } = get()
  if (!filePath || !docId) return false
  // This tab is being unlocked already.
  if (get().unlocking.has(docId)) return false
  // The password was typed meanwhile, or the window is busy.
  if (credentials.touchId && (get().view !== 'unlock' || get().busy)) return false
  setUnlocking(docId, true)
  try {
    const stored = await api.readDatabase(filePath)
    const data = stored.data
    const meta = metaOf(docId)
    // Locked a moment ago: the groups it had are known once the vault let it go.
    await meta.locking
    const tree = meta.tree && { expanded: [...meta.tree.expanded], known: [...meta.tree.known] }
    const r = await api.vaultKeyed({ action: 'open', doc: docId, data, ...credentials, name: fileName(filePath), tree, keep: get().settings.touchId })
    if ('touch' in r) {
      if (r.touch === 'cancelled') return false
      throw new Error(r.left > 0 ? t('touch.refused') : t('touch.over'))
    }
    if (!r.ok) throw vaultError(r)
    const opened = r.value as Unlocked
    meta.diskHash = await K.fileHash(data)
    meta.diskVersion = stored.version
    meta.failedHash = null
    const start = await startOf(docId, filePath, opened.root, meta.unlockedAt !== null)
    // Still waiting for it, shown or not.
    if (docOf(docId)?.view === 'unlock' && docOf(docId)?.filePath === filePath) {
      const db: Unlock = { root: opened.root }
      if (start.expand.length) opened.expanded.push(...start.expand)
      meta.unlockedAt = Date.now()
      meta.keyChanged = false
      loadIntoView(db, filePath, new Set(opened.expanded), false, stored.readOnly, docId, start.view)
      // A hosted database saved here while the service had another version (CR-100): merged now, then sent.
      if (stored.newer) fileChanged(filePath)
      // Never waited for: the agent may be slow, or not there.
      void addSshKeys(docId, db)
      // CR-076: shares gone on the service (revoked elsewhere, burned) are hidden once it has said so.
      void api.shareStatus(docId).then(
        (r) => {
          if (r.gone.length) noteGoneShares(docId, r.gone)
          return r.changed ? refreshViews() : undefined
        },
        () => undefined
      )
      return true
    }
    // The tab was closed meanwhile: the vault lets the database go, and Touch ID can't open it.
    api.touchIdForget(docId)
    void vaultRequest({ action: 'lock', doc: docId })
    return false
  } catch (err) {
    // Another tab is shown: its unlock screen can't say why.
    if (get().docId !== docId && docOf(docId)) {
      showToast(t('unlock.failedIn', { name: fileName(filePath), error: errorMessage(err) }), 5000)
      return false
    }
    throw err
  } finally {
    setUnlocking(docId, false)
  }
}

// ---------------------------------------------------------------- what an unlocked database shows (CR-096)

type StartFields = Pick<DocFields, 'selectedGroupId' | 'selectedEntryId' | 'focus' | 'search' | 'overview'>

const atRoot = (root: string): StartFields => ({ selectedGroupId: root, selectedEntryId: null, focus: 'group', search: '', overview: false })

/** The selected group of each database, by its file: kept only while the setting asks for it. */
const LAST_GROUPS_KEY = 'keestore.lastGroups'

function lastGroups(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_GROUPS_KEY) ?? '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {}
  } catch {
    return {}
  }
}

useStore.subscribe((s, prev) => {
  if (s.settings.startView !== 'group') {
    if (prev.settings.startView === 'group') localStorage.removeItem(LAST_GROUPS_KEY)
    return
  }
  if (!s.db || !s.filePath || !s.selectedGroupId || isShareLocation(s.filePath) || parseVersion(s.filePath)) return
  if (s.selectedGroupId === prev.selectedGroupId && s.db === prev.db && s.filePath === prev.filePath && prev.settings.startView === 'group') return
  const mark = fileMark(s.filePath)
  const { [mark]: _old, ...others } = lastGroups()
  try {
    // The newest last, and the oldest dropped.
    localStorage.setItem(LAST_GROUPS_KEY, JSON.stringify(Object.fromEntries([...Object.entries(others).slice(-99), [mark, s.selectedGroupId]])))
  } catch {
    /* layout preference only */
  }
})

/**
 * What a database shows once unlocked: the first time, what the setting says; `again`, what it showed when it locked,
 * as far as it is still there (the file may have changed meanwhile). `expand`: groups to open in the tree.
 */
async function startOf(doc: string, filePath: string, root: string, again: boolean): Promise<{ view: StartFields; expand: string[] }> {
  const above = async (kind: 'entry' | 'group', id: string | null | undefined): Promise<string[] | null> => {
    if (typeof id !== 'string' || !id) return null
    const r = await vaultRequest({ action: 'ancestors', doc, kind, id })
    return r.ok ? (r.value as string[]) : null
  }
  const view = atRoot(root)
  const was = docOf(doc)
  if (again && was) {
    const group = (await above('group', was.selectedGroupId)) ? was.selectedGroupId! : root
    if (was.overview) return { view: { ...view, selectedGroupId: group, focus: 'entry', overview: true }, expand: [] }
    const groups = await above('entry', was.selectedEntryId)
    // Without a search, the list shows the group: an entry moved elsewhere isn't in it.
    const entry = groups && (was.search || groups[0] === group) ? was.selectedEntryId : null
    return { view: { selectedGroupId: group, selectedEntryId: entry, focus: entry || was.search ? was.focus : 'group', search: was.search, overview: false }, expand: [] }
  }
  if (isShareLocation(filePath) || parseVersion(filePath)) return { view, expand: [] }
  const { startView } = get().settings
  if (startView === 'overview') return { view: { ...view, focus: 'entry', overview: true }, expand: [] }
  const last = startView === 'group' ? lastGroups()[fileMark(filePath)] : undefined
  const groups = await above('group', last)
  return groups ? { view: { ...view, selectedGroupId: last! }, expand: groups } : { view, expand: [] }
}

/** Shows the Overview page. No entry or group is selected then, so no command acts on one that isn't seen. */
export function showOverview(): void {
  if (!get().db || get().overview) return
  guard(() => set({ overview: true, selectedEntryId: null, multi: null, focus: 'entry', search: '' }))
}

// Choosing a group, an entry or a search, or adding an item, happens in many places: each leaves the Overview page.
useStore.subscribe((s, prev) => {
  if (!s.overview || !prev.overview || s.docId !== prev.docId || s.db !== prev.db) return
  if (s.focus === 'group' || s.selectedEntryId || s.multi || s.draft || s.search || s.selectedGroupId !== prev.selectedGroupId) set({ overview: false })
})

/** The website of the selected entry was opened, or a value the page shows was copied (CR-096): the main process can't tell. */
export function noteUsed(entry = get().focus === 'entry' ? get().selectedEntryId : null): void {
  if (entry && !isShareLocation(get().filePath) && !parseVersion(get().filePath)) api.noteUsed(entry)
}

/** Keeps the list of the entries used last as the main process has it. */
export function startUsedEntries(): () => void {
  void api.usedEntries().then((used) => set({ used }))
  return api.onUsedEntries((used) => set({ used }))
}

/** Shows an unlocked or new database in its tab, the active one unless `doc` names another. */
function loadIntoView(db: Unlock, filePath: string | null, expanded: Set<string>, dirty = false, readOnly = false, doc = get().docId!, view: StartFields = atRoot(db.root)): void {
  const meta = metaOf(doc)
  forgetTimers(doc)
  meta.tree = null
  const fields: Partial<DocFields> = {
    db,
    filePath,
    readOnly,
    view: 'main',
    dirty,
    diskLacks: false,
    saveError: null,
    stripeDismissed: false,
    ...view,
    multi: null,
    expanded,
    draft: null
  }
  if (doc === get().docId) set({ ...fields, rev: get().rev + 1 })
  else patchDoc(doc, fields)
  syncDocumentState()
}

/**
 * Writes a new database to a file chosen by the user and opens it in a new tab. `make`: the vault's request that
 * makes it and holds it under the id given, encrypted to write.
 */
async function createAndOpen(make: (doc: string) => KeyedRequest, suggestedName: string, open: boolean, inAccount = false): Promise<boolean> {
  const file = inAccount ? null : await api.saveDatabaseDialog(suggestedName)
  if (!file && !inAccount) return false
  set({ busy: t('toast.creating') })
  const doc = newDocId()
  let kept = false
  try {
    const created = await keyed<Created>(make(doc))
    const { path, written } = file ? await writeNew(file, created.data) : await sendNew(suggestedName, created.data)
    await fromVault({ action: 'saved', doc })
    if (!open) return true
    // Starts as at a first unlock: on the Overview page, unless the settings say otherwise (CR-096).
    const start = await startOf(doc, path, created.root, false)
    // Replacing a file that is open in a tab: the new database takes that tab's place.
    const existing = tabOrder.find((id) => docOf(id)?.filePath === path)
    const at = existing ? tabOrder.indexOf(existing) : tabOrder.length
    if (existing) {
      showTab(existing)
      closeActiveTab()
    }
    openTab(blankDoc(path), doc, Math.min(at, tabOrder.length))
    kept = true
    const meta = metaOf(doc)
    meta.diskHash = await K.fileHash(created.data)
    meta.diskVersion = written.version
    meta.unlockedAt = Date.now()
    meta.keyChanged = false
    meta.tree = null
    loadIntoView({ root: created.root }, path, new Set([...created.expanded, ...start.expand]), false, false, doc, start.view)
    return true
  } finally {
    // Not opened (or not written): the vault lets it go, and Touch ID keeps nothing for it.
    if (!kept) {
      void vaultRequest({ action: 'lock', doc })
      api.touchIdForget(doc)
    }
    set({ busy: null })
  }
}

/** A file the user chose to create or replace: written whatever is there. */
async function writeNew(path: string, data: ArrayBuffer): Promise<{ path: string; written: { version: string } }> {
  const written = await api.writeDatabase(path, data, null)
  if (!('version' in written)) throw new Error(t('toast.keepsChanging'))
  return { path, written }
}

/** A new database in the user's account (CR-100). */
async function sendNew(name: string, data: ArrayBuffer): Promise<{ path: string; written: { version: string } }> {
  const r = await api.hostedCreate(hostedName(name) || t('new.database'), data)
  if (!r.ok) throw new Error(hostedProblemText(r.problem, r.cause))
  return { path: r.value.location, written: { version: r.value.version } }
}

/** Copy to Account… (CR-100): the database stays where it is. The copy's location; throws with the reason. */
export async function copyToAccount(doc: string, name: string): Promise<string> {
  const data = await fromVault<ArrayBuffer>({ action: 'strongCopy', doc, expanded: [...(docOf(doc)?.expanded ?? [])] })
  return (await sendNew(name, data)).path
}

/** An earlier version written to a file the user chooses. False when cancelled. */
export async function saveVersionAs(location: string): Promise<boolean> {
  const name = fileName(location)
  const path = await api.saveDatabaseDialog(name)
  if (!path) return false
  const { data } = await api.readDatabase(location)
  await writeNew(path, data)
  showToast(t('toast.exported', { name }))
  return true
}

/** Whether this window has it open with edits not saved. */
export const editedHere = (location: string): boolean => tabOrder.some((id) => docOf(id)?.filePath === location && (docOf(id)!.dirty || !!docOf(id)!.draft))

type HostedDialog = 'hosted-versions' | 'hosted-rename' | 'hosted-delete'

/** Versions…, Rename… and Delete… of a hosted database. */
export const hostedItems = (): { id: HostedDialog; label: string }[] => [
  { id: 'hosted-versions', label: t('hosted.versionsMore') },
  { id: 'hosted-rename', label: t('hosted.renameMore') },
  { id: 'hosted-delete', label: t('hosted.deleteMore') }
]

export const askHosted = (type: HostedDialog, location: string, name: string, back?: Modal): void => {
  // One listed but never opened here has no name yet: its versions are named after it.
  if (!hostedNames.has(location)) hostedNames.set(location, name)
  guard(() => set({ modal: { type, location, name, back } }))
}

export async function hostedMenu(location: string, name: string, at?: { x: number; y: number }, back?: Modal): Promise<void> {
  const choice = await api.showContextMenu(hostedItems(), at)
  const item = hostedItems().find((i) => i.id === choice)
  if (item) askHosted(item.id, location, name, back)
}

/** Opens the dialog, or says why this database can't be copied there. */
export function askCopyToAccount(): void {
  const { docId, filePath } = get()
  if (!docId) return
  // A share is encrypted with its link key: kept first as a database with a master key of the user's own.
  if (isShareLocation(filePath)) return showToast(t('hosted.copyShare'), 5000)
  // One deleted from the account can go back there, as a new one.
  if (filePath && isHostedLocation(filePath) && hostedState(get().hosted, filePath)?.status !== 'gone') return showToast(t('hosted.copyAlready'), 4000)
  guard(() => set({ modal: { type: 'copy-to-account', doc: docId } }))
}

/** `suggest`: starts with this computer's generator presets and the suggested ones (CR-090). */
export async function createNewDatabase(name: string, password: string, keyFile: KeyFileRef | null, suggest: boolean, inAccount = false): Promise<boolean> {
  const { generatorPresets: own, generatorStartPreset: start, touchId: keep } = get().settings
  const presets = suggest ? { start, presets: withSuggested(own) } : null
  return createAndOpen((doc) => ({ action: 'create', doc, name, password, keyFile, keep, presets }), name, true, inAccount)
}

/** Copies a group into a new database file, protected by its own master key. */
export async function exportGroupToFile(groupId: string, password: string, keyFile: KeyFileRef | null, open: boolean): Promise<boolean> {
  const { docId } = get()
  if (!docId) return false
  // The group's details, not itemsInfo: that leaves out the root group, which Save As on a share exports (CR-072).
  const r = await vaultRequest(groupRequest(docId, groupId))
  const group = r.ok ? (r.value as GroupDetails | null) : null
  if (!group) return false
  const keep = get().settings.touchId && open
  const ok = await createAndOpen((into) => ({ action: 'exportGroup', doc: docId, group: groupId, into, password, keyFile, keep }), group.name || t('new.export'), open)
  if (ok && !open) showToast(t('toast.exported', { name: group.name }))
  return ok
}

/** The last save started. Saves (and merges) never overlap: each one waits for the previous one. */
let saving: Promise<boolean> = Promise.resolve(true)

/** false: asked by the user; true: an auto-save; 'send': what a merge left to send to the account (CR-100). */
type SaveKind = boolean | 'send'

function enqueueSave(id: string, chooseFile: boolean, auto: SaveKind = false): Promise<boolean> {
  const run = (): Promise<boolean> => saveDoc(id, chooseFile, auto)
  saving = saving.then(run, run)
  return saving
}

function enqueue(task: () => Promise<void>): Promise<void> {
  const run = (): Promise<boolean> => task().then(() => true)
  saving = saving.then(run, run)
  return saving.then(() => undefined)
}

export const save = (): Promise<boolean> => (get().docId ? enqueueSave(get().docId!, false) : Promise.resolve(false))
export function saveAs(): Promise<boolean> {
  const { docId, filePath, db } = get()
  if (!docId) return Promise.resolve(false)
  // A share (CR-072) is encrypted with its link key: kept as a new database with a master key of the user's own.
  if (isShareLocation(filePath)) {
    if (db) set({ modal: { type: 'export-group', groupId: db.root } })
    return Promise.resolve(false)
  }
  return enqueueSave(docId, true)
}

/** Merges the version of the file on disk into an open database. Returns whether the file lacks something. */
async function mergeInto(id: string, db: Unlock, data: ArrayBuffer): Promise<boolean> {
  const before = docOf(id)
  const merged = await fromVault<Merged>({ action: 'merge', doc: id, data, expanded: [...(before?.expanded ?? [])] })
  // The steps may no longer apply to what the merge changed (CR-048).
  if (merged.undoDropped) showToast(t('toast.undoDropped'))
  // Groups that come from the file are shown as they are there.
  if (docOf(id)?.db === db) patchDoc(id, { expanded: new Set(merged.expanded) })
  return merged.ahead
}

/**
 * A hosted database with nothing of its own (CR-100): versions follow one another on the service, so a newer one has
 * all of it, but for what a restore took away. It is taken as it is: merged, a restored version would be undone.
 */
function followsAccount(id: string, path: string): boolean {
  const d = docOf(id)
  const version = metaOf(id).diskVersion
  return isHostedLocation(path) && !!d && !d.dirty && !d.diskLacks && !d.draft && version !== null && !version.includes('+')
}

/** Takes the newer version in place of the database. False when it was edited meanwhile: to merge. */
async function follow(id: string, db: Unlock, data: ArrayBuffer): Promise<boolean> {
  let taken: Merged
  try {
    taken = await fromVault<Merged>({ action: 'follow', doc: id, data, expanded: [...(docOf(id)?.expanded ?? [])] })
  } catch (err) {
    if (err instanceof ChangedError) return false
    throw err
  }
  if (taken.undoDropped) showToast(t('toast.undoDropped'))
  if (docOf(id)?.db === db) patchDoc(id, { expanded: new Set(taken.expanded) })
  return true
}

/** Reads the file; if it changed since we last read or wrote it, merges that version in. */
async function mergeIfChanged(id: string, db: Unlock, path: string): Promise<'unchanged' | 'merged' | 'missing'> {
  let stored: Awaited<ReturnType<typeof api.readDatabase>>
  try {
    stored = await api.readDatabase(path, metaOf(id).diskVersion)
  } catch {
    return 'missing'
  }
  const meta = metaOf(id)
  const hash = await K.fileHash(stored.data)
  if (hash === meta.diskHash) {
    // The same content, touched (a cloud drive): only the version moved.
    meta.diskVersion = stored.version
    return 'unchanged'
  }
  if (!(followsAccount(id, path) && !stored.version.includes('+') && (await follow(id, db, stored.data)))) await mergeInto(id, db, stored.data)
  meta.diskHash = hash
  meta.diskVersion = stored.version
  meta.failedHash = null
  return 'merged'
}

/** Saves a database. `auto`: an auto-save, which never applies a draft and makes no noise. */
async function saveDoc(id: string, chooseFile: boolean, auto: SaveKind = false): Promise<boolean> {
  const active = id === get().docId
  if (auto === true) {
    // Things may have changed while waiting in the queue.
    const d = docOf(id)
    if (!d || !autoSaveDue({ ...d, hasDb: !!d.db, draft: !!d.draft }, get().settings.autoSave)) return false
  }
  autoSaver.cancel(id)
  // What is sent after a merge leaves an edit in progress as it is.
  if (active && auto !== 'send' && get().draft) await commitDraft()
  const doc = docOf(id)
  const db = doc?.db
  if (!doc || !db) return false
  let path = doc.filePath
  const newFile = chooseFile || !path
  // A read-only location: only Save As (to another place) can save it.
  if (doc.readOnly && !newFile) {
    if (!auto) showToast(t('toast.readOnly', { file: fileName(path) }))
    return false
  }
  if (newFile) {
    if (!active) return false
    const title = (await fromVault<DocInfo[]>({ action: 'docs' })).find((d) => d.doc === id)?.title
    path = await api.saveDatabaseDialog(title || t('database'))
    if (!path) return false
    copyBackground(doc.filePath, path)
    patchDoc(id, { filePath: path })
  }
  if (active && !auto) set({ busy: t('saving') })
  const meta = metaOf(id)
  set((s) => ({ writing: new Set(s.writing).add(id) }))
  try {
    // Never overwrite changes made elsewhere (another computer, through a cloud drive): merge them first.
    const mergeLatest = async (): Promise<string | null> => {
      if ((await mergeIfChanged(id, db, path!)) === 'merged') {
        set({ rev: get().rev + 1 })
        showToast(t('toast.merged', { file: fileName(path) }))
      }
      return meta.diskVersion
    }
    if (!newFile) await mergeLatest()
    // Edits made while the file is being encrypted are not in it, so they keep the database "edited".
    const changesAtStart = meta.changes
    // The write is refused if the stored copy changed after that read: it is merged, then written again.
    const { data, version } = await writeChecked({
      expected: newFile ? null : meta.diskVersion,
      encode: () => fromVault<ArrayBuffer>({ action: 'save', doc: id, expanded: [...(docOf(id) ?? doc).expanded] }),
      write: (bytes, expected) => api.writeDatabase(path!, bytes, expected),
      mergeLatest
    })
    meta.diskHash = await K.fileHash(data)
    meta.diskVersion = version
    await fromVault({ action: 'saved', doc: id })
    if (docOf(id)?.db === db) {
      // Saved somewhere else: that place is writable.
      patchDoc(id, newFile ? { saveError: null, readOnly: false } : { saveError: null })
      if (meta.changes === changesAtStart) {
        patchDoc(id, { dirty: false, diskLacks: false, stripeDismissed: false })
        stripeReturn.cancel(id)
      } else scheduleAutoSave(id)
    }
    syncDocumentState()
    if (active && !auto) showToast(t('toast.saved'))
    return true
  } catch (err) {
    const reason =
      err instanceof K.OtherMasterKeyError
        ? `${errorMessage(err)} ${t('toast.useSaveAs')}`
        : err instanceof KeepsChangingError
          ? t('toast.keepsChanging')
          : errorMessage(err)
    if (docOf(id)?.db === db) {
      patchDoc(id, { saveError: reason, stripeDismissed: false })
      stripeReturn.cancel(id)
    }
    // An auto-save that fails says so in the stripe only, not with a toast each time.
    if (!auto) showToast(t('toast.notSaved', { file: fileName(path), error: reason }))
    return false
  } finally {
    set((s) => {
      const writing = new Set(s.writing)
      writing.delete(id)
      return { writing }
    })
    if (active && !auto) set({ busy: null })
  }
}

/** The file of an open database changed on disk (main process notice): merge it in. */
export function fileChanged(path: string): void {
  for (const id of tabOrder) {
    const d = docOf(id)
    if (!d?.db || d.filePath !== path) continue
    const db = d.db
    void enqueue(async () => {
      if (docOf(id)?.db !== db) return
      let stored: Awaited<ReturnType<typeof api.readDatabase>>
      try {
        stored = await api.readDatabase(path, metaOf(id).diskVersion)
      } catch {
        return // being replaced right now; the next notice will catch it
      }
      const data = stored.data
      const meta = metaOf(id)
      const hash = await K.fileHash(data)
      if (hash === meta.diskHash) {
        // The account gave an older version: what is here waits to be sent, and that version is read next (CR-100).
        const next = stored.newer && meta.diskVersion !== stored.version
        meta.diskVersion = stored.version
        if (next) fileChanged(path)
        return
      }
      if (hash === meta.failedHash) return
      let ahead: boolean
      const follows = followsAccount(id, path) && !stored.version.includes('+')
      try {
        ahead = follows && (await follow(id, db, data)) ? false : await mergeInto(id, db, data)
      } catch (err) {
        // Its master key was changed on another device, or the version restored had another: unlocked again with that one.
        if (follows && err instanceof K.OtherMasterKeyError) {
          api.touchIdForget(id)
          lockDoc(id)
          return showToast(t('hosted.otherKey', { name: fileName(path) }), 8000)
        }
        meta.failedHash = hash
        showToast(t('toast.cantMerge', { file: fileName(path), error: errorMessage(err) }))
        return
      }
      meta.diskHash = hash
      meta.diskVersion = stored.version
      meta.failedHash = null
      if (docOf(id)?.db !== db) return // locked meanwhile
      const wasDirty = !!docOf(id)?.dirty
      // Changes saved here that the account hasn't (CR-100): sent at once, unless others wait for the user to save.
      const send = ahead && !wasDirty && isHostedLocation(path) && !docOf(id)?.readOnly
      if (ahead) {
        touchDoc(id)
        if (send) void enqueueSave(id, false, 'send')
        else if (!wasDirty) patchDoc(id, { diskLacks: true })
      } else {
        if (!wasDirty) await vaultRequest({ action: 'saved', doc: id })
        set({ rev: get().rev + 1 })
        syncDocumentState()
      }
      showToast(
        ahead && !wasDirty && !send
          ? t('toast.diskLacks', { file: fileName(path) })
          : t('toast.updated', { file: fileName(path) })
      )
    })
  }
}

/** Applies a tab's edit in progress without showing it (auto-lock of a background tab). */
async function commitDraftOf(id: string): Promise<void> {
  if (id === get().docId) return commitDraft()
  const d = parked.get(id)
  if (!d?.db || !d.draft) return
  const { draft, draftChanged } = d
  parked.set(id, { ...d, draft: null, draftChanged: false })
  // A new item untouched is given up, as leaving it would.
  if (!draftChanged) {
    if (draft.fresh) await vaultRequest({ action: 'discard', doc: id, id: draft.id })
    return
  }
  const r =
    draft.kind === 'entry'
      ? await vaultRequest({ action: 'commitEntry', doc: id, id: draft.id, draft: draft.data })
      : await vaultRequest({ action: 'commitGroup', doc: id, id: draft.id, draft: draft.data })
  if (r.ok && r.value) touchDoc(id)
}

/** Forgets a decrypted database and shows its unlock screen. */
function lockDoc(id: string): void {
  const d = docOf(id)
  if (!d) return
  api.sshRelease(id)
  api.forgetOpenedFiles(id)
  // The vault lets it go, with its undo steps; the groups it had come back, to show the same ones open next time.
  const meta = metaOf(id)
  const expanded = d.expanded
  meta.locking = vaultRequest({ action: 'lock', doc: id }).then((r) => {
    if (r.ok && Array.isArray(r.value)) meta.tree = { expanded, known: new Set(r.value as string[]) }
  })
  forgetTimers(id)
  // The selection, the search and the Overview page stay, for the next unlock (CR-096).
  patchDoc(id, { db: null, multi: null, view: 'unlock', draft: null, draftChanged: false, dirty: false, diskLacks: false, saveError: null, stripeDismissed: false })
  if (id === get().docId) set({ modal: null, rev: get().rev + 1 })
  if (!openDocs().length) {
    cancelBrowserPrompts()
    // Secrets: not kept while every database is locked (CR-050).
    clearGenerated()
  }
  syncDocumentState()
}

export function lock(): void {
  const { db, docId } = get()
  if (!db || !docId) return
  guardClose(() => lockDoc(docId))
}

/** Auto-lock (idle, sleep): locks every database. It can't ask, so it saves pending work first. */
export async function autoLock(): Promise<void> {
  for (const { id, filePath } of openDocs()) {
    await commitDraftOf(id)
    if (docOf(id)?.dirty && !(await enqueueSave(id, false))) {
      showToast(t('toast.autoLock', { file: fileName(filePath) }))
      continue
    }
    lockDoc(id)
  }
}

/** Locks one database without asking, saving first (the browser's lock request). */
export async function lockDocNow(id: string): Promise<void> {
  await commitDraftOf(id)
  if (docOf(id)?.dirty && !(await enqueueSave(id, false))) return
  lockDoc(id)
}

/** Closes the active tab. */
export function closeDatabase(): void {
  if (!get().docId) return
  guardClose(closeActiveTab)
}

// ---------------------------------------------------------------- selection

export function selectGroup(id: string): void {
  const { search, searchOptions } = get()
  // "Selected group only": picking another group searches that group instead.
  const keepSearch = !!search && searchOptions.groupOnly
  if (get().selectedGroupId === id && get().focus === 'group' && !get().multi && (!search || keepSearch)) return
  guard(() => set({ selectedGroupId: id, selectedEntryId: null, multi: null, focus: keepSearch ? 'entry' : 'group', search: keepSearch ? search : '' }))
}

export function selectEntry(id: string): void {
  if (get().selectedEntryId === id && get().focus === 'entry' && !get().multi) return
  guard(() => {
    set({ selectedEntryId: id, multi: null, focus: 'entry' })
    // Opening a result makes the search a recent one.
    recordSearch()
  })
}

// Selecting another item or group, or searching, happens in many places: each ends a multiple selection.
useStore.subscribe((s, prev) => {
  if (!s.multi || s.multi !== prev.multi) return
  if ((['db', 'selectedGroupId', 'selectedEntryId', 'search'] as const).some((k) => s[k] !== prev[k])) set({ multi: null })
})

/** The items actions apply to when several are selected in the pane that has the focus. */
const activeMulti = (): Multi | null => {
  const { multi, focus } = get()
  return multi?.kind === focus ? multi : null
}

/** Tells that a command needs one item, when several are selected. */
function needsSingle(kind: Focus): boolean {
  if (get().multi?.kind !== kind) return false
  showToast(t(kind === 'entry' ? 'toast.singleEntry' : 'toast.singleGroup'))
  return true
}

/** The selection of the list or the tree, also when it is a single item. */
export function selectionOf(kind: Focus): Selection {
  const { multi, selectedEntryId, selectedGroupId } = get()
  const lead = kind === 'entry' ? selectedEntryId : selectedGroupId
  return multi?.kind === kind ? { ids: multi.ids, lead, anchor: multi.anchor } : { ids: lead ? [lead] : [], lead, anchor: lead }
}

function setSelection(kind: Focus, { ids, lead, anchor }: Selection): void {
  const multi = ids.length > 1 ? { kind, ids, anchor } : null
  if (kind === 'entry') set({ selectedEntryId: lead, multi, focus: 'entry' })
  else set({ selectedGroupId: lead, selectedEntryId: null, multi, focus: 'group', search: '' })
}

/** Changes the selection of the list or the tree. In the tree, at least one group stays selected. */
export function select(kind: Focus, selection: Selection): void {
  if (kind === 'group' && !selection.ids.length) return
  guard(() => setSelection(kind, selection))
}

/** Items that are no longer shown leave a multiple selection: an action never applies to them. */
export function pruneSelection(kind: Focus, rows: Rows): void {
  const { multi } = get()
  if (multi?.kind !== kind) return
  const before = selectionOf(kind)
  const after = prune(before, rows)
  if (after === before) return
  const next = after.ids.length > 1 ? { kind, ids: after.ids, anchor: after.anchor } : null
  if (kind === 'entry') set({ selectedEntryId: after.lead, multi: next })
  else set({ selectedGroupId: after.lead ?? before.lead, multi: next })
}

/** Leaves the search and shows an entry in its group, opening the group in the tree. The entry stays selected. */
export function showInGroup(entryId: string): Promise<void> {
  // Done once shown; at once when an edit in progress must be confirmed first.
  let shown = Promise.resolve()
  guard(() => {
    shown = ancestorsOf('entry', entryId).then((groups) => {
      if (!groups?.length) return
      const expanded = new Set(get().expanded)
      for (const g of groups) expanded.add(g)
      // Opening a result makes the search a recent one.
      recordSearch()
      set({ selectedGroupId: groups[0], selectedEntryId: entryId, focus: 'entry', search: '', expanded })
      requestAnimationFrame(() => {
        for (const row of document.querySelectorAll('.tree-row.selected, .table-body .tr.selected')) row.scrollIntoView({ block: 'nearest' })
      })
    })
  })
  return shown
}

/** The groups holding an item of the active database, its own first; null if it is gone. */
async function ancestorsOf(kind: 'entry' | 'group', id: string): Promise<string[] | null> {
  const { docId, db } = get()
  if (!docId || !db) return null
  const r = await vaultRequest({ action: 'ancestors', doc: docId, kind, id })
  // Another tab, or locked meanwhile.
  return r.ok && get().docId === docId && get().db === db ? (r.value as string[]) : null
}

// ---------------------------------------------------------------- attachments (CR-029)

/** Opens an attachment of the active database in its default application, asking first unless told not to. */
export function openAttachment(name: string, data: ArrayBuffer, confirmed = false): void {
  if (isExecutable(name)) return showToast(t('file.refused'))
  if (!confirmed && get().settings.confirmOpenFile) return set({ modal: { type: 'attachment-open', name, data } })
  const owner = get().docId
  if (!owner) return
  void api.openAttachment(owner, name, data).then((r) => {
    if (r === 'refused') showToast(t('file.refused'))
    else if (r === 'failed') showToast(t('file.openFailed', { name }))
  })
}

export function previewNotes(title: string, notes: string, monospace: boolean): void {
  set({ modal: { type: 'notes-preview', title, notes, monospace } })
}

export function previewAttachment(name: string, data: ArrayBuffer): void {
  set({ modal: { type: 'attachment-preview', name, data } })
}

/** Leaves the search and selects a group, opening the tree down to it (the inspector's group path, CR-027). */
export function showGroup(groupId: string): void {
  guard(() => {
    void ancestorsOf('group', groupId).then((groups) => {
      if (!groups) return
      const expanded = new Set(get().expanded)
      for (const g of groups) expanded.add(g)
      if (get().search) recordSearch()
      set({ selectedGroupId: groupId, selectedEntryId: null, multi: null, focus: 'group', search: '', expanded })
      requestAnimationFrame(() => {
        for (const row of document.querySelectorAll('.tree-row.selected')) row.scrollIntoView({ block: 'nearest' })
      })
    })
  })
}

/**
 * Tracks which pane has keyboard focus (it decides what the inspector shows).
 * While editing, focus changes are ignored: the inspector keeps showing the item
 * being edited, and only an actual selection change asks about unsaved edits.
 */
export function setFocus(focus: Focus): void {
  // On the Overview page, going to the tree with the keyboard selects nothing yet.
  if (get().focus === focus || get().draft || get().overview) return
  set({ focus })
}

export function toggleExpanded(id: string, open?: boolean): void {
  const expanded = new Set(get().expanded)
  const willOpen = open ?? !expanded.has(id)
  if (willOpen) expanded.add(id)
  else expanded.delete(id)
  set({ expanded })
}

export function setSearch(search: string): void {
  guard(() => set({ search, selectedEntryId: null, focus: 'entry' }))
}

const SEARCH_OPTIONS_KEY = 'keestore.searchOptions'

function loadSearchOptions(): Q.SearchOptions {
  try {
    return Q.normalizeSearchOptions(JSON.parse(localStorage.getItem(SEARCH_OPTIONS_KEY) ?? '{}'))
  } catch {
    return Q.defaultSearchOptions
  }
}

export function setSearchOptions(options: Q.SearchOptions): void {
  set({ searchOptions: options })
  try {
    localStorage.setItem(SEARCH_OPTIONS_KEY, JSON.stringify(options))
  } catch {
    /* preference only */
  }
}

/**
 * Runs a saved search, a recent one or a tag from the sidebar. Pinned searches bring their options,
 * except "Selected group only": that one stays as the user set it, whatever search runs.
 */
export function runSearch(query: string, options?: Q.SearchOptions): void {
  guard(() => {
    if (options) setSearchOptions({ ...options, groupOnly: get().searchOptions.groupOnly })
    set({ search: query, selectedEntryId: null, focus: 'entry', held: null })
  })
}

/** Runs a predefined search, with the options as they are. */
export function runCondition(condition: Q.Condition): void {
  runSearch(condition)
}

/** Recent searches of the open database, newest first. Kept in this computer's settings. */
export function recentSearches(): string[] {
  const { filePath, settings } = get()
  return (filePath && settings.recentSearches[filePath]) || []
}

function setRecentSearches(list: string[]): void {
  const { filePath, settings } = get()
  if (!filePath) return
  const all = { ...settings.recentSearches }
  if (list.length) all[filePath] = list
  else delete all[filePath]
  void updateSettings({ recentSearches: all })
}

/** Called when the user presses Enter in the search field or opens a result. */
export function recordSearch(): void {
  const { search } = get()
  if (!search.trim()) return
  const list = recentSearches()
  const next = Q.addRecent(list, search)
  if (next.join('\n') !== list.join('\n')) setRecentSearches(next)
}

export function removeRecentSearch(query: string): void {
  setRecentSearches(recentSearches().filter((q) => q !== query))
}

export function clearRecentSearches(): void {
  setRecentSearches([])
}

/** Pins a search (stored in the database) or unpins it. */
export async function togglePinnedSearch(query: string, options = get().searchOptions): Promise<void> {
  if (refusedReadOnly()) return
  const { docId } = get()
  if (!docId || !query.trim()) return
  const r = await vaultRequest({ action: 'pin', doc: docId, query, options: { ...options } })
  if (r.ok) changedBy(docId)
}

/** Names a pinned search, or shows its query again with an empty name (CR-053). Not undone, as pinning isn't. */
export async function namePinnedSearch(query: string, name: string): Promise<void> {
  set({ modal: null })
  if (refusedReadOnly()) return
  const { docId } = get()
  if (!docId) return
  const r = await vaultRequest({ action: 'namePin', doc: docId, query, name })
  if (r.ok && r.value) changedBy(docId)
}

// ---------------------------------------------------------------- tags of several entries (CR-053)

/** The tag the current search is for, when it is a tag from the Tags list (or the tag the held list was for). */
async function searchedTag(docId: string): Promise<string | null> {
  const { search, held } = get()
  const q = search.trim()
  if (held?.tag && Q.tagQuery(held.tag) === q) return held.tag
  if (!q) return null
  return (await knownTags(docId)).find((tag) => Q.tagQuery(tag) === q) ?? null
}

/** The database's tags, in the spelling it uses. */
async function knownTags(docId: string): Promise<string[]> {
  const r = await vaultRequest({ action: 'sidebar', doc: docId, counts: false })
  return r.ok ? (r.value as SidebarView).tags.map((c) => c.tag) : []
}

/**
 * Adds and removes tags on entries, as one edit each and one undo step. Entries in the recycle bin are skipped;
 * an entry being edited refuses it. The list keeps showing what it showed.
 */
async function changeEntryTags(ids: string[], add: string[], remove: string[], done: (n: number) => string): Promise<void> {
  if (refusedReadOnly()) return
  const { db, docId, draft, search, searchOptions, selectedGroupId } = get()
  if (!db || !docId) return
  if (draft?.kind === 'entry' && ids.includes(draft.id)) return showToast(t('toast.tagsEditing'))
  // What the list shows now: kept until another search, even for entries that no longer match.
  let listed = get().held
  if (!listed) {
    const shown = await vaultRequest({ action: 'entries', doc: docId, group: selectedGroupId, query: search, options: search.trim() ? { ...searchOptions } : {} })
    listed = { db, search, groupId: selectedGroupId, ids: shown.ok ? (shown.value as EntryRow[]).map((row) => row.id) : [], tag: await searchedTag(docId) }
  }
  const r = await vaultRequest({ action: 'retag', doc: docId, ids, add, remove })
  if (!r.ok) return
  const n = r.value as number
  if (!n) return showToast(t('toast.tagsUnchanged'))
  if (changedBy(docId)) set({ held: listed })
  showToast(done(n))
}

export async function addTagToEntries(ids: string[], typed: string): Promise<void> {
  set({ modal: null })
  const { docId } = get()
  const tag = parseTags(typed)[0]
  if (!docId || !tag) return
  const name = spelled(await knownTags(docId), tag)
  void changeEntryTags(ids, [name], [], (n) => t('toast.tagAdded', { tag: name, entries: t('count.entries', { n }) }))
}

export function removeTagFromEntries(ids: string[], tag: string): void {
  set({ modal: null })
  void changeEntryTags(ids, [], [tag], (n) => t('toast.tagRemoved', { tag, entries: t('count.entries', { n }) }))
}

/** Remove from All Entries… on a tag: asks first, with the number of entries. */
export async function askRemoveTagEverywhere(tag: string): Promise<void> {
  if (refusedReadOnly()) return
  const { docId } = get()
  if (!docId) return
  const r = await vaultRequest({ action: 'tagged', doc: docId, tag })
  const ids = r.ok ? (r.value as string[]) : []
  if (ids.length && get().docId === docId && !get().modal) set({ modal: { type: 'confirm-remove-tag', tag, ids } })
}

/** Entries dropped on a tag in the Tags list, or on the Tags heading (no tag: ask for a new one). */
export function dropOnTag(ids: string[], tag: string | null): void {
  if (!ids.length || refusedReadOnly()) return
  if (tag) void addTagToEntries(ids, tag)
  else set({ modal: { type: 'new-tag', ids } })
}

/** The Tags submenu of an entry or a selection: each tag, checked when all of them have it, and New Tag…. */
function tagItems(facts: EntryMenuFacts, ids: string[]): { items: ContextMenuItem[]; actions: Record<string, () => void> } {
  const actions: Record<string, () => void> = { 'tag-new': () => refusedReadOnly() || set({ modal: { type: 'new-tag', ids } }) }
  const items: ContextMenuItem[] = facts.tags.map(({ tag, all: checked }, i) => {
    actions[`tag:${i}`] = () => (checked ? removeTagFromEntries(ids, tag) : void addTagToEntries(ids, tag))
    return { id: `tag:${i}`, label: tag, checked }
  })
  return { items: [{ label: t('menu.tags'), submenu: [...items, ...(items.length ? [sep] : []), { id: 'tag-new', label: t('menu.newTag') }] }], actions }
}

/** Remove Tag "x" at the top of the entry menu, while that tag's search is shown. */
function removeTagItems(tag: string | null, facts: EntryMenuFacts, ids: string[]): { items: ContextMenuItem[]; actions: Record<string, () => void> } {
  if (!tag) return { items: [], actions: {} }
  return { items: [{ id: 'tag-remove', label: t('menu.removeTag', { tag }), enabled: facts.tagged }, sep], actions: { 'tag-remove': () => removeTagFromEntries(ids, tag) } }
}

// ---------------------------------------------------------------- editing

/**
 * Whether the inspector shows (BUG-023): as the settings say, and always during an edit, which would otherwise go on
 * unseen (hidden meanwhile from another window or another tab).
 */
export const inspectorShown = (s: State): boolean => s.settings.showInspector || !!s.draft

/** Shows or hides the inspector. Hiding it leaves an edit in progress as Cancel does, asking first if it has changes. */
export function showInspector(show: boolean): void {
  if (show) void updateSettings({ showInspector: true })
  else guard(() => void updateSettings({ showInspector: false }))
}

/** An edit opens in the inspector: one that is hidden is shown, and stays shown after the edit (BUG-023). */
function revealInspector(): void {
  if (!get().settings.showInspector) showInspector(true)
}

/** Opens the selected entry or group for editing: the vault gives its values, secrets included (CR-057). */
export async function beginEdit(): Promise<void> {
  if (refusedReadOnly()) return
  const { docId, draft } = get()
  const shown = inspected(get())
  if (!docId || draft || !shown || needsSingle(shown.kind)) return
  const { kind, ids: [id] } = shown
  const r = await vaultRequest({ action: 'edit', doc: docId, kind, id })
  // Asked twice, or the selection changed meanwhile: only the edit of what is still selected opens.
  const now = get()
  const still = inspected(now)
  if (!r.ok || now.draft || now.docId !== docId || still?.kind !== kind || still.ids.length > 1 || still.ids[0] !== id) return
  set({ focus: kind, draft: kind === 'entry' ? { kind, id, data: r.value as K.EntryDraft } : { kind, id, data: r.value as K.GroupDraft }, draftChanged: false })
  revealInspector()
}

export function updateDraft<T extends Draft['data']>(patch: Partial<T>): void {
  const { draft } = get()
  if (!draft) return
  set({ draft: { ...draft, data: { ...draft.data, ...patch } } as Draft, draftChanged: true })
}

export function cancelEdit(): void {
  dropDraft()
}

/** Closes the edit without applying it. A new item is given up: the vault forgets it. */
function dropDraft(): void {
  const { draft, docId } = get()
  set({ draft: null, draftChanged: false })
  if (draft?.fresh && docId) void vaultRequest({ action: 'discard', doc: docId, id: draft.id })
}

/** Ends an edit with Done: the draft stays shown until the views show the change. A second Done meanwhile does nothing. */
let committing = false

/** Applies the draft to the database (in memory), in the vault. Saving to disk is separate. */
export async function commitDraft(): Promise<void> {
  const { docId, draft, draftChanged } = get()
  if (committing) return
  // A new item is applied even untouched: Done asks for it.
  if (!docId || !draft || (!draftChanged && !draft.fresh)) return set({ draft: null, draftChanged: false })
  if (draft.kind === 'entry' && K.invalidTotp(draft.data)) showToast(t('toast.totpInvalid'))
  committing = true
  try {
    const r =
      draft.kind === 'entry'
        ? await vaultRequest({ action: 'commitEntry', doc: docId, id: draft.id, draft: draft.data })
        : await vaultRequest({ action: 'commitGroup', doc: docId, id: draft.id, draft: draft.data })
    // The views show the change before the edit closes, so the old values don't show again meanwhile.
    const applied = r.ok && !!r.value
    if (applied) await refreshViews()
    // A new item, now in the database, is selected as the edit closes: in one change, so nothing else shows between.
    const select: Partial<State> = !applied || !draft.fresh || get().docId !== docId ? {} : draft.kind === 'entry'
        ? { selectedGroupId: draft.fresh.group, selectedEntryId: draft.id, multi: null, focus: 'entry', search: '' }
        : { selectedGroupId: draft.id, selectedEntryId: null, multi: null, focus: 'group', search: '' }
    if (applied && draft.kind === 'group' && draft.fresh) toggleExpanded(draft.fresh.group, true)
    if (get().draft === draft) set({ draft: null, draftChanged: false, ...select })
    if (!applied) return
    if (draft.kind === 'entry' && draft.fresh?.generated) forgetGenerated(draft.fresh.generated)
    touchDoc(docId)
  } finally {
    committing = false
  }
}

// ---------------------------------------------------------------- mutations

export function addEntry(): void {
  if (refusedReadOnly()) return
  if (needsSingle('group')) return
  guard(() => void newEntry(null, null))
}

/**
 * A new entry for the selected group, opened for editing. The vault holds it apart from the database until Done, so
 * giving it up leaves nothing behind. `template`: a copy of that template. `generated`: a browser password (CR-050).
 */
async function newEntry(template: string | null, generated: { id: string; password: string } | null): Promise<void> {
  const { docId, selectedGroupId, settings } = get()
  if (!docId) return
  // Settings → New Entries (CR-060): a generated password, and the group's icon, for a plain new entry.
  const plain = template === null && generated === null
  const password = generated?.password ?? (plain && settings.newEntryPassword ? await startPassword(docId) : null)
  if (get().docId !== docId) return
  const r = await vaultRequest({ action: 'newEntry', doc: docId, group: selectedGroupId, template, password, groupIcon: plain && settings.newEntryGroupIcon })
  if (!r.ok || get().docId !== docId || get().draft) return
  const added = r.value as Added<K.EntryDraft>
  // Its view is ready before it shows, so the inspector shows it at once.
  await prepareView(entryRequest(docId, added.id))
  if (get().draft) return
  set({
    selectedGroupId: added.group,
    selectedEntryId: null,
    multi: null,
    focus: 'entry',
    search: '',
    draft: {
      kind: 'entry',
      id: added.id,
      data: added.draft,
      fresh: { group: added.group, ...(generated ? { generated: generated.id } : {}) }
    },
    // A browser password is worth keeping: leaving the edit asks first.
    draftChanged: !!generated
  })
  revealInspector()
}

/**
 * Files dropped on an entry (CR-051). Without an edit in progress they are attached at once, as an edit;
 * into the edit when it is that entry's. `confirmed`: the user accepted a large drop.
 */
export async function attachFiles(entryId: string, files: K.FileData[], folders: number, confirmed = false): Promise<void> {
  if (folders && !files.length) return showToast(t('toast.dropFolder'))
  if (!files.length || refusedReadOnly()) return
  const { docId, draft } = get()
  if (!docId) return
  if (draft && !(draft.kind === 'entry' && draft.id === entryId)) return showToast(t('toast.dropEditing'))
  const size = files.reduce((n, f) => n + f.data.byteLength, 0)
  if (!confirmed && size > DROP_ASK_ABOVE) return set({ modal: { type: 'confirm-attach', entryId, files } })
  set({ modal: null })
  const done = (title: string): string => t('toast.attached', { n: files.length, title: title || t('untitled') }) + (folders ? ' ' + t('toast.dropFolderSkipped') : '')
  if (draft?.kind === 'entry') {
    updateDraft<K.EntryDraft>({ attachments: K.withAttachments(draft.data.attachments, files) })
    return showToast(done(draft.data.title))
  }
  const r = await vaultRequest({ action: 'attach', doc: docId, entry: entryId, files: files.map((f) => ({ name: f.name, data: f.data })) })
  if (!r.ok) return
  touchDoc(docId)
  showToast(done(r.value as string))
}

/** A password generated for the browser and not saved: a new entry with it, open for editing (CR-050). */
export function saveGeneratedAsEntry(id: string): void {
  const recent = useRecent.getState().list.find((p) => p.id === id)
  if (!recent || refusedReadOnly()) return
  set({ modal: null })
  if (needsSingle('group')) return
  // It stays among the recent passwords until the entry is applied.
  guard(() => void newEntry(null, { id, password: recent.value.getText() }))
}

/** Adds a copy of a template to the selected group. `item`: its id in the menu. */
export function addFromTemplate(item: string): void {
  if (refusedReadOnly()) return
  if (needsSingle('group')) return
  guard(() => void newEntry(item.slice(Tpl.TEMPLATE_ITEM.length), null))
}

/** The templates of the active database, and whether they can be used: there are some, and one group to add to. */
async function templates(docId: string): Promise<{ items: ContextMenuItem[] | null; usable: boolean }> {
  const r = await vaultRequest({ action: 'templateMenu', doc: docId, group: get().selectedGroupId })
  const view = r.ok ? (r.value as TemplateMenuView) : null
  const items = view?.items ?? null
  return { items, usable: !!items && items.length > 0 && !!view?.target && get().multi?.kind !== 'group' }
}

/** The Add from Template submenu, if the database has a templates group. */
async function templateItems(docId: string): Promise<{ items: ContextMenuItem[]; actions: Record<string, () => void> }> {
  const { items: submenu, usable } = await templates(docId)
  if (!submenu) return { items: [], actions: {} }
  const ids = (list: ContextMenuItem[]): string[] => list.flatMap((i) => ('submenu' in i && i.submenu ? ids(i.submenu) : 'id' in i && i.id ? [i.id] : []))
  return {
    items: [{ label: t('menu.addTemplate'), submenu, enabled: usable }],
    actions: Object.fromEntries(ids(submenu).map((id) => [id, () => addFromTemplate(id)]))
  }
}

// What the window shows comes from the vault (CR-057): after every change, every view is asked again.
useStore.subscribe((s, prev) => {
  if (s.rev !== prev.rev) void refreshViews()
})

// The Entry menu belongs to the main process: it gets the titles and ids of the templates of the
// active database, and loses them when that one is locked or closed or another becomes active.
let shownTemplates: string | undefined
let templatesAsked = 0
useStore.subscribe((s, prev) => {
  if (shownTemplates !== undefined && s.db === prev.db && s.rev === prev.rev && s.selectedGroupId === prev.selectedGroupId && s.multi === prev.multi && s.settings.language === prev.settings.language) return
  void showTemplates(s.db && s.view === 'main' ? s.docId : null)
})

async function showTemplates(docId: string | null): Promise<void> {
  const asked = ++templatesAsked
  const { items, usable } = docId ? await templates(docId) : { items: null, usable: false }
  // Only the latest answer counts.
  if (asked !== templatesAsked) return
  const key = JSON.stringify([items, usable])
  if (key === shownTemplates) return
  shownTemplates = key
  api.setTemplates(items, usable)
}

/** Makes a template of an entry, or of a copy of it. */
export async function makeTemplate(entryId: string, keep: boolean): Promise<void> {
  if (refusedReadOnly()) return
  set({ modal: null })
  const { docId } = get()
  if (!docId) return
  const r = await vaultRequest({ action: 'makeTemplate', doc: docId, entry: entryId, keep })
  const made = r.ok ? (r.value as { id: string; group: string } | null) : null
  if (!made || !changedBy(docId)) return
  set({ selectedGroupId: made.group, selectedEntryId: made.id, multi: null, focus: 'entry', search: '' })
}

export function addGroup(): void {
  if (refusedReadOnly()) return
  if (needsSingle('group')) return
  guard(() => void newGroup())
}

/** A new group in the selected one, opened for editing, held by the vault until Done as a new entry is. */
async function newGroup(): Promise<void> {
  const { docId, selectedGroupId } = get()
  if (!docId) return
  const r = await vaultRequest({ action: 'newGroup', doc: docId, parent: selectedGroupId })
  if (!r.ok || get().docId !== docId || get().draft) return
  const added = r.value as Added<K.GroupDraft>
  await prepareView(groupRequest(docId, added.id))
  if (get().draft) return
  set({
    selectedGroupId: added.group,
    selectedEntryId: null,
    multi: null,
    focus: 'group',
    search: '',
    draft: { kind: 'group', id: added.id, data: added.draft, fresh: { group: added.group } },
    draftChanged: false
  })
  revealInspector()
}

/**
 * Asks before deleting, or, when the user doesn't want to be asked about the Recycle Bin (CR-060), moves the items
 * there at once: Undo brings them back. Deleting for good is always asked, and so is with `always`.
 */
async function askDelete(kind: 'entry' | 'group', ids: string[], always = false): Promise<void> {
  const { docId, settings } = get()
  if (!docId) return
  if (!settings.confirmTrash && !always) {
    const r = await vaultRequest({ action: 'itemsInfo', doc: docId, kind, ids })
    const items = r.ok ? (r.value as ItemInfo[]) : []
    // CR-068: asked all the same when other entries refer to one of them.
    const referrers = await vaultRequest({ action: 'referrers', doc: docId, kind, ids })
    if (get().docId !== docId || get().modal) return
    if (items.length && items.every((item) => !item.permanent) && referrers.ok && !referrers.value) {
      await confirmDelete(kind, ids)
      return showToast(t('toast.movedToBin', { items: t(kind === 'entry' ? 'count.entries' : 'count.groups', { n: items.length }) }))
    }
  }
  set({ modal: { type: 'confirm-delete', ids: { kind, ids } } })
}

/**
 * Deletes what is selected in the pane that has the focus. `shown`, the toolbar's button: what the inspector shows,
 * so the group when no entry is selected in the list. The keyboard doesn't go that far: a second press after deleting
 * an entry would delete its group. For the same reason a second click always asks.
 */
export function requestDelete(shown = false): void {
  if (refusedReadOnly()) return
  guard(async () => {
    const { docId, focus } = get()
    const target = inspected(get())
    if (!docId || !target || (!shown && target.kind !== focus)) return
    const { kind, ids } = target
    const always = kind !== focus
    if (kind === 'entry' || ids.length > 1) {
      await askDelete(kind, ids, always)
    } else {
      const r = await vaultRequest({ action: 'groupMenu', doc: docId, id: ids[0] })
      const facts = r.ok ? (r.value as GroupMenuFacts) : null
      if (!facts || get().docId !== docId || get().modal) return
      // Deleting the recycle bin itself means emptying it.
      if (facts.bin) requestEmptyBin()
      else if (!facts.root) await askDelete('group', ids, always)
    }
  })
}

export async function confirmDelete(kind: 'entry' | 'group', ids: string[]): Promise<void> {
  if (refusedReadOnly()) return
  const { docId } = get()
  set({ modal: null })
  if (!docId) return
  const r = await vaultRequest({ action: 'delete', doc: docId, kind, ids })
  // The group the first of them was in.
  const parent = r.ok ? (r.value as string | null) : null
  if (!parent || !changedBy(docId)) return
  if (kind === 'entry') set({ selectedEntryId: null, multi: null, focus: 'entry' })
  else set({ selectedGroupId: parent, multi: null, focus: 'group' })
}

export async function requestEmptyBin(): Promise<void> {
  if (refusedReadOnly()) return
  const { docId } = get()
  if (!docId) return
  const r = await vaultRequest({ action: 'binContents', doc: docId })
  if (!r.ok || get().docId !== docId || get().modal) return
  const { entries, groups } = r.value as BinContents
  if (!entries && !groups) return showToast(t('toast.binEmpty'))
  set({ modal: { type: 'empty-bin' } })
}

export async function confirmEmptyBin(): Promise<void> {
  if (refusedReadOnly()) return
  const { docId } = get()
  set({ modal: null })
  if (!docId) return
  const r = await vaultRequest({ action: 'emptyBin', doc: docId })
  if (!r.ok) return
  if (changedBy(docId)) {
    // The selected entry may have been in it.
    const { selectedEntryId } = get()
    const left = selectedEntryId && (await vaultRequest({ action: 'itemsInfo', doc: docId, kind: 'entry', ids: [selectedEntryId] }))
    if (left && left.ok && !(left.value as unknown[]).length && get().selectedEntryId === selectedEntryId) set({ selectedEntryId: null })
  }
  showToast(t('toast.deleted', { n: r.value as number }))
}

/** Moves entries into a group, or groups before, after or into one (CR-038). */
export function moveItems(kind: 'entry' | 'group', ids: string[], targetGroupId: string, place: K.Place = 'into'): void {
  if (refusedReadOnly()) return
  const { docId } = get()
  if (!docId || !ids.length) return
  guard(async () => {
    const r = await vaultRequest({ action: 'move', doc: docId, kind, ids, target: targetGroupId, place })
    if (r.ok && r.value) changedBy(docId)
  })
}

/** Moves the selected group one place up or down among its siblings (CR-038). */
export function moveGroupStep(delta: -1 | 1, id?: string): void {
  if (refusedReadOnly()) return
  const { docId, selectedGroupId, multi, focus } = get()
  if (!id && (focus !== 'group' || multi)) return
  if (!docId) return
  guard(async () => {
    const group = id ?? selectedGroupId
    if (!group) return
    const r = await vaultRequest({ action: 'moveGroupBy', doc: docId, group, delta })
    if (r.ok && r.value) changedBy(docId)
  })
}

// ---------------------------------------------------------------- clipboard

/** False, with a message, if the secret could not be copied. */
async function copySecret(value: string): Promise<boolean> {
  try {
    await api.copySecret(value)
    return true
  } catch (e) {
    showToast(errorMessage(e), 6000)
    return false
  }
}

export async function copyField(field: 'UserName' | 'Password' | 'URL', entryId?: string): Promise<void> {
  if (!entryId && needsSingle('entry')) return
  const { docId, selectedEntryId } = get()
  const id = entryId ?? selectedEntryId
  if (!docId || !id) return
  // From the vault to the clipboard through the main process: the window never has the value (CR-057 part 3).
  if (!(await copyFromVault(docId, id, field))) return
  const secs = get().settings.clipboardClearSeconds
  if (field === 'Password') showToast(secs ? t('toast.passwordClears', { n: secs }) : t('toast.password'))
  else showToast(field === 'UserName' ? t('toast.username') : t('toast.url'))
}

/** Copies a field or the one-time code of an entry, from the vault. False, with a message, if nothing was copied. */
export async function copyFromVault(doc: string, entry: string, field: string, version: number | null = null): Promise<boolean> {
  try {
    // A field the entry hasn't, or an entry gone: nothing to copy.
    if ((await api.vaultCopy(doc, entry, field, version)) === 'copied') return true
    showToast(t('toast.nothing'))
  } catch (e) {
    showToast(errorMessage(e), 6000)
  }
  return false
}

export async function copyTotp(entryId?: string): Promise<void> {
  if (!entryId && needsSingle('entry')) return
  const { docId, selectedEntryId } = get()
  const id = entryId ?? selectedEntryId
  if (!docId || !id) return
  if (!(await copyFromVault(docId, id, 'totp'))) return
  const secs = get().settings.clipboardClearSeconds
  showToast(secs ? t('toast.totpClears', { n: secs }) : t('toast.totp'))
}

/** Copies the current code of a one-time password, such as the one of an entry being edited (CR-052). */
export async function copyTotpCode(totp: Totp): Promise<void> {
  if (!(await copySecret(await totpCode(totp)))) return
  const secs = get().settings.clipboardClearSeconds
  showToast(secs ? t('toast.totpClears', { n: secs }) : t('toast.totp'))
}

export async function clearClipboard(): Promise<void> {
  try {
    if (await api.clearSecret()) showToast(t('toast.clipboardCleared'))
  } catch (e) {
    showToast(errorMessage(e), 6000)
  }
}

/** Types the selected entry into the application behind KeeStore. */
export function autoType(sequence?: string): void {
  if (get().modal || needsSingle('entry')) return
  guard(() => void runAutoType(sequence))
}

function typeFailure(result: Exclude<TypeResult, 'done' | 'untrusted'>): string {
  if (result === 'busy') return t('autotype.busy')
  if (result === 'no-app') return t('autotype.no-app')
  if (result === 'modifiers') return t('autotype.modifiers')
  if (result === 'pressed') return t('autotype.pressed')
  if (result === 'blocked') return t('autotype.blocked')
  if (result === 'wayland') return t('autotype.wayland')
  if (result === 'characters') return t('autotype.characterRoom')
  if (result === 'library') return t('autotype.library')
  return result === 'stopped' ? t('autotype.stopped') : t('autotype.failed')
}

async function runAutoType(sequence?: string): Promise<void> {
  const { docId, selectedEntryId } = get()
  if (!docId || !selectedEntryId) return
  try {
    // The main process gets the steps from the vault and types them: the window never has them (CR-057 part 3).
    const result = await api.vaultAutoType(docId, selectedEntryId, sequence ?? null)
    if (result === 'gone') return
    if (result === 'off') return showToast(t('autotype.off'))
    if (result === 'untrusted') set({ modal: { type: 'autotype-permission' } })
    else if (result !== 'done') showToast(typeFailure(result), 8000)
  } catch (err) {
    showToast(errorMessage(err), 8000)
  }
}

export async function copyValue(value: string, secret: boolean, label = t('copied')): Promise<void> {
  if (!value) return
  if (secret) {
    if (!(await copySecret(value))) return
  } else await api.copyText(value)
  showToast(label)
}

export { errorMessage }

// ---------------------------------------------------------------- copy, paste, duplicate

/**
 * Entries and groups copied inside KeeStore: the vault keeps a detached snapshot taken at copy time, never on the
 * system clipboard, one for all windows: copied in one, they paste in another. Forgotten when their database locks
 * or closes.
 */
export async function hasCopiedItem(): Promise<boolean> {
  const r = await vaultRequest({ action: 'copied' })
  return r.ok && (r.value as number) > 0
}

export function copyItem(): void {
  guard(async () => {
    const { docId, focus, selectedEntryId, selectedGroupId } = get()
    if (!docId) return
    const multi = activeMulti()
    const what =
      multi?.kind === 'entry'
        ? { kind: 'entry' as const, ids: multi.ids }
        : needsSingle('group')
          ? null
          : focus === 'entry'
            ? selectedEntryId && { kind: 'entry' as const, ids: [selectedEntryId] }
            : selectedGroupId && { kind: 'group' as const, ids: [selectedGroupId] }
    if (!what) return
    const r = await vaultRequest({ action: 'copyItems', doc: docId, ...what })
    if (!r.ok) return
    const n = r.value as number
    // The root group and the recycle bin can't be copied.
    if (!n) return what.kind === 'group' ? showToast(t('toast.noCopyGroup')) : undefined
    if (multi) showToast(t('toast.itemsCopied', { items: t('count.entries', { n }) }))
    else showToast(what.kind === 'entry' ? t('toast.entryCopied') : t('toast.groupCopied'))
  })
}

/** Pastes into the selected group (or the root group, when the selection is in the recycle bin). */
export function pasteItem(): void {
  if (refusedReadOnly()) return
  if (needsSingle('group')) return
  guard(async () => {
    const { docId, selectedGroupId } = get()
    if (!docId) return
    const r = await vaultRequest({ action: 'paste', doc: docId, group: selectedGroupId })
    const pasted = r.ok ? (r.value as Pasted | null) : null
    if (!pasted) return
    if (changedBy(docId)) {
      const { ids, group } = pasted
      const lead = ids[ids.length - 1]
      if (pasted.kind === 'entry') {
        set({ selectedGroupId: group, selectedEntryId: lead, multi: ids.length > 1 ? { kind: 'entry', ids, anchor: lead } : null, focus: 'entry', search: '' })
      } else {
        toggleExpanded(group, true)
        set({ selectedGroupId: lead, selectedEntryId: null, focus: 'group', search: '' })
      }
    }
    const n = pasted.ids.length
    showToast(n > 1 ? t('toast.itemsPasted', { items: t('count.entries', { n }) }) : pasted.kind === 'entry' ? t('toast.entryPasted') : t('toast.groupPasted'))
  })
}

export function duplicateItem(): void {
  if (refusedReadOnly()) return
  guard(async () => {
    const { docId, focus, selectedEntryId, selectedGroupId } = get()
    if (!docId || needsSingle(focus)) return
    const kind = focus === 'entry' ? 'entry' : 'group'
    const id = kind === 'entry' ? selectedEntryId : selectedGroupId
    if (!id) return
    const r = await vaultRequest({ action: 'duplicate', doc: docId, kind, id })
    const copy = r.ok ? (r.value as string | null) : null
    // The root group and the recycle bin can't be duplicated.
    if (!copy) return kind === 'group' && r.ok ? showToast(t('toast.noDuplicateGroup')) : undefined
    if (!changedBy(docId)) return
    if (kind === 'entry') set({ selectedEntryId: copy, focus: 'entry' })
    else set({ selectedGroupId: copy, selectedEntryId: null, focus: 'group', search: '' })
  })
}

// ---------------------------------------------------------------- SSH agent

/** A database was unlocked: the main process gives the agent the keys that are set to be added. */
async function addSshKeys(docId: string, db: Unlock): Promise<void> {
  if (!get().settings.sshAgent) return
  const r = await api.vaultSshAddAtOpen(docId).catch((err: unknown) => ({ noAgent: errorMessage(err), failed: [] }))
  set((s) => ({ sshRev: s.sshRev + 1 }))
  // Locked meanwhile: nothing to say.
  if (docOf(docId)?.db !== db) return
  if (r.noAgent !== null) return showToast(t('ssh.noneAdded', { error: r.noAgent }), 8000)
  const errors = r.failed.map((f) => t('ssh.notAdded', { title: f.title || t('untitled'), error: f.error }))
  if (!errors.length) return
  showToast(errors.length > 1 ? `${errors[0]} ${t('ssh.more', { n: errors.length - 1 })}` : errors[0], 8000)
}

/** Adds the key of an entry of the active database. */
export async function addSshKey(entryId: string): Promise<void> {
  const { docId } = get()
  if (!docId) return
  try {
    await api.vaultSshAdd(docId, entryId)
  } finally {
    set((s) => ({ sshRev: s.sshRev + 1 }))
  }
}

/** Removes the key of an entry of the active database from the agent. */
export async function removeSshKey(entryId: string): Promise<void> {
  const { docId } = get()
  if (!docId) return
  try {
    await api.vaultSshRemove(docId, entryId)
  } finally {
    set((s) => ({ sshRev: s.sshRev + 1 }))
  }
}

// ---------------------------------------------------------------- custom icons

/** Adds an image to the database's icons; `reuse`: unless it already has this image, then that one. */
export async function addCustomIcon(data: ArrayBuffer, name: string, reuse = false): Promise<string | null> {
  if (refusedReadOnly()) return null
  const { docId } = get()
  if (!docId) return null
  const r = await vaultRequest({ action: 'addIcon', doc: docId, data, name, reuse })
  if (!r.ok) return null
  changedBy(docId)
  return r.value as string
}

export async function deleteCustomIcon(id: string): Promise<void> {
  if (refusedReadOnly()) return
  const { docId } = get()
  if (!docId) return
  const r = await vaultRequest({ action: 'deleteIcon', doc: docId, id })
  if (!r.ok) return
  const { draft } = get()
  if (get().docId === docId && draft?.data.customIcon === id) set({ draft: { ...draft, data: { ...draft.data, customIcon: null } } as Draft })
  changedBy(docId)
}

// ---------------------------------------------------------------- context menus

const accel = {
  copyUser: 'CmdOrCtrl+B',
  copyPassword: 'CmdOrCtrl+Shift+C',
  copyTotp: 'CmdOrCtrl+T',
  copyUrl: 'CmdOrCtrl+U',
  autoType: 'CmdOrCtrl+Shift+V',
  edit: 'CmdOrCtrl+E',
  duplicate: 'CmdOrCtrl+D',
  copyItem: 'CmdOrCtrl+Alt+C',
  paste: 'CmdOrCtrl+V',
  addEntry: 'CmdOrCtrl+N',
  addGroup: 'CmdOrCtrl+Alt+N',
  groupUp: 'CmdOrCtrl+Alt+Up',
  groupDown: 'CmdOrCtrl+Alt+Down',
  delete: api.platform === 'darwin' ? 'Cmd+Backspace' : t('delete')
}

/** Where the next menu opens: under the toolbar's Actions button while it asks for one (CR-034). */
let popupAt: MenuAt | undefined

/** `at`: where the menu opens, taken when it was asked for (the vault answers first). */
async function popup(items: ContextMenuItem[], actions: Record<string, () => void>, at = popupAt): Promise<void> {
  const id = await api.showContextMenu(items, at)
  if (id) actions[id]?.()
}

const sep: ContextMenuItem = { type: 'separator' }

// ---------------------------------------------------------------- toolbar (CR-071)

/** Dispatched to focus the search field, wherever it is shown. */
export const focusSearchEvent = 'keestore:focus-search'

/** The toolbar shows a search bar. */
export function toolbarHasSearch(settings: Settings): boolean {
  return settings.toolbarStyle !== 'hidden' && settings.toolbarItems.includes('search-bar')
}

/** Find, and the toolbar's Search button: focuses the search bar, shown above the entries list when the toolbar has none. */
export function showSearch(): void {
  if (!toolbarHasSearch(get().settings) && !get().listSearch) set({ listSearch: true })
  // Let React render the search field before focusing it.
  setTimeout(() => window.dispatchEvent(new Event(focusSearchEvent)), 0)
}

export function customizeToolbar(): void {
  set({ modal: { type: 'customize-toolbar' } })
}

/** The toolbar's Copy button (CR-089): what the selected entry has to copy, by name. */
export function copyMenu(at: MenuAt): void {
  const { docId, selectedEntryId: entry } = get()
  if (!docId || needsSingle('entry') || !entry) return
  void (async () => {
    const facts = await fromVault<CopyMenuFacts>({ action: 'copyMenu', doc: docId, entry }).catch(() => null)
    if (!facts || get().docId !== docId || get().selectedEntryId !== entry || get().modal) return
    void popup(
      [
        { id: 'user', label: t('menu.copyUsername'), accelerator: accel.copyUser, enabled: facts.userName },
        { id: 'password', label: t('menu.copyPassword'), accelerator: accel.copyPassword, enabled: facts.password },
        { id: 'totp', label: t('menu.copyTotp'), accelerator: accel.copyTotp, enabled: facts.totp },
        { id: 'url', label: t('menu.copyUrl'), accelerator: accel.copyUrl, enabled: facts.url },
        ...(facts.fields.length ? [sep] : []),
        ...facts.fields.map((label, i) => ({ id: `field:${i}`, label: t('field.copy', { label }) }))
      ],
      {
        user: () => void copyField('UserName', entry),
        password: () => void copyField('Password', entry),
        totp: () => void copyTotp(entry),
        url: () => void copyField('URL', entry),
        ...Object.fromEntries(
          facts.fields.map((label, i) => [`field:${i}`, () => void copyFromVault(docId, entry, label).then((copied) => copied && showToast(t('field.copied', { label })))])
        )
      },
      at
    )
  })()
}

/** The toolbar's Auto-Type arrow: the entry's sequence, or one of the variants. */
export function autoTypeMenu(at: MenuAt): void {
  const { docId, selectedEntryId } = get()
  if (!docId || needsSingle('entry') || !selectedEntryId) return
  void (async () => {
    const facts = await fromVault<EntryMenuFacts>({ action: 'entryMenu', doc: docId, ids: [selectedEntryId], tag: null }).catch(() => null)
    const one = facts?.one
    if (!one || get().docId !== docId || get().modal) return
    const filled: Record<string, boolean> = { UserName: one.userName, Password: one.password, URL: !!one.url }
    const has = ({ from }: { from: string[] }): boolean => (from.length ? from.some((f) => filled[f]) : one.totp)
    void popup(
      [
        { id: 'autotype', label: t('menu.autoType'), accelerator: accel.autoType, enabled: one.autoType },
        sep,
        ...typedVariants.map((v) => ({ id: `autotype:${v.sequence}`, label: v.sequence, enabled: one.autoType && has(v) }))
      ],
      { autotype: () => autoType(), ...Object.fromEntries(typedVariants.map((v) => [`autotype:${v.sequence}`, () => autoType(v.sequence)])) },
      at
    )
  })()
}
const pasteMenuItem = (enabled: boolean): ContextMenuItem => ({ id: 'paste', label: t('menu.paste'), accelerator: accel.paste, enabled })

/** What can be typed instead of the entry's sequence, and the fields it takes one of. */
const typedVariants: { sequence: string; from: string[] }[] = [
  { sequence: '{USERNAME}{TAB}{PASSWORD}', from: ['UserName', 'Password'] },
  { sequence: '{USERNAME}', from: ['UserName'] },
  { sequence: '{PASSWORD}', from: ['Password'] },
  { sequence: '{URL}', from: ['URL'] },
  { sequence: '{TOTP}', from: [] }
]

function autoTypeItems(one: NonNullable<EntryMenuFacts['one']>): ContextMenuItem[] {
  const enabled = one.autoType
  const filled: Record<string, boolean> = { UserName: one.userName, Password: one.password, URL: !!one.url }
  const has = ({ from }: { from: string[] }): boolean => (from.length ? from.some((f) => filled[f]) : one.totp)
  return [
    { id: 'autotype', label: t('menu.autoType'), accelerator: accel.autoType, enabled },
    { label: t('menu.autoTypeVariant'), enabled, submenu: typedVariants.map((v) => ({ id: `autotype:${v.sequence}`, label: v.sequence, enabled: enabled && has(v) })) }
  ]
}

/** The fields a reference can be made to (CR-068), named as in the inspector. */
const referenceFields = (): [RefField, string][] => [
  ['Title', t('title')],
  ['UserName', t('username')],
  ['Password', t('password')],
  ['URL', t('history.url')],
  ['Notes', t('notes')]
]

/** Right-click in the entry list: on an entry (`id`) or on the empty area below the rows. */
export function entryContextMenu(id: string | null): void {
  const at = popupAt
  guard(async () => {
    const { docId, multi } = get()
    if (!docId) return
    const many = multi?.kind === 'entry' && !!id && multi.ids.includes(id)
    const ids = many ? multi.ids : id ? [id] : []
    const tag = ids.length ? await searchedTag(docId) : null
    const r = ids.length ? await vaultRequest({ action: 'entryMenu', doc: docId, ids, tag }) : null
    const facts = r?.ok ? (r.value as EntryMenuFacts) : null
    const templates = await templateItems(docId)
    const canPaste = await hasCopiedItem()
    // Another tab, or a dialog, came meanwhile.
    if (get().docId !== docId || get().modal) return
    if (!facts?.found) {
      void popup(
        [{ id: 'add', label: t('menu.addEntry'), accelerator: accel.addEntry }, ...templates.items, pasteMenuItem(canPaste), sep, { id: 'import-passkey', label: t('menu.importPasskey') }],
        { add: addEntry, paste: pasteItem, 'import-passkey': () => importPasskeyToSelection([]), ...templates.actions },
        at
      )
      return
    }
    const removeTag = removeTagItems(tag, facts, ids)
    const tags = tagItems(facts, ids)
    const remove: ContextMenuItem = { id: 'delete', label: facts.permanent ? t('deleteMore') : t('menu.moveToBin'), accelerator: accel.delete }
    if (many) {
      set({ focus: 'entry' })
      void popup(
        [
          ...removeTag.items,
          { id: 'copy', label: t('menu.copyItems', { items: t('count.entries', { n: ids.length }) }), accelerator: accel.copyItem },
          pasteMenuItem(canPaste),
          sep,
          ...tags.items,
          sep,
          { id: 'share', label: t('menu.share'), enabled: !get().readOnly },
          sep,
          { id: 'import-passkey', label: t('menu.importPasskey') },
          sep,
          remove
        ],
        { copy: copyItem, paste: pasteItem, delete: () => requestDelete(), share: () => shareItems('entry', ids), 'import-passkey': () => importPasskeyToSelection(ids), ...removeTag.actions, ...tags.actions },
        at
      )
      return
    }
    const one = facts.one!
    const entryId = ids[0]
    set({ selectedEntryId: entryId, multi: null, focus: 'entry' })
    void popup(
      [
        ...removeTag.items,
        { id: 'user', label: t('menu.copyUsername'), accelerator: accel.copyUser, enabled: one.userName },
        { id: 'password', label: t('menu.copyPassword'), accelerator: accel.copyPassword, enabled: one.password },
        { id: 'totp', label: t('menu.copyTotp'), accelerator: accel.copyTotp, enabled: one.totp },
        { id: 'url', label: t('menu.copyUrl'), accelerator: accel.copyUrl, enabled: !!one.url },
        { id: 'open', label: t('menu.openUrl'), enabled: /^https?:\/\//i.test(one.url) },
        ...autoTypeItems(one),
        sep,
        { id: 'edit', label: t('edit'), accelerator: accel.edit },
        { id: 'duplicate', label: t('menu.duplicate'), accelerator: accel.duplicate },
        ...tags.items,
        sep,
        { id: 'copy', label: t('menu.copyEntry'), accelerator: accel.copyItem },
        pasteMenuItem(canPaste),
        { label: t('menu.copyReference'), enabled: !!one.reference, submenu: referenceFields().map(([field, label]) => ({ id: `reference:${field}`, label })) },
        ...(one.templates
          ? [
              sep,
              { id: 'copy-template', label: t('menu.copyTemplate'), enabled: one.canBeTemplate },
              { id: 'convert-template', label: t('menu.convertTemplate'), enabled: one.canBeTemplate }
            ]
          : []),
        sep,
        { id: 'share', label: t('menu.share'), enabled: !get().readOnly },
        ...(one.shared ? [{ id: 'copy-share', label: t('menu.copyShare') }] : []),
        sep,
        { id: 'import-passkey', label: t('menu.importPasskey') },
        ...(one.passkey ? [{ id: 'export-passkey', label: t('passkey.export') }] : []),
        sep,
        remove
      ],
      {
        user: () => void copyField('UserName'),
        password: () => void copyField('Password'),
        totp: () => void copyTotp(),
        url: () => void copyField('URL'),
        open: () => {
          window.open(one.url)
          noteUsed()
        },
        autotype: () => autoType(),
        ...Object.fromEntries(typedVariants.map((v) => [`autotype:${v.sequence}`, () => autoType(v.sequence)])),
        edit: beginEdit,
        duplicate: duplicateItem,
        ...Object.fromEntries(
          // Not a secret: only where the value is.
          referenceFields().map(([field, label]) => [`reference:${field}`, () => void (one.reference && copyValue(one.reference[field], false, t('ref.copied', { label })))])
        ),
        'copy-template': () => refusedReadOnly() || set({ modal: { type: 'template', entryId, keep: true } }),
        'convert-template': () => refusedReadOnly() || set({ modal: { type: 'template', entryId, keep: false } }),
        'import-passkey': () => importPasskeyToSelection([entryId]),
        'export-passkey': () => exportPasskey(entryId),
        'copy-share': () => void copyShareLink('entry', entryId),
        share: () => shareItems('entry', [entryId]),
        copy: copyItem,
        paste: pasteItem,
        delete: () => requestDelete(),
        ...removeTag.actions,
        ...tags.actions
      },
      at
    )
  })
}

/** The toolbar's Add button: a new entry, one from a template, or a new group. */
export function addMenu(at: MenuAt): void {
  const { db, docId } = get()
  if (!db || !docId || refusedReadOnly()) return
  void (async () => {
    const templates = await templateItems(docId)
    if (get().docId !== docId || get().modal) return
    void popup(
      [
        { id: 'add-entry', label: t('menu.addEntry'), accelerator: accel.addEntry },
        ...templates.items,
        sep,
        { id: 'add-group', label: t('menu.addGroup'), accelerator: accel.addGroup }
      ],
      { 'add-entry': addEntry, 'add-group': addGroup, ...templates.actions },
      at
    )
  })()
}

/**
 * The toolbar's Actions button (CR-034): the right-click menu of what is selected, opened at `at`.
 * The sidebar's group when it has the focus, else the list's entry or entries, else the list's empty area.
 */
export function actionsMenu(at: MenuAt): void {
  const { db, focus, selectedGroupId, selectedEntryId, multi } = get()
  if (!db) return
  popupAt = at
  try {
    if (focus === 'group' && selectedGroupId) return groupContextMenu(multi?.kind === 'group' ? (multi.anchor && multi.ids.includes(multi.anchor) ? multi.anchor : multi.ids[0]) : selectedGroupId)
    const entryId = multi?.kind === 'entry' ? (multi.anchor && multi.ids.includes(multi.anchor) ? multi.anchor : multi.ids[0]) : selectedEntryId
    entryContextMenu(entryId ?? null)
  } finally {
    popupAt = undefined
  }
}

export function groupContextMenu(id: string): void {
  const at = popupAt
  guard(async () => {
    const { docId } = get()
    if (!docId) return
    const multi = get().multi
    if (multi?.kind === 'group' && multi.ids.includes(id)) {
      const r = await vaultRequest({ action: 'itemsInfo', doc: docId, kind: 'group', ids: multi.ids })
      const items = r.ok ? (r.value as ItemInfo[]) : []
      if (!items.length || get().docId !== docId || get().modal) return
      set({ focus: 'group' })
      const permanent = items.every((g) => g.permanent)
      void popup([{ id: 'delete', label: permanent ? t('deleteMore') : t('menu.moveToBin'), accelerator: accel.delete }], { delete: () => requestDelete() }, at)
      return
    }
    const r = await vaultRequest({ action: 'groupMenu', doc: docId, id })
    const facts = r.ok ? (r.value as GroupMenuFacts) : null
    if (!facts || get().docId !== docId || get().modal) return
    set({ selectedGroupId: id, selectedEntryId: null, multi: null, focus: 'group', search: '' })
    const templates = await templateItems(docId)
    const canPaste = await hasCopiedItem()
    if (get().docId !== docId || get().modal || get().selectedGroupId !== id) return
    const special = facts.root || facts.bin
    void popup(
      [
        { id: 'add-entry', label: t('menu.addEntry'), accelerator: accel.addEntry, enabled: !facts.inBin },
        ...templates.items,
        { id: 'add-group', label: t('menu.addGroup'), accelerator: accel.addGroup, enabled: !facts.inBin },
        sep,
        { id: 'edit', label: t('edit'), accelerator: accel.edit },
        { id: 'duplicate', label: t('menu.duplicate'), accelerator: accel.duplicate, enabled: !special },
        ...(facts.children ? [{ id: 'toggle', label: get().expanded.has(id) ? t('menu.collapse') : t('menu.expand') }] : []),
        sep,
        { id: 'up', label: t('menu.moveUp'), accelerator: accel.groupUp, enabled: facts.up },
        { id: 'down', label: t('menu.moveDown'), accelerator: accel.groupDown, enabled: facts.down },
        sep,
        { id: 'copy', label: t('menu.copyGroup'), accelerator: accel.copyItem, enabled: !special },
        pasteMenuItem(canPaste),
        sep,
        { id: 'export', label: t('menu.export'), enabled: !facts.bin && !facts.inBin },
        { id: 'share', label: t('menu.share'), enabled: !facts.bin && !facts.inBin && !get().readOnly },
        ...(facts.shared ? [{ id: 'copy-share', label: t('menu.copyShare') }] : []),
        sep,
        facts.bin
          ? { id: 'empty-bin', label: t('menu.emptyBin'), enabled: facts.items > 0 }
          : { id: 'delete', label: facts.permanent ? t('deleteMore') : t('menu.moveToBin'), accelerator: accel.delete, enabled: !facts.root }
      ],
      {
        ...templates.actions,
        'add-entry': addEntry,
        'add-group': addGroup,
        edit: beginEdit,
        duplicate: duplicateItem,
        toggle: () => toggleExpanded(id),
        up: () => moveGroupStep(-1, id),
        down: () => moveGroupStep(1, id),
        copy: copyItem,
        paste: pasteItem,
        export: () => set({ modal: { type: 'export-group', groupId: id } }),
        share: () => shareItems('group', [id]),
        'copy-share': () => void copyShareLink('group', id),
        'empty-bin': requestEmptyBin,
        delete: () => requestDelete()
      },
      at
    )
  })
}

// ---------------------------------------------------------------- secure sharing (CR-072)

/** Share… for these items, or what the inspector shows. Not a group in the Recycle Bin: a share leaves out what is there. */
export function shareItems(kind?: 'entry' | 'group', ids?: string[]): void {
  guard(async () => {
    const { docId, db } = get()
    if (!docId || !db || refusedReadOnly()) return
    const target = kind && ids ? { kind, ids } : inspected(get())
    if (!target) return
    if (target.kind === 'group') {
      if (target.ids.length > 1) return showToast(t('toast.singleGroup'))
      const r = await vaultRequest({ action: 'groupMenu', doc: docId, id: target.ids[0] })
      const facts = r.ok ? (r.value as GroupMenuFacts) : null
      if (!facts || get().docId !== docId || get().modal) return
      if (facts.bin || facts.inBin) return showToast(t('toast.shareBin'))
    }
    set({ modal: { type: 'share', doc: docId, ...target } })
  })
}

/** Copy Share Link: the newest live link holding the item (its own, or a shared group's), copied as a secret. */
export async function copyShareLink(kind: 'entry' | 'group', id: string): Promise<void> {
  const { docId } = get()
  if (!docId) return
  const r = await vaultRequest({ action: 'shareLink', doc: docId, kind, id })
  if (r.ok && typeof r.value === 'string') await copyValue(r.value, true, t('share.copied'))
}

/** Pasted text that is a share link opens Open Shared Link… with it. */
export function openShareDialog(link: string | null = null): void {
  if (get().modal) return
  set({ modal: { type: 'open-share', link } })
}

/**
 * A share fetched by the main process (at `location`) opens in a read-only tab. Without a share password it is
 * unlocked at once: its link key is all it needs. Shown again if it is already open.
 */
export async function openSharedTab(location: string, passwordNeeded: boolean): Promise<void> {
  const existing = tabOrder.find((id) => docOf(id)?.filePath === location)
  if (existing) return switchTab(existing)
  openTab(blankDoc(location))
  if (!passwordNeeded) {
    try {
      await unlock('', { path: '', db: location })
    } catch (err) {
      showToast(errorMessage(err), 6000)
    }
  }
}

export function toolbarContextMenu(): void {
  const { toolbarStyle, toolbarPosition } = get().settings
  void popup(
    [
      { id: 'customize', label: t('menu.customizeToolbar') },
      sep,
      { id: 'icons-text', label: t('menu.iconText'), checked: toolbarStyle === 'icons-text' },
      { id: 'icons', label: t('menu.iconOnly'), checked: toolbarStyle === 'icons' },
      { id: 'hidden', label: t('menu.hideToolbar'), checked: toolbarStyle === 'hidden' },
      sep,
      { id: 'top', label: t('menu.toolbarTop'), checked: toolbarPosition === 'top' },
      { id: 'bottom', label: t('menu.toolbarBottom'), checked: toolbarPosition === 'bottom' }
    ],
    {
      customize: customizeToolbar,
      'icons-text': () => void updateSettings({ toolbarStyle: 'icons-text' }),
      icons: () => void updateSettings({ toolbarStyle: 'icons' }),
      hidden: () => void updateSettings({ toolbarStyle: 'hidden' }),
      top: () => void updateSettings({ toolbarPosition: 'top' }),
      bottom: () => void updateSettings({ toolbarPosition: 'bottom' })
    }
  )
}

// ---------------------------------------------------------------- import (CR-063)

/** The databases of this window an import can go into: unlocked and writable, the active one first. */
export function importTargets(): { doc: string; name: string }[] {
  const { tabs, docId } = get()
  const open = tabs.filter((tab) => !tab.locked && !tab.readOnly)
  return [...open.filter((tab) => tab.id === docId), ...open.filter((tab) => tab.id !== docId)].map((tab) => ({ doc: tab.id, name: fileName(tab.filePath) }))
}

/**
 * File → Import: the main process reads the file chosen and hands it to the vault; the window gets a token.
 * `browser`: a browser's passwords, a CSV file.
 */
export async function chooseImport(kind: ImportKind | 'browser'): Promise<void> {
  if (!importTargets().length) return showToast(t('import.noDatabase'))
  const loaded = await window.keestore.importFile(kind)
  if (!loaded) return
  if ('error' in loaded) return showToast(loaded.error, 5000)
  set({ modal: { type: 'import', loaded } })
}

/** Forgets a file loaded for import (the dialog was cancelled). */
export function dropImport(token: string): void {
  void vaultRequest({ action: 'importDrop', token })
}

/**
 * Imports the loaded file into `doc`, under `group`, then shows the new group and what came in. The database may be
 * another tab of this window: it becomes the active one.
 */
export async function runImport(loaded: ImportLoaded, doc: string, group: string | null, csv: { options: CsvOptions; mapping: ColumnTarget[] } | null): Promise<void> {
  const r = await vaultRequest({ action: 'importRun', token: loaded.token, doc, group, csv })
  if (!r.ok) throw vaultError(r)
  const summary = r.value as ImportSummary
  changedBy(doc)
  set({ modal: null })
  if (get().docId !== doc) switchTab(doc)
  if (get().docId === doc) {
    const ancestors = await fromVault<string[]>({ action: 'ancestors', doc, kind: 'group', id: summary.group })
    // The group is shown open, its own groups too.
    for (const id of [...(ancestors ?? []), summary.group]) toggleExpanded(id, true)
    set({ selectedGroupId: summary.group, selectedEntryId: null, multi: null, focus: 'group', search: '' })
  }
  set({ modal: { type: 'import-summary', summary, name: loaded.name } })
}

// ---------------------------------------------------------------- .passkey files (CR-067)

/**
 * Import Passkey: .passkey files, chosen (`paths` null) or dropped. The main process reads them and hands them to the
 * vault; the window learns each file's site and user name, never its key. `entryId`: one file dropped on an entry, or
 * imported from its Passkey tab, goes onto it (asked first if it has a passkey); else new entries in the selected group.
 */
export async function importPasskeys(paths: string[] | null, entryId: string | null): Promise<void> {
  const { docId, draft } = get()
  if (!docId) return showToast(t('import.noDatabase'))
  if (refusedReadOnly()) return
  if (draft) return showToast(t('passkey.editing'))
  try {
    // Chosen for an entry: one file.
    const loaded = await window.keestore.passkeysLoad(paths, !(entryId && !paths))
    if (!loaded) return
    // Another tab, or a dialog, came meanwhile.
    if (get().docId !== docId || get().modal || get().draft) return void vaultRequest({ action: 'passkeysDrop', token: loaded.token })
    const usable = loaded.files.filter((f) => !f.problem).length
    const onto = entryId && usable === 1 ? entryId : null
    const facts = onto ? await fromVault<EntryMenuFacts>({ action: 'entryMenu', doc: docId, ids: [onto], tag: null }) : null
    const replaces = !!facts?.one?.passkey
    if (!usable || usable < loaded.files.length || replaces) return set({ modal: { type: 'passkey-import', loaded, doc: docId, entryId: onto, replaces } })
    await runPasskeyImport(loaded, docId, onto)
  } catch (err) {
    showToast(errorMessage(err), 5000)
  }
}

/**
 * Entry → Import Passkey… (and the Actions and context menus): onto the selected entry; with several selected, the
 * user chooses one first. Without an entry selected, as File → Import → Passkeys: new entries in the selected group.
 */
export function importPasskeyToSelection(ids?: string[]): void {
  const { docId, multi, selectedEntryId } = get()
  if (!docId) return showToast(t('import.noDatabase'))
  const chosen = ids ?? (multi?.kind === 'entry' ? multi.ids : selectedEntryId ? [selectedEntryId] : [])
  if (chosen.length < 2) return void importPasskeys(null, chosen[0] ?? null)
  if (refusedReadOnly()) return
  void (async () => {
    const entries = await fromVault<ItemInfo[]>({ action: 'itemsInfo', doc: docId, kind: 'entry', ids: chosen })
    if (get().docId !== docId || get().modal) return
    if (entries.length < 2) return void importPasskeys(null, entries[0]?.id ?? null)
    set({ modal: { type: 'passkey-target', doc: docId, entries } })
  })().catch((err) => showToast(errorMessage(err), 5000))
}

/** Forgets .passkey files loaded for import (the dialog was cancelled). */
export function dropPasskeys(token: string): void {
  void vaultRequest({ action: 'passkeysDrop', token })
}

/** Imports the loaded passkeys: onto `entryId`, or as new entries in the selected group; then shows them. */
export async function runPasskeyImport(loaded: PasskeysLoaded, doc: string, entryId: string | null): Promise<void> {
  const group = get().docId === doc ? get().selectedGroupId : null
  const done = await fromVault<PasskeysImported>({ action: 'passkeysRun', token: loaded.token, doc, entry: entryId, group: entryId ? null : group })
  set({ modal: null })
  const shown = changedBy(doc)
  const first = loaded.files.find((f) => !f.problem)
  showToast(
    entryId
      ? t(done.replaced ? 'passkey.replacedToast' : 'passkey.addedToast', { site: first?.relyingParty ?? '' })
      : t('passkey.importedToast', { n: done.entries.length }),
    4000
  )
  if (!shown || !done.group) return
  const ancestors = await fromVault<string[]>({ action: 'ancestors', doc, kind: 'group', id: done.group })
  if (get().docId !== doc) return
  for (const id of [...ancestors, done.group]) toggleExpanded(id, true)
  const one = done.entries.length === 1 ? done.entries[0] : null
  set({ selectedGroupId: done.group, selectedEntryId: one, multi: null, focus: one ? 'entry' : 'group', search: '' })
}

/** Export Passkey…: says first that the file holds the private key. */
export function exportPasskey(entryId: string): void {
  const { docId, draft } = get()
  if (!docId) return
  if (draft) return showToast(t('passkey.editing'))
  set({ modal: { type: 'passkey-export', doc: docId, entryId } })
}

/** Writes the entry's passkey to a file the user names; the window learns where it went. */
export async function runPasskeyExport(doc: string, entryId: string): Promise<void> {
  set({ modal: null })
  try {
    const r = await window.keestore.passkeyExport(doc, entryId)
    if (!r) return
    if ('error' in r) return showToast(r.error, 5000)
    showToast(t('passkey.exportedToast', { file: r.path.split(/[\\/]/).pop() ?? r.path }), 4000)
  } catch (err) {
    showToast(errorMessage(err), 5000)
  }
}

// ---------------------------------------------------------------- an entry's browser sites (CR-070)

/** Revokes a site of an entry: on this computer, the settings forget it; in the entry, it is an edit of the database. */
export async function revokeBrowserSite(entry: string, site: BrowserSite): Promise<void> {
  const { docId } = get()
  if (!docId) return
  if (site.where === 'computer') {
    if (!site.id) return
    const decisions = { ...get().settings.browserDecisions }
    delete decisions[site.id]
    await updateSettings({ browserDecisions: decisions })
  } else {
    const r = await vaultRequest({ action: 'browserRevoke', doc: docId, entry, host: site.host })
    if (!r.ok || !r.value) return
    changedBy(docId)
  }
  showToast(t('browser.revoked', { site: site.host }))
}
