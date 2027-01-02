import type { ClipboardClear } from './clipboardClear'
import type { BrowserQuestion, EngineErrorCode, EngineRequest } from './engine'
import type { UpdateNotice, UpdateResult } from './updates'
import type { TypeResult } from './autotype'
import type { LanguageSetting } from './i18n'
import type { IconSet } from './iconSets'
import type { HostedList, HostedOverview, HostedResult, HostedVersion } from './hosted'
import { BUILT_IN_WORDS, isWordListId, WORD_LIST_LIMITS, type WordListInfo } from './wordLists'
import type { WindowState } from './windowState'
import { DEFAULT_TOOLBAR, type ToolbarItem } from './toolbar'
import type { PanelReply, PanelRequest, PanelResult, PanelState, PanelTotp, PanelTypeRequest, ShortcutStatus } from './panel'

export type Theme = 'system' | 'light' | 'dark'
export type ToolbarPosition = 'top' | 'bottom'
/** Where the inspector goes: right of the list, or under it (CR-055). */
export type InspectorPosition = 'right' | 'bottom'
export type ToolbarStyle = 'icons-text' | 'icons' | 'hidden'
/** When databases are saved without asking: never, or a moment after each applied change (CR-025). */
export type AutoSave = 'off' | 'change'
/** The SSH agent KeeStore gives keys to on Windows (CR-043). */
export type WindowsAgent = 'openssh' | 'pageant' | 'both'
export const isWindowsAgent = (v: unknown): v is WindowsAgent => v === 'openssh' || v === 'pageant' || v === 'both'

/** A saved set of password generator options. */
export interface GeneratorPreset {
  id: string
  name: string
  length: number
  upper: boolean
  lower: boolean
  digits: boolean
  symbols: boolean
  /** Leave out characters that are easy to confuse: I l 1 O 0 o | */
  excludeAmbiguous: boolean
  /** More characters a password may use, on top of the checked sets. */
  include: string
  /** What it makes (CR-094). Without it, a password from the character sets above, as before. */
  mode?: 'passphrase' | 'pattern'
  /** Each mode's own options, kept while another one is chosen. */
  passphrase?: PassphraseOptions
  pattern?: PatternOptions
}

export type WordCase = 'lower' | 'upper' | 'title' | 'mixed'
export const WORD_CASES: readonly WordCase[] = ['lower', 'upper', 'title', 'mixed']

export interface PassphraseOptions {
  words: number
  separator: string
  wordCase: WordCase
  /** The word list's ID, and its name, to say which one is missing on another computer. '' for the built-in one. */
  list: string
  listName: string
}

export interface PatternOptions {
  /** For example `u{4}\\-d{4}`. */
  text: string
  /** Puts the characters in a random order. */
  shuffle: boolean
}

export const defaultPassphrase: PassphraseOptions = { words: 8, separator: ' ', wordCase: 'lower', list: BUILT_IN_WORDS, listName: '' }
/** Four parts of five letters and digits. */
export const defaultPattern: PatternOptions = { text: 'A{5}\\-A{5}\\-A{5}\\-A{5}', shuffle: false }
export const PASSPHRASE_MIN_WORDS = 3
export const PASSPHRASE_MAX_WORDS = 20
export const SEPARATOR_MAX = 10
export const PATTERN_TEXT_MAX = 500

/** The preset that always exists and can't be removed. */
export const DEFAULT_PRESET_ID = 'default'

export const defaultGeneratorPreset: GeneratorPreset = {
  id: DEFAULT_PRESET_ID,
  name: 'Default',
  length: 20,
  upper: true,
  lower: true,
  digits: true,
  symbols: true,
  excludeAmbiguous: false,
  include: ''
}

export const GENERATOR_MIN_LENGTH = 4
export const GENERATOR_MAX_LENGTH = 64
/** The most presets a list holds. */
export const GENERATOR_MAX_PRESETS = 50

const clamp = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : fallback

function sanitizePassphrase(v: unknown): PassphraseOptions | undefined {
  if (!v || typeof v !== 'object') return undefined
  const p = v as Record<string, unknown>
  const d = defaultPassphrase
  const own = isWordListId(p.list)
  return {
    words: clamp(p.words, PASSPHRASE_MIN_WORDS, PASSPHRASE_MAX_WORDS, d.words),
    separator: typeof p.separator === 'string' ? p.separator.replace(/\p{Cc}/gu, '').slice(0, SEPARATOR_MAX) : d.separator,
    wordCase: WORD_CASES.find((c) => c === p.wordCase) ?? d.wordCase,
    list: own ? (p.list as string) : d.list,
    listName: own && typeof p.listName === 'string' ? p.listName.slice(0, WORD_LIST_LIMITS.name) : ''
  }
}

function sanitizePattern(v: unknown): PatternOptions | undefined {
  if (!v || typeof v !== 'object') return undefined
  const p = v as Record<string, unknown>
  return { text: typeof p.text === 'string' ? p.text.slice(0, PATTERN_TEXT_MAX) : defaultPattern.text, shuffle: p.shuffle === true }
}

/** Cleans presets read from disk or sent by the window: Default always comes first. */
export function sanitizePresets(list: unknown): GeneratorPreset[] {
  const out: GeneratorPreset[] = []
  const seen = new Set<string>()
  const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)
  for (const raw of Array.isArray(list) ? list.slice(0, GENERATOR_MAX_PRESETS) : []) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as Record<string, unknown>
    const id = typeof p.id === 'string' ? p.id.slice(0, 64) : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const d = defaultGeneratorPreset
    const length = Number(p.length)
    const passphrase = sanitizePassphrase(p.passphrase)
    const pattern = sanitizePattern(p.pattern)
    out.push({
      id,
      name: id === DEFAULT_PRESET_ID ? d.name : typeof p.name === 'string' ? p.name.slice(0, 60) : '',
      length: Number.isFinite(length) ? Math.max(GENERATOR_MIN_LENGTH, Math.min(GENERATOR_MAX_LENGTH, Math.round(length))) : d.length,
      upper: bool(p.upper, d.upper),
      lower: bool(p.lower, d.lower),
      digits: bool(p.digits, d.digits),
      symbols: bool(p.symbols, d.symbols),
      excludeAmbiguous: bool(p.excludeAmbiguous, d.excludeAmbiguous),
      include: typeof p.include === 'string' ? p.include.slice(0, 100) : '',
      // Only when there: a preset from before CR-094 stays as it was written.
      ...((p.mode === 'passphrase' || p.mode === 'pattern') && { mode: p.mode }),
      ...(passphrase && { passphrase }),
      ...(pattern && { pattern })
    })
  }
  const i = out.findIndex((p) => p.id === DEFAULT_PRESET_ID)
  const def = i >= 0 ? out.splice(i, 1)[0] : { ...defaultGeneratorPreset }
  return [def, ...out]
}

