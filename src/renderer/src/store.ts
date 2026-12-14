import type { ClipboardClear } from '@shared/clipboardClear'
import { currentLanguage, setLanguage, t } from '@shared/i18n'
import { create } from 'zustand'
import type { TypeResult } from '@shared/autotype'
import { DEFAULT_PRESET_ID, defaultSettings, type ContextMenuItem, type GeneratorPreset, type MenuAt, type Settings } from '@shared/api'
import * as K from './kdbx/database'
import { isExecutable } from '@shared/attachments'
import * as Q from './kdbx/search'
import * as Tpl from './kdbx/templates'
import * as T from './kdbx/treeState'
import { readPresets, writePresets } from './kdbx/generatorPresets'
import * as S from './kdbx/ssh'
import { autoTypeEnabled, autoTypeSteps } from './kdbx/autotype'
import { totpCode, type Totp } from './kdbx/totp'
import { prune, type Rows, type Selection } from './selection'
import { AUTO_SAVE_DELAY, STRIPE_RETURN, TabTimers, autoSaveDue } from './unsaved'
import { KeepsChangingError, writeChecked } from './saveFlow'
import * as U from './undo'
import { clearGenerated, forgetGenerated, useRecent } from './recentPasswords'
import { DROP_ASK_ABOVE } from './fileDrop'
import type { Added } from '@shared/engine'
import { entryRequest, groupRequest, prepareView, refreshViews, vaultRequest } from './vaultLink'
import type { Release } from '@shared/updates'
import { changedTags, hasTag, parseTags, spelled } from './kdbx/tags'

export type Focus = 'group' | 'entry'

export type Modal =
  | { type: 'unsaved'; then: () => void }
  | { type: 'confirm-delete'; ids: { kind: 'entry' | 'group'; ids: string[] } }
  | { type: 'unsaved-database'; then: () => void }
  | { type: 'new-database' }
  | { type: 'generator'; onUse?: (pw: string) => void }
  | { type: 'preferences' }
  | { type: 'about' }
  /** Update check (CR-022): the notes of a newer release, and the answer to Check for Updates…. */
  | { type: 'update-notes'; release: Release }
  | { type: 'update-result'; text: string }
  | { type: 'database-settings' }
  | { type: 'autotype-permission' }
  | { type: 'export-group'; groupId: string }
  | { type: 'template'; entryId: string; keep: boolean }
  | { type: 'empty-bin' }
  /** Files dropped on an entry, more than the size attachments are meant for (CR-051). */
  | { type: 'confirm-attach'; entryId: string; files: K.FileData[] }
  /** Removing a custom field while editing an entry (BUG-017). */
  | { type: 'confirm-remove-field'; name: string; onConfirm: () => void }
  | { type: 'attachment-preview'; name: string; data: ArrayBuffer }
  /** A long note, larger (CR-039). Closed with the other dialogs when the database locks. */
  | { type: 'notes-preview'; title: string; notes: string; monospace: boolean }
  | { type: 'attachment-open'; name: string; data: ArrayBuffer }
  /** Tags from the Searches & Tags panel (CR-053): a new tag for entries, removing a tag from all, naming a pinned search. */
  | { type: 'new-tag'; ids: string[] }
  | { type: 'confirm-remove-tag'; tag: string; ids: string[] }
  | { type: 'name-search'; query: string }
  | { type: 'icon-picker'; current: number; currentCustom: string | null; url?: string; onPick: (icon: number, customIcon: string | null) => void }

/** A question from the browser extension. Kept apart from `modal`, so it never replaces the user's own dialog. */
export type BrowserPrompt =
  | { type: 'associate'; resolve: (name: string | null) => void }
  | {
      type: 'access'
      site: string
      entries: { id: string; title: string; username: string; database?: string }[]
      resolve: (answer: { allow: string[]; deny: string[]; remember: boolean } | null) => void
    }
  | { type: 'update-login'; title: string; oldLogin: string; login: string; resolve: (ok: boolean) => void }
  | { type: 'create-group'; path: string; resolve: (ok: boolean) => void }
  | { type: 'generate'; resolve: (password: string | null) => void }
  | {
      type: 'passkey-register'
      site: string
      username: string
      database?: string
      /** Entries the passkey may be added to; none chosen makes a new entry. */
      entries: { id: string; title: string; username: string; hasPasskey: boolean }[]
      resolve: (choice: { entryId: string | null } | null) => void
    }
  | {
      type: 'passkey-get'
      site: string
      entries: { id: string; title: string; username: string; database?: string }[]
      resolve: (id: string | null) => void
    }

/**
 * The item being edited. `fresh`: a new item, held by the vault apart from the database until Done (into `group`);
 * Cancel leaves no trace of it. `generated`: the browser password it was made for (CR-050).
 */
export type Draft =
  | { kind: 'entry'; id: string; data: K.EntryDraft; selectTitle?: boolean; fresh?: { group: string; generated?: string } }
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
  /** Open databases, in tab order. The active one's state is the fields below. */
  tabs: Tab[]
  docId: string | null
  view: 'welcome' | 'unlock' | 'main'
  /** The database's location: a file path, or another storage provider's address (CR-047). */
  filePath: string | null
  /** The location can be read but not written: nothing can be changed or saved there (CR-047). */
  readOnly: boolean
  db: K.Kdbx | null
  /** Bumped after every in-place mutation of `db` so components re-render. */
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
  expanded: Set<string>
  search: string
  searchOptions: Q.SearchOptions
  /** The search options panel under the search field. */
  searchPanelOpen: boolean
  draft: Draft | null
  draftChanged: boolean
  modal: Modal | null
  browserPrompts: BrowserPrompt[]
  toast: string | null
  clipboardClear: ClipboardClear | null
  busy: string | null
  /** The databases being written to disk now, by tab id (CR-041). */
  writing: ReadonlySet<string>
  /**
   * The entries the list showed before their tags changed (CR-053): it keeps showing them, so they can be tagged
   * again, until another search or group is chosen. `tag`: the tag the search was for, kept in the Tags list meanwhile.
   */
  held: { db: K.Kdbx; search: string; groupId: string | null; ids: string[]; tag: string | null } | null
}

const api = window.keestore

export const useStore = create<State>(() => ({
  settings: defaultSettings,
  tabs: [],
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
  expanded: new Set(),
  search: '',
  searchOptions: loadSearchOptions(),
  searchPanelOpen: false,
  draft: null,
  draftChanged: false,
  modal: null,
  sshRev: 0,
  browserPrompts: [],
  toast: null,
  clipboardClear: null,
  busy: null,
  writing: new Set(),
  held: null
}))

const get = useStore.getState
const set = useStore.setState

// The held list (CR-053) ends with another search, group, search options or tab.
useStore.subscribe((s, prev) => {
  if (s.held && (s.search !== prev.search || s.selectedGroupId !== prev.selectedGroupId || s.searchOptions !== prev.searchOptions || s.db !== prev.db)) set({ held: null })
})

// ---------------------------------------------------------------- helpers

export const fileName = (path: string | null): string => (path ? path.split(/[\\/]/).pop()! : t('untitled'))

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
}

const parked = new Map<string, DocFields>()
const docMeta = new Map<string, DocMeta>()
let tabOrder: string[] = []
let nextDocId = 1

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
  if (!m) docMeta.set(id, (m = { diskHash: null, diskVersion: null, changes: 0, failedHash: null, unlockedAt: null, keyChanged: false, tree: null }))
  return m
}

