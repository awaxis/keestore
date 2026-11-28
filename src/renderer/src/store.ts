import { create } from 'zustand'
import { defaultSettings, type ContextMenuItem, type Settings } from '@shared/api'
import * as K from './kdbx/database'

export type Focus = 'group' | 'entry'

export type Modal =
  | { type: 'unsaved'; then: () => void }
  | { type: 'confirm-delete'; ids: { kind: 'entry' | 'group'; id: string } }
  | { type: 'unsaved-database'; then: () => void }
  | { type: 'new-database' }
  | { type: 'generator'; onUse?: (pw: string) => void }
  | { type: 'preferences' }
  | { type: 'database-settings' }
  | { type: 'icon-picker'; current: number; currentCustom: string | null; onPick: (icon: number, customIcon: string | null) => void }

/** A question from the browser extension. Kept apart from `modal`, so it never replaces the user's own dialog. */
export type BrowserPrompt =
  | { type: 'associate'; resolve: (name: string | null) => void }
  | {
      type: 'access'
      site: string
      entries: { id: string; title: string; username: string }[]
      resolve: (answer: { allow: string[]; deny: string[]; remember: boolean } | null) => void
    }
  | { type: 'update-login'; title: string; oldLogin: string; login: string; resolve: (ok: boolean) => void }
  | { type: 'create-group'; path: string; resolve: (ok: boolean) => void }
  | { type: 'generate'; resolve: (password: string | null) => void }

export type Draft = { kind: 'entry'; id: string; data: K.EntryDraft } | { kind: 'group'; id: string; data: K.GroupDraft }

interface State {
  settings: Settings
  view: 'welcome' | 'unlock' | 'main'
  filePath: string | null
  db: K.Kdbx | null
  /** Bumped after every in-place mutation of `db` so components re-render. */
  rev: number
  dirty: boolean
  selectedGroupId: string | null
  selectedEntryId: string | null
  focus: Focus
  expanded: Set<string>
  search: string
  /** Search field shown above the entry list while the toolbar is hidden. */
  searchBarOpen: boolean
  draft: Draft | null
  draftChanged: boolean
  modal: Modal | null
  browserPrompts: BrowserPrompt[]
  toast: string | null
  busy: string | null
}

const api = window.keestore

export const useStore = create<State>(() => ({
  settings: defaultSettings,
  view: 'welcome',
  filePath: null,
  db: null,
  rev: 0,
  dirty: false,
  selectedGroupId: null,
  selectedEntryId: null,
  focus: 'group',
  expanded: new Set(),
  search: '',
  searchBarOpen: false,
  draft: null,
  draftChanged: false,
  modal: null,
  browserPrompts: [],
  toast: null,
  busy: null
}))

const get = useStore.getState
const set = useStore.setState

// ---------------------------------------------------------------- helpers

export const fileName = (path: string | null): string => (path ? path.split(/[\\/]/).pop()! : 'Untitled')

let toastTimer: ReturnType<typeof setTimeout> | undefined
export function showToast(message: string): void {
  clearTimeout(toastTimer)
  set({ toast: message })
  toastTimer = setTimeout(() => set({ toast: null }), 2500)
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function touch(dirty = true): void {
  set((s) => ({ rev: s.rev + 1, dirty: s.dirty || dirty }))
  syncDocumentState()
}

export function syncDocumentState(): void {
  const { filePath, dirty, db, view } = get()
  const name = view === 'welcome' ? 'KeeStore' : fileName(filePath)
  api.setDocumentState({ title: dirty ? `${name} — Edited` : name, edited: dirty, open: !!db })
}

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
    if (p.type === 'associate' || p.type === 'access' || p.type === 'generate') p.resolve(null)
    else p.resolve(false)
  }
  set({ browserPrompts: [] })
}

/** Marks the database as edited after a change made outside the draft (settings, history). */
export function markChanged(): void {
  touch()
}

/** Makes an old version of an entry current. The current one goes into the history. */
export function restoreVersion(entry: K.Entry, index: number): void {
  const { db, draft } = get()
  if (!db || draft || !entry.history[index]) return
  K.restoreHistory(db, entry, index)
  touch()
  showToast('Version restored')
}

export function deleteVersion(entry: K.Entry, index: number): void {
  if (get().draft || !entry.history[index]) return
  K.deleteHistory(entry, index)
  touch()
}

/** The browser changed the database: save it, unless the user is in the middle of an edit. */
export function browserChanged(): void {
  touch()
  if (!get().draft && get().filePath) void save()
}

// ---------------------------------------------------------------- settings

export async function loadSettings(): Promise<void> {
  set({ settings: await api.getSettings() })
}