/** Cleans the remembered browser decisions. The newest 5000 are kept. */
export function sanitizeDecisions(map: unknown): Record<string, boolean> {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {}
  const valid = Object.entries(map).filter(([id, allow]) => /^[0-9a-f]{64}$/.test(id) && typeof allow === 'boolean')
  return Object.fromEntries(valid.slice(-5000))
}

export type SshStatus = { ok: true; keys: number } | { ok: false; message: string }

export interface SshKeyInfo {
  type: string
  bits: number
  fingerprint: string
  publicKey: string
  encrypted: boolean
  /** A PEM key encrypted the old OpenSSL way: the SSH tab suggests converting it (CR-042). */
  oldEncryption: boolean
  /** Null when it can't be read without the passphrase. */
  comment: string | null
  /** Where the key is: in the agent because KeeStore added it, or someone else, or not in it. */
  state: 'ours' | 'other' | 'absent' | 'unknown'
}

export interface SshAddOptions {
  confirm: boolean
  /** Seconds. 0 for no limit. */
  lifetime: number
  removeAtClose: boolean
  /** Add it even if KeeStore already did, to apply other constraints. */
  again: boolean
}

/** What a database shows once unlocked for the first time (CR-096): later, it comes back as it was when it locked. */
export type StartView = 'overview' | 'group' | 'root'

/** How the entry list looks (CR-099): by its width, or always the same. */
export const LIST_VIEWS = ['auto', 'columns', 'compact'] as const
export type ListView = (typeof LIST_VIEWS)[number]

/** An entry used (CR-096), by its ID alone, and when (ms). */
export interface UsedEntry {
  id: string
  at: number
}

export const USED_MAX = 1000

/** A well-formed list of the entries used: last used first, each once, at most USED_MAX. */
export function sanitizeUsed(raw: unknown): UsedEntry[] {
  const out = new Map<string, UsedEntry>()
  const list = (Array.isArray(raw) ? raw : []).flatMap((u): UsedEntry[] => {
    const { id, at } = (u ?? {}) as Record<string, unknown>
    return typeof id === 'string' && /^[A-Za-z0-9+/=]{1,64}$/.test(id) && typeof at === 'number' && Number.isFinite(at) && at > 0 ? [{ id, at }] : []
  })
  for (const u of list.sort((a, b) => b.at - a.at)) if (out.size < USED_MAX && !out.has(u.id)) out.set(u.id, u)
  return [...out.values()]
}

export interface Settings {
  /** 'system' follows the OS. */
  theme: Theme
  language: LanguageSetting
  toolbarPosition: ToolbarPosition
  inspectorPosition: InspectorPosition
  toolbarStyle: ToolbarStyle
  /** The toolbar's items, in order (CR-071). */
  toolbarItems: ToolbarItem[]
  showInspector: boolean
  /** The tab bar even with one database (CR-059): to drag a tab to this window, or from it. */
  alwaysShowTabBar: boolean
  /** Show the last database, ready to unlock, when KeeStore starts. */
  reopenLast: boolean
  startView: StartView
  listView: ListView
  /** Keep the ID of each entry used and when, on this computer, for the Overview page (CR-096). */
  rememberUsed: boolean
  /** Start with the system (CR-060): login items on macOS and Windows, an autostart entry on Linux. */
  launchAtStartup: boolean
  /** Start minimized (macOS: hidden). Started with the system, it always does. */
  launchMinimized: boolean
  /** Minimize the window once a database is unlocked from it. */
  minimizeAfterUnlock: boolean
  /** Minimize the window (macOS: hide it) after a copy from it, so the app behind comes back. */
  hideAfterCopy: boolean
  /** The size the windows start with, in percent: Zoom In and Out change it for the moment, Actual Size comes back to it. */
  textSize: number
  /** Ask before moving entries and groups to the Recycle Bin. Deleting for good is always asked. */
  confirmTrash: boolean
  /** A new entry starts with a password from the generator's start preset. */
  newEntryPassword: boolean
  /** A new entry takes its group's icon instead of the key. */
  newEntryGroupIcon: boolean
  /** One-time codes show as dots until clicked, in the inspector and the search panel. */
  hideTotp: boolean
  /** The browser extension also gets expired entries. */
  browserExpired: boolean
  /** The browser extension gets logins from every unlocked database, not only the active one. */
  browserAllDatabases: boolean
  /** The browser extension gets a site's logins without asking; each time, a notification says so (CR-069). */
  browserAutoAllow: boolean
  /** Notifications of the system rather than KeeStore's own (CR-069); macOS shows them only for a signed app. */
  systemNotifications: boolean
  autoSave: AutoSave
  /** Seconds before a copied secret is cleared from the clipboard. 0 disables clearing. */
  clipboardClearSeconds: number
  /** Clear a copied secret when KeeStore quits, without waiting for the delay. */
  clipboardClearOnQuit: boolean
  /** macOS: keep copied secrets away from Universal Clipboard. */
  clipboardThisMacOnly: boolean
  /** Minutes of system idle time before the database locks. 0 disables auto-lock. */
  lockAfterIdleMinutes: number
  lockOnSleep: boolean
  /** macOS: unlock again with a fingerprint, within a session. */
  touchId: boolean
  /** Answer the KeePassXC-Browser extension. */
  browserIntegration: boolean
  /** Give the SSH keys of entries to the system's SSH agent. */
  sshAgent: boolean
  /** On Windows: OpenSSH's agent, Pageant, or both (CR-043). */
  sshWindowsAgent: WindowsAgent
  recentFiles: string[]
  /** Default of the "Remember key file" checkbox on the unlock screen. */
  rememberKeyFiles: boolean
  /** The Share… dialog explained once what is sent (CR-072). */
  shareNoticeSeen: boolean
  /** CR-082: the Share… dialog puts the key in the link (chosen, after a warning), instead of sending it separately. */
  shareKeyInLink: boolean
  /** CR-076: shares already said to be gone (the stripe dismissed), newest last, at most 500: not said again. */
  goneSharesSeen: string[]
  /** Database path → key file path. Managed by the main process; read-only for the window. */
  keyFiles: Record<string, string>
  /** Database path → recent search queries, newest first. Kept on this computer only. */
  recentSearches: Record<string, string[]>
  /** Password generator presets. The first one is Default. */
  generatorPresets: GeneratorPreset[]
  /** The preset selected when the generator opens. Falls back to Default if it's gone. */
  generatorStartPreset: string
  /** Remembered answers to browser access requests: hashed entry and site → allowed. Kept on this computer only. */
  browserDecisions: Record<string, boolean>
  /** Size and position of the window. Managed by the main process; null until there has been a window. */
  windowState: WindowState | null
  /**
   * The windows open at the last quit, and the databases each held (CR-059): reopened, locked, when `reopenLast` is
   * on. Kept by the main process only; a window can't change it.
   */
  session: SessionWindow[]
  /** The global shortcut that opens the search panel, as an Electron accelerator. '' for none. Null until chosen: the system's default. */
  panelShortcut: string | null
  /** The search panel shows the selected result's one-time code (CR-024). */
  panelTotp: boolean
  /** The search panel comes back with the last search, selected, instead of an empty one. */
  panelKeepSearch: boolean
  /** Ask before writing an attachment to a temporary file to open it elsewhere (CR-029). */
  confirmOpenFile: boolean
  /** The search panel also finds entries whose title or URL host the window's title holds (CR-030). */
  matchWindowTitles: boolean
  /** Check for updates once a day (CR-022). Null until the user has answered the question in the stripe. */
  updateCheck: boolean | null
  /** When the last check succeeded (ms). Managed by the main process. */
  updateCheckedAt: number
  /** The version the user chose to skip, '' for none. Managed by the main process. */
  updateSkipped: string
}