/** Unlocked databases, active one first. */
export function openDocs(): { id: string; db: K.Kdbx; filePath: string | null; readOnly: boolean }[] {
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
function openTab(fields: DocFields): string {
  const id = `doc${nextDocId++}`
  tabOrder = [...tabOrder, id]
  parked.set(id, fields)
  metaOf(id)
  showTab(id)
  return id
}

/** Removes the active tab and shows its neighbour, or the welcome screen. */
function closeActiveTab(): void {
  const { docId } = get()
  if (!docId) return
  const i = tabOrder.indexOf(docId)
  tabOrder = tabOrder.filter((id) => id !== docId)
  docMeta.delete(docId)
  U.forget(docId)
  forgetTimers(docId)
  api.sshRelease(docId)
  api.forgetOpenedFiles(docId)
  api.touchIdForget(docId)
  if (itemClipboard && itemClipboard.source === get().db) itemClipboard = null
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

/** Records a change of the active database, to be undone (CR-048). */
function step(s: U.Step | null): void {
  const { docId, readOnly } = get()
  if (docId && !readOnly) U.record(docId, s)
}

/** Undo or Redo from the Edit menu: the text being typed, or else the last change to the database (CR-048). */
export function undoOrRedo(which: 'undo' | 'redo'): void {
  const el = document.activeElement
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement | null)?.isContentEditable) {
    // The system's own undo of the text, as the menu did before.
    document.execCommand(which)
    return
  }
  const { db, docId, draft, readOnly, modal } = get()
  // While editing, Cancel gives up the edit.
  if (!db || !docId || draft || readOnly || modal) return
  const shown = which === 'undo' ? U.undoStep(docId) : U.redoStep(docId)
  if (shown === undefined) return
  if (shown) {
    const group = shown.kind === 'group' ? (shown.item as K.Group) : shown.item.parentGroup
    if (group) {
      for (let g = group.parentGroup; g; g = g.parentGroup) toggleExpanded(g.uuid.id, true)
      set({ selectedGroupId: group.uuid.id, selectedEntryId: shown.kind === 'entry' ? shown.item.uuid.id : null, multi: null, focus: shown.kind, search: '' })
    }
  }
  touch()
}

function touch(dirty = true): void {
  const { docId } = get()
  if (docId) metaOf(docId).changes++
  set((s) => ({ rev: s.rev + 1, dirty: s.dirty || dirty }))
  if (dirty && docId) changed(docId)
  syncDocumentState()
}

/** A change to a document that may not be the active tab (browser requests, merges). */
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
  api.setUndoLabels(U.nextLabels(docId))
  api.setDocumentState({
    title: dirty ? t('edited', { name }) : name,
    edited: anyDirty,
    open: tabs.some((t) => !t.locked),
    browserDoc: openDocs()[0]?.id ?? null
  })
  // Watch the files of unlocked databases for changes made elsewhere.
  const paths = [...new Set(tabs.filter((t) => !t.locked && t.filePath).map((t) => t.filePath!))].sort()
  const key = paths.join('\n')
  if (key !== watched) {
    watched = key
    api.watchFiles(paths)
  }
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
    if (p.type === 'associate' || p.type === 'access' || p.type === 'generate' || p.type === 'passkey-register' || p.type === 'passkey-get') p.resolve(null)
    else p.resolve(false)
  }
  set({ browserPrompts: [] })
}

/** Marks the database as edited after a change made outside the draft (settings, history). */
export function markChanged(): void {
  touch()
}

/** Makes an old version of an entry current. The current one goes into the history. */
export function restoreVersion(entryId: string, index: number): void {
  if (refusedReadOnly()) return
  const { db, draft } = get()
  const entry = db && K.findEntry(db, entryId)
  if (!db || !entry || draft || !entry.history[index]) return
  const before = K.entrySnapshot(entry)
  K.restoreHistory(db, entry, index)
  step(U.entryEdited(db, t('undo.restoreVersion'), entry, before))
  touch()
  showToast(t('toast.restored'))
}

export function deleteVersion(entryId: string, index: number): void {
  if (refusedReadOnly()) return
  const { db } = get()
  const entry = db && K.findEntry(db, entryId)
  const version = entry?.history[index]
  if (!entry || get().draft || !version) return
  K.deleteHistory(entry, index)
  step(U.versionDeleted(t('undo.deleteVersion'), entry, index, version))
  touch()
}

/** The browser changed a database: save it, unless the user is in the middle of an edit there. */
export function browserChanged(id: string): void {
  // Never undone (CR-048): the site now expects what the browser saved. Undoing an earlier change to the
  // same entry could also bring back an old password, so the database's earlier steps go too.
  U.forget(id)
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
  if (!touchId && get().settings.touchId) for (const { id, db } of openDocs()) void keepKey(id, db)
}

// ---------------------------------------------------------------- generator presets (CR-026)

/** Whose presets the generator shows: a database's, or this computer's (`doc` null). */
export interface PresetOwner {
  doc: string | null
  name: string | null
}

/**
 * The presets the generator opens with: those of the active database, or of the first unlocked
 * one (the one the browser uses), else this computer's. A database without presets yet shows
 * this computer's, and gets them at the first change.
 */
export function generatorPresets(): { owner: PresetOwner; presets: GeneratorPreset[]; start: string } {
  const { settings } = get()
  const doc = openDocs()[0]
  const local = { presets: settings.generatorPresets, start: settings.generatorStartPreset }
  const stored = doc ? readPresets(doc.db) : null
  const list = stored ?? local
  return {
    owner: doc ? { doc: doc.id, name: fileName(doc.filePath) } : { doc: null, name: null },
    presets: list.presets,
    start: list.presets.some((p) => p.id === list.start) ? list.start : DEFAULT_PRESET_ID
  }
}

/** Keeps the generator's presets where they came from. A database's change marks it as edited. */
export function storeGeneratorPresets(owner: PresetOwner, presets: GeneratorPreset[], start: string): void {
  const doc = owner.doc ? docOf(owner.doc) : undefined
  if (doc?.readOnly) return showToast(t('toast.readOnly', { file: fileName(doc.filePath) }))
  const db = doc?.db ?? null
  if (owner.doc && db) {
    writePresets(db, { presets, start })
    touchDoc(owner.doc)
  } else if (!owner.doc) void updateSettings({ generatorPresets: presets, generatorStartPreset: start })
  // A database locked or closed meanwhile: the change has nowhere to go.
}