export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  set({ settings: await api.setSettings(patch) })
}

// ---------------------------------------------------------------- edit guard

/**
 * Runs `action` unless the inspector is in edit mode with unsaved changes,
 * in which case the user is asked to save, discard, or stay.
 */
export function guard(action: () => void): void {
  const { draft, draftChanged } = get()
  if (!draft) return action()
  if (!draftChanged) {
    set({ draft: null })
    return action()
  }
  set({ modal: { type: 'unsaved', then: action } })
}

// ---------------------------------------------------------------- lifecycle

export function showOpenFile(path: string): void {
  guardClose(() => {
    cancelBrowserPrompts()
    set({ view: 'unlock', filePath: path, db: null, draft: null, dirty: false })
    syncDocumentState()
  })
}

export async function chooseAndOpen(): Promise<void> {
  const path = await api.openDatabaseDialog()
  if (path) showOpenFile(path)
}

/** Runs `action` once pending edits and unsaved database changes are dealt with. */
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
  const { filePath } = get()
  if (!filePath) return
  set({ busy: 'Unlocking…' })
  try {
    const data = await api.readDatabase(filePath)
    const db = await K.openDatabase(data, password, keyFile)
    loadIntoView(db, filePath)
  } finally {
    set({ busy: null })
  }
}

function loadIntoView(db: K.Kdbx, filePath: string | null, dirty = false): void {
  itemClipboard = null
  const root = db.getDefaultGroup()
  const expanded = new Set<string>([root.uuid.id])
  for (const g of root.allGroups()) if (g.expanded) expanded.add(g.uuid.id)
  set({
    db,
    filePath,
    view: 'main',
    dirty,
    rev: get().rev + 1,
    selectedGroupId: root.uuid.id,
    selectedEntryId: null,
    focus: 'group',
    expanded,
    search: '',
    draft: null
  })
  syncDocumentState()
}

export async function createNewDatabase(name: string, password: string, keyFile: ArrayBuffer | null): Promise<boolean> {
  const path = await api.saveDatabaseDialog(name)
  if (!path) return false
  set({ busy: 'Creating database…' })
  try {
    const db = K.createDatabase(name, password, keyFile)
    await api.writeDatabase(path, await K.saveDatabase(db))
    loadIntoView(db, path)
    return true
  } finally {
    set({ busy: null })
  }
}

/** The last save started. Saves never overlap: each one waits for the previous one. */
let saving: Promise<boolean> = Promise.resolve(true)

function enqueueSave(chooseFile: boolean): Promise<boolean> {
  const run = (): Promise<boolean> => saveNow(chooseFile)
  saving = saving.then(run, run)
  return saving
}

export const save = (): Promise<boolean> => enqueueSave(false)
export const saveAs = (): Promise<boolean> => enqueueSave(true)

async function saveNow(chooseFile: boolean): Promise<boolean> {
  const { db, draft } = get()
  if (!db) return false
  if (draft) await commitDraft()
  if (chooseFile || !get().filePath) {
    const path = await api.saveDatabaseDialog(db.meta.name ?? 'Database')
    if (!path) return false
    set({ filePath: path })
  }
  const filePath = get().filePath!
  set({ busy: 'Saving…' })
  // Edits made while the file is being encrypted are not in it, so they keep the database "edited".
  const revAtStart = get().rev
  try {
    await api.writeDatabase(filePath, await K.saveDatabase(db))
    if (get().db === db && get().rev === revAtStart) set({ dirty: false })
    syncDocumentState()
    showToast('Saved')
    return true
  } catch (err) {
    showToast(`Save failed: ${errorMessage(err)}`)
    return false
  } finally {
    set({ busy: null })
  }
}

/** Forgets the decrypted database and shows the unlock screen. */
function doLock(): void {
  itemClipboard = null
  cancelBrowserPrompts()
  set({ db: null, view: 'unlock', draft: null, draftChanged: false, dirty: false, search: '', modal: null, rev: get().rev + 1 })
  syncDocumentState()
}

export function lock(): void {
  if (!get().db) return
  guardClose(doLock)
}

/** Auto-lock (idle, sleep): cannot ask the user, so it saves pending work first. */
export async function autoLock(): Promise<void> {
  if (!get().db) return
  if (get().draft) await commitDraft()
  if (get().dirty && !(await save())) {
    showToast('Auto-lock skipped: the database could not be saved.')
    return
  }
  doLock()
}

export function closeDatabase(): void {
  if (!get().db && get().view !== 'unlock') return
  guardClose(() => {
    itemClipboard = null
    cancelBrowserPrompts()
    set({ db: null, filePath: null, view: 'welcome', draft: null, dirty: false, modal: null })
    syncDocumentState()
  })
}