/**
 * The title bar KeeStore draws (CR-061), in CSS pixels: macOS keeps its traffic lights in it; Windows and Linux their
 * window buttons, drawn over it by the system.
 */
export const TITLE_BAR_HEIGHT = { mac: 28, other: 34 } as const

/** Settings → Text size (CR-060): the presets, and the bounds of a custom size, in percent. */
export const TEXT_SIZES = { small: 90, normal: 100, large: 120 } as const
export const TEXT_SIZE_MIN = 50
export const TEXT_SIZE_MAX = 300

/** A text size in bounds, a whole percent; 100 for anything else. */
/** CR-076: share ids (goneSharesSeen): short texts, no repeats, the newest 500. */
export function sanitizeIdList(v: unknown): string[] {
  const ids = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 64) : []
  return [...new Set(ids)].slice(-500)
}

export function sanitizeTextSize(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(TEXT_SIZE_MIN, Math.min(TEXT_SIZE_MAX, Math.round(v))) : 100
}

export const defaultSettings: Settings = {
  theme: 'system',
  language: 'system',
  toolbarPosition: 'top',
  inspectorPosition: 'right',
  toolbarStyle: 'icons-text',
  toolbarItems: [...DEFAULT_TOOLBAR],
  showInspector: true,
  alwaysShowTabBar: false,
  reopenLast: false,
  startView: 'overview',
  listView: 'auto',
  rememberUsed: true,
  launchAtStartup: false,
  launchMinimized: false,
  minimizeAfterUnlock: false,
  hideAfterCopy: false,
  textSize: 100,
  confirmTrash: true,
  newEntryPassword: false,
  newEntryGroupIcon: false,
  hideTotp: true,
  browserExpired: false,
  browserAutoAllow: false,
  systemNotifications: false,
  browserAllDatabases: true,
  autoSave: 'off',
  clipboardClearSeconds: 30,
  clipboardClearOnQuit: true,
  clipboardThisMacOnly: true,
  lockAfterIdleMinutes: 10,
  lockOnSleep: true,
  touchId: false,
  browserIntegration: false,
  sshAgent: false,
  sshWindowsAgent: 'openssh',
  recentFiles: [],
  rememberKeyFiles: false,
  shareNoticeSeen: false,
  shareKeyInLink: false,
  goneSharesSeen: [],
  keyFiles: {},
  recentSearches: {},
  generatorPresets: [defaultGeneratorPreset],
  generatorStartPreset: DEFAULT_PRESET_ID,
  browserDecisions: {},
  windowState: null,
  session: [],
  panelShortcut: null,
  panelTotp: true,
  panelKeepSearch: false,
  confirmOpenFile: true,
  matchWindowTitles: false,
  updateCheck: null,
  updateCheckedAt: 0,
  updateSkipped: ''
}

/** The app's website, shown in About. */
export const PROJECT_URL = 'https://keestore.app'

export type MenuCommand =
  | 'undo'
  | 'redo'
  | 'about'
  | 'check-updates'
  | 'new-database'
  | 'open-database'
  | 'save'
  | 'save-as'
  | 'import-csv'
  | 'import-browser'
  | 'import-1pux'
  | 'import-opvault'
  | 'import-bitwarden'
  | 'import-proton'
  | 'import-keepass-xml'
  | 'import-kdb'
  | 'import-kdbx'
  | 'import-passkey'
  | 'import-passkey-files'
  | 'export-csv'
  | 'export-xml2'
  | 'export-xml1'
  | 'export-group'
  | 'close-database'
  | 'lock'
  | 'add-entry'
  | 'add-group'
  | 'delete'
  | 'edit'
  | 'duplicate'
  | 'group-up'
  | 'group-down'
  | 'copy-item'
  | 'paste-item'
  | 'find'
  | 'customize-toolbar'
  | 'open-shared-link'
  | 'open-hosted'
  | 'copy-to-account'
  | 'share'
  | 'copy-username'
  | 'copy-password'
  | 'copy-totp'
  | 'copy-url'
  | 'auto-type'
  | 'toggle-inspector'
  | 'password-generator'
  | 'preferences'
  | 'database-settings'
  | 'next-tab'
  | 'tab-new-window'
  | 'previous-tab'

/** Where a menu opens in the window, in CSS pixels from its top left corner (CR-034). */
export interface MenuAt {
  x: number
  y: number
}

/** An item of a native context menu. `id` comes back from showContextMenu when it is chosen. */
export type ContextMenuItem =
  | { type: 'separator' }
  | { id: string; label: string; enabled?: boolean; checked?: boolean; accelerator?: string; submenu?: undefined }
  | { label: string; submenu: ContextMenuItem[]; enabled?: boolean; id?: undefined }

/** A decrypted request from the browser extension, for the renderer to answer. */
export interface BrowserRequest {
  id: number
  action: string
  message: Record<string, unknown>
  /** Connections the extension has shown it holds in this session, to check against the database concerned. */
  connections: BrowserConnectionKey[]
}