/** Keeps answers to browser access requests on this computer. */
export async function rememberDecisions(decided: Record<string, boolean>): Promise<void> {
  const settings = get().settings
  const all = { ...settings.browserDecisions }
  for (const [id, allow] of Object.entries(decided)) {
    delete all[id] // so it moves to the end: the oldest decisions are dropped first
    all[id] = allow
  }
  // Known at once, so a request arriving before the settings are saved doesn't ask again.
  set({ settings: { ...settings, browserDecisions: all } })
  await updateSettings({ browserDecisions: all })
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
  openTab(blankDoc(path))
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

export async function unlock(password: string, keyFile: ArrayBuffer | null): Promise<void> {
  return openLocked((data) => K.openDatabase(data, password, keyFile))
}

/** Unlocks the active database with a fingerprint. False if the user cancelled. */
export async function unlockWithTouchId(): Promise<boolean> {
  const { docId } = get()
  if (!docId) return false
  const r = await api.touchIdOpen(docId)
  if ('cancelled' in r) return false
  if ('refused' in r) throw new Error(r.left > 0 ? t('touch.refused') : t('touch.over'))
  // Another tab is shown, or the password was typed in the meantime.
  if (get().docId !== docId || get().view !== 'unlock' || get().busy) {
    new Uint8Array(r.secret).fill(0)
    return false
  }
  const key = K.importKey(r.secret)
  try {
    await openLocked((data) => K.openDatabase(data, key))
  } catch (err) {
    if (err instanceof K.WrongKeyError) throw new Error(t('touch.otherKey'))
    // The file can't be read for now (a drive that is away): the fingerprint can serve again.
    await keepKey(docId, key)
    throw err
  }
  return true
}

/** Lets a fingerprint unlock this database again, if the option is on. */
async function keepKey(docId: string, from: K.Kdbx | K.Kdbx['credentials']): Promise<void> {
  const meta = metaOf(docId)
  if (!get().settings.touchId || meta.keyChanged || meta.unlockedAt === null) return
  const key = K.exportKey(from)
  try {
    await api.touchIdKeep(docId, key, meta.unlockedAt)
  } catch {
    showToast(t('touch.notKept'), 6000)
  } finally {
    new Uint8Array(key).fill(0)
  }
}

/** A database has a new master key: it must be typed at the next unlock. */
export function masterKeyChanged(): void {
  const { docId } = get()
  if (!docId) return
  metaOf(docId).keyChanged = true
  api.touchIdForget(docId)
}

async function openLocked(open: (data: ArrayBuffer) => Promise<K.Kdbx>): Promise<void> {
  const { filePath, docId } = get()
  if (!filePath || !docId) return
  set({ busy: t('unlock.unlocking') })
  try {
    const stored = await api.readDatabase(filePath)
    const data = stored.data
    const db = await open(data)
    const meta = metaOf(docId)
    meta.diskHash = await K.fileHash(data)
    meta.diskVersion = stored.version
    meta.failedHash = null
    if (get().docId === docId) {
      meta.unlockedAt = Date.now()
      meta.keyChanged = false
      loadIntoView(db, filePath, false, stored.readOnly)
      void keepKey(docId, db)
      // Never waited for: the agent may be slow, or not there.
      void addSshKeys(docId, db)
    }
  } finally {
    set({ busy: null })
  }
}

function loadIntoView(db: K.Kdbx, filePath: string | null, dirty = false, readOnly = false): void {
  const root = db.getDefaultGroup()
  const meta = metaOf(get().docId!)
  forgetTimers(get().docId!)
  const expanded = T.expandedGroups(db, meta.tree)
  meta.tree = null
  set({
    db,
    filePath,
    readOnly,
    view: 'main',
    dirty,
    diskLacks: false,
    saveError: null,
    stripeDismissed: false,
    rev: get().rev + 1,
    selectedGroupId: root.uuid.id,
    selectedEntryId: null,
    multi: null,
    focus: 'group',
    expanded,
    search: '',
    draft: null
  })
  syncDocumentState()
}

/** Writes a new database to a file chosen by the user and opens it in a new tab. */
async function createAndOpen(db: K.Kdbx, suggestedName: string, open: boolean): Promise<boolean> {
  const path = await api.saveDatabaseDialog(suggestedName)
  if (!path) return false
  set({ busy: t('toast.creating') })
  try {
    const data = await K.saveDatabase(db)
    // A file the user chose to create or replace: written whatever is there.
    const written = await api.writeDatabase(path, data, null)
    if (!('version' in written)) throw new Error(t('toast.keepsChanging'))
    K.markSaved(db)
    if (!open) return true
    const existing = tabOrder.find((id) => docOf(id)?.filePath === path)
    // Replacing a file that is open in a tab: that tab now shows the new database.
    if (existing) showTab(existing)
    else openTab(blankDoc(path))
    metaOf(get().docId!).diskHash = await K.fileHash(data)
    metaOf(get().docId!).diskVersion = written.version
    const created = metaOf(get().docId!)
    created.unlockedAt = Date.now()
    created.keyChanged = false
    created.tree = null
    loadIntoView(db, path)
    void keepKey(get().docId!, db)
    return true
  } finally {
    set({ busy: null })
  }
}

export async function createNewDatabase(name: string, password: string, keyFile: ArrayBuffer | null): Promise<boolean> {
  return createAndOpen(K.createDatabase(name, password, keyFile), name, true)
}

/** Copies a group into a new database file, protected by its own master key. */
export async function exportGroupToFile(groupId: string, password: string, keyFile: ArrayBuffer | null, open: boolean): Promise<boolean> {
  const { db } = get()
  const group = db && K.findGroup(db, groupId)
  if (!db || !group) return false
  const out = K.exportGroup(db, group, password, keyFile)
  const ok = await createAndOpen(out, group.name || t('new.export'), open)
  if (ok && !open) showToast(t('toast.exported', { name: group.name ?? '' }))
  return ok
}

/** The last save started. Saves (and merges) never overlap: each one waits for the previous one. */
let saving: Promise<boolean> = Promise.resolve(true)

function enqueueSave(id: string, chooseFile: boolean, auto = false): Promise<boolean> {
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
export const saveAs = (): Promise<boolean> => (get().docId ? enqueueSave(get().docId!, true) : Promise.resolve(false))

/** Merges the version of the file on disk into an open database. Returns whether the file lacks something. */
async function mergeInto(id: string, db: K.Kdbx, data: ArrayBuffer): Promise<boolean> {
  const known = T.groupIds(db)
  const ahead = await K.mergeFromDisk(db, data)
  // The steps may no longer apply to what the merge changed (CR-048).
  if (U.forget(id)) showToast(t('toast.undoDropped'))
  // Groups that come from the file are shown as they are there. The tree may have changed meanwhile.
  const d = docOf(id)
  if (d?.db === db) patchDoc(id, { expanded: T.expandedGroups(db, { expanded: d.expanded, known }) })
  return ahead
}

/** Reads the file; if it changed since we last read or wrote it, merges that version in. */
async function mergeIfChanged(id: string, db: K.Kdbx, path: string): Promise<'unchanged' | 'merged' | 'missing'> {
  let stored: Awaited<ReturnType<typeof api.readDatabase>>
  try {
    stored = await api.readDatabase(path)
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
  await mergeInto(id, db, stored.data)
  meta.diskHash = hash
  meta.diskVersion = stored.version
  meta.failedHash = null
  return 'merged'
}

/** Saves a database. `auto`: an auto-save, which never applies a draft and makes no noise. */
async function saveDoc(id: string, chooseFile: boolean, auto = false): Promise<boolean> {
  const active = id === get().docId
  if (auto) {
    // Things may have changed while waiting in the queue.
    const d = docOf(id)
    if (!d || !autoSaveDue({ ...d, hasDb: !!d.db, draft: !!d.draft }, get().settings.autoSave)) return false
  }
  autoSaver.cancel(id)
  if (active && get().draft) await commitDraft()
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
    path = await api.saveDatabaseDialog(db.meta.name ?? t('database'))
    if (!path) return false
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
      encode: () => {
        T.storeExpanded(db, (docOf(id) ?? doc).expanded)
        return K.saveDatabase(db)
      },
      write: (bytes, expected) => api.writeDatabase(path!, bytes, expected),
      mergeLatest
    })
    meta.diskHash = await K.fileHash(data)
    meta.diskVersion = version
    K.markSaved(db)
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
        stored = await api.readDatabase(path)
      } catch {
        return // being replaced right now; the next notice will catch it
      }
      const data = stored.data
      const meta = metaOf(id)
      const hash = await K.fileHash(data)
      if (hash === meta.diskHash) {
        meta.diskVersion = stored.version
        return
      }
      if (hash === meta.failedHash) return
      let ahead: boolean
      try {
        ahead = await mergeInto(id, db, data)
      } catch (err) {
        meta.failedHash = hash
        showToast(t('toast.cantMerge', { file: fileName(path), error: errorMessage(err) }))
        return
      }
      meta.diskHash = hash
      meta.diskVersion = stored.version
      meta.failedHash = null
      if (docOf(id)?.db !== db) return // locked meanwhile
      const wasDirty = !!docOf(id)?.dirty
      if (ahead) {
        touchDoc(id)
        if (!wasDirty) patchDoc(id, { diskLacks: true })
      } else {
        if (!wasDirty) K.markSaved(db)
        set({ rev: get().rev + 1 })
        syncDocumentState()
      }
      showToast(
        ahead && !wasDirty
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
  const { db, draft, draftChanged } = d
  parked.set(id, { ...d, draft: null, draftChanged: false })
  if (!draftChanged) return
  if (draft.kind === 'entry') {
    const e = K.findEntry(db, draft.id)
    if (e) await K.applyEntryDraft(db, e, draft.data)
  } else {
    const g = K.findGroup(db, draft.id)
    if (g) K.applyGroupDraft(g, draft.data)
  }
  touchDoc(id)
}

/** Forgets a decrypted database and shows its unlock screen. */
function lockDoc(id: string): void {
  const d = docOf(id)
  if (!d) return
  if (itemClipboard && itemClipboard.source === d.db) itemClipboard = null
  api.sshRelease(id)
  api.forgetOpenedFiles(id)
  if (d.db) metaOf(id).tree = T.treeState(d.db, d.expanded)
  U.forget(id)
  forgetTimers(id)
  patchDoc(id, { db: null, multi: null, view: 'unlock', draft: null, draftChanged: false, dirty: false, diskLacks: false, saveError: null, stripeDismissed: false, search: '' })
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
export function showInGroup(entryId: string): void {
  guard(() => {
    const { db } = get()
    const group = db && K.findEntry(db, entryId)?.parentGroup
    if (!group) return
    const expanded = new Set(get().expanded)
    for (let g: K.Group | undefined = group; g; g = g.parentGroup) expanded.add(g.uuid.id)
    // Opening a result makes the search a recent one.
    recordSearch()
    set({ selectedGroupId: group.uuid.id, selectedEntryId: entryId, focus: 'entry', search: '', expanded })
    requestAnimationFrame(() => {
      for (const row of document.querySelectorAll('.tree-row.selected, .table-body .tr.selected')) row.scrollIntoView({ block: 'nearest' })
    })
  })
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
    const { db } = get()
    const group = db && K.findGroup(db, groupId)
    if (!group) return
    const expanded = new Set(get().expanded)
    for (let g = group.parentGroup; g; g = g.parentGroup) expanded.add(g.uuid.id)
    if (get().search) recordSearch()
    set({ selectedGroupId: groupId, selectedEntryId: null, multi: null, focus: 'group', search: '', expanded })
    requestAnimationFrame(() => {
      for (const row of document.querySelectorAll('.tree-row.selected')) row.scrollIntoView({ block: 'nearest' })
    })
  })
}