// ---------------------------------------------------------------- selection

export function selectGroup(id: string): void {
  if (get().selectedGroupId === id && get().focus === 'group' && !get().search) return
  guard(() => set({ selectedGroupId: id, selectedEntryId: null, focus: 'group', search: '' }))
}

export function selectEntry(id: string): void {
  if (get().selectedEntryId === id && get().focus === 'entry') return
  guard(() => set({ selectedEntryId: id, focus: 'entry' }))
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

export function closeSearchBar(): void {
  guard(() => set({ search: '', searchBarOpen: false }))
}

// ---------------------------------------------------------------- editing

export function beginEdit(): void {
  const { db, focus, selectedEntryId, selectedGroupId, draft } = get()
  if (!db || draft) return
  if (focus === 'entry') {
    const e = K.findEntry(db, selectedEntryId)
    if (e) set({ draft: { kind: 'entry', id: e.uuid.id, data: K.entryDraft(e) }, draftChanged: false })
  } else {
    const g = K.findGroup(db, selectedGroupId)
    if (g) set({ draft: { kind: 'group', id: g.uuid.id, data: K.groupDraft(g) }, draftChanged: false })
  }
}

export function updateDraft<T extends Draft['data']>(patch: Partial<T>): void {
  const { draft } = get()
  if (!draft) return
  set({ draft: { ...draft, data: { ...draft.data, ...patch } } as Draft, draftChanged: true })
}

export function cancelEdit(): void {
  set({ draft: null, draftChanged: false })
}

/** Applies the draft to the database (in memory). Saving to disk is separate. */
export async function commitDraft(): Promise<void> {
  const { db, draft, draftChanged } = get()
  set({ draft: null, draftChanged: false })
  if (!db || !draft || !draftChanged) return
  if (draft.kind === 'entry') {
    const e = K.findEntry(db, draft.id)
    if (e) {
      await K.applyEntryDraft(db, e, draft.data)
      touch()
    }
  } else {
    const g = K.findGroup(db, draft.id)
    if (g) {
      K.applyGroupDraft(g, draft.data)
      touch()
    }
  }
}

// ---------------------------------------------------------------- mutations

export function addEntry(): void {
  guard(() => {
    const { db, selectedGroupId } = get()
    if (!db) return
    const group = K.findGroup(db, selectedGroupId) ?? db.getDefaultGroup()
    const bin = K.recycleBin(db)
    const target = K.isInside(group, bin) ? db.getDefaultGroup() : group
    const entry = K.addEntry(db, target)
    set({ selectedGroupId: target.uuid.id, selectedEntryId: entry.uuid.id, focus: 'entry', search: '' })
    touch()
    // A new entry opens straight in edit mode.
    set({ draft: { kind: 'entry', id: entry.uuid.id, data: K.entryDraft(entry) }, draftChanged: true })
  })
}

export function addGroup(): void {
  guard(() => {
    const { db, selectedGroupId } = get()
    if (!db) return
    const parent = K.findGroup(db, selectedGroupId) ?? db.getDefaultGroup()
    const bin = K.recycleBin(db)
    const target = K.isInside(parent, bin) ? db.getDefaultGroup() : parent
    const group = K.addGroup(db, target)
    toggleExpanded(target.uuid.id, true)
    set({ selectedGroupId: group.uuid.id, selectedEntryId: null, focus: 'group', search: '' })
    touch()
    set({ draft: { kind: 'group', id: group.uuid.id, data: K.groupDraft(group) }, draftChanged: true })
  })
}

export function requestDelete(): void {
  guard(() => {
    const { db, focus, selectedEntryId, selectedGroupId } = get()
    if (!db) return
    if (focus === 'entry' && selectedEntryId) {
      set({ modal: { type: 'confirm-delete', ids: { kind: 'entry', id: selectedEntryId } } })
    } else if (focus === 'group' && selectedGroupId && selectedGroupId !== db.getDefaultGroup().uuid.id) {
      set({ modal: { type: 'confirm-delete', ids: { kind: 'group', id: selectedGroupId } } })
    }
  })
}

export function confirmDelete(kind: 'entry' | 'group', id: string): void {
  const { db } = get()
  set({ modal: null })
  if (!db) return
  const item = kind === 'entry' ? K.findEntry(db, id) : K.findGroup(db, id)
  if (!item) return
  const parent = item.parentGroup
  K.removeItem(db, item)
  if (kind === 'entry') set({ selectedEntryId: null, focus: 'entry' })
  else set({ selectedGroupId: parent?.uuid.id ?? db.getDefaultGroup().uuid.id, focus: 'group' })
  touch()
}

export function moveItem(kind: 'entry' | 'group', id: string, targetGroupId: string): void {
  const { db } = get()
  if (!db) return
  const target = K.findGroup(db, targetGroupId)
  const item = kind === 'entry' ? K.findEntry(db, id) : K.findGroup(db, id)
  if (!target || !item || item.parentGroup === target) return
  if (kind === 'group' && K.isInside(target, item as K.Group)) return // can't move into itself
  guard(() => {
    db.move(item, target)
    touch()
  })
}

// ---------------------------------------------------------------- clipboard

export async function copyField(field: 'UserName' | 'Password' | 'URL', entryId?: string): Promise<void> {
  const { db, selectedEntryId } = get()
  const e = db && K.findEntry(db, entryId ?? selectedEntryId)
  if (!e) return
  const value = K.fieldText(e, field)
  if (!value) return showToast('Nothing to copy')
  if (field === 'Password') {
    await api.copySecret(value)
    const secs = get().settings.clipboardClearSeconds
    showToast(secs ? `Password copied — clears in ${secs}s` : 'Password copied')
  } else {
    await api.copyText(value)
    showToast(field === 'UserName' ? 'Username copied' : 'URL copied')
  }
}

export async function copyValue(value: string, secret: boolean, label = 'Copied'): Promise<void> {
  if (!value) return
  if (secret) await api.copySecret(value)
  else await api.copyText(value)
  showToast(label)
}

export { errorMessage }

// ---------------------------------------------------------------- copy, paste, duplicate

/**
 * Entries and groups copied inside KeeStore. It holds a detached snapshot taken at copy
 * time, never touches the system clipboard, and is cleared when the database locks or closes.
 */
let itemClipboard: { kind: 'entry'; item: K.Entry } | { kind: 'group'; item: K.Group } | null = null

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
    const cur = currentItem()
    if (!db || !cur) return
    if (cur.kind === 'group' && isSpecialGroup(db, cur.item)) return showToast('This group can’t be copied')
    itemClipboard = cur.kind === 'entry' ? { kind: 'entry', item: K.cloneEntry(cur.item) } : { kind: 'group', item: K.cloneGroup(cur.item) }
    showToast(cur.kind === 'entry' ? 'Entry copied' : 'Group copied')
  })
}