export interface BrowserConnectionKey {
  id: string
  key: string
}

/** The renderer's answer: the reply's parameters, or a KeePassXC-Browser error code. */
export type BrowserReply = { params: Record<string, unknown> } | { error: number }

export interface BrowserHostStatus {
  id: string
  name: string
  /** The browser seems to be installed for this user. */
  available: boolean
  /** The registration for the KeePassXC-Browser extension, and for KeePassHelper (CR-087). */
  keepassxc: BrowserRegistration
  helper: BrowserRegistration
}

/** An extension KeeStore can be registered for. */
export type BrowserExtension = 'keepassxc' | 'helper'

export interface BrowserRegistration {
  /** KeeStore is registered as this browser's host for the extension. */
  installed: boolean
  /** Another app (KeePassXC) is registered instead. */
  otherHost: boolean
  /** Another copy of KeeStore, with another data folder, is registered instead. */
  otherKeeStore: boolean
}

export type LockReason = 'idle' | 'sleep' | 'screen-lock'

/** A database as read from its location (CR-047). */
export interface StoredDatabase {
  data: ArrayBuffer
  /** Changes whenever the stored database changes. */
  version: string
  /** The database can be read but not written there. */
  readOnly: boolean
  /** A hosted database (CR-100): the service has another version, to read next and merge. */
  newer?: boolean
}

/** A write either succeeds, or is refused because the stored copy changed since it was read. */
export type WriteResult = { version: string } | { conflict: true }

/** The outcome of a request to the vault engine (CR-057). */
export type EngineResult = { ok: true; value: unknown } | { ok: false; error: EngineErrorCode; detail?: string }

/**
 * The window's link to the vault engine (CR-057). The message port itself stays in the preload:
 * the page can only send requests and read their answers.
 */
export interface EngineApi {
  request(request: EngineRequest): Promise<EngineResult>
}

/**
 * A key file as the window names it (CR-057 part 3): one the user chose in a dialog or created, or the one remembered
 * for the database at `db`. The main process reads it and gives the bytes to the vault engine; the window never has them.
 */
export interface KeyFileRef {
  path: string
  db: string | null
}

/** A key file shown in the window: its name and where it is, never its content. */
export interface KeyFileChoice {
  name: string
  path: string
}

type Keyed<A extends EngineRequest['action'], Drop extends string, Add> = Omit<Extract<EngineRequest, { action: A }>, Drop> & Add

/**
 * Requests that need a key file or a master key (CR-057 part 3). They go through the main process: it adds the key
 * file's bytes and the key Touch ID keeps, and keeps the new master key itself. `keep`: the window wants Touch ID to
 * unlock it again (the main process also checks the setting).
 */
export type KeyedRequest =
  | Keyed<'open', 'keyFile' | 'key', { keyFile: KeyFileRef | null; touchId: boolean }>
  | Keyed<'create', 'keyFile', { keyFile: KeyFileRef | null }>
  | Keyed<'exportGroup', 'keyFile', { keyFile: KeyFileRef | null }>
  | Keyed<'importRead', 'keyFile', { keyFile: KeyFileRef | null }>
  | (Omit<Extract<EngineRequest, { action: 'applySettings' }>, 'key'> & { key: { password: string; keyFile: KeyFileRef | null | 'keep' } | null })

/**
 * An export, as the window asks for it (CR-066). The main process makes the file with the vault engine, encrypts it
 * when asked and writes it: its content never reaches a window. `zip`: a ZIP encrypted with this password, kept in a new
 * entry if asked. `auth`: for a clear export, the master key again (password and key file), or Touch ID. `name`: the
 * database's, for the file's name.
 */
export interface ExportRequest {
  doc: string
  name: string
  options: import('./engine').ExportOptions
  zip: { password: string; keep: boolean } | null
  auth: { password: string | null; keyFile: KeyFileRef | null } | { touchId: true } | null
}

/** What an export request did: done, cancelled (null), refused for a wrong key or fingerprint, or failed. */
export type ExportResult = import('./engine').ExportDone | null | { wrongKey: true } | { touch: 'cancelled' } | { touch: 'refused'; left: number } | { error: string }

/** A keyed request's outcome; with Touch ID, the finger may be refused or the prompt cancelled. */
export type KeyedResult = EngineResult | { touch: 'cancelled' } | { touch: 'refused'; left: number }

/** What a copy from the vault did: copied, nothing to copy, or the entry is gone. */
export type VaultCopyResult = 'copied' | 'empty' | 'gone'

/** A tab of the main window as the main process knows it (CR-057 part 4): its database's name and state, nothing in it. */
export interface OpenTab {
  id: string
  /** The file's name. */
  name: string
  path: string | null
  locked: boolean
  readOnly: boolean
}

/**
 * The window's state for the main process: its title, and its tabs, so the browser relay and the search panel can ask
 * the vault engine about the unlocked databases themselves (CR-057 part 4).
 */
export interface DocumentState {
  title: string
  edited: boolean
  /** A database is unlocked. */
  open: boolean
  /** The database that answers the browser extension (the active tab, or the first unlocked one): it is told when it changes. */
  browserDoc: string | null
  /** In their order. */
  tabs: OpenTab[]
  active: string | null
  /** The search options in use, and whether the predefined searches are hidden: the panel searches the same way. */
  searchOptions: Record<string, unknown>
  hidePredefined: boolean
  /** The predefined searches hidden one by one (CR-089), as conditions. */
  hiddenSearches: string[]
}

export const NO_DOCUMENT: DocumentState = { title: 'KeeStore', edited: false, open: false, browserDoc: null, tabs: [], active: null, searchOptions: {}, hidePredefined: false, hiddenSearches: [] }