/**
 * Tracks which pane has keyboard focus (it decides what the inspector shows).
 * While editing, focus changes are ignored: the inspector keeps showing the item
 * being edited, and only an actual selection change asks about unsaved edits.
 */
export function setFocus(focus: Focus): void {
  if (get().focus === focus || get().draft) return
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
export function togglePinnedSearch(query: string, options = get().searchOptions): void {
  if (refusedReadOnly()) return
  const { db } = get()
  const q = query.trim()
  if (!db || !q) return
  if (Q.isPinned(db, q)) Q.unpinSearch(db, q)
  else Q.pinSearch(db, q, options)
  touch()
}

/** Names a pinned search, or shows its query again with an empty name (CR-053). Not undone, as pinning isn't. */
export function namePinnedSearch(query: string, name: string): void {
  set({ modal: null })
  if (refusedReadOnly()) return
  const { db } = get()
  if (!db || !Q.isPinned(db, query)) return
  Q.namePinnedSearch(db, query, name)
  touch()
}

// ---------------------------------------------------------------- tags of several entries (CR-053)

/** The tag the current search is for, when it is a tag from the Tags list (or the tag the held list was for). */
export function searchedTag(): string | null {
  const { db, search, held } = get()
  if (!db) return null
  const q = search.trim()
  if (held?.tag && Q.tagQuery(held.tag) === q) return held.tag
  return Q.allTags(db).find((c) => Q.tagQuery(c.tag) === q)?.tag ?? null
}

/** The database's tags, in the spelling it uses. */
const knownTags = (db: K.Kdbx): string[] => Q.allTags(db).map((c) => c.tag)

/**
 * Adds and removes tags on entries, as one edit each and one undo step. Entries in the recycle bin are skipped;
 * an entry being edited refuses it. The list keeps showing what it showed.
 */
function changeEntryTags(ids: string[], add: string[], remove: string[], label: string, done: (n: number) => string): void {
  if (refusedReadOnly()) return
  const { db, draft, search, searchOptions, selectedGroupId } = get()
  if (!db) return
  if (draft?.kind === 'entry' && ids.includes(draft.id)) return showToast(t('toast.tagsEditing'))
  const bin = K.recycleBin(db)
  const entries = ids.flatMap((id) => K.findEntry(db, id) ?? []).filter((e) => !K.isInside(e, bin))
  // What the list shows now: kept until another search, even for entries that no longer match.
  const listed = get().held ?? {
    db,
    search,
    groupId: selectedGroupId,
    ids: search.trim()
      ? Q.searchEntries(db, search, searchOptions, K.findGroup(db, selectedGroupId)).map((e) => e.uuid.id)
      : (K.findGroup(db, selectedGroupId)?.entries.map((e) => e.uuid.id) ?? []),
    tag: searchedTag()
  }
  const steps: U.Step[] = []
  for (const entry of entries) {
    const next = changedTags(entry.tags, add, remove)
    if (!next) continue
    const before = K.entrySnapshot(entry)
    K.setEntryTags(db, entry, next)
    steps.push(U.entryEdited(db, label, entry, before))
  }
  if (!steps.length) return showToast(t('toast.tagsUnchanged'))
  step(U.together(label, steps))
  set({ held: listed })
  touch()
  showToast(done(steps.length))
}

export function addTagToEntries(ids: string[], typed: string): void {
  set({ modal: null })
  const { db } = get()
  const tag = db && parseTags(typed)[0]
  if (!db || !tag) return
  const name = spelled(knownTags(db), tag)
  changeEntryTags(ids, [name], [], t('undo.addTag'), (n) => t('toast.tagAdded', { tag: name, entries: t('count.entries', { n }) }))
}

export function removeTagFromEntries(ids: string[], tag: string): void {
  set({ modal: null })
  changeEntryTags(ids, [], [tag], t('undo.removeTag'), (n) => t('toast.tagRemoved', { tag, entries: t('count.entries', { n }) }))
}

/** Remove from All Entries… on a tag: asks first, with the number of entries. */
export function askRemoveTagEverywhere(tag: string): void {
  if (refusedReadOnly()) return
  const { db } = get()
  if (!db) return
  const bin = K.recycleBin(db)
  const ids = [...db.getDefaultGroup().allEntries()].filter((e) => !K.isInside(e, bin) && hasTag(e.tags, tag)).map((e) => e.uuid.id)
  if (ids.length) set({ modal: { type: 'confirm-remove-tag', tag, ids } })
}

/** Entries dropped on a tag in the Tags list, or on the Tags heading (no tag: ask for a new one). */
export function dropOnTag(ids: string[], tag: string | null): void {
  if (!ids.length || refusedReadOnly()) return
  if (tag) addTagToEntries(ids, tag)
  else set({ modal: { type: 'new-tag', ids } })
}

/** The Tags submenu of an entry or a selection: each tag, checked when all of them have it, and New Tag…. */
function tagItems(db: K.Kdbx, ids: string[]): { items: ContextMenuItem[]; actions: Record<string, () => void> } {
  const entries = ids.flatMap((id) => K.findEntry(db, id) ?? [])
  const known = knownTags(db)
  const all = (tag: string): boolean => entries.length > 0 && entries.every((e) => hasTag(e.tags, tag))
  const some = (tag: string): boolean => entries.some((e) => hasTag(e.tags, tag))
  // A menu holds at most 40 items: the tags the entries have come first; New Tag… offers all of them.
  const shown = [...known.filter(some), ...known.filter((k) => !some(k))].slice(0, 36).sort((a, b) => a.localeCompare(b))
  const actions: Record<string, () => void> = { 'tag-new': () => refusedReadOnly() || set({ modal: { type: 'new-tag', ids } }) }
  const items: ContextMenuItem[] = shown.map((tag, i) => {
    const checked = all(tag)
    actions[`tag:${i}`] = () => (checked ? removeTagFromEntries(ids, tag) : addTagToEntries(ids, tag))
    return { id: `tag:${i}`, label: tag, checked }
  })
  return { items: [{ label: t('menu.tags'), submenu: [...items, ...(items.length ? [sep] : []), { id: 'tag-new', label: t('menu.newTag') }] }], actions }
}

/** Remove Tag "x" at the top of the entry menu, while that tag's search is shown. */
function removeTagItems(db: K.Kdbx, ids: string[]): { items: ContextMenuItem[]; actions: Record<string, () => void> } {
  const tag = searchedTag()
  if (!tag) return { items: [], actions: {} }
  const enabled = ids.some((id) => hasTag(K.findEntry(db, id)?.tags ?? [], tag))
  return { items: [{ id: 'tag-remove', label: t('menu.removeTag', { tag }), enabled }, sep], actions: { 'tag-remove': () => removeTagFromEntries(ids, tag) } }
}

// ---------------------------------------------------------------- editing

/** Opens the selected entry or group for editing: the vault gives its values, secrets included (CR-057). */
export async function beginEdit(): Promise<void> {
  if (refusedReadOnly()) return
  const { docId, focus, selectedEntryId, selectedGroupId, draft } = get()
  if (!docId || draft || needsSingle(focus)) return
  const kind = focus === 'entry' ? 'entry' : 'group'
  const id = kind === 'entry' ? selectedEntryId : selectedGroupId
  if (!id) return
  const r = await vaultRequest({ action: 'edit', doc: docId, kind, id })
  // Asked twice, or the selection changed meanwhile: only the edit of what is still selected opens.
  const now = get()
  if (!r.ok || now.draft || now.docId !== docId || (kind === 'entry' ? now.selectedEntryId : now.selectedGroupId) !== id || (now.focus === 'entry') !== (kind === 'entry')) return
  set({ draft: kind === 'entry' ? { kind, id, data: r.value as K.EntryDraft } : { kind, id, data: r.value as K.GroupDraft }, draftChanged: false })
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
  guard(() => void newEntry(null, null, false))
}

/**
 * A new entry for the selected group, opened for editing. The vault holds it apart from the database until Done, so
 * giving it up leaves nothing behind. `template`: a copy of that template. `generated`: a browser password (CR-050).
 */
async function newEntry(template: string | null, generated: { id: string; password: string } | null, selectTitle: boolean): Promise<void> {
  const { docId, selectedGroupId } = get()
  if (!docId) return
  const r = await vaultRequest({ action: 'newEntry', doc: docId, group: selectedGroupId, template, password: generated?.password ?? null })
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
      ...(selectTitle ? { selectTitle: true } : {}),
      fresh: { group: added.group, ...(generated ? { generated: generated.id } : {}) }
    },
    // A browser password is worth keeping: leaving the edit asks first.
    draftChanged: !!generated
  })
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
  guard(() => void newEntry(null, { id, password: recent.value.getText() }, true))
}