/** Pastes into the selected group (or the root group, when the selection is in the recycle bin). */
export function pasteItem(): void {
  guard(() => {
    const { db, selectedGroupId } = get()
    const clip = itemClipboard
    if (!db || !clip) return
    const selected = K.findGroup(db, selectedGroupId) ?? db.getDefaultGroup()
    const target = K.isInside(selected, K.recycleBin(db)) ? db.getDefaultGroup() : selected
    if (clip.kind === 'entry') {
      const e = K.cloneEntry(clip.item, target)
      set({ selectedGroupId: target.uuid.id, selectedEntryId: e.uuid.id, focus: 'entry', search: '' })
    } else {
      const g = K.cloneGroup(clip.item, target)
      toggleExpanded(target.uuid.id, true)
      set({ selectedGroupId: g.uuid.id, selectedEntryId: null, focus: 'group', search: '' })
    }
    touch()
    showToast(clip.kind === 'entry' ? 'Entry pasted' : 'Group pasted')
  })
}

export function duplicateItem(): void {
  guard(() => {
    const { db } = get()
    const cur = currentItem()
    if (!db || !cur) return
    if (cur.kind === 'group' && isSpecialGroup(db, cur.item)) return showToast('This group can’t be duplicated')
    const copy = K.duplicateItem(cur.item)
    if (!copy) return
    if (cur.kind === 'entry') set({ selectedEntryId: copy.uuid.id, focus: 'entry' })
    else set({ selectedGroupId: copy.uuid.id, selectedEntryId: null, focus: 'group', search: '' })
    touch()
  })
}

// ---------------------------------------------------------------- custom icons

export function addCustomIcon(data: ArrayBuffer, name: string): string | null {
  const { db } = get()
  if (!db) return null
  const id = K.addCustomIcon(db, data, name)
  touch()
  return id
}

export function deleteCustomIcon(id: string): void {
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
  copyUrl: 'CmdOrCtrl+U',
  edit: 'CmdOrCtrl+E',
  duplicate: 'CmdOrCtrl+D',
  copyItem: 'CmdOrCtrl+Alt+C',
  paste: 'CmdOrCtrl+V',
  addEntry: 'CmdOrCtrl+N',
  addGroup: 'CmdOrCtrl+Alt+N',
  delete: api.platform === 'darwin' ? 'Cmd+Backspace' : 'Delete'
}