/** Keeps a well-formed document state from the window: bounded lists and strings, booleans as booleans. */
export function sanitizeDocumentState(raw: unknown): DocumentState {
  if (!raw || typeof raw !== 'object') return NO_DOCUMENT
  const r = raw as Record<string, unknown>
  const str = (v: unknown, max = 4096): string | null => (typeof v === 'string' && v.length <= max ? v : null)
  const tabs = (Array.isArray(r.tabs) ? r.tabs.slice(0, 200) : []).flatMap((t): OpenTab[] => {
    const o = (t ?? {}) as Record<string, unknown>
    const id = str(o.id, 64)
    return id ? [{ id, name: str(o.name, 1024) ?? '', path: str(o.path), locked: o.locked !== false, readOnly: o.readOnly === true }] : []
  })
  const options = r.searchOptions && typeof r.searchOptions === 'object' && !Array.isArray(r.searchOptions) ? (r.searchOptions as Record<string, unknown>) : {}
  return {
    title: str(r.title, 1024) ?? 'KeeStore',
    edited: r.edited === true,
    open: r.open === true,
    browserDoc: str(r.browserDoc, 64),
    tabs,
    active: str(r.active, 64),
    // Booleans, and the fields to search in (booleans too): the vault engine checks them again.
    searchOptions: Object.fromEntries(
      Object.entries(options).filter(([, v]) => typeof v === 'boolean' || (!!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'boolean')))
    ),
    hidePredefined: r.hidePredefined === true,
    hiddenSearches: (Array.isArray(r.hiddenSearches) ? r.hiddenSearches.slice(0, 20) : []).filter((c): c is string => typeof c === 'string' && c.length <= 64)
  }
}

/**
 * What the main process tells the search panel and the browser relay about every window (CR-059): all their tabs,
 * the window in front's first; its active tab, search options and sidebar choice.
 */
export function combinedDocuments(states: DocumentState[]): DocumentState {
  const [front] = states
  if (!front) return NO_DOCUMENT
  return {
    ...front,
    edited: states.some((s) => s.edited),
    open: states.some((s) => s.open),
    browserDoc: front.browserDoc ?? states.find((s) => s.browserDoc !== null)?.browserDoc ?? null,
    tabs: states.flatMap((s) => s.tabs)
  }
}

/** A window of the last session: where it was, and the databases it held, the active one last. */
export interface SessionWindow {
  state: WindowState
  files: string[]
}

export function sanitizeSession(raw: unknown, sanitizeState: (v: unknown) => WindowState | null): SessionWindow[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, 20).flatMap((w): SessionWindow[] => {
    const o = (w ?? {}) as Record<string, unknown>
    const state = sanitizeState(o.state)
    const files = Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === 'string' && f.length > 0 && f.length <= 4096).slice(0, 50) : []
    return state ? [{ state, files }] : []
  })
}

/**
 * A tab moving to another window (CR-059). Its database stays in the vault engine: only what the window shows of it
 * moves, and the engine is told which window it belongs to. No secret in it.
 */
export interface TabHandoff {
  doc: string
  filePath: string | null
  readOnly: boolean
  /** The root group of the unlocked database; null when the tab is locked. */
  root: string | null
  dirty: boolean
  diskLacks: boolean
  saveError: string | null
  stripeDismissed: boolean
  selectedGroupId: string | null
  selectedEntryId: string | null
  focus: 'group' | 'entry'
  /** The Overview page is shown (CR-096). */
  overview: boolean
  expanded: string[]
  search: string
  diskHash: string | null
  diskVersion: string | null
  failedHash: string | null
  unlockedAt: number | null
  keyChanged: boolean
  /** The tree when it was locked, for the next unlock. */
  tree: { expanded: string[]; known: string[] } | null
}

/** Keeps a well-formed hand-off from a window: bounded strings and lists, nothing else. */
export function sanitizeHandoff(raw: unknown): TabHandoff | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9+/=_-]{1,64}$/.test(v) ? v : null)
  const str = (v: unknown, max = 4096): string | null => (typeof v === 'string' && v.length <= max ? v : null)
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, 100_000).flatMap((x) => (id(x) ? [x as string] : [])) : [])
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const doc = id(r.doc)
  if (!doc) return null
  const tree = r.tree && typeof r.tree === 'object' ? (r.tree as Record<string, unknown>) : null
  return {
    doc,
    filePath: str(r.filePath),
    readOnly: r.readOnly === true,
    root: id(r.root),
    dirty: r.dirty === true,
    diskLacks: r.diskLacks === true,
    saveError: str(r.saveError, 2000),
    stripeDismissed: r.stripeDismissed === true,
    selectedGroupId: id(r.selectedGroupId),
    selectedEntryId: id(r.selectedEntryId),
    focus: r.focus === 'entry' ? 'entry' : 'group',
    overview: r.overview === true,
    expanded: ids(r.expanded),
    search: str(r.search, 4096) ?? '',
    diskHash: str(r.diskHash, 128),
    diskVersion: str(r.diskVersion, 1024),
    failedHash: str(r.failedHash, 128),
    unlockedAt: num(r.unlockedAt),
    keyChanged: r.keyChanged === true,
    tree: tree ? { expanded: ids(tree.expanded), known: ids(tree.known) } : null
  }
}

/** The unlocked databases, the active one first, as the vault engine takes them. */
export function unlockedDocs(state: DocumentState): { doc: string; name: string; readOnly: boolean }[] {
  const open = state.tabs.filter((t) => !t.locked)
  const active = open.find((t) => t.id === state.active)
  return (active ? [active, ...open.filter((t) => t !== active)] : open).map((t) => ({ doc: t.id, name: t.name, readOnly: t.readOnly }))
}

/** The keys of a database given to the agent at unlock: the agent's problem, or the keys that failed. */
export interface SshAddedAtOpen {
  noAgent: string | null
  failed: { title: string; error: string }[]
}