/** Adds a copy of a template to the selected group. `item`: its id in the menu. */
export function addFromTemplate(item: string): void {
  if (refusedReadOnly()) return
  if (needsSingle('group')) return
  guard(() => void newEntry(item.slice(Tpl.TEMPLATE_ITEM.length), null, true))
}

/** The templates can be used: there are some, and one group to add to. */
function templatesUsable(items: ContextMenuItem[]): boolean {
  const { db, selectedGroupId, multi } = get()
  const target = db && (K.findGroup(db, selectedGroupId) ?? db.getDefaultGroup())
  return !!target && items.length > 0 && multi?.kind !== 'group' && !K.isInside(target, K.recycleBin(db))
}

/** The Add from Template submenu, if the database has a templates group. */
function templateItems(): { items: ContextMenuItem[]; actions: Record<string, () => void> } {
  const { db } = get()
  const submenu = db && Tpl.templateMenu(db)
  if (!submenu) return { items: [], actions: {} }
  const ids = (list: ContextMenuItem[]): string[] => list.flatMap((i) => ('submenu' in i && i.submenu ? ids(i.submenu) : 'id' in i && i.id ? [i.id] : []))
  return {
    items: [{ label: t('menu.addTemplate'), submenu, enabled: templatesUsable(submenu) }],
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
useStore.subscribe((s, prev) => {
  if (shownTemplates !== undefined && s.db === prev.db && s.rev === prev.rev && s.selectedGroupId === prev.selectedGroupId && s.multi === prev.multi && s.settings.language === prev.settings.language) return
  const items = s.db && s.view === 'main' ? Tpl.templateMenu(s.db) : null
  const enabled = !!items && templatesUsable(items)
  const key = JSON.stringify([items, enabled])
  if (key === shownTemplates) return
  shownTemplates = key
  api.setTemplates(items, enabled)
})

/** Makes a template of an entry, or of a copy of it. */
export function makeTemplate(entryId: string, keep: boolean): void {
  if (refusedReadOnly()) return
  set({ modal: null })
  const { db } = get()
  const entry = db && K.findEntry(db, entryId)
  if (!db || !entry) return
  let template: K.Entry | undefined
  if (keep) {
    template = Tpl.copyAsTemplate(db, entry)
    if (template) step(U.created(db, t('undo.template'), [template]))
  } else {
    // Its values change (a version goes into the history), then it moves to the templates group.
    const before = K.entrySnapshot(entry)
    const at = U.placesOf(db, [entry])
    template = Tpl.convertToTemplate(db, entry)
    if (template) step(U.together(t('undo.template'), [U.entryEdited(db, '', entry, before), U.movedSince(db, '', at)]))
  }
  if (!template) return
  set({ selectedGroupId: template.parentGroup!.uuid.id, selectedEntryId: template.uuid.id, multi: null, focus: 'entry', search: '' })
  touch()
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
}

export function requestDelete(): void {
  if (refusedReadOnly()) return
  guard(() => {
    const { db, focus, selectedEntryId, selectedGroupId } = get()
    if (!db) return
    const multi = activeMulti()
    if (multi) {
      set({ modal: { type: 'confirm-delete', ids: { kind: multi.kind, ids: multi.ids } } })
    } else if (focus === 'entry' && selectedEntryId) {
      set({ modal: { type: 'confirm-delete', ids: { kind: 'entry', ids: [selectedEntryId] } } })
    } else if (focus === 'group' && selectedGroupId && selectedGroupId === K.recycleBin(db)?.uuid.id) {
      // Deleting the recycle bin itself means emptying it.
      requestEmptyBin()
    } else if (focus === 'group' && selectedGroupId && selectedGroupId !== db.getDefaultGroup().uuid.id) {
      set({ modal: { type: 'confirm-delete', ids: { kind: 'group', ids: [selectedGroupId] } } })
    }
  })
}

export function confirmDelete(kind: 'entry' | 'group', ids: string[]): void {
  if (refusedReadOnly()) return
  const { db } = get()
  set({ modal: null })
  if (!db) return
  const items = K.itemsOf(db, kind, ids)
  if (!items.length) return
  const parent = items[0].parentGroup
  step(U.moving(db, t('undo.delete'), items, () => {
    for (const item of items) K.removeItem(db, item)
  }))
  if (kind === 'entry') set({ selectedEntryId: null, multi: null, focus: 'entry' })
  else set({ selectedGroupId: parent?.uuid.id ?? db.getDefaultGroup().uuid.id, multi: null, focus: 'group' })
  touch()
}

export function requestEmptyBin(): void {
  if (refusedReadOnly()) return
  const { db } = get()
  const bin = db && K.recycleBin(db)
  if (!bin) return
  if (!bin.entries.length && !bin.groups.length) return showToast(t('toast.binEmpty'))
  set({ modal: { type: 'empty-bin' } })
}

export function confirmEmptyBin(): void {
  if (refusedReadOnly()) return
  const { db, selectedEntryId } = get()
  set({ modal: null })
  if (!db) return
  const n = K.emptyRecycleBin(db)
  if (selectedEntryId && !K.findEntry(db, selectedEntryId)) set({ selectedEntryId: null })
  touch()
  showToast(t('toast.deleted', { n }))
}

/** Moves entries into a group, or groups before, after or into one (CR-038). */
export function moveItems(kind: 'entry' | 'group', ids: string[], targetGroupId: string, place: K.Place = 'into'): void {
  if (refusedReadOnly()) return
  const { db } = get()
  const target = db && K.findGroup(db, targetGroupId)
  if (!db || !target) return
  const all = K.itemsOf(db, kind, ids)
  if (kind === 'group') {
    if (!all.length) return
    guard(() => {
      let placed = false
      const s = U.moving(db, t('undo.move'), all, () => (placed = K.placeGroups(db, all as K.Group[], target, place)))
      if (!placed) return
      step(s)
      touch()
    })
    return
  }
  const items = all.filter((item) => item.parentGroup !== target)
  if (!items.length) return
  guard(() => {
    step(U.moving(db, t('undo.move'), items, () => {
      for (const item of items) db.move(item, target)
    }))
    touch()
  })
}

/** Moves the selected group one place up or down among its siblings (CR-038). */
export function moveGroupStep(delta: -1 | 1, id?: string): void {
  if (refusedReadOnly()) return
  const { db, selectedGroupId, multi, focus } = get()
  if (!id && (focus !== 'group' || multi)) return
  const group = db && K.findGroup(db, id ?? selectedGroupId)
  if (!db || !group) return
  guard(() => {
    let moved = false
    const s = U.moving(db, t('undo.move'), [group], () => (moved = K.moveGroupBy(db, group, delta)))
    if (!moved) return
    step(s)
    touch()
  })
}

/** Whether a group can go up (-1) or down (1) among its siblings. */
function canMoveGroup(db: K.Kdbx, group: K.Group, delta: -1 | 1): boolean {
  const parent = group.parentGroup
  const bin = K.recycleBin(db)
  if (!parent || group === bin) return false
  const siblings = K.childGroups(db, parent).filter((g) => g !== bin)
  const i = siblings.indexOf(group)
  return i >= 0 && !!siblings[i + delta]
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
  const { db, selectedEntryId } = get()
  const e = db && K.findEntry(db, entryId ?? selectedEntryId)
  if (!e) return
  const value = K.fieldText(e, field)
  if (!value) return showToast(t('toast.nothing'))
  if (field === 'Password') {
    if (!(await copySecret(value))) return
    const secs = get().settings.clipboardClearSeconds
    showToast(secs ? t('toast.passwordClears', { n: secs }) : t('toast.password'))
  } else {
    await api.copyText(value)
    showToast(field === 'UserName' ? t('toast.username') : t('toast.url'))
  }
}

export async function copyTotp(entryId?: string): Promise<void> {
  if (!entryId && needsSingle('entry')) return
  const { db, selectedEntryId } = get()
  const e = db && K.findEntry(db, entryId ?? selectedEntryId)
  if (!e) return
  const totp = K.entryTotp(e)
  if (!totp) return showToast(t('toast.nothing'))
  await copyTotpCode(totp)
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
  const { db, selectedEntryId } = get()
  const e = db && K.findEntry(db, selectedEntryId)
  if (!e) return
  if (!autoTypeEnabled(e)) return showToast(t('autotype.off'))
  try {
    const result = await api.autoType(await autoTypeSteps(e, sequence))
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
 * Entries and groups copied inside KeeStore. It holds a detached snapshot taken at copy
 * time, never touches the system clipboard, and is cleared when the database locks or closes.
 */
let itemClipboard: ({ kind: 'entry'; items: K.Entry[] } | { kind: 'group'; items: K.Group[] }) & { source: K.Kdbx } | null = null

export const hasCopiedItem = (): boolean => itemClipboard !== null

type Current = { kind: 'entry'; item: K.Entry } | { kind: 'group'; item: K.Group }

function currentItem(): Current | null {
  const { db, focus, selectedEntryId, selectedGroupId } = get()
  if (!db) return null
  if (focus === 'entry') {
    const item = K.findEntry(db, selectedEntryId)
    return item ? { kind: 'entry', item } : null
  }
  const item = K.findGroup(db, selectedGroupId)
  return item ? { kind: 'group', item } : null
}

/** The root group and the recycle bin can't be copied or duplicated. */
function isSpecialGroup(db: K.Kdbx, g: K.Group): boolean {
  return g === db.getDefaultGroup() || g === K.recycleBin(db)
}

export function copyItem(): void {
  guard(() => {
    const { db } = get()
    const multi = activeMulti()
    if (db && multi?.kind === 'entry') {
      const items = K.itemsOf(db, 'entry', multi.ids).map((e) => K.cloneEntry(e as K.Entry))
      itemClipboard = { kind: 'entry', items, source: db }
      return showToast(t('toast.itemsCopied', { items: t('count.entries', { n: items.length }) }))
    }
    if (needsSingle('group')) return
    const cur = currentItem()
    if (!db || !cur) return
    if (cur.kind === 'group' && isSpecialGroup(db, cur.item)) return showToast(t('toast.noCopyGroup'))
    itemClipboard =
      cur.kind === 'entry' ? { kind: 'entry', items: [K.cloneEntry(cur.item)], source: db } : { kind: 'group', items: [K.cloneGroup(cur.item)], source: db }
    showToast(cur.kind === 'entry' ? t('toast.entryCopied') : t('toast.groupCopied'))
  })
}

/** Pastes into the selected group (or the root group, when the selection is in the recycle bin). */
export function pasteItem(): void {
  if (refusedReadOnly()) return
  if (needsSingle('group')) return
  guard(() => {
    const { db, selectedGroupId } = get()
    const clip = itemClipboard
    if (!db || !clip) return
    const selected = K.findGroup(db, selectedGroupId) ?? db.getDefaultGroup()
    const target = K.isInside(selected, K.recycleBin(db)) ? db.getDefaultGroup() : selected
    if (clip.kind === 'entry') {
      // Between databases, attachments and custom icons have to come along.
      const copies = clip.items.map((e) => (clip.source !== db ? K.importItem(db, clip.source, e, target) : K.cloneEntry(e, target)))
      step(U.created(db, t('undo.paste'), copies))
      const ids = copies.map((e) => e.uuid.id)
      const lead = ids[ids.length - 1]
      set({ selectedGroupId: target.uuid.id, selectedEntryId: lead, multi: ids.length > 1 ? { kind: 'entry', ids, anchor: lead } : null, focus: 'entry', search: '' })
    } else {
      const [group] = clip.items
      const g = clip.source !== db ? K.importItem(db, clip.source, group, target) : K.cloneGroup(group, target)
      step(U.created(db, t('undo.paste'), [g]))
      toggleExpanded(target.uuid.id, true)
      set({ selectedGroupId: g.uuid.id, selectedEntryId: null, focus: 'group', search: '' })
    }
    touch()
    const n = clip.items.length
    showToast(n > 1 ? t('toast.itemsPasted', { items: t('count.entries', { n }) }) : clip.kind === 'entry' ? t('toast.entryPasted') : t('toast.groupPasted'))
  })
}

export function duplicateItem(): void {
  if (refusedReadOnly()) return
  guard(() => {
    const { db, focus } = get()
    if (needsSingle(focus)) return
    const cur = currentItem()
    if (!db || !cur) return
    if (cur.kind === 'group' && isSpecialGroup(db, cur.item)) return showToast(t('toast.noDuplicateGroup'))
    const copy = K.duplicateItem(cur.item)
    if (!copy) return
    step(U.created(db, t('undo.duplicate'), [copy]))
    if (cur.kind === 'entry') set({ selectedEntryId: copy.uuid.id, focus: 'entry' })
    else set({ selectedGroupId: copy.uuid.id, selectedEntryId: null, focus: 'group', search: '' })
    touch()
  })
}

// ---------------------------------------------------------------- SSH agent

async function giveKey(docId: string, entry: K.Entry, again: boolean): Promise<void> {
  const { attachments, password } = K.entryDraft(entry)
  const s = S.readSettings(attachments)
  const file = S.keyFile(attachments, s)
  if (!s || !file) throw new Error(s?.location === 'file' ? t('ssh.onDisk') : t('ssh.missing', { name: s?.attachment ?? '' }))
  if (s.destinations) throw new Error(t('ssh.destinations'))
  await api.sshAdd(docId, file, password, { confirm: s.confirm, lifetime: s.useLifetime ? s.lifetime : 0, removeAtClose: s.removeAtClose, again })
}

/** A database was unlocked: gives the agent the keys that are set to be added. */
async function addSshKeys(docId: string, db: K.Kdbx): Promise<void> {
  if (!get().settings.sshAgent) return
  const bin = K.recycleBin(db)
  const templates = K.templatesGroup(db)
  const errors: string[] = []
  let asked = false
  for (const entry of db.getDefaultGroup().allEntries()) {
    if (!entry.binaries.has(S.SETTINGS_NAME) || K.isInside(entry, bin) || K.isInside(entry, templates) || K.isExpired(entry)) continue
    const s = S.readSettings(K.entryDraft(entry).attachments)
    if (!s?.use || !s.addAtOpen) continue
    // Locked meanwhile, or the feature was turned off.
    if (docOf(docId)?.db !== db || !get().settings.sshAgent) return
    try {
      if (!asked) {
        asked = true
        const status = await api.sshStatus()
        // No agent: said once, not for each key.
        if (!status.ok) return showToast(t('ssh.noneAdded', { error: status.message }), 8000)
      }
      await giveKey(docId, entry, false)
    } catch (err) {
      errors.push(t('ssh.notAdded', { title: K.fieldText(entry, 'Title') || t('untitled'), error: errorMessage(err) }))
    }
  }
  set((s) => ({ sshRev: s.sshRev + 1 }))
  if (docOf(docId)?.db !== db || !errors.length) return
  showToast(errors.length > 1 ? `${errors[0]} ${t('ssh.more', { n: errors.length - 1 })}` : errors[0], 8000)
}

/** Adds the key of an entry of the active database. */
export async function addSshKey(entry: K.Entry): Promise<void> {
  const { docId } = get()
  if (!docId) return
  try {
    await giveKey(docId, entry, true)
  } finally {
    set((s) => ({ sshRev: s.sshRev + 1 }))
  }
}

export async function removeSshKey(file: ArrayBuffer, passphrase: string): Promise<void> {
  try {
    await api.sshRemove(file, passphrase)
  } finally {
    set((s) => ({ sshRev: s.sshRev + 1 }))
  }
}

// ---------------------------------------------------------------- custom icons

export function addCustomIcon(data: ArrayBuffer, name: string): string | null {
  if (refusedReadOnly()) return null
  const { db } = get()
  if (!db) return null
  const id = K.addCustomIcon(db, data, name)
  touch()
  return id
}

/** As addCustomIcon, unless the database already has this image: then that one. */
export function reuseCustomIcon(data: ArrayBuffer, name: string): string | null {
  const { db } = get()
  return (db && K.findCustomIcon(db, data)) ?? addCustomIcon(data, name)
}

export function deleteCustomIcon(id: string): void {
  if (refusedReadOnly()) return
  const { db, draft } = get()
  if (!db) return
  K.removeCustomIcon(db, id)
  if (draft?.data.customIcon === id) set({ draft: { ...draft, data: { ...draft.data, customIcon: null } } as Draft })
  touch()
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

async function popup(items: ContextMenuItem[], actions: Record<string, () => void>): Promise<void> {
  const id = await api.showContextMenu(items, popupAt)
  if (id) actions[id]?.()
}

const sep: ContextMenuItem = { type: 'separator' }
const pasteMenuItem = (): ContextMenuItem => ({ id: 'paste', label: t('menu.paste'), accelerator: accel.paste, enabled: hasCopiedItem() })

/** What can be typed instead of the entry's sequence, and the fields it takes one of. */
const typedVariants: { sequence: string; from: string[] }[] = [
  { sequence: '{USERNAME}{TAB}{PASSWORD}', from: ['UserName', 'Password'] },
  { sequence: '{USERNAME}', from: ['UserName'] },
  { sequence: '{PASSWORD}', from: ['Password'] },
  { sequence: '{URL}', from: ['URL'] },
  { sequence: '{TOTP}', from: [] }
]

function autoTypeItems(entry: K.Entry): ContextMenuItem[] {
  const enabled = autoTypeEnabled(entry)
  const has = ({ from }: { from: string[] }): boolean => (from.length ? from.some((f) => !!K.fieldText(entry, f)) : !!K.entryTotp(entry))
  return [
    { id: 'autotype', label: t('menu.autoType'), accelerator: accel.autoType, enabled },
    { label: t('menu.autoTypeVariant'), enabled, submenu: typedVariants.map((v) => ({ id: `autotype:${v.sequence}`, label: v.sequence, enabled: enabled && has(v) })) }
  ]
}

/** Right-click in the entry list: on an entry (`id`) or on the empty area below the rows. */
export function entryContextMenu(id: string | null): void {
  guard(() => {
    const { db } = get()
    if (!db) return
    const entry = K.findEntry(db, id)
    if (!entry) {
      const templates = templateItems()
      void popup([{ id: 'add', label: t('menu.addEntry'), accelerator: accel.addEntry }, ...templates.items, pasteMenuItem()], { add: addEntry, paste: pasteItem, ...templates.actions })
      return
    }
    const multi = get().multi
    if (multi?.kind === 'entry' && multi.ids.includes(entry.uuid.id)) {
      set({ focus: 'entry' })
      const permanent = K.itemsOf(db, 'entry', multi.ids).every((e) => K.deletesPermanently(db, e))
      const removeTag = removeTagItems(db, multi.ids)
      const tags = tagItems(db, multi.ids)
      void popup(
        [
          ...removeTag.items,
          { id: 'copy', label: t('menu.copyItems', { items: t('count.entries', { n: multi.ids.length }) }), accelerator: accel.copyItem },
          pasteMenuItem(),
          sep,
          ...tags.items,
          sep,
          { id: 'delete', label: permanent ? t('deleteMore') : t('menu.moveToBin'), accelerator: accel.delete }
        ],
        { copy: copyItem, paste: pasteItem, delete: requestDelete, ...removeTag.actions, ...tags.actions }
      )
      return
    }
    set({ selectedEntryId: entry.uuid.id, multi: null, focus: 'entry' })
    const url = K.fieldText(entry, 'URL')
    const canBeTemplate = Tpl.canBeTemplate(db, entry)
    const removeTag = removeTagItems(db, [entry.uuid.id])
    const tags = tagItems(db, [entry.uuid.id])
    void popup(
      [
        ...removeTag.items,
        { id: 'user', label: t('menu.copyUsername'), accelerator: accel.copyUser, enabled: !!K.fieldText(entry, 'UserName') },
        { id: 'password', label: t('menu.copyPassword'), accelerator: accel.copyPassword, enabled: !!K.fieldText(entry, 'Password') },
        { id: 'totp', label: t('menu.copyTotp'), accelerator: accel.copyTotp, enabled: !!K.entryTotp(entry) },
        { id: 'url', label: t('menu.copyUrl'), accelerator: accel.copyUrl, enabled: !!url },
        { id: 'open', label: t('menu.openUrl'), enabled: /^https?:\/\//i.test(url) },
        ...autoTypeItems(entry),
        sep,
        { id: 'edit', label: t('edit'), accelerator: accel.edit },
        { id: 'duplicate', label: t('menu.duplicate'), accelerator: accel.duplicate },
        ...tags.items,
        sep,
        { id: 'copy', label: t('menu.copyEntry'), accelerator: accel.copyItem },
        pasteMenuItem(),
        ...(K.templatesGroup(db)
          ? [
              sep,
              { id: 'copy-template', label: t('menu.copyTemplate'), enabled: canBeTemplate },
              { id: 'convert-template', label: t('menu.convertTemplate'), enabled: canBeTemplate }
            ]
          : []),
        sep,
        { id: 'delete', label: K.deletesPermanently(db, entry) ? t('deleteMore') : t('menu.moveToBin'), accelerator: accel.delete }
      ],
      {
        user: () => void copyField('UserName'),
        password: () => void copyField('Password'),
        totp: () => void copyTotp(),
        url: () => void copyField('URL'),
        open: () => window.open(url),
        autotype: () => autoType(),
        ...Object.fromEntries(typedVariants.map((v) => [`autotype:${v.sequence}`, () => autoType(v.sequence)])),
        edit: beginEdit,
        duplicate: duplicateItem,
        'copy-template': () => refusedReadOnly() || set({ modal: { type: 'template', entryId: entry.uuid.id, keep: true } }),
        'convert-template': () => refusedReadOnly() || set({ modal: { type: 'template', entryId: entry.uuid.id, keep: false } }),
        copy: copyItem,
        paste: pasteItem,
        delete: requestDelete,
        ...removeTag.actions,
        ...tags.actions
      }
    )
  })
}

/**
 * The toolbar's Actions button (CR-034): the right-click menu of what is selected, opened at `at`.
 * The sidebar's group when it has the focus, else the list's entry or entries, else the list's empty area.
 */
/** The toolbar's Add button: a new entry, one from a template, or a new group. */
export function addMenu(at: MenuAt): void {
  if (!get().db || refusedReadOnly()) return
  const templates = templateItems()
  popupAt = at
  try {
    void popup(
      [
        { id: 'add-entry', label: t('menu.addEntry'), accelerator: accel.addEntry },
        ...templates.items,
        sep,
        { id: 'add-group', label: t('menu.addGroup'), accelerator: accel.addGroup }
      ],
      { 'add-entry': addEntry, 'add-group': addGroup, ...templates.actions }
    )
  } finally {
    popupAt = undefined
  }
}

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
  guard(() => {
    const { db, expanded } = get()
    const group = db && K.findGroup(db, id)
    if (!db || !group) return
    const multi = get().multi
    if (multi?.kind === 'group' && multi.ids.includes(id)) {
      set({ focus: 'group' })
      const permanent = K.itemsOf(db, 'group', multi.ids).every((g) => K.deletesPermanently(db, g))
      void popup([{ id: 'delete', label: permanent ? t('deleteMore') : t('menu.moveToBin'), accelerator: accel.delete }], { delete: requestDelete })
      return
    }
    set({ selectedGroupId: id, selectedEntryId: null, multi: null, focus: 'group', search: '' })
    const templates = templateItems()
    const special = isSpecialGroup(db, group)
    const isRoot = group === db.getDefaultGroup()
    const inBin = K.isInside(group, K.recycleBin(db))
    const isBin = group === K.recycleBin(db)
    const hasChildren = group.groups.length > 0
    void popup(
      [
        { id: 'add-entry', label: t('menu.addEntry'), accelerator: accel.addEntry, enabled: !inBin },
        ...templates.items,
        { id: 'add-group', label: t('menu.addGroup'), accelerator: accel.addGroup, enabled: !inBin },
        sep,
        { id: 'edit', label: t('edit'), accelerator: accel.edit },
        { id: 'duplicate', label: t('menu.duplicate'), accelerator: accel.duplicate, enabled: !special },
        ...(hasChildren ? [{ id: 'toggle', label: expanded.has(id) ? t('menu.collapse') : t('menu.expand') }] : []),
        sep,
        { id: 'up', label: t('menu.moveUp'), accelerator: accel.groupUp, enabled: canMoveGroup(db, group, -1) },
        { id: 'down', label: t('menu.moveDown'), accelerator: accel.groupDown, enabled: canMoveGroup(db, group, 1) },
        sep,
        { id: 'copy', label: t('menu.copyGroup'), accelerator: accel.copyItem, enabled: !special },
        pasteMenuItem(),
        sep,
        { id: 'export', label: t('menu.export'), enabled: !isBin && !inBin },
        sep,
        isBin
          ? { id: 'empty-bin', label: t('menu.emptyBin'), enabled: group.entries.length + group.groups.length > 0 }
          : { id: 'delete', label: K.deletesPermanently(db, group) ? t('deleteMore') : t('menu.moveToBin'), accelerator: accel.delete, enabled: !isRoot }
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
        'empty-bin': requestEmptyBin,
        delete: requestDelete
      }
    )
  })
}

export function toolbarContextMenu(): void {
  const { toolbarStyle, toolbarPosition } = get().settings
  void popup(
    [
      { id: 'icons-text', label: t('menu.iconText'), checked: toolbarStyle === 'icons-text' },
      { id: 'icons', label: t('menu.iconOnly'), checked: toolbarStyle === 'icons' },
      { id: 'hidden', label: t('menu.hideToolbar'), checked: toolbarStyle === 'hidden' },
      sep,
      { id: 'top', label: t('menu.toolbarTop'), checked: toolbarPosition === 'top' },
      { id: 'bottom', label: t('menu.toolbarBottom'), checked: toolbarPosition === 'bottom' }
    ],
    {
      'icons-text': () => void updateSettings({ toolbarStyle: 'icons-text' }),
      icons: () => void updateSettings({ toolbarStyle: 'icons' }),
      hidden: () => void updateSettings({ toolbarStyle: 'hidden' }),
      top: () => void updateSettings({ toolbarPosition: 'top' }),
      bottom: () => void updateSettings({ toolbarPosition: 'bottom' })
    }
  )
}