async function popup(items: ContextMenuItem[], actions: Record<string, () => void>): Promise<void> {
  const id = await api.showContextMenu(items)
  if (id) actions[id]?.()
}

const sep: ContextMenuItem = { type: 'separator' }
const pasteMenuItem = (): ContextMenuItem => ({ id: 'paste', label: 'Paste', accelerator: accel.paste, enabled: hasCopiedItem() })

/** Right-click in the entry list: on an entry (`id`) or on the empty area below the rows. */
export function entryContextMenu(id: string | null): void {
  guard(() => {
    const { db } = get()
    if (!db) return
    const entry = K.findEntry(db, id)
    if (!entry) {
      void popup([{ id: 'add', label: 'Add Entry', accelerator: accel.addEntry }, pasteMenuItem()], { add: addEntry, paste: pasteItem })
      return
    }
    set({ selectedEntryId: entry.uuid.id, focus: 'entry' })
    const url = K.fieldText(entry, 'URL')
    void popup(
      [
        { id: 'user', label: 'Copy Username', accelerator: accel.copyUser, enabled: !!K.fieldText(entry, 'UserName') },
        { id: 'password', label: 'Copy Password', accelerator: accel.copyPassword, enabled: !!K.fieldText(entry, 'Password') },
        { id: 'url', label: 'Copy URL', accelerator: accel.copyUrl, enabled: !!url },
        { id: 'open', label: 'Open URL', enabled: /^https?:\/\//i.test(url) },
        sep,
        { id: 'edit', label: 'Edit', accelerator: accel.edit },
        { id: 'duplicate', label: 'Duplicate', accelerator: accel.duplicate },
        sep,
        { id: 'copy', label: 'Copy Entry', accelerator: accel.copyItem },
        pasteMenuItem(),
        sep,
        { id: 'delete', label: K.deletesPermanently(db, entry) ? 'Delete…' : 'Move to Recycle Bin…', accelerator: accel.delete }
      ],
      {
        user: () => void copyField('UserName'),
        password: () => void copyField('Password'),
        url: () => void copyField('URL'),
        open: () => window.open(url),
        edit: beginEdit,
        duplicate: duplicateItem,
        copy: copyItem,
        paste: pasteItem,
        delete: requestDelete
      }
    )
  })
}

export function groupContextMenu(id: string): void {
  guard(() => {
    const { db, expanded } = get()
    const group = db && K.findGroup(db, id)
    if (!db || !group) return
    set({ selectedGroupId: id, selectedEntryId: null, focus: 'group', search: '' })
    const special = isSpecialGroup(db, group)
    const isRoot = group === db.getDefaultGroup()
    const inBin = K.isInside(group, K.recycleBin(db))
    const hasChildren = group.groups.length > 0
    void popup(
      [
        { id: 'add-entry', label: 'Add Entry', accelerator: accel.addEntry, enabled: !inBin },
        { id: 'add-group', label: 'Add Group', accelerator: accel.addGroup, enabled: !inBin },
        sep,
        { id: 'edit', label: 'Edit', accelerator: accel.edit },
        { id: 'duplicate', label: 'Duplicate', accelerator: accel.duplicate, enabled: !special },
        ...(hasChildren ? [{ id: 'toggle', label: expanded.has(id) ? 'Collapse' : 'Expand' }] : []),
        sep,
        { id: 'copy', label: 'Copy Group', accelerator: accel.copyItem, enabled: !special },
        pasteMenuItem(),
        sep,
        { id: 'delete', label: K.deletesPermanently(db, group) ? 'Delete…' : 'Move to Recycle Bin…', accelerator: accel.delete, enabled: !isRoot }
      ],
      {
        'add-entry': addEntry,
        'add-group': addGroup,
        edit: beginEdit,
        duplicate: duplicateItem,
        toggle: () => toggleExpanded(id),
        copy: copyItem,
        paste: pasteItem,
        delete: requestDelete
      }
    )
  })
}

export function toolbarContextMenu(): void {
  const { toolbarStyle, toolbarPosition } = get().settings
  void popup(
    [
      { id: 'icons-text', label: 'Icon and Text', checked: toolbarStyle === 'icons-text' },
      { id: 'icons', label: 'Icon Only', checked: toolbarStyle === 'icons' },
      { id: 'hidden', label: 'Hide Toolbar', checked: toolbarStyle === 'hidden' },
      sep,
      { id: 'top', label: 'Toolbar at Top', checked: toolbarPosition === 'top' },
      { id: 'bottom', label: 'Toolbar at Bottom', checked: toolbarPosition === 'bottom' }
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