export interface KeeStoreApi {
  /** The vault engine (CR-057). */
  engine: EngineApi
  platform: 'darwin' | 'win32' | 'linux' | (string & {})
  /** The system's preferred language, for example fr-FR. */
  systemLocale: string
  /** KeeStore's version, for example 1.5.2. */
  version: string
  /** This window's number in the session (CR-059): its new databases are named after it. */
  windowSerial: number
  openDatabaseDialog(): Promise<string | null>
  saveDatabaseDialog(defaultName: string): Promise<string | null>
  /** Asks the user for a key file. Only its name and path come back: the main process reads it when it is used. */
  openKeyFileDialog(): Promise<KeyFileChoice | null>
  /** The key file location remembered for a database, and whether the file is still there. */
  keyFileStatus(databasePath: string): Promise<{ path: string; exists: boolean } | null>
  /** Remembers (or with null, forgets) the key file of a database. The key file must have been chosen in a dialog. */
  rememberKeyFile(databasePath: string, keyFilePath: string | null): Promise<Settings>
  forgetAllKeyFiles(): Promise<Settings>
  /** Makes a new key file (in the vault engine) and saves it where the user says. */
  createKeyFile(): Promise<KeyFileChoice | null>
  /** Unlocks, creates, exports or changes a master key, with the key file or the Touch ID key added by the main process. */
  vaultKeyed(request: KeyedRequest): Promise<KeyedResult>
  /**
   * File → Import (CR-063): asks the user for a file and hands it to the vault engine for this window. Null: cancelled;
   * `error`: it couldn't be read (too big, gone). The file's content never comes to the window.
   */
  importFile(kind: import('./engine').ImportKind | 'browser'): Promise<import('./engine').ImportLoaded | { error: string } | null>
  /** Exports from a database to a file the user chooses (CR-066). */
  exportFile(request: ExportRequest): Promise<ExportResult>
  /**
   * Import Passkey (CR-067): `paths` are dropped .passkey files, or null to ask the user for some. The engine keeps the
   * files it can read for this window; the window gets a token, and per file its site and user name or its problem.
   */
  passkeysLoad(paths: string[] | null, several?: boolean): Promise<import('./engine').PasskeysLoaded | null>
  /** Export Passkey (CR-067): writes an entry's passkey to a .passkey file the user names. Null: cancelled. */
  passkeyExport(doc: string, entry: string): Promise<{ path: string } | { error: string } | null>
  /**
   * Share… (CR-072): the vault makes the share, the main process uploads it and records it in the database. The link
   * holds the key: the window shows it and copies it, and keeps it nowhere.
   */
  shareCreate(request: import('./share').ShareRequest): Promise<import('./share').ShareResult<import('./share').ShareMade>>
  /** Revokes a share recorded in the database, and forgets it. */
  shareRevoke(doc: string, id: string): Promise<import('./share').ShareResult<true>>
  /** What a share link is, without using a view. */
  /** CR-078: `doc`, the database open in this window: a share made from it opens without a view. */
  shareInfo(link: string, doc?: string | null): Promise<import('./share').ShareResult<import('./share').ShareInfo>>
  /** CR-076: after an unlock, asks the service about the database's live shares (once per session); `changed`: refresh the views. */
  shareStatus(doc: string): Promise<{ changed: boolean; gone: import('./share').ShareGone[] }>
  /** CR-076: the Share dialog's active links asked again (no view used); `changed`: ask the list again. */
  shareRefresh(doc: string, ids: string[]): Promise<{ changed: boolean }>
  /** Fetches a share (uses a view) and keeps it for the session. Answers its location, to open in a read-only tab. */
  shareOpen(link: string, doc?: string | null): Promise<import('./share').ShareResult<string>>
  /** CR-083: revokes one recipient of a share made from this database. */
  shareRevokeRecipient(doc: string, id: string, recipient: string): Promise<import('./share').ShareResult<true>>
  /** CR-083: opens a share sent to the account: with this computer's copy of its key, or the key typed. */
  shareOpenShared(id: string, key?: string | null): Promise<import('./share').ShareResult<string>>
  /** CR-083: an email to recipients in the user's own mail app, with the key (never through the service). */
  shareMailKey(to: string[], subject: string, body: string): Promise<boolean>
  /** Settings → Account (CR-072 addition): this computer's sign-in state, without asking the service. */
  accountState(): Promise<import('./account').AccountState>
  /** Asks the service to email a sign-in code to the address. */
  /** CR-074: solves the check asked before a code; accountCancelCheck() stops it. */
  accountCheck(email: string): Promise<import('./account').AccountResult<import('./account').PuzzleProof>>
  accountCancelCheck(): Promise<void>
  accountRequestCode(email: string, deviceName: string, proof?: import('./account').PuzzleProof): Promise<import('./account').AccountResult<true>>
  /** Signs in with the emailed code: makes this computer's device key and registers it. */
  accountSignIn(email: string, code: string, deviceName: string, allowWeakStore: boolean): Promise<import('./account').AccountResult<import('./account').AccountState>>
  /** The account, its plan and its devices (asks the service). */
  accountInfo(): Promise<import('./account').AccountResult<import('./account').AccountInfo>>
  accountRename(deviceId: string, name: string): Promise<import('./account').AccountResult<true>>
  /** Removes a device of the account; removing this one signs out. */
  accountRemove(deviceId: string): Promise<import('./account').AccountResult<true>>
  /** CR-079: ends a browser session of the account on share.keestore.app. */
  accountEndSession(sessionId: string): Promise<import('./account').AccountResult<true>>
  /** Deletes this computer's device key and asks the service to remove the device. */
  accountSignOut(): Promise<import('./account').AccountResult<true>>
  /** BUG-022: Try Again with the device the service said it didn't know (its key kept). */
  accountRetry(): Promise<import('./account').AccountResult<import('./account').AccountState>>
  /** CR-083: the shares sent to the account's address. */
  accountSharedWithMe(): Promise<import('./account').AccountResult<import('./share').SharedWithMe[]>>
  /** CR-083: the shares readable here made readable on the account's other devices; answers how many. */
  accountMakeReadable(): Promise<import('./account').AccountResult<number>>
  /** The paths on disk of dropped files (empty for those that have none). */
  pathsOfFiles(files: File[]): string[]
  /** Touch ID was turned on: the main process keeps the master keys of these open databases. */
  vaultKeepKeys(docs: { doc: string; unlockedAt: number }[]): Promise<void>
  /**
   * Copies a field of an entry (of one of its versions: `version`), or with 'totp' its current one-time code, from the
   * vault to the clipboard. Secrets are copied as such, to be cleared later.
   */
  vaultCopy(doc: string, entry: string, field: string, version?: number | null): Promise<VaultCopyResult>
  /** Types an entry into the application behind KeeStore; `sequence`: null for the entry's own. */
  vaultAutoType(doc: string, entry: string, sequence: string | null): Promise<TypeResult | 'off' | 'gone'>
  /** The public part of an entry's SSH key; null when it has none to use. Rejects if it isn't one KeeStore handles. */
  vaultSshInfo(doc: string, entry: string): Promise<SshKeyInfo | null>
  /** Gives an entry's SSH key to the agent. Rejects with the reason. */
  vaultSshAdd(doc: string, entry: string): Promise<void>
  /** Removes an entry's SSH key from the agent. */
  vaultSshRemove(doc: string, entry: string): Promise<void>
  /** A database was unlocked: gives the agent the keys set to be added at unlock. */
  vaultSshAddAtOpen(doc: string): Promise<SshAddedAtOpen>
  /** Hosted databases (CR-100): what is known of them here, without asking the service. */
  hostedOverview(): Promise<HostedOverview>
  onHostedChanged(cb: (overview: HostedOverview) => void): () => void
  /** The account's databases; those with a copy here when the service can't be reached. */
  hostedList(): Promise<HostedResult<HostedList>>
  /** Sends an encrypted database to the account as a new one. Its location and version. */
  hostedCreate(name: string, data: ArrayBuffer): Promise<HostedResult<{ location: string; version: string }>>
  /** Its versions, newest first. */
  hostedVersions(location: string): Promise<HostedResult<HostedVersion[]>>
  /** Makes an earlier version the latest, as a new one: the others stay. */
  hostedRestore(location: string, n: number): Promise<HostedResult<true>>
  hostedRename(location: string, name: string): Promise<HostedResult<true>>
  /** To bring back for 30 days; `forever`: one deleted before, now. */
  hostedDelete(location: string, forever: boolean): Promise<HostedResult<true>>
  hostedUndelete(location: string): Promise<HostedResult<true>>
  /** Tries to send the changes that wait, and answers the names of the databases still with some. */
  hostedSend(): Promise<string[]>
  /** The warning about an older version was read. */
  hostedDismissOlder(location: string): void
  /**
   * Reads a database from its location (a file path, or another provider's address: CR-047). `have`: the version last
   * read or written, for one that is open.
   */
  readDatabase(location: string, have?: string | null): Promise<StoredDatabase>
  /**
   * Writes a database. `expected` is the version last read: if the stored copy changed since, nothing is
   * written and the result is a conflict. null writes whatever is stored there (a new file).
   */
  writeDatabase(location: string, data: ArrayBuffer, expected: string | null): Promise<WriteResult>
  saveAttachment(name: string, data: ArrayBuffer): Promise<boolean>
  openAttachmentDialog(): Promise<{ name: string; data: ArrayBuffer } | null>
  /** Opens an attachment in its default application, through a temporary file owned by a database (CR-029). */
  openAttachment(owner: string, name: string, data: ArrayBuffer): Promise<'ok' | 'refused' | 'failed'>
  /** Deletes the temporary files of a database. */
  forgetOpenedFiles(owner: string): void
  /** Lets the user pick an image (PNG, JPEG, GIF, WebP, ICO, SVG) of at most 2 MB. */
  openImageDialog(): Promise<{ name: string; data: ArrayBuffer } | null>
  /** The icon sets installed on this computer (CR-093), by name. */
  iconSets(): Promise<IconSet[]>
  /** Lets the user pick the .zip file of an icon set, of at most 5 MB. */
  openIconSetDialog(): Promise<{ name: string; data: ArrayBuffer } | null>
  /** Keeps a set, in place of the one with the same ID. Answers the sets installed then. */
  installIconSet(set: IconSet): Promise<IconSet[]>
  removeIconSet(id: string): Promise<IconSet[]>
  /** The word lists added on this computer (CR-094), by name. */
  wordLists(): Promise<WordListInfo[]>
  /** Lets the user pick a text file of words, and keeps a copy of them. Null if cancelled. */
  addWordList(): Promise<WordListInfo | null>
  /** Null when the list isn't on this computer. */
  wordListWords(id: string): Promise<string[] | null>
  removeWordList(id: string): Promise<WordListInfo[]>
  /** Downloads the icon of the site an entry's URL belongs to. Null if there is none, or if it was cancelled. */
  loadSiteIcon(url: string): Promise<ArrayBuffer | null>
  cancelSiteIcon(): void
  /** Update check (CR-022). What the stripe shows now. */
  updateNotice(): Promise<UpdateNotice>
  /** Check for Updates…: asks GitHub at once. Never rejects; a failure is in the result. */
  checkForUpdates(): Promise<UpdateResult>
  /** The answer to "Check for updates once a day?". */
  answerUpdateCheck(check: boolean): void
  skipUpdate(version: string): void
  /** ×: the stripe stays hidden until the next launch. */
  dismissUpdate(): void
  /** Download…: opens the release page in the browser. */
  openReleasePage(page: string): void
  sshStatus(): Promise<SshStatus>
  /** Reads a private key's public part. Rejects if it isn't one KeeStore handles. */
  /** `passphrase`: the entry's password, needed only for an encrypted PEM key (CR-042). */
  sshKeyInfo(file: ArrayBuffer, passphrase?: string): Promise<SshKeyInfo>
  /** The database was locked or closed: removes the keys it added, if they are set to be removed. */
  sshRelease(doc: string): void
  /** Whether this computer has Touch ID, with a fingerprint enrolled. */
  touchIdAvailable(): Promise<boolean>
  touchIdReady(doc: string): Promise<boolean>
  touchIdForget(doc: string): void
  /** Shows a native context menu at the mouse, or at `at` in the window, and resolves with the chosen item's id. */
  showContextMenu(items: ContextMenuItem[], at?: MenuAt): Promise<string | null>
  /** The entries used last on this computer (CR-096), last used first; `noteUsed`: one whose website or value the page opened or copied itself. */
  usedEntries(): Promise<UsedEntry[]>
  noteUsed(entry: string): void
  clearUsed(): Promise<void>
  onUsedEntries(cb: (list: UsedEntry[]) => void): () => void
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  copySecret(text: string): Promise<void>
  copyText(text: string): Promise<void>
  /** Clears the copied secret now. False if the clipboard no longer holds it. */
  clearSecret(): Promise<boolean>
  /** Text was copied without KeeStore's own commands: the countdown may have to go. */
  checkClipboard(): void
  /** When the copied secret will be cleared, to show it. Null if there is nothing to show. */
  getClipboardClear(): Promise<ClipboardClear | null>
  onClipboardClear(cb: (clear: ClipboardClear | null) => void): () => void
  /** Whether the clipboard holds an image, for the Paste QR Code button (CR-056). Says nothing else. */
  clipboardHasImage(): Promise<boolean>
  /** The clipboard's image as PNG, read only when the user asks to paste a QR code. Null if there is none. */
  clipboardImage(): Promise<Uint8Array | null>
  /** What the main process knows of the window's databases: their tabs, never their content. */
  setDocumentState(state: DocumentState): void
  /** The templates of the active database, for the Entry menu. Null: none. The ids come back through onTemplate. */
  setTemplates(items: ContextMenuItem[] | null, enabled: boolean): void
  /** The names of the next undo and redo steps, for the Edit menu (CR-048). */
  setUndoLabels(labels: { undo: string | null; redo: string | null }): void
  onTemplate(cb: (id: string) => void): () => void
  onMenuCommand(cb: (cmd: MenuCommand) => void): () => void
  onLockRequest(cb: (reason: LockReason) => void): () => void
  onOpenFile(cb: (path: string) => void): () => void
  /** Several windows (CR-059). */
  /** The page listens to main now: files to open and tabs to adopt can come. */
  pageReady(): void
  /** The title bar KeeStore draws (CR-061): its colours for the system's window buttons over it (Windows, Linux). */
  titleColors(color: string, symbolColor: string): void
  /** The names of the menus shown in the title bar (Windows, Linux). */
  menuBar(): Promise<string[]>
  /** Opens one of them at a place in the window; resolves when it closes. */
  openMenuBar(index: number, x: number, y: number): Promise<null>
  /** macOS: the window entered or left full screen, where the traffic lights hide. */
  onFullScreen(cb: (full: boolean) => void): () => void
  /** Settings → Minimize after unlocking (CR-060): a database was unlocked from this window's unlock screen. */
  minimizeAfterUnlock(): void
  newWindow(): void
  /** Brings up the window and tab showing this database, if another window shows it. */
  openElsewhere(path: string): Promise<boolean>
  /** Moves a tab to a new window: Open in New Window, or dragged out of the window (`dragged`: where the pointer is). */
  tearOffTab(doc: string, dragged: boolean): void
  /** A tab of another window was dropped on this window's tab bar, at `index`. */
  takeTab(fromWindow: number, doc: string, index: number): void
  onShowTab(cb: (doc: string) => void): () => void
  /** The main process asks this window to let go of a tab: answer with tabReleased (null keeps it). */
  onReleaseTab(cb: (asked: { id: number; doc: string }) => void): () => void
  tabReleased(id: number, tab: TabHandoff | null, remaining: number): void
  /** A tab coming from another window: its database is this window's now. */
  onAdoptTab(cb: (moved: { tab: TabHandoff; index: number | null }) => void): () => void
  /** Settings changed from the main process (for example from the View menu). */
  onSettingsChanged(cb: (settings: Settings) => void): () => void
  /** CR-092: signed in or out, refused, or another name: ask accountState() again. */
  onAccountChanged(cb: () => void): () => void
  onUpdateNotice(cb: (notice: UpdateNotice) => void): () => void
  /** Questions a browser extension's request asks (CR-057 part 4). Answer each with answerBrowser; null cancels. */
  onBrowserQuestion(cb: (asked: { id: number; question: BrowserQuestion }) => void): () => void
  answerBrowser(id: number, answer: unknown): void
  /** Databases a browser request changed: saved, their undo steps dropped. */
  onBrowserChanged(cb: (docs: string[]) => void): () => void
  /** Generated passwords a login was saved with, by the names they were kept under. */
  onBrowserSaved(cb: (ids: string[]) => void): () => void
  /** A browser request asked to lock this database. */
  onBrowserLock(cb: (doc: string) => void): () => void
  getBrowserHosts(): Promise<BrowserHostStatus[]>
  setBrowserHost(id: string, enabled: boolean, extension: BrowserExtension): Promise<BrowserHostStatus[]>
  /** macOS: asks for the permission to type, and shows where it is given. */
  autoTypePermission(): Promise<void>
  /** Brings the KeeStore window to the front. */
  focusWindow(): void
  /** Watches these database files (replacing the previous list) for changes made by other apps or computers. */
  watchFiles(paths: string[]): void
  onFileChanged(cb: (path: string) => void): () => void
  /** Requests from the search panel. Answer each with replyToPanel. */
  onPanelRequest(cb: (request: { id: number; request: PanelRequest }) => void): () => void
  replyToPanel(id: number, reply: PanelReply): void
  /** The panel copied a field of an entry: the window says so, as when it copies one itself. */
  onPanelCopied(cb: (what: 'user' | 'password' | 'url' | 'totp') => void): () => void
  /** Whether the panel's global shortcut could be registered. */
  panelShortcutStatus(): Promise<ShortcutStatus>
  /** Opens the search panel. */
  showPanel(): void
}

/** What the browser question window's page may do (CR-069): show the question it is given, and answer it. */
export interface QuestionApi {
  systemLocale: string
  /** The language chosen in KeeStore. */
  language(): Promise<Settings['language']>
  /** The question to show (another, or the same with a new count of others waiting). */
  onShow(cb: (shown: { key: number; question: import('./engine').BrowserQuestion; more: number }) => void): () => void
  /** Answers the question shown; null: no. */
  answer(key: number, answer: unknown): void
  /** The window's content needs this height. */
  resize(height: number): void
  /** KeeStore's notifications window (the same page): the notices to show, oldest first. */
  onNotices(cb: (notices: { id: number; title: string; body: string }[]) => void): () => void
  dismissNotice(id: number): void
  noticeResize(height: number): void
}

/** What the search panel's page may do: ask the main window, through the main process. */
export interface PanelApi {
  platform: KeeStoreApi['platform']
  systemLocale: string
  getState(): Promise<PanelState | null>
  /** `forWindow`: the entries for the window in front, without a query (CR-030). */
  search(query: string): Promise<{ results: PanelResult[]; error: string | null; forWindow: boolean }>
  /** Copies, opens or shows an entry. Null when done, else why not ('' when there is nothing to say). */
  act(doc: string, id: string, action: string): Promise<string | null>
  /** The entry's current one-time code, while the panel is shown and the setting allows it. */
  totp(doc: string, id: string): Promise<PanelTotp | null>
  /** Auto-types an entry into the application that was in front. Null when done, else why not; the panel is then shown again. */
  autoType(request: PanelTypeRequest): Promise<{ message: string; permission?: true } | null>
  unlock(doc: string, password: string): Promise<string | null>
  touchId(doc: string): Promise<string | null>
  openLast(path: string): Promise<void>
  /** Opens System Settings where KeeStore may be allowed to type (macOS). */
  autoTypePermission(): void
  showContextMenu(items: ContextMenuItem[]): Promise<string | null>
  /** The language chosen in KeeStore. */
  language(): Promise<Settings['language']>
  /** The panel's content needs this height. */
  resize(height: number): void
  hide(): void
  /** The panel was shown: start again from an empty search, or the last one if `keepSearch`; `forBrowser`: to unlock a database for the browser extension. */
  onShown(cb: (o: { keepSearch: boolean; forBrowser?: boolean } | undefined) => void): () => void
  /** The panel was hidden: forget what it showed (the search too, unless `keepSearch`). */
  onHidden(cb: (o: { keepSearch: boolean } | undefined) => void): () => void
  /** Databases were locked, unlocked, opened or closed. */
  onChanged(cb: () => void): () => void
  /** Brings up the main window. */
  showMain(): void
}
