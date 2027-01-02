import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeTheme, Notification, powerMonitor, screen, session, shell, systemPreferences } from 'electron'
import type { MenuItemConstructorOptions, WebContents } from 'electron'
import { readFile, rename, stat, writeFile, mkdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { combinedDocuments, defaultSettings, sanitizeIdList, sanitizeTextSize, TITLE_BAR_HEIGHT, NO_DOCUMENT, sanitizeDocumentState, sanitizeHandoff, sanitizeSession, unlockedDocs, type StartView, LIST_VIEWS, type ListView, type DocumentState, type SessionWindow, type TabHandoff, sanitizeDecisions, sanitizePresets, type ContextMenuItem, type LockReason, type MenuCommand, type Settings, type Theme, isWindowsAgent } from '../shared/api'
import { sanitizeToolbarItems } from '../shared/toolbar'
import { sanitizeSteps, type TypeResult } from '../shared/autotype'
import { isLanguageSetting, setLanguage, t } from '../shared/i18n'
import { DEFAULT_WINDOW, MIN_WINDOW, placeWindow, sanitizeWindowState, type WindowState } from '../shared/windowState'
import { isNativeMessagingHost, runNativeMessagingHost } from './browser/host'
import { AutoType } from './autotype'
import { BrowserRelay } from './browser/relay'
import { BrowserServer } from './browser/server'
import { KEY_LIMIT } from './ssh/key'
import * as ssh from './ssh/keeper'
import { setWindowsAgent } from './ssh/agent'
import type { ClipboardClear } from '../shared/clipboardClear'
import { clearSecret, unchangedSince, writeSecret } from './native/pasteboard'
import { typist } from './native/typist'
import { frontWindowTitle } from './native/windowTitle'
import { NativeLibraryError } from './native/koffi'
import { touchId, touchIdAvailable } from './native/touchId'
import { QuickUnlock } from './quickUnlock'
import { installIconSet, listIconSets, removeIconSet } from './iconSets'
import { ICON_SET_LIMITS } from '../shared/iconSets'
import { addWordList, listWordLists, removeWordList, wordsOf } from './wordLists'
import { cancelSiteIcon, loadSiteIcon } from './siteIconNet'
import { UpdateChecker } from './updateCheck'
import { fetchLatestRelease } from './updateNet'
import { RELEASE_PAGE_PREFIX, UpdateError } from '../shared/updates'
import { browserHosts, refreshBrowserHosts, setBrowserHost } from './browser/install'
import { SearchPanel } from './panel'
import { QuestionWindow } from './questionWindow'
import { NoticeWindow } from './noticeWindow'
import { NoticeThrottle } from './browser/questions'
import { clientKey, EngineHost } from './engine'
import { UsageHistory } from './usage'
import { copyFromVault, registerVaultSecrets } from './vaultSecrets'
import { applyLaunchAtStartup, launchedAtLogin } from './startup'
import type { AutoTypeView, ImportKind } from '../shared/engine'
import { onWayland } from './native/typingX11'
import { PANEL_ARG, sanitizeShortcut } from '../shared/panel'
import { OpenedFiles } from './openedFiles'
import { providerFor, registerProvider } from './storage'
import { registerShare, shareKeyFor, shareProvider } from './share'
import { registerAccount } from './account'
import { isShareLocation } from '../shared/share'
import { isHostedLocation, parseVersion } from '../shared/hosted'
import { clearHosted, hasHostedCopy, hasUnsent, hostedAccount, hostedAccountChanged, hostedFocused, hostedOverview, hostedProvider, hostedSignedOut, hostedTold, loadHosted, registerHosted, versionProvider } from './hosted'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'

// Keep settings in a "KeeStore" folder even when Electron is started on a bare script path.
app.setName('KeeStore')
// Unpackaged builds can use a separate profile (settings, single-instance lock) for automated tests.
const testProfile = !app.isPackaged ? process.env.KEESTORE_USER_DATA : undefined
app.setPath('userData', testProfile || join(app.getPath('appData'), 'KeeStore'))

/** Attachments opened in another application (CR-029): a private temporary folder for this profile, never synced. */
const openedFiles = new OpenedFiles(
  join(tmpdir(), `keestore-open-${createHash('sha256').update(app.getPath('userData')).digest('hex').slice(0, 12)}`),
  (path) => shell.openPath(path)
)

/** Started by a browser as the KeePassXC-Browser native messaging host: relay only, no window. */
const nativeHost = isNativeMessagingHost(process.argv)
if (nativeHost) {
  app.disableHardwareAcceleration()
  app.dock?.hide()
}

const isMac = process.platform === 'darwin'

// A page or helper process that could not start (a sandbox the system refuses, a GPU in a virtual machine) leaves
// the window hidden: it waits for the page. Said in the terminal, where it can be seen.
app.on('render-process-gone', (_e, wc, d) => console.error(`KeeStore: page process gone (${d.reason}, exit code ${d.exitCode}): ${wc.getURL()}`))
app.on('child-process-gone', (_e, d) => console.error(`KeeStore: ${d.type} process gone (${d.reason}, exit code ${d.exitCode})${d.name ? ': ' + d.name : ''}`))

/** The windows' icon on Linux, where an AppImage installs no desktop file to take it from. */
const linuxIcon = process.platform !== 'linux' ? undefined : app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(app.getAppPath(), 'build/icons/512x512.png')
const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL
/** A snapshot's build, after its version in the About window: ".11 (423b8e0)" (set by electron.vite.config.ts). */
const BUILD = typeof __KEESTORE_BUILD__ === 'string' ? __KEESTORE_BUILD__ : ''

const quickUnlock = new QuickUnlock(touchId)
const autoType = new AutoType()
let settings: Settings = { ...defaultSettings }

/** A KeeStore window (CR-059): its tabs show databases the vault engine holds for it. */
interface AppWindow {
  win: BrowserWindow
  /** Its contents, kept: they are gone from `win` once it is closed. */
  wc: WebContents
  /** The name the vault engine knows it by. */
  key: string
  /** Counted from 1 in this session: the first window's databases are doc1, doc2…, the others' wN-doc1… */
  serial: number
  /** The page has loaded and listens: it can be told to open a file or adopt a tab. */
  ready: boolean
  /** Called when the page says it listens: runs what waited for it. */
  markReady: () => void
  /** Files to open, and tabs to adopt, once the page has loaded. */
  queue: (() => void)[]
  /** Its title and tabs, as its page last said (CR-057 part 4: the relay and the panel use the tabs). */
  state: DocumentState
  /** The templates of its active database, and its next undo steps, for the menus. */
  templates: { items: unknown; enabled: boolean } | null
  undoLabels: { undo: string | null; redo: string | null }
  /** The files it watches for changes made elsewhere. */
  watching: Set<string>
}

const windows = new Map<number, AppWindow>()
let lastFocused: AppWindow | null = null
let nextSerial = 1
/** Quitting: the windows closing now stay in the session. */
let quitting = false

const appWindows = (): AppWindow[] => [...windows.values()].filter((w) => !w.win.isDestroyed())

/** The window in front, or the one last in front. */
function current(): AppWindow | null {
  const focused = BrowserWindow.getFocusedWindow()
  const w = appWindows()
  return w.find((a) => a.win === focused) ?? (lastFocused && !lastFocused.win.isDestroyed() ? lastFocused : null) ?? w[0] ?? null
}

/** The window whose page sent a message (its main frame only). */
function senderWindow(e: { sender: WebContents; senderFrame?: Electron.WebFrameMain | null }): AppWindow | null {
  const w = windows.get(e.sender.id)
  if (!w || w.win.isDestroyed() || (e.senderFrame && e.senderFrame !== e.sender.mainFrame)) return null
  return w
}

/** The window showing a database. */
const windowOfDoc = (doc: string): AppWindow | null => appWindows().find((w) => w.state.tabs.some((t) => t.id === doc)) ?? null

/** Every window's tabs, the window in front's first. */
function documents(): DocumentState {
  const front = current()
  return combinedDocuments([...(front ? [front] : []), ...appWindows().filter((w) => w !== front)].map((w) => w.state))
}

const parentOf = (e: { sender: WebContents }): BrowserWindow | undefined => BrowserWindow.fromWebContents(e.sender) ?? undefined

/** The compact search panel (CR-020). The main window's page answers its questions. */
/** The vault engine (CR-057): a hidden, sandboxed page that will hold the unlocked databases. */
const engine = new EngineHost({ devUrl: isDev ? process.env.ELECTRON_RENDERER_URL : undefined, devTools: isDev })

const panel = new SearchPanel({
  isMac,
  isDev,
  wayland: () => process.platform === 'linux' && onWayland(),
  locale: () => systemLocale(),
  settings: () => settings,
  mainPage: (doc) => {
    const w = doc === null ? current() : windowOfDoc(doc)
    return w && w.ready && !w.win.isDestroyed() ? w.win : null
  },
  showMain: (doc) => {
    const w = doc ? windowOfDoc(doc) : current()
    if (w) focusWindow(w)
    else if (!appWindows().length) createWindow()
  },
  openRecent: (path) => openRecent(path),
  documents: () => documents(),
  vault: (request) => engine.request(request),
  copy: (doc, entry, field) => copyFromVault({ ask: (request) => engine.request(request), copySecret, copyText }, doc, entry, field),
  used: (entry) => void usage.note([entry]),
  copied: (what, doc) => (windowOfDoc(doc) ?? current())?.wc.send('panel:copied', what),
  touchIdReady: (doc) => settings.touchId && quickUnlock.has(doc),
  openExternal: (url) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  },
  steps: async (doc, entry, sequence, window) => {
    const r = await engine.request({ action: 'autoType', doc, entry, sequence, window })
    if (!r.ok) return { error: t('panel.gone') }
    const typed = r.value as AutoTypeView
    return 'off' in typed ? { error: t('autotype.off') } : { steps: typed.steps }
  },
  type: (window, leaving, steps) => autoType.run(() => typist(window, leaving), steps).catch((e) => (e instanceof NativeLibraryError ? 'library' : Promise.reject(e))),
  autoTypePermission: () => void askAutoTypePermission(),
  windowTitle: () => frontWindowTitle(() => BrowserWindow.getAllWindows().map((w) => w.getNativeWindowHandle().readUInt32LE()))
})

/**
 * The window may only read or write database files that the user picked in a dialog,
 * opened from the OS, or that are in the recent-files list. This keeps a compromised
 * renderer from reading arbitrary files.
 */
const allowedPaths = new Set<string>()
/** Key files the user picked in a dialog during this session: only these may be remembered. */
const chosenKeyFiles = new Set<string>()
/** Databases watched for changes made elsewhere: location → stop watching. */
const watched = new Map<string, () => void>()

// ---------------------------------------------------------------- settings

/** The entries used last (CR-096). */
const usage = new UsageHistory({
  file: () => join(app.getPath('userData'), 'used-entries.json'),
  on: () => settings.rememberUsed,
  changed: (list) => broadcast('used:changed', list)
})

const isListView = (v: unknown): v is ListView => LIST_VIEWS.some((l) => l === v)
const isStartView = (v: unknown): v is StartView => v === 'overview' || v === 'group' || v === 'root'

const settingsPath = (): string => join(app.getPath('userData'), 'settings.json')

const isTheme = (v: unknown): v is Theme => v === 'system' || v === 'light' || v === 'dark'

/** The language the user put first in the system's settings. */
const systemLocale = (): string => app.getPreferredSystemLanguages()[0] ?? app.getLocale()

async function loadSettings(): Promise<void> {
  try {
    const raw = JSON.parse(await readFile(settingsPath(), 'utf8'))
    settings = { ...defaultSettings, ...raw }
    if (!settings.keyFiles || typeof settings.keyFiles !== 'object') settings.keyFiles = {}
    if (!settings.recentSearches || typeof settings.recentSearches !== 'object') settings.recentSearches = {}
    settings.generatorPresets = sanitizePresets(settings.generatorPresets)
    settings.browserDecisions = sanitizeDecisions(settings.browserDecisions)
    settings.windowState = sanitizeWindowState(settings.windowState)
    settings.session = sanitizeSession(settings.session, sanitizeWindowState)
    if (!isTheme(settings.theme)) settings.theme = defaultSettings.theme
    if (!isLanguageSetting(settings.language)) settings.language = defaultSettings.language
    settings.reopenLast = settings.reopenLast === true
    if (!isStartView(settings.startView)) settings.startView = defaultSettings.startView
    if (!isListView(settings.listView)) settings.listView = defaultSettings.listView
    settings.rememberUsed = settings.rememberUsed !== false
    settings.alwaysShowTabBar = settings.alwaysShowTabBar === true
    // CR-060: off unless on, or on unless off, as their defaults.
    for (const key of ['launchAtStartup', 'launchMinimized', 'minimizeAfterUnlock', 'hideAfterCopy', 'newEntryPassword', 'newEntryGroupIcon', 'browserExpired', 'browserAutoAllow', 'systemNotifications'] as const) settings[key] = settings[key] === true
    for (const key of ['confirmTrash', 'hideTotp', 'browserAllDatabases'] as const) settings[key] = settings[key] !== false
    settings.textSize = sanitizeTextSize(settings.textSize)
    settings.panelTotp = settings.panelTotp !== false
    settings.panelKeepSearch = settings.panelKeepSearch === true
    settings.confirmOpenFile = settings.confirmOpenFile !== false
    settings.matchWindowTitles = settings.matchWindowTitles === true
    settings.shareNoticeSeen = settings.shareNoticeSeen === true
    settings.shareKeyInLink = settings.shareKeyInLink === true
    settings.goneSharesSeen = sanitizeIdList(settings.goneSharesSeen)
    if (typeof settings.updateCheck !== 'boolean') settings.updateCheck = null
    if (!Number.isFinite(settings.updateCheckedAt) || settings.updateCheckedAt < 0) settings.updateCheckedAt = 0
    if (typeof settings.updateSkipped !== 'string' || settings.updateSkipped.length > 64) settings.updateSkipped = ''
    if (settings.autoSave !== 'change') settings.autoSave = 'off'
    if (settings.inspectorPosition !== 'bottom') settings.inspectorPosition = 'right'
    settings.toolbarItems = sanitizeToolbarItems(settings.toolbarItems)
    settings.sshAgent = settings.sshAgent === true
    if (!isWindowsAgent(settings.sshWindowsAgent)) settings.sshWindowsAgent = defaultSettings.sshWindowsAgent
    settings.touchId = settings.touchId === true
    settings.clipboardClearOnQuit = settings.clipboardClearOnQuit !== false
    settings.clipboardThisMacOnly = settings.clipboardThisMacOnly !== false
    settings.panelShortcut = settings.panelShortcut === null || settings.panelShortcut === undefined ? null : sanitizeShortcut(settings.panelShortcut)
  } catch {
    settings = { ...defaultSettings }
  }
  nativeTheme.themeSource = settings.theme
  setLanguage(settings.language, systemLocale())
  settings.recentFiles.forEach((p) => allowedPaths.add(p))
  setWindowsAgent(settings.sshWindowsAgent)
}

let settingsWrite: Promise<void> = Promise.resolve()
let pendingSettingsWrites = 0

/** Saves the settings. Writes run one at a time, each to a temporary file first, so the file is always complete. */
function saveSettings(): Promise<void> {
  const write = async (): Promise<void> => {
    const tmp = `${settingsPath()}.tmp`
    await mkdir(dirname(settingsPath()), { recursive: true })
    await writeFile(tmp, JSON.stringify(settings, null, 2), { encoding: 'utf8', flush: true })
    await rename(tmp, settingsPath())
  }
  pendingSettingsWrites++
  settingsWrite = settingsWrite
    .catch(() => undefined)
    .then(write)
    .finally(() => pendingSettingsWrites--)
  return settingsWrite
}

/** The yes-or-no settings of CR-060. */
const BOOLEANS_060 = [
  'launchAtStartup',
  'launchMinimized',
  'minimizeAfterUnlock',
  'hideAfterCopy',
  'confirmTrash',
  'newEntryPassword',
  'newEntryGroupIcon',
  'hideTotp',
  'browserExpired',
  'browserAllDatabases',
  'browserAutoAllow',
  'systemNotifications'
] as const

function sanitizeSettings(patch: Partial<Settings>): Partial<Settings> {
  const out: Partial<Settings> = {}
  if (isTheme(patch.theme)) out.theme = patch.theme
  if (isLanguageSetting(patch.language)) out.language = patch.language
  if (patch.toolbarPosition === 'top' || patch.toolbarPosition === 'bottom') out.toolbarPosition = patch.toolbarPosition
  if (patch.inspectorPosition === 'right' || patch.inspectorPosition === 'bottom') out.inspectorPosition = patch.inspectorPosition
  if (patch.toolbarStyle === 'icons-text' || patch.toolbarStyle === 'icons' || patch.toolbarStyle === 'hidden') out.toolbarStyle = patch.toolbarStyle
  if (patch.toolbarItems !== undefined) out.toolbarItems = sanitizeToolbarItems(patch.toolbarItems)
  if (typeof patch.showInspector === 'boolean') out.showInspector = patch.showInspector
  if (typeof patch.alwaysShowTabBar === 'boolean') out.alwaysShowTabBar = patch.alwaysShowTabBar
  for (const key of BOOLEANS_060) if (typeof patch[key] === 'boolean') out[key] = patch[key]
  if (patch.textSize !== undefined) out.textSize = sanitizeTextSize(patch.textSize)
  if (typeof patch.reopenLast === 'boolean') out.reopenLast = patch.reopenLast
  if (isStartView(patch.startView)) out.startView = patch.startView
  if (isListView(patch.listView)) out.listView = patch.listView
  if (typeof patch.rememberUsed === 'boolean') out.rememberUsed = patch.rememberUsed
  if (typeof patch.panelTotp === 'boolean') out.panelTotp = patch.panelTotp
  if (typeof patch.panelKeepSearch === 'boolean') out.panelKeepSearch = patch.panelKeepSearch
  if (typeof patch.confirmOpenFile === 'boolean') out.confirmOpenFile = patch.confirmOpenFile
  if (typeof patch.matchWindowTitles === 'boolean') out.matchWindowTitles = patch.matchWindowTitles
  if (typeof patch.updateCheck === 'boolean') out.updateCheck = patch.updateCheck
  if (typeof patch.shareNoticeSeen === 'boolean') out.shareNoticeSeen = patch.shareNoticeSeen
  if (typeof patch.shareKeyInLink === 'boolean') out.shareKeyInLink = patch.shareKeyInLink
  if (Array.isArray(patch.goneSharesSeen)) out.goneSharesSeen = sanitizeIdList(patch.goneSharesSeen)
  if (patch.autoSave === 'off' || patch.autoSave === 'change') out.autoSave = patch.autoSave
  if (typeof patch.lockOnSleep === 'boolean') out.lockOnSleep = patch.lockOnSleep
  if (Number.isFinite(patch.clipboardClearSeconds)) out.clipboardClearSeconds = Math.max(0, Math.min(600, Math.round(patch.clipboardClearSeconds!)))
  if (typeof patch.clipboardClearOnQuit === 'boolean') out.clipboardClearOnQuit = patch.clipboardClearOnQuit
  if (typeof patch.clipboardThisMacOnly === 'boolean') out.clipboardThisMacOnly = patch.clipboardThisMacOnly
  if (typeof patch.browserIntegration === 'boolean') out.browserIntegration = patch.browserIntegration
  if (typeof patch.touchId === 'boolean') out.touchId = patch.touchId
  if (typeof patch.sshAgent === 'boolean') out.sshAgent = patch.sshAgent
  if (isWindowsAgent(patch.sshWindowsAgent)) out.sshWindowsAgent = patch.sshWindowsAgent
  if (typeof patch.rememberKeyFiles === 'boolean') out.rememberKeyFiles = patch.rememberKeyFiles
  if (patch.recentSearches && typeof patch.recentSearches === 'object' && !Array.isArray(patch.recentSearches)) {
    const clean: Record<string, string[]> = {}
    for (const [db, list] of Object.entries(patch.recentSearches).slice(0, 100)) {
      if (!Array.isArray(list) || db.length > 4096) continue
      const queries = list.filter((q): q is string => typeof q === 'string' && !!q.trim() && q.length <= 1000).slice(0, 20)
      if (queries.length) clean[db] = queries
    }
    out.recentSearches = clean
  }
  if (Array.isArray(patch.generatorPresets)) out.generatorPresets = sanitizePresets(patch.generatorPresets)
  if (patch.browserDecisions) out.browserDecisions = sanitizeDecisions(patch.browserDecisions)
  if (typeof patch.generatorStartPreset === 'string' && patch.generatorStartPreset.length <= 64) out.generatorStartPreset = patch.generatorStartPreset
  if (patch.panelShortcut === null) out.panelShortcut = null
  else if (patch.panelShortcut !== undefined) {
    const shortcut = sanitizeShortcut(patch.panelShortcut)
    if (shortcut !== null) out.panelShortcut = shortcut
  }
  if (Number.isFinite(patch.lockAfterIdleMinutes)) out.lockAfterIdleMinutes = Math.max(0, Math.min(1440, Math.round(patch.lockAfterIdleMinutes!)))
  return out
}

/** Applies a settings change, saves it, and refreshes the menu checkmarks. */
async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const agentBefore = settings.sshWindowsAgent
  const startupBefore = settings.launchAtStartup
  const usedBefore = settings.rememberUsed
  const textSizeBefore = settings.textSize
  const updateCheckBefore = settings.updateCheck === true
  settings = { ...settings, ...sanitizeSettings(patch ?? {}) }
  // Also switches menus, dialogs and the title bar, and the window's prefers-color-scheme.
  // Another agent on Windows: the keys leave the old one, as when the feature is turned off.
  // Each key remembers the agents it was given to, so the new choice can apply at once.
  if (!settings.sshAgent || settings.sshWindowsAgent !== agentBefore) void ssh.releaseAll()
  setWindowsAgent(settings.sshWindowsAgent)
  if (!settings.touchId) quickUnlock.forgetAll()
  // Turned off: what was remembered goes too.
  if (!settings.rememberUsed && usedBefore) void usage.clear()
  nativeTheme.themeSource = settings.theme
  setLanguage(settings.language, systemLocale())
  if (settings.textSize !== textSizeBefore) for (const w of appWindows()) applyTextSize(w)
  if (settings.launchAtStartup !== startupBefore) {
    await applyLaunchAtStartup(settings.launchAtStartup).catch((err: unknown) => {
      // Not registered: the checkbox says so.
      console.error('Launch at startup:', err)
      settings.launchAtStartup = startupBefore
    })
  }
  await saveSettings()
  panel.applyShortcut()
  buildMenu()
  applyBrowserIntegration()
  updates.settingsChanged(updateCheckBefore)
  return settings
}

/** Why a check failed, in the user's words. */
function updateErrorText(err: unknown): string {
  if (!(err instanceof UpdateError)) return err instanceof Error ? err.message : String(err)
  switch (err.code) {
    case 'timeout':
      return t('update.error.timeout')
    case 'status':
      return t('update.error.status', { status: err.message })
    case 'network':
      return t('update.error.network', { error: err.message })
    case 'tooLarge':
    case 'unreadable':
    case 'noVersion':
    case 'badPage':
    case 'redirect':
      return t('update.error.answer')
  }
}

/** Update check (CR-022): the only request besides Load from URL, made only when asked or allowed. */
const updates = new UpdateChecker({
  version: app.getVersion(),
  settings: () => settings,
  save: (patch) => {
    settings = { ...settings, ...patch }
    void saveSettings()
    if ('updateCheck' in patch) broadcast('settings:changed', settings)
  },
  fetch: fetchLatestRelease,
  notify: (notice) => send('update:notice', notice),
  describe: updateErrorText
})

/** A settings change made from the menu: the window has to hear about it. */
function updateSettingsFromMenu(patch: Partial<Settings>): void {
  void updateSettings(patch).then((s) => broadcast('settings:changed', s))
}

function addRecent(path: string): void {
  allowedPaths.add(path)
  if (settings.recentFiles[0] !== path) {
    settings.recentFiles = [path, ...settings.recentFiles.filter((p) => p !== path)].slice(0, 10)
    buildMenu()
    broadcast('settings:changed', settings)
  }
  if (!isHostedLocation(path) && (isMac || process.platform === 'win32')) app.addRecentDocument(path)
  void saveSettings()
}

// ---------------------------------------------------------------- windows (CR-059)

/** Where a window is, as it is saved. Null in full screen, or minimized on macOS: what came before is kept. */
function boundsOf(w: BrowserWindow, old: WindowState | null): WindowState | null {
  if (w.isDestroyed() || w.isFullScreen() || (isMac && w.isMinimized())) return null
  // On macOS a zoomed window is an ordinary size.
  const { x, y, width, height } = isMac ? w.getBounds() : w.getNormalBounds()
  const maximized = !isMac && (w.isMinimized() ? (old?.maximized ?? false) : w.isMaximized())
  return { x, y, width, height, maximized }
}

/** The last bounds of each window, kept while it is in full screen. */
const lastBounds = new WeakMap<AppWindow, WindowState>()

/** The windows and the databases each holds, the active one last. */
function sessionNow(): SessionWindow[] {
  return appWindows()
    .sort((a, b) => a.serial - b.serial)
    .flatMap((w): SessionWindow[] => {
      const state = boundsOf(w.win, lastBounds.get(w) ?? null) ?? lastBounds.get(w)
      if (!state) return []
      const tabs = w.state.tabs.filter((t) => t.path)
      const active = tabs.find((t) => t.id === w.state.active)
      return [{ state, files: [...tabs.filter((t) => t !== active), ...(active ? [active] : [])].map((t) => t.path!) }]
    })
}

/** Remembers where the windows are and what they hold, for the next start. */
function saveWindowState(): void {
  clearTimeout(windowStateTimer)
  const front = current()
  const bounds = front ? (boundsOf(front.win, settings.windowState) ?? lastBounds.get(front) ?? null) : null
  const session = sessionNow()
  const windowState = bounds ?? settings.windowState
  if (JSON.stringify(windowState) === JSON.stringify(settings.windowState) && JSON.stringify(session) === JSON.stringify(settings.session)) return
  settings.windowState = windowState
  settings.session = session
  void saveSettings().catch(() => undefined)
}

let windowStateTimer: NodeJS.Timeout | undefined

/** Moving and resizing send many events: save once they stop. */
function windowChanged(w: AppWindow): void {
  const b = boundsOf(w.win, lastBounds.get(w) ?? null)
  if (b) lastBounds.set(w, b)
  clearTimeout(windowStateTimer)
  windowStateTimer = setTimeout(saveWindowState, 500)
}

/** Where a new window goes: as saved, where a tab was dropped, or a little below the window it came from. */
function placeNew(o: { bounds?: WindowState | null; at?: { x: number; y: number }; near?: BrowserWindow }): (WindowState & { fixed?: true }) | null {
  const primary = screen.getPrimaryDisplay()
  const areas = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea)
  const size = o.near && !o.near.isDestroyed() ? o.near.getBounds() : (settings.windowState ?? DEFAULT_WINDOW)
  if (o.at) {
    const r = placeWindow({ x: Math.round(o.at.x - size.width / 2), y: Math.round(o.at.y - 16), width: size.width, height: size.height }, areas)
    return { ...r, maximized: false }
  }
  if (o.near && !o.near.isDestroyed()) {
    const b = o.near.getBounds()
    return { ...placeWindow({ x: b.x + 28, y: b.y + 28, width: b.width, height: b.height }, areas), maximized: false }
  }
  const saved = o.bounds ?? settings.windowState
  return saved ? { ...placeWindow(saved, areas), maximized: saved.maximized } : null
}

/** Runs `then` once the window's page has loaded. */
function whenReady(w: AppWindow, then: () => void): void {
  if (w.ready) then()
  else w.queue.push(then)
}

function createWindow(o: { bounds?: WindowState | null; at?: { x: number; y: number }; near?: BrowserWindow; files?: string[]; minimized?: boolean } = {}): AppWindow {
  const placed = placeNew(o)
  const serial = nextSerial++
  const win = new BrowserWindow({
    ...(placed ? { x: placed.x, y: placed.y, width: placed.width, height: placed.height } : DEFAULT_WINDOW),
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    show: false,
    title: 'KeeStore',
    ...(linuxIcon ? { icon: linuxIcon } : {}),
    backgroundColor: '#00000000',
    // The title bar is KeeStore's (CR-061): the inspector button in its corner, and on Windows and Linux the menus.
    // The system keeps its own window buttons: macOS's traffic lights, and the others' drawn over it.
    titleBarStyle: 'hidden',
    ...(isMac ? {} : { titleBarOverlay: { color: '#f3f3f3', symbolColor: '#1d1d1f', height: TITLE_BAR_HEIGHT.other } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: isDev,
      additionalArguments: [`--keestore-locale=${systemLocale()}`, `--keestore-version=${app.getVersion()}${BUILD}`, `--keestore-window=${serial}`]
    }
  })
  const w: AppWindow = {
    win,
    wc: win.webContents,
    key: clientKey(win.webContents),
    serial,
    ready: false,
    markReady: () => undefined,
    queue: [],
    state: NO_DOCUMENT,
    templates: null,
    undoLabels: { undo: null, redo: null },
    watching: new Set()
  }
  windows.set(win.webContents.id, w)
  lastFocused = w
  if (placed) lastBounds.set(w, placed)

  // On Windows the size given above is scaled for the primary screen: set it again where the window is.
  if (placed) win.setBounds(placed)
  // The Window menu lists its databases instead (CR-059).
  if (isMac) win.excludedFromShownWindowsMenu = true
  let revealed = false
  const reveal = (): void => {
    if (revealed || win.isDestroyed()) return
    revealed = true
    if (placed?.maximized && !isMac) win.maximize()
    // Launch minimized (CR-060). macOS: not shown, KeeStore stays in the Dock until clicked.
    if (!o.minimized) win.show()
    else if (!isMac) win.minimize()
    for (const event of ['resize', 'move', 'maximize', 'unmaximize'] as const) win.on(event as 'resize', () => windowChanged(w))
  }
  win.once('ready-to-show', reveal)
  // Under Wayland a hidden window may never be told it is ready (seen with npm run dev): shown once its page is loaded.
  win.webContents.once('did-finish-load', () => setTimeout(reveal, 500))
  // macOS hides its traffic lights in full screen: the title bar gives back their room.
  for (const [event, full] of [['enter-full-screen', true], ['leave-full-screen', false]] as const) win.on(event as 'enter-full-screen', () => w.wc.send('window:full-screen', full))
  win.on('focus', () => {
    lastFocused = w
    void checkClipboard()
    // The menus show the undo steps and templates of the window in front.
    buildMenu()
  })
  // The window title follows the open database (set over IPC), not the page's <title>.
  win.on('page-title-updated', (e) => e.preventDefault())

  // Never navigate away from the app or open new windows inside it.
  w.wc.on('will-navigate', (e) => e.preventDefault())
  w.wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  win.on('close', (e) => {
    saveWindowState()
    if (!w.state.edited) return
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: [t('cancel'), t('discardChanges')],
      defaultId: 0,
      cancelId: 0,
      message: t('main.unsaved'),
      detail: t('main.unsavedDetail')
    })
    if (choice === 0) {
      e.preventDefault()
      quitting = false
    }
  })
  win.on('closed', () => {
    windows.delete(w.wc.id)
    if (lastFocused === w) lastFocused = null
    windowGone(w)
    if (!quitting) saveWindowState()
    if (appWindows().length) return buildMenu()
    // The last window: a hidden panel would keep the application running on Windows and Linux.
    panel.destroy()
    // So would the engine; its databases close with the windows, as before it.
    engine.destroy()
    cancelSiteIcon()
    void ssh.releaseAll()
    quickUnlock.forgetAll()
    browserRelay.forget()
    buildMenu()
  })
  // A reloaded page has forgotten its databases and the questions it was answering.
  const pageGone = (): void => {
    w.ready = false
    windowGone(w)
    panel.pageGone()
  }
  // Not the first load: the page had nothing yet, but a tab moved to this new window may already be its own in the
  // engine (moveTab), and the engine could get this after the transfer. It locked that database: the window stayed empty.
  let loaded = false
  w.wc.on('did-start-loading', () => {
    if (loaded) pageGone()
  })
  w.wc.on('render-process-gone', pageGone)

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))

  // Ready once the page listens (it says so): a message sent at load could come before its listeners.
  w.markReady = () => {
    w.ready = true
    loaded = true
    applyTextSize(w)
    if (panelWanted) {
      panelWanted = false
      panel.show()
    }
    for (const then of w.queue.splice(0)) then()
  }
  for (const path of o.files ?? []) openPath(path, w)
  buildMenu()
  return w
}

/** A window's page is gone (closed, reloaded, crashed): its databases lock, and what they lent goes back. */
function windowGone(w: AppWindow): void {
  const docs = w.state.tabs.map((t) => t.id)
  w.state = NO_DOCUMENT
  engine.reset(w.key)
  for (const doc of docs) {
    void ssh.release(doc)
    quickUnlock.forget(doc)
  }
  failBrowserRequests(w)
  watchFor(w, [])
  browserStateChanged()
  panel.changed()
}

/** Started with PANEL_ARG: the panel comes up once the main window's page can answer it. */
let panelWanted = false

/** To the window in front: menu commands and what they answer. */
function send(channel: string, value: unknown): void {
  current()?.wc.send(channel, value)
}

/** To every window: settings, locking. */
function broadcast(channel: string, value: unknown): void {
  for (const w of appWindows()) w.wc.send(channel, value)
}

/**
 * Opens a database file: in the window showing it already (its tab comes to the front), else in `into` or the window
 * in front, else in a new window.
 */
function openPath(path: string, into?: AppWindow | null): void {
  allowedPaths.add(path)
  const holder = appWindows().find((w) => w.state.tabs.some((t) => t.path === path))
  if (holder) {
    const tab = holder.state.tabs.find((t) => t.path === path)!
    focusWindow(holder)
    return whenReady(holder, () => holder.wc.send('tab:show', tab.id))
  }
  const w = into ?? current()
  if (!w) {
    createWindow({ files: [path] })
    return
  }
  whenReady(w, () => w.wc.send('app:open-file', path))
}

/** Opens a file now, or once a window's page has loaded. */
function openWhenReady(path: string): void {
  if (app.isReady() || appWindows().length) openPath(path)
  else pendingOpenPaths.push(path)
}

/** Files to open before the app is ready (macOS: a file opened from the Finder starts KeeStore). */
const pendingOpenPaths: string[] = []

const exists = async (path: string): Promise<boolean> => {
  if (isHostedLocation(path)) return hasHostedCopy(path)
  const found = stat(path).then((s) => s.isFile(), () => false)
  // A network drive that doesn't answer must not hold up the launch.
  const giveUp = new Promise<boolean>((resolve) => setTimeout(resolve, 1500, false))
  return Promise.race([found, giveUp])
}

/** The windows of the last session, with their databases still there, if the user wants them back at launch. */
async function lastSession(): Promise<SessionWindow[]> {
  if (!settings.reopenLast) return []
  const session = settings.session.length ? settings.session : settings.recentFiles[0] ? [{ state: settings.windowState!, files: [settings.recentFiles[0]] }] : []
  const checked = await Promise.all(session.map(async (w) => ({ state: w.state, files: (await Promise.all(w.files.map(async (f) => ((await exists(f)) ? [f] : [])))).flat() })))
  return checked.filter((w, i) => i === 0 || w.files.length > 0)
}

function requestLock(reason: LockReason): void {
  for (const w of appWindows()) if (w.state.open) w.wc.send('app:lock', reason)
}

// ---------------------------------------------------------------- menu

/** File > Open Recent: the same list as the start screen. */
function recentMenu(): MenuItemConstructorOptions {
  const files = settings.recentFiles
  const label = (path: string): string => {
    const nameOf = (p: string): string => providerFor(p).name(p)
    const name = nameOf(path)
    // Two databases with the same name: show their folders too, or their account.
    const twin = files.some((p) => p !== path && nameOf(p) === name)
    return (twin ? `${name} — ${isHostedLocation(path) ? hostedAccount(path) : dirname(path)}` : name).replaceAll('&', '&&')
  }
  return {
    label: t('menu.openRecent'),
    enabled: files.length > 0,
    submenu: [
      ...files.map((path): MenuItemConstructorOptions => ({ label: label(path), toolTip: isHostedLocation(path) ? hostedAccount(path) : path, click: () => openRecent(path) })),
      { type: 'separator' },
      { label: t('menu.clear'), click: clearRecent }
    ]
  }
}

function openRecent(path: string): void {
  // macOS: the app keeps running without a window; one opens for it.
  openPath(path)
}

/** Whether a window has this database in a tab. */
const isOpen = (location: string): boolean => appWindows().some((w) => w.state.tabs.some((tab) => tab.path === location))

function clearRecent(): void {
  // A hosted database with changes to send stays in the list: its copy stays too (CR-100).
  settings.recentFiles = settings.recentFiles.filter((p) => isHostedLocation(p) && hasUnsent(p))
  app.clearRecentDocuments()
  // The copies of hosted databases go with the list (CR-100), but for those open, or with changes to send.
  void clearHosted(isOpen)
  void saveSettings()
  buildMenu()
  broadcast('settings:changed', settings)
}

/** The templates of the front window's active database, as it sent them. */
function templateItems(): MenuItemConstructorOptions[] {
  const w = current()
  const templates = w?.templates
  return templates ? [{ label: t('menu.addTemplate'), enabled: templates.enabled, submenu: contextTemplate(templates.items, (id) => w.wc.send('menu:template', id), 1) }] : []
}

function buildMenu(): void {
  const undoLabels = current()?.undoLabels ?? { undo: null, redo: null }
  const hosted = hostedOverview().offered
  const cmd = (id: MenuCommand, label: string, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => send('menu:command', id)
  })

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              cmd('about', t('menu.about', { app: app.name })),
              cmd('check-updates', t('menu.checkUpdates')),
              { type: 'separator' },
              cmd('preferences', t('settingsMore'), 'Cmd+,'),
              { type: 'separator' },
              { role: 'hide', label: t('menu.hide', { app: app.name }) },
              { role: 'hideOthers', label: t('menu.hideOthers') },
              { role: 'unhide', label: t('menu.unhide') },
              { type: 'separator' },
              { role: 'quit', label: t('menu.quit', { app: app.name }) }
            ]
          } as MenuItemConstructorOptions
        ]
      : []),
    {
      label: t('menu.file'),
      submenu: [
        // Several windows (CR-059). CmdOrCtrl+Shift+N is New Database's. On macOS, Option+Shift+N types a character
        // (˜ on a US keyboard) that a shortcut would take from every field, passwords included: none there.
        {
          label: t('menu.newWindow'),
          ...(isMac ? {} : { accelerator: 'Alt+Shift+N' }),
          click: () => createWindow(current() ? { near: current()!.win } : {})
        },
        { type: 'separator' },
        cmd('new-database', t('menu.newDatabase'), 'CmdOrCtrl+Shift+N'),
        cmd('open-database', t('menu.openDatabase'), 'CmdOrCtrl+O'),
        // Shown once the service said it has hosted databases (CR-100); the dialogs say what stops them.
        ...(hosted ? [cmd('open-hosted', t('menu.openHosted'))] : []),
        cmd('open-shared-link', t('menu.openSharedLink')),
        recentMenu(),
        { type: 'separator' },
        cmd('save', t('save'), 'CmdOrCtrl+S'),
        cmd('save-as', t('menu.saveAs'), 'CmdOrCtrl+Shift+S'),
        ...(hosted ? [cmd('copy-to-account', t('menu.copyToAccount'))] : []),
        { type: 'separator' },
        {
          label: t('menu.import'),
          submenu: [
            cmd('import-csv', t('menu.importCsv')),
            cmd('import-browser', t('menu.importBrowser')),
            { type: 'separator' },
            cmd('import-keepass-xml', t('menu.importKeePassXml')),
            cmd('import-kdb', t('menu.importKdb')),
            cmd('import-kdbx', t('menu.importKdbx')),
            { type: 'separator' },
            cmd('import-1pux', t('menu.import1pux')),
            cmd('import-opvault', t('menu.importOpvault')),
            cmd('import-bitwarden', t('menu.importBitwarden')),
            cmd('import-proton', t('menu.importProton')),
            { type: 'separator' },
            cmd('import-passkey-files', t('menu.importPasskeyFiles'))
          ]
        },
        {
          label: t('menu.exportMenu'),
          submenu: [
            cmd('export-csv', t('menu.exportCsv')),
            cmd('export-xml2', t('menu.exportXml2')),
            cmd('export-xml1', t('menu.exportXml1')),
            { type: 'separator' },
            cmd('export-group', t('menu.exportGroup'))
          ]
        },
        { type: 'separator' },
        cmd('database-settings', t('menu.databaseSettings'), 'CmdOrCtrl+Shift+,'),
        { type: 'separator' },
        cmd('lock', t('menu.lock'), 'CmdOrCtrl+L'),
        cmd('close-database', t('menu.close'), 'CmdOrCtrl+W'),
        ...(isMac ? [] : ([{ type: 'separator' }, cmd('preferences', t('settingsMore'), 'Ctrl+,'), { type: 'separator' }, { role: 'quit', label: process.platform === 'win32' ? t('menu.exit') : t('menu.quit', { app: app.name }) }] as MenuItemConstructorOptions[]))
      ]
    },
    {
      label: t('menu.edit'),
      submenu: [
        // Commands, not the system's roles: the window undoes the text being typed, or else a change to the database (CR-048).
        cmd('undo', undoLabels.undo ? t('menu.undoStep', { step: undoLabels.undo }) : t('menu.undo'), 'CmdOrCtrl+Z'),
        cmd('redo', undoLabels.redo ? t('menu.redoStep', { step: undoLabels.redo }) : t('menu.redo'), isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y'),
        { type: 'separator' },
        { role: 'cut', label: t('menu.cut') },
        { role: 'copy', label: t('copy') },
        { role: 'paste', label: t('menu.paste') },
        { role: 'selectAll', label: t('menu.selectAll') },
        { type: 'separator' },
        cmd('find', t('menu.find'), 'CmdOrCtrl+F')
      ]
    },
    {
      label: t('menu.entry'),
      submenu: [
        cmd('add-entry', t('menu.addEntry'), 'CmdOrCtrl+N'),
        ...templateItems(),
        cmd('add-group', t('menu.addGroup'), 'CmdOrCtrl+Alt+N'),
        cmd('edit', t('edit'), 'CmdOrCtrl+E'),
        cmd('duplicate', t('menu.duplicate'), 'CmdOrCtrl+D'),
        cmd('group-up', t('menu.groupUp'), 'CmdOrCtrl+Alt+Up'),
        cmd('group-down', t('menu.groupDown'), 'CmdOrCtrl+Alt+Down'),
        cmd('delete', t('delete'), isMac ? 'Cmd+Backspace' : t('delete')),
        { type: 'separator' },
        // ⌘C / Ctrl+C in the entry list copies the password,
        // so copying the item itself gets its own shortcut. ⌘V / Ctrl+V pastes when the list or tree has focus.
        cmd('copy-item', t('menu.copyItem'), 'CmdOrCtrl+Alt+C'),
        cmd('paste-item', t('menu.pasteItem')),
        { type: 'separator' },
        cmd('copy-username', t('menu.copyUsername'), 'CmdOrCtrl+B'),
        cmd('copy-password', t('menu.copyPassword'), 'CmdOrCtrl+Shift+C'),
        cmd('copy-totp', t('menu.copyTotp'), 'CmdOrCtrl+T'),
        cmd('copy-url', t('menu.copyUrl'), 'CmdOrCtrl+U'),
        cmd('auto-type', t('menu.autoType'), 'CmdOrCtrl+Shift+V'),
        { type: 'separator' },
        cmd('share', t('menu.share')),
        cmd('import-passkey', t('menu.importPasskey')),
        cmd('password-generator', t('menu.generator'), 'CmdOrCtrl+G')
      ]
    },
    {
      label: t('menu.view'),
      submenu: [
        cmd('toggle-inspector', t('menu.toggleInspector'), 'CmdOrCtrl+I'),
        ...(
          [
            ['right', t('menu.inspectorRight')],
            ['bottom', t('menu.inspectorBottom')]
          ] as const
        ).map(
          ([position, label]): MenuItemConstructorOptions => ({
            label,
            type: 'radio',
            checked: settings.inspectorPosition === position,
            click: () => updateSettingsFromMenu({ inspectorPosition: position })
          })
        ),
        { type: 'separator' },
        {
          label: t('menu.toolbar'),
          submenu: [
            cmd('customize-toolbar', t('menu.customizeToolbar')),
            { type: 'separator' },
            ...(
              [
                ['icons-text', t('menu.iconText')],
                ['icons', t('menu.iconOnly')],
                ['hidden', t('menu.hideToolbar')]
              ] as const
            ).map(
              ([style, label]): MenuItemConstructorOptions => ({
                label,
                type: 'radio',
                checked: settings.toolbarStyle === style,
                click: () => updateSettingsFromMenu({ toolbarStyle: style })
              })
            ),
            { type: 'separator' },
            ...(
              [
                ['top', t('menu.toolbarTop')],
                ['bottom', t('menu.toolbarBottom')]
              ] as const
            ).map(
              ([position, label]): MenuItemConstructorOptions => ({
                label,
                type: 'radio',
                checked: settings.toolbarPosition === position,
                click: () => updateSettingsFromMenu({ toolbarPosition: position })
              })
            )
          ]
        },
        {
          label: t('menu.alwaysShowTabBar'),
          type: 'checkbox',
          checked: settings.alwaysShowTabBar,
          click: () => updateSettingsFromMenu({ alwaysShowTabBar: !settings.alwaysShowTabBar })
        },
        { type: 'separator' },
        // Actual Size comes back to the size chosen in the settings (CR-060), not always to 100 %.
        { label: t('menu.resetZoom'), accelerator: 'CmdOrCtrl+0', click: () => applyTextSize(current()) },
        { role: 'zoomIn', label: t('menu.zoomIn') },
        { role: 'zoomOut', label: t('menu.zoomOut') },
        { type: 'separator' },
        // macOS adds a second item (Fn F) next to the role's own and doesn't always hide one of
        // them. It leaves an item with its own click handler alone.
        isMac
          ? {
              label: t('menu.fullScreen'),
              accelerator: 'Ctrl+Cmd+F',
              click: () => {
                const w = BrowserWindow.getFocusedWindow()
                if (w?.isFullScreenable()) w.setFullScreen(!w.isFullScreen())
              }
            }
          : { role: 'togglefullscreen', label: t('menu.fullScreen') },
        ...(isDev ? ([{ role: 'reload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[]) : [])
      ]
    },
    {
      label: t('menu.window'),
      submenu: [
        { role: 'minimize', label: t('menu.minimize') },
        { role: 'zoom', label: t('menu.zoom') },
        { type: 'separator' },
        // Tabs: one per open database.
        cmd('next-tab', t('menu.nextTab'), 'Ctrl+Tab'),
        cmd('previous-tab', t('menu.previousTab'), 'Ctrl+Shift+Tab'),
        { ...cmd('tab-new-window', t('menu.tabToNewWindow')), enabled: (current()?.state.tabs.length ?? 0) > 1 },
        { label: t('menu.mergeAllWindows'), enabled: appWindows().length > 1, click: () => void mergeAllWindows() },
        { type: 'separator' },
        panelMenuItem(),
        ...openDatabaseItems(),
        ...(isMac ? ([{ type: 'separator' }, { role: 'front', label: t('menu.front') }] as MenuItemConstructorOptions[]) : [])
      ]
    },
    // On macOS, About is in the application menu.
    ...(isMac ? [] : [{ label: t('menu.help'), submenu: [cmd('check-updates', t('menu.checkUpdates')), { type: 'separator' as const }, cmd('about', t('menu.about', { app: app.name }))] }])
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  // CR-069: while logins go to the browser without asking, the Dock menu says so.
  const autoAllowItems: MenuItemConstructorOptions[] = settings.browserIntegration && settings.browserAutoAllow ? [{ type: 'separator' }, { label: t('menu.autoAllowOn'), enabled: false }] : []
  if (isMac) app.dock?.setMenu(Menu.buildFromTemplate([...openDatabaseItems().slice(1), { type: 'separator' }, panelMenuItem(), ...autoAllowItems]))
  menuShows = openDatabasesKey()
}

/**
 * The open databases of every window, for the Window menu (and the Dock menu on macOS): choosing one brings its window
 * and tab to the front (CR-059). A window with none shows its title. They replace the system's list of windows.
 */
function openDatabaseItems(): MenuItemConstructorOptions[] {
  const front = current()
  const groups = appWindows()
    .sort((a, b) => a.serial - b.serial)
    .map((w): MenuItemConstructorOptions[] => {
      const show = (doc: string | null) => (): void => {
        focusWindow(w)
        if (doc) w.wc.send('tab:show', doc)
      }
      if (!w.state.tabs.length) return [{ label: w.state.title.replaceAll('&', '&&'), type: 'checkbox', checked: w === front, click: show(null) }]
      return w.state.tabs.map((tab) => ({
        label: tab.name.replaceAll('&', '&&'),
        type: 'checkbox',
        checked: w === front && tab.id === w.state.active,
        click: show(tab.id)
      }))
    })
  return groups.flatMap((g) => [{ type: 'separator' as const }, ...g])
}

/** What `openDatabaseItems` shows: the menus are built again when it changes. */
let menuShows = ''
const openDatabasesKey = (): string =>
  JSON.stringify(appWindows().map((w) => [w.serial, w.state.title, w.state.active, w.state.tabs.map((tab) => [tab.id, tab.name])]))

/** Window > Search Panel, with its global shortcut as a hint (Electron registers it, not the menu). */
function panelMenuItem(): MenuItemConstructorOptions {
  const shortcut = panel.activeShortcut()
  return {
    label: t('menu.searchPanel'),
    accelerator: shortcut ?? undefined,
    registerAccelerator: false,
    click: () => panel.show()
  }
}

// ---------------------------------------------------------------- IPC

function requireAllowed(path: unknown): string {
  if (typeof path !== 'string' || !allowedPaths.has(path)) throw new Error(t('main.noAccess'))
  return path
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

/** The file dialog for each kind of import (CR-063, CR-064). A 1Password vault is a folder (a package on macOS). */
function importDialogOptions(kind: ImportKind | 'browser'): Electron.OpenDialogOptions {
  const all: Electron.FileFilter = { name: t('allFiles'), extensions: ['*'] }
  const csv: Electron.FileFilter = { name: t('main.csvFiles'), extensions: ['csv', 'txt', 'tsv'] }
  switch (kind) {
    case 'csv':
      return { title: t('main.importCsv'), properties: ['openFile'], filters: [csv, all] }
    case 'browser':
      return { title: t('main.importBrowser'), properties: ['openFile'], filters: [csv, all] }
    case '1pux':
      return { title: t('main.import1pux'), properties: ['openFile'], filters: [{ name: '1Password (.1pux)', extensions: ['1pux'] }, all] }
    case 'opvault':
      return { title: t('main.importOpvault'), properties: ['openDirectory', 'treatPackageAsDirectory'], message: t('main.importOpvaultHint') }
    case 'bitwarden':
      return { title: t('main.importBitwarden'), properties: ['openFile'], filters: [{ name: 'Bitwarden (.json)', extensions: ['json'] }, all] }
    case 'proton':
      return { title: t('main.importProton'), properties: ['openFile'], filters: [{ name: 'Proton Pass (.zip, .json)', extensions: ['zip', 'json'] }, all] }
    case 'keepass-xml':
      return { title: t('main.importKeePassXml'), properties: ['openFile'], filters: [{ name: 'KeePass XML (.xml)', extensions: ['xml'] }, all] }
    case 'kdb':
      return { title: t('main.importKdb'), properties: ['openFile'], filters: [{ name: 'KeePass 1.x (.kdb)', extensions: ['kdb'] }, all] }
    case 'kdbx':
      return { title: t('main.importKdbx'), properties: ['openFile'], filters: kdbxFilters() }
  }
}

const kdbxFilters = (): Electron.FileFilter[] => [
  { name: t('main.keepassDatabase'), extensions: ['kdbx'] },
  { name: t('allFiles'), extensions: ['*'] }
]

let clipboardTimer: NodeJS.Timeout | null = null
let lastSecret: string | null = null
/** The pasteboard's change count after the last secret, if it was copied with native calls. */
let nativeCopy: number | null = null
/** When the last secret will be cleared. */
let clearAt: ClipboardClear | null = null
/** What the window shows: nothing once something else was copied, even if the delay still runs. */
let shownClear: ClipboardClear | null = null

/** Settings → Text size (CR-060): the size a window starts with, and Actual Size comes back to. */
function applyTextSize(w: AppWindow | null): void {
  if (w && !w.win.isDestroyed()) w.wc.setZoomFactor(settings.textSize / 100)
}

/**
 * Settings → Hide the window after copying (CR-060): after a copy from a KeeStore window, the app
 * that was in front before comes back. macOS: KeeStore hides; elsewhere the window minimizes.
 */
function afterCopy(e: { sender: WebContents; senderFrame?: Electron.WebFrameMain | null }): void {
  const w = senderWindow(e)
  if (!settings.hideAfterCopy || !w) return
  if (isMac) app.hide()
  else w.win.minimize()
}

function showClear(clear: ClipboardClear | null): void {
  shownClear = clear
  send('clipboard:clear-at', clear)
}

function stopClipboardTimer(): void {
  if (clipboardTimer) clearTimeout(clipboardTimer)
  clipboardTimer = null
  clearAt = null
}

function startClipboardTimer(ms: number): void {
  if (clipboardTimer) clearTimeout(clipboardTimer)
  clipboardTimer = setTimeout(() => void clearSecretFromClipboard(), ms)
}

/** Timers pause while the computer sleeps: the delay counts that time too. */
function clipboardAfterSleep(): void {
  if (clearAt) startClipboardTimer(Math.max(0, Math.min(clearAt.total, clearAt.until - Date.now())))
}

/** Hides the countdown if the clipboard holds something else now. */
async function checkClipboard(): Promise<void> {
  const shown = shownClear
  if (!shown) return
  try {
    const same = nativeCopy !== null ? unchangedSince(nativeCopy) : (await clipboard.readText()) === lastSecret
    if (!same && shownClear === shown) showClear(null)
  } catch (e) {
    console.error('Clipboard check failed:', e)
  }
}

/** Copies a value that is not a secret: it stays on the clipboard. */
async function copyText(text: string): Promise<void> {
  await clipboard.writeText(text)
  showClear(null)
}

async function copySecret(text: string): Promise<void> {
  let native: number | null = null
  if (isMac) {
    try {
      native = writeSecret(text, settings.clipboardThisMacOnly)
    } catch (e) {
      console.error('Native copy failed:', e)
      // An ordinary copy could leave this Mac.
      if (settings.clipboardThisMacOnly) {
        void checkClipboard()
        throw new Error(t('main.notCopied'))
      }
    }
  }
  stopClipboardTimer()
  lastSecret = text
  nativeCopy = native
  if (native === null) await clipboard.writeText(text)
  if (settings.clipboardClearSeconds > 0) {
    const total = settings.clipboardClearSeconds * 1000
    clearAt = { until: Date.now() + total, total }
    startClipboardTimer(total)
  }
  showClear(clearAt)
}

/** Clears the clipboard only if it still holds the secret KeeStore put there. False if it does not. */
async function clearSecretFromClipboard(): Promise<boolean> {
  const secret = lastSecret
  lastSecret = null
  stopClipboardTimer()
  showClear(null)
  if (secret === null) return false
  if (nativeCopy !== null) return clearSecret(secret, nativeCopy)
  if ((await clipboard.readText()) !== secret) return false
  clipboard.clear()
  return true
}

function registerIpc(): void {
  // The window's page asks for its port to the vault engine (CR-057). Only the main window's own page.
  ipcMain.on('engine:connect', (e) => {
    if (senderWindow(e)) void engine.connect(e.sender)
  })
  ipcMain.handle('dialog:open-database', async (e) => {
    const r = await dialog.showOpenDialog(parentOf(e)!, { properties: ['openFile'], filters: kdbxFilters() })
    if (r.canceled || !r.filePaths[0]) return null
    allowedPaths.add(r.filePaths[0])
    return r.filePaths[0]
  })

  ipcMain.handle('dialog:save-database', async (e, name: string) => {
    const r = await dialog.showSaveDialog(parentOf(e)!, {
      defaultPath: `${String(name || t('database')).replace(/[\\/:*?"<>|]/g, '_')}.kdbx`,
      filters: kdbxFilters()
    })
    if (r.canceled || !r.filePath) return null
    allowedPaths.add(r.filePath)
    return r.filePath
  })

  // The window learns the key file's name and path only: the main process reads it when it is used (CR-057 part 3).
  ipcMain.handle('dialog:open-keyfile', async (e) => {
    const r = await dialog.showOpenDialog(parentOf(e)!, { title: t('main.chooseKeyFile'), properties: ['openFile'] })
    if (r.canceled || !r.filePaths[0]) return null
    chosenKeyFiles.add(r.filePaths[0])
    return { name: basename(r.filePaths[0]), path: r.filePaths[0] }
  })
  // A new key file: made by the vault engine, saved here, never shown to the window.
  ipcMain.handle('keyfile:create', async (e) => {
    if (!senderWindow(e)) return null
    const made = await engine.request({ action: 'newKeyFile' })
    if (!made.ok) throw new Error(made.detail ?? made.error)
    const data = made.value as ArrayBuffer
    try {
      const r = await dialog.showSaveDialog(parentOf(e)!, { title: t('main.saveKeyFile'), defaultPath: 'KeeStore.keyx' })
      if (r.canceled || !r.filePath) return null
      await writeFile(r.filePath, Buffer.from(data))
      chosenKeyFiles.add(r.filePath)
      return { name: basename(r.filePath), path: r.filePath }
    } finally {
      new Uint8Array(data).fill(0)
    }
  })

  // Remembered key files: the window names a database it may open, never a key file path to read.
  ipcMain.handle('keyfile:status', async (_e, dbPath: unknown) => {
    const keyPath = settings.keyFiles[requireAllowed(dbPath)]
    if (!keyPath) return null
    const exists = await stat(keyPath).then((st) => st.isFile(), () => false)
    return { path: keyPath, exists }
  })
  ipcMain.handle('keyfile:remember', async (_e, dbPath: unknown, keyPath: unknown) => {
    const db = requireAllowed(dbPath)
    if (keyPath === null) {
      if (!(db in settings.keyFiles)) return settings
      delete settings.keyFiles[db]
    } else {
      if (typeof keyPath !== 'string' || (!chosenKeyFiles.has(keyPath) && settings.keyFiles[db] !== keyPath)) {
        throw new Error(t('main.keyFileNotChosen'))
      }
      settings.keyFiles[db] = keyPath
    }
    await saveSettings()
    return settings
  })
  ipcMain.handle('keyfile:forget-all', async () => {
    settings.keyFiles = {}
    await saveSettings()
    return settings
  })


  ipcMain.handle('dialog:save-attachment', async (e, name: string, data: ArrayBuffer) => {
    const r = await dialog.showSaveDialog(parentOf(e)!, { defaultPath: basename(String(name)) })
    if (r.canceled || !r.filePath) return false
    await writeFile(r.filePath, Buffer.from(data))
    return true
  })

  ipcMain.handle('attachment:open', async (_e, owner: unknown, name: unknown, data: unknown) => {
    try {
      return await openedFiles.open(owner as string, name as string, data as ArrayBuffer)
    } catch {
      return 'failed'
    }
  })

  ipcMain.handle('attachment:forget', (_e, owner: unknown) => (typeof owner === 'string' ? openedFiles.forget(owner) : undefined))

  ipcMain.handle('dialog:open-attachment', async (e) => {
    const r = await dialog.showOpenDialog(parentOf(e)!, { title: t('main.attachFile'), properties: ['openFile'] })
    if (r.canceled || !r.filePaths[0]) return null
    return { name: basename(r.filePaths[0]), data: toArrayBuffer(await readFile(r.filePaths[0])) }
  })

  // Databases are read, written and watched through their location's storage provider (CR-047).
  ipcMain.handle('db:read', async (_e, location: unknown, have: unknown) => {
    const l = requireAllowed(location)
    const r = await providerFor(l).read(l, typeof have === 'string' ? have : null)
    // A share opened from a link (CR-072) isn't a file to open again.
    if (!isShareLocation(l) && !parseVersion(l)) addRecent(l)
    return r
  })

  ipcMain.handle('db:write', async (_e, location: unknown, data: ArrayBuffer, expected: unknown) => {
    const l = requireAllowed(location)
    const r = await providerFor(l).write(l, Buffer.from(data), typeof expected === 'string' ? expected : null)
    if ('version' in r) addRecent(l)
    return r
  })

  ipcMain.on('db:watch', (e, locations: unknown) => {
    const w = senderWindow(e)
    if (w) watchFor(w, Array.isArray(locations) ? locations : [])
  })

  ipcMain.handle('used:list', (e) => (senderWindow(e) ? usage.entries() : []))
  ipcMain.on('used:note', (e, entry: unknown) => {
    if (senderWindow(e) && typeof entry === 'string') void usage.note([entry])
  })
  ipcMain.handle('used:clear', async (e) => {
    if (senderWindow(e)) await usage.clear()
  })
  ipcMain.handle('settings:get', () => settings)
  ipcMain.handle('settings:set', async (e, patch: Partial<Settings>) => {
    const next = await updateSettings(patch)
    // The other windows apply it at once.
    for (const w of appWindows()) if (w.wc !== e.sender) w.wc.send('settings:changed', next)
    return next
  })

  ipcMain.handle('dialog:open-image', async (e) => {
    const r = await dialog.showOpenDialog(parentOf(e)!, {
      title: t('main.chooseImage'),
      properties: ['openFile'],
      filters: [{ name: t('main.images'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'svg', 'bmp'] }]
    })
    const path = r.filePaths[0]
    if (r.canceled || !path) return null
    if ((await stat(path)).size > 2 * 1024 * 1024) throw new Error(t('main.imageTooLarge'))
    return { name: basename(path), data: toArrayBuffer(await readFile(path)) }
  })

  const iconSets = join(app.getPath('userData'), 'icon-sets')
  ipcMain.handle('icon-sets:list', () => listIconSets(iconSets))
  ipcMain.handle('dialog:open-icon-set', async (e) => {
    const r = await dialog.showOpenDialog(parentOf(e)!, {
      title: t('main.chooseIconSet'),
      properties: ['openFile'],
      filters: [{ name: t('main.zipFiles'), extensions: ['zip'] }]
    })
    const path = r.filePaths[0]
    if (r.canceled || !path) return null
    if ((await stat(path)).size > ICON_SET_LIMITS.file) throw new Error(t('main.iconSetTooLarge'))
    return { name: basename(path), data: toArrayBuffer(await readFile(path)) }
  })
  ipcMain.handle('icon-sets:install', async (_e, set: unknown) => {
    await installIconSet(iconSets, set)
    return listIconSets(iconSets)
  })
  ipcMain.handle('icon-sets:remove', async (_e, id: unknown) => {
    await removeIconSet(iconSets, id)
    return listIconSets(iconSets)
  })

  const wordLists = join(app.getPath('userData'), 'word-lists')
  ipcMain.handle('word-lists:list', () => listWordLists(wordLists))
  ipcMain.handle('word-lists:add', async (e) => {
    const r = await dialog.showOpenDialog(parentOf(e)!, {
      title: t('main.chooseWordList'),
      properties: ['openFile'],
      filters: [
        { name: t('main.textFiles'), extensions: ['txt', 'wordlist', 'asc', 'dic'] },
        { name: t('allFiles'), extensions: ['*'] }
      ]
    })
    const path = r.filePaths[0]
    return r.canceled || !path ? null : addWordList(wordLists, path)
  })
  ipcMain.handle('word-lists:words', (_e, id: unknown) => wordsOf(wordLists, id))
  ipcMain.handle('word-lists:remove', async (_e, id: unknown) => {
    await removeWordList(wordLists, id)
    return listWordLists(wordLists)
  })

  ipcMain.handle('icon:load', async (_e, url: unknown) => {
    const data = await loadSiteIcon(typeof url === 'string' ? url : '')
    return data && toArrayBuffer(Buffer.from(data))
  })
  ipcMain.on('icon:cancel', cancelSiteIcon)
  ipcMain.handle('update:notice', () => updates.notice())
  ipcMain.handle('update:check', () => updates.manual())
  ipcMain.on('update:answer', (_e, check: unknown) => {
    if (typeof check === 'boolean') updates.answer(check)
  })
  ipcMain.on('update:skip', (_e, version: unknown) => {
    if (typeof version === 'string' && version.length <= 64) updates.skip(version)
  })
  ipcMain.on('update:dismiss', () => updates.dismiss())
  // Only a KeeStore release page: never an address the answer could have pointed elsewhere.
  ipcMain.on('update:open', (_e, page: unknown) => {
    if (typeof page === 'string' && page.startsWith(RELEASE_PAGE_PREFIX) && !/[\s"<>\\]/.test(page)) void shell.openExternal(page)
  })

  const sshOn = (): void => {
    if (!settings.sshAgent) throw new Error(t('ssh.off'))
  }
  const keyBytes = (file: unknown): Uint8Array => {
    if (!(file instanceof ArrayBuffer) || file.byteLength > KEY_LIMIT) throw new Error(t('ssh.badFormat'))
    return new Uint8Array(file)
  }
  ipcMain.handle('ssh:status', () => {
    sshOn()
    return ssh.status()
  })
  ipcMain.handle('ssh:info', (_e, file: unknown, passphrase: unknown) => {
    sshOn()
    return ssh.info(keyBytes(file), typeof passphrase === 'string' ? passphrase : '')
  })
  ipcMain.on('ssh:release', (_e, doc: unknown) => void ssh.release(String(doc)))

  ipcMain.handle('touch:available', () => touchIdAvailable())
  ipcMain.handle('touch:ready', (_e, doc: unknown) => settings.touchId && quickUnlock.has(String(doc)))
  ipcMain.on('touch:forget', (_e, doc: unknown) => quickUnlock.forget(String(doc)))

  ipcMain.handle('menu:context', (e, items: unknown, at: unknown) => {
    const menu = showContextMenu(BrowserWindow.fromWebContents(e.sender), items, at)
    // The panel hides when it loses the focus: not for its own menu.
    return panel.isPanel(e.sender) ? panel.hold(menu) : menu
  })
  ipcMain.handle('panel:shortcut-status', () => panel.shortcutStatus())
  ipcMain.on('panel:show', (e) => {
    if (senderWindow(e)) panel.show()
  })
  panel.registerIpc()
  questions.register()
  notices.register()

  ipcMain.handle('clipboard:copy-text', async (e, text: string) => {
    await clipboard.writeText(String(text))
    showClear(null)
    afterCopy(e)
  })
  ipcMain.handle('clipboard:clear-secret', () => clearSecretFromClipboard())
  ipcMain.on('clipboard:check', () => void checkClipboard())
  ipcMain.handle('clipboard:get-clear-at', () => shownClear)
  ipcMain.handle('clipboard:copy-secret', async (e, text: string) => {
    await copySecret(String(text))
    afterCopy(e)
  })
  // CR-056: the one-time password dialog only learns whether there is an image, and gets it on request.
  ipcMain.handle('clipboard:has-image', () => clipboard.has('image/png'))
  ipcMain.handle('clipboard:image', async () => {
    for (const item of await clipboard.read()) {
      if (item.types.includes('image/png')) return new Uint8Array(await (await item.getType('image/png')).arrayBuffer())
    }
    return null
  })

  ipcMain.on('menu:templates', (e, items: unknown, enabled: unknown) => {
    const w = senderWindow(e)
    if (!w) return
    w.templates = Array.isArray(items) ? { items, enabled: enabled === true } : null
    if (w === current()) buildMenu()
  })
  ipcMain.on('menu:undo-labels', (e, labels: { undo?: unknown; redo?: unknown }) => {
    const w = senderWindow(e)
    if (!w) return
    const label = (x: unknown): string | null => (typeof x === 'string' && x ? x.slice(0, 60) : null)
    const next = { undo: label(labels?.undo), redo: label(labels?.redo) }
    if (next.undo === w.undoLabels.undo && next.redo === w.undoLabels.redo) return
    w.undoLabels = next
    if (w === current()) buildMenu()
  })
  ipcMain.on('document:state', (e, state: unknown) => {
    const w = senderWindow(e)
    if (!w) return
    const tabsBefore = w.state.tabs.length
    w.state = sanitizeDocumentState(state)
    // Move Tab to New Window needs two tabs; the Window menu lists the open databases.
    if ((w.state.tabs.length !== tabsBefore && w === current()) || openDatabasesKey() !== menuShows) buildMenu()
    w.win.setTitle(w.state.title)
    if (isMac) w.win.setDocumentEdited(w.state.edited)
    browserStateChanged()
    panel.changed()
    clearTimeout(windowStateTimer)
    windowStateTimer = setTimeout(saveWindowState, 500)
  })
  registerWindowIpc()
}

// ---------------------------------------------------------------- moving tabs between windows (CR-059)

/** Tabs a window was asked to let go of, by request number. */
const releasing = new Map<number, { from: AppWindow; resolve: (r: { tab: TabHandoff; remaining: number } | null) => void }>()
let nextRelease = 1

/** Asks a window to let go of a tab: it applies an edit in progress and waits for a save first. Null if it can't. */
function release(from: AppWindow, doc: string): Promise<{ tab: TabHandoff; remaining: number } | null> {
  if (!from.ready) return Promise.resolve(null)
  const id = nextRelease++
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      releasing.delete(id)
      resolve(null)
    }, 30_000)
    releasing.set(id, {
      from,
      resolve: (r) => {
        clearTimeout(timer)
        resolve(r)
      }
    })
    from.wc.send('tab:release', id, doc)
  })
}

/**
 * Moves a tab to another window (`into`, at `index`), or to a new one (`at` a point on the screen, or near the window
 * it leaves). The database stays in the vault engine: the engine is told which window it belongs to now.
 */
async function moveTab(from: AppWindow, doc: string, dest: { into: AppWindow; index: number | null } | { at: { x: number; y: number } | null }): Promise<void> {
  if (!from.state.tabs.some((t) => t.id === doc)) return
  // Never a database the engine holds for another window.
  const owner = await engine.request({ action: 'ownerOf', doc })
  if (!owner.ok || (owner.value !== null && owner.value !== from.key)) return
  const released = await release(from, doc)
  if (!released) return
  let to = 'into' in dest && !dest.into.win.isDestroyed() ? dest.into : null
  to ??= createWindow({ at: 'at' in dest ? (dest.at ?? undefined) : undefined, near: from.win })
  await engine.request({ action: 'transfer', doc, to: to.key })
  const target = to
  whenReady(target, () => target.wc.send('tab:adopt', released.tab, 'into' in dest ? dest.index : null))
  focusWindow(target)
  // A window whose last tab left closes.
  if (released.remaining === 0 && from !== target && !from.win.isDestroyed()) from.win.close()
}

/** Window > Merge All Windows: the tabs of the other windows join the one in front, which keeps its own first. */
let merging = false
async function mergeAllWindows(): Promise<void> {
  const into = current()
  if (!into || merging) return
  merging = true
  try {
    for (const w of appWindows().sort((a, b) => a.serial - b.serial)) {
      if (w === into) continue
      // A window with no database (its start screen) just closes.
      if (!w.state.tabs.length) w.win.close()
      for (const tab of [...w.state.tabs]) if (!into.win.isDestroyed()) await moveTab(w, tab.id, { into, index: null })
    }
  } finally {
    merging = false
  }
  focusWindow(into)
}

function registerWindowIpc(): void {
  // Settings → Minimize after unlocking (CR-060): the window asks once a database it shows is unlocked.
  ipcMain.on('window:minimize', (e) => {
    const w = senderWindow(e)
    if (w && settings.minimizeAfterUnlock) w.win.minimize()
  })
  // The title bar's colours, as the page's theme has them (CR-061): the system draws its buttons over it.
  ipcMain.on('window:title-colors', (e, color: unknown, symbolColor: unknown) => {
    const w = senderWindow(e)
    const hex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)
    if (w && !isMac && hex(color) && hex(symbolColor)) w.win.setTitleBarOverlay({ color, symbolColor, height: TITLE_BAR_HEIGHT.other })
  })
  // The menus in the title bar on Windows and Linux (CR-061): their names, and one of them opened under its name.
  ipcMain.handle('menu:bar', () => (Menu.getApplicationMenu()?.items ?? []).filter((i) => i.submenu && i.visible).map((i) => i.label.replaceAll('&&', '\u0000').replaceAll('&', '').replaceAll('\u0000', '&')))
  ipcMain.handle('menu:open-bar', (e, index: unknown, x: unknown, y: unknown) => {
    const w = senderWindow(e)
    const item = (Menu.getApplicationMenu()?.items ?? []).filter((i) => i.submenu && i.visible)[Number(index)]
    if (!w || !item?.submenu || !Number.isFinite(x) || !Number.isFinite(y)) return null
    return new Promise<null>((resolve) => item.submenu!.popup({ window: w.win, x: Math.round(x as number), y: Math.round(y as number), callback: () => resolve(null) }))
  })
  ipcMain.on('window:ready', (e) => {
    const w = senderWindow(e)
    if (w && !w.ready) w.markReady()
  })
  ipcMain.on('window:new', (e) => {
    const from = senderWindow(e)
    createWindow(from ? { near: from.win } : {})
  })
  // A database open in another window: that window and tab come to the front instead.
  ipcMain.handle('tab:open-elsewhere', (e, path: unknown) => {
    const from = senderWindow(e)
    if (!from || typeof path !== 'string') return false
    const holder = appWindows().find((w) => w !== from && w.state.tabs.some((t) => t.path === path))
    if (!holder) return false
    const tab = holder.state.tabs.find((t) => t.path === path)!
    focusWindow(holder)
    holder.wc.send('tab:show', tab.id)
    return true
  })
  // Open in New Window, or a tab dragged out of the window and dropped where no window took it.
  ipcMain.on('tab:tear-off', (e, doc: unknown, dragged: unknown) => {
    const from = senderWindow(e)
    if (!from || typeof doc !== 'string') return
    if (dragged !== true) return void moveTab(from, doc, { at: null })
    const at = screen.getCursorScreenPoint()
    const b = from.win.getBounds()
    // Dropped back on its own window: it stays.
    if (at.x >= b.x && at.x < b.x + b.width && at.y >= b.y && at.y < b.y + b.height) return
    void moveTab(from, doc, { at })
  })
  // A tab of another window dropped on this window's tab bar.
  ipcMain.on('tab:take', (e, fromSerial: unknown, doc: unknown, index: unknown) => {
    const into = senderWindow(e)
    const from = appWindows().find((w) => w.serial === fromSerial)
    if (!into || !from || from === into || typeof doc !== 'string') return
    void moveTab(from, doc, { into, index: Number.isSafeInteger(index) && (index as number) >= 0 ? (index as number) : null })
  })
  ipcMain.on('tab:released', (e, id: unknown, tab: unknown, remaining: unknown) => {
    const asked = typeof id === 'number' ? releasing.get(id) : undefined
    if (!asked || e.sender !== asked.from.wc) return
    releasing.delete(id as number)
    const handoff = sanitizeHandoff(tab)
    asked.resolve(handoff ? { tab: handoff, remaining: Number.isSafeInteger(remaining) ? (remaining as number) : 1 } : null)
  })
}

/** The databases the browser extension is answered from changed: it is told (CR-059: every window's count). */
let browserDocBefore: string | null = null
function browserStateChanged(): void {
  const browserDoc = documents().browserDoc
  // The extension asks for the database hash again and re-tests its
  // connection whenever the database answering it changes (tab switch, lock, unlock).
  if (browserDoc !== browserDocBefore) browserServer.broadcastLockState(browserDoc !== null)
  browserDocBefore = browserDoc
}

/** Databases watched for changes made elsewhere: location → the windows watching it, and how to stop. */
function watchFor(w: AppWindow, locations: unknown[]): void {
  w.watching = new Set(locations.filter((l): l is string => typeof l === 'string' && allowedPaths.has(l)))
  const wanted = new Set(appWindows().flatMap((x) => [...x.watching]))
  for (const [l, stop] of watched) {
    if (!wanted.has(l)) {
      stop()
      watched.delete(l)
    }
  }
  for (const l of wanted) {
    if (!watched.has(l)) watched.set(l, providerFor(l).watch(l, () => appWindows().forEach((x) => x.watching.has(l) && x.wc.send('db:changed', l))))
  }
}

// ---------------------------------------------------------------- browser integration

/** Questions shown in a window for the browser extension, by their number, with the window asked. */
const pendingBrowserQuestions = new Map<number, { resolve: (answer: unknown) => void; w: AppWindow }>()

/** The extension's questions, in their own window at the mouse pointer (CR-069). */
const questions = new QuestionWindow({ isMac, isDev, locale: () => systemLocale(), language: () => settings.language })

/** Logins given without asking (CR-069): at most one notification per site per minute. */
const allowedNotices = new NoticeThrottle()
const notices = new NoticeWindow({ isMac, isDev })
function notifyAllowed(site: string, logins: number): void {
  if (!allowedNotices.due(site)) return
  const title = t('ext.allowedTitle')
  const body = t('ext.allowedText', { site, n: logins })
  // KeeStore's own, unless Settings → Browser asks for the system's (shown on macOS only for a signed app).
  if (settings.systemNotifications && Notification.isSupported()) new Notification({ title, body, silent: true }).show()
  else notices.show(title, body)
}

const browserRelay = new BrowserRelay({
  // Settings → Search all unlocked databases (CR-060); off, the active one only.
  docs: () => unlockedDocs(documents()).slice(0, settings.browserAllDatabases ? undefined : 1),
  decisions: () => settings.browserDecisions,
  expired: () => settings.browserExpired,
  vault: (request) => engine.request(request),
  // Asked in the window in front (CR-059): the extension's questions are about the site, any database may answer.
  autoAllow: () => settings.browserAutoAllow,
  allowed: (site, logins) => notifyAllowed(site, logins),
  used: (ids) => void usage.note(ids),
  late: () => notices.show(t('ext.lateTitle'), t('ext.lateText')),
  // CR-069: in the question window at the pointer. A password to generate: in the window in front, as before.
  ask: (id, question) =>
    question.type !== 'generate'
      ? questions.ask(question)
      : new Promise((resolve) => {
          const w = current()
          if (!w || !w.ready) return resolve(null)
          pendingBrowserQuestions.set(id, { resolve, w })
          w.wc.send('browser:ask', id, question)
        }),
  remember: async (decided) => {
    const all = { ...settings.browserDecisions }
    for (const [id, allow] of Object.entries(decided)) {
      delete all[id] // so it moves to the end: the oldest decisions are dropped first
      all[id] = allow
    }
    broadcast('settings:changed', await updateSettings({ browserDecisions: all }))
  },
  // Each database's own window saves it and drops its undo steps, or locks it.
  changed: (docs) => {
    for (const w of appWindows()) {
      const own = docs.filter((doc) => w.state.tabs.some((t) => t.id === doc))
      if (own.length) w.wc.send('browser:changed', own)
    }
  },
  // The window that kept the generated password forgets it; the others don't know the name.
  saved: (ids) => broadcast('browser:saved', ids),
  lock: (doc) => windowOfDoc(doc)?.wc.send('browser:lock', doc)
})

const browserServer = new BrowserServer({
  isOpen: () => appWindows().some((w) => w.state.open),
  focus: () => focusWindow(),
  // CR-069: the search panel unlocks at the pointer, wherever the main window is.
  unlock: () => panel.show(true),
  handle: (request, client) => browserRelay.handle(request, client)
})

/** The questions shown will not be answered: a window's page is gone (all windows' for none), or the integration was turned off. */
function failBrowserRequests(w?: AppWindow): void {
  if (!w) questions.cancelAll()
  for (const [id, q] of pendingBrowserQuestions) {
    if (w && q.w !== w) continue
    pendingBrowserQuestions.delete(id)
    q.resolve(null)
  }
}

function applyBrowserIntegration(): void {
  if (settings.browserIntegration) browserServer.start()
  else {
    browserServer.stop()
    failBrowserRequests()
  }
}

/** Brings a window (the one in front, or last in front) to the front. */
function focusWindow(w: AppWindow | null = current()): void {
  if (!w || w.win.isDestroyed()) return
  if (w.win.isMinimized()) w.win.restore()
  w.win.show()
  if (isMac) app.focus({ steal: true })
  w.win.focus()
}

function registerBrowserIpc(): void {
  ipcMain.on('browser:answer', (e, id: unknown, answer: unknown) => {
    const q = typeof id === 'number' ? pendingBrowserQuestions.get(id) : undefined
    if (!q || e.sender !== q.w.wc) return
    pendingBrowserQuestions.delete(id as number)
    q.resolve(answer)
  })
  ipcMain.handle('browser:hosts', () => browserHosts())
  ipcMain.handle('browser:set-host', (_e, id: unknown, enabled: unknown, extension: unknown) =>
    setBrowserHost(String(id), !!enabled, extension === 'helper' ? 'helper' : 'keepassxc')
  )
  ipcMain.on('window:focus', (e) => focusWindow(senderWindow(e)))


  ipcMain.handle('autotype:permission', askAutoTypePermission)

  registerProvider(shareProvider)
  registerShare({
    ask: (request, as) => engine.request(request, as),
    windowOf: (e) => senderWindow(e),
    allow: (location) => allowedPaths.add(location)
  })
  registerAccount({
    windowOf: (e) => senderWindow(e),
    changed: () => {
      broadcast('account:changed', null)
      void hostedAccountChanged()
    },
    hosted: hostedTold,
    signedOut: hostedSignedOut
  })
  registerProvider(hostedProvider)
  registerProvider(versionProvider)
  registerHosted({
    windowOf: (e) => senderWindow(e),
    allow: (location) => allowedPaths.add(location),
    created: addRecent,
    open: isOpen,
    forgotten: (locations) => {
      if (!settings.recentFiles.some((p) => locations.includes(p))) return
      settings.recentFiles = settings.recentFiles.filter((p) => !locations.includes(p))
      void saveSettings()
      broadcast('settings:changed', settings)
      buildMenu()
    },
    changed: (overview) => {
      broadcast('hosted:changed', overview)
      // Names in Open Recent, and whether the commands show.
      buildMenu()
    }
  })
  app.on('browser-window-focus', hostedFocused)
  registerVaultSecrets({
    ask: (request, as) => engine.request(request, as),
    shareKey: (db) => (typeof db === 'string' && allowedPaths.has(db) ? shareKeyFor(db) : null),
    windowOf: (e) => senderWindow(e),
    touchIdOn: () => settings.touchId && touchIdAvailable(),
    sshAgentOn: () => settings.sshAgent,
    copySecret,
    copyText,
    afterCopy,
    used: (entry) => void usage.note([entry]),
    typeSteps: typeInFront,
    ssh,
    quickUnlock,
    keyFilePath: (path, db) => {
      if (typeof path !== 'string') throw new Error(t('main.keyFileUnknown'))
      if (chosenKeyFiles.has(path)) return path
      if (typeof db === 'string' && settings.keyFiles[requireAllowed(db)] === path) return path
      throw new Error(t('main.keyFileUnknown'))
    },
    chooseExportPath: async (e, name, ext) => {
      const parent = parentOf(e)
      const filter: Electron.FileFilter = ext === 'passkey' ? { name: t('main.passkeyFiles'), extensions: ['passkey'] } : ext === 'zip' ? { name: t('main.zipFiles'), extensions: ['zip'] } : ext === 'csv' ? { name: t('main.csvFiles'), extensions: ['csv'] } : { name: t('main.xmlFiles'), extensions: ['xml'] }
      const options: Electron.SaveDialogOptions = { title: t('main.exportTitle'), defaultPath: name, filters: [filter] }
      const r = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options)
      return r.canceled || !r.filePath ? null : r.filePath
    },
    choosePasskeyFiles: async (e, several) => {
      const parent = parentOf(e)
      // KeePassHelper's text is JSON, and may be saved under that name (CR-087).
      const options: Electron.OpenDialogOptions = { title: t('main.passkeyImportTitle'), properties: several ? ['openFile', 'multiSelections'] : ['openFile'], filters: [{ name: t('main.passkeyFiles'), extensions: ['passkey', 'json'] }] }
      const r = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
      return r.canceled ? [] : r.filePaths
    },
    chooseImportFile: async (e, kind) => {
      const parent = parentOf(e)
      const options = importDialogOptions(kind)
      const r = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
      return r.canceled ? null : (r.filePaths[0] ?? null)
    }
  })
}

/** Types into the application behind the window that asked, only if that window is in front. */
async function typeInFront(value: unknown, e: { sender: WebContents }): Promise<TypeResult> {
  const steps = sanitizeSteps(value)
  // Only from the window in front: the application behind it is the one the user came from.
  const from = windows.get(e.sender.id) ?? null
  const window = from?.win
  if (!steps || !window || window.isDestroyed() || !window.isFocused()) return 'failed'
  let result: TypeResult
  try {
    result = await autoType.run(() => typist(window), steps)
  } catch (e) {
    console.error(e)
    result = e instanceof NativeLibraryError ? 'library' : 'failed'
  }
  if (!['done', 'busy', 'untrusted', 'wayland', 'library'].includes(result)) focusWindow(from)
  return result
}

/** macOS: asks for the permission to type, and shows where it is given. */
async function askAutoTypePermission(): Promise<void> {
  if (!isMac) return
  systemPreferences.isTrustedAccessibilityClient(true)
  await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility')
}

// ---------------------------------------------------------------- context menus

/** Builds menu items from untrusted renderer data, keeping only known, well-formed fields. */
function contextTemplate(items: unknown, choose: (id: string) => void, depth = 0): MenuItemConstructorOptions[] {
  if (!Array.isArray(items) || depth > 2) return []
  return (items as ContextMenuItem[]).slice(0, 40).flatMap((item): MenuItemConstructorOptions[] => {
    if (!item || typeof item !== 'object') return []
    if ('type' in item && item.type === 'separator') return [{ type: 'separator' }]
    if (!('label' in item) || typeof item.label !== 'string') return []
    const label = item.label.slice(0, 80)
    const enabled = item.enabled !== false
    if (Array.isArray(item.submenu)) return [{ label, enabled, submenu: contextTemplate(item.submenu, choose, depth + 1) }]
    if (typeof item.id !== 'string') return []
    const id = item.id
    return [
      {
        label,
        enabled,
        // Shortcuts are shown as hints only; the window handles the keys itself.
        accelerator: typeof item.accelerator === 'string' ? item.accelerator.slice(0, 40) : undefined,
        registerAccelerator: false,
        ...(typeof item.checked === 'boolean' ? { type: 'checkbox' as const, checked: item.checked } : {}),
        click: () => choose(id)
      }
    ]
  })
}

function showContextMenu(window: BrowserWindow | null, items: unknown, at?: unknown): Promise<string | null> {
  // At a place in the window (the toolbar's Actions button, CR-034), else at the mouse.
  const p = at as { x?: unknown; y?: unknown } | undefined
  const place = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: Math.round(p.x as number), y: Math.round(p.y as number) } : {}
  return new Promise((resolve) => {
    let chosen: string | null = null
    const menu = Menu.buildFromTemplate(contextTemplate(items, (id) => (chosen = id)))
    if (!window || menu.items.length === 0) return resolve(null)
    // On some platforms the close callback runs before the click handler, so wait a tick.
    menu.popup({ window, ...place, callback: () => setTimeout(() => resolve(chosen), 0) })
  })
}

// ---------------------------------------------------------------- auto-lock

function startLockMonitor(): void {
  let idleLockSent = false
  setInterval(() => {
    const limit = settings.lockAfterIdleMinutes * 60
    const idle = powerMonitor.getSystemIdleTime()
    if (limit > 0 && idle >= limit) {
      if (!idleLockSent) requestLock('idle')
      idleLockSent = true
    } else {
      idleLockSent = false
    }
  }, 10_000)
  powerMonitor.on('resume', clipboardAfterSleep)
  powerMonitor.on('suspend', () => settings.lockOnSleep && requestLock('sleep'))
  powerMonitor.on('lock-screen', () => settings.lockOnSleep && requestLock('screen-lock'))
}

// ---------------------------------------------------------------- startup

function fileFromArgv(argv: string[]): string | null {
  return argv.slice(app.isPackaged ? 1 : 2).find((a) => a.toLowerCase().endsWith('.kdbx')) ?? null
}

if (nativeHost) {
  runNativeMessagingHost()
} else if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    // A system shortcut or a taskbar task asks for the panel.
    if (argv.includes(PANEL_ARG)) {
      const w = current()
      if (!w || w.ready) panel.show()
      else panelWanted = true
      return
    }
    const file = fileFromArgv(argv)
    if (file) return openWhenReady(file)
    const w = current()
    if (w) {
      if (w.win.isMinimized()) w.win.restore()
      w.win.focus()
    } else if (app.isReady()) {
      // macOS keeps KeeStore running without a window: a launch opens one (BUG-016).
      createWindow()
    }
  })

  app.on('open-file', (e, path) => {
    e.preventDefault()
    openWhenReady(path)
  })

  void app.whenReady().then(async () => {
    // A password manager never needs camera, notifications, geolocation…
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    await loadSettings()
    await loadHosted((location) => allowedPaths.add(location))
    await usage.load()
    openedFiles.cleanLeftovers()
    const argFile = fileFromArgv(process.argv)
    if (argFile) pendingOpenPaths.push(argFile)
    // A file opened from the Finder or the command line wins over the last session.
    const restored = pendingOpenPaths.length ? [] : await lastSession()
    // Started small (CR-060), unless a file was asked for: it is to be seen.
    const minimized = !pendingOpenPaths.length && (settings.launchMinimized || launchedAtLogin(process.argv))
    // Electron quits at the first of these signals, but a second one ends it at once, before it has
    // cleaned up, and Ctrl+C on npm run dev sends two. Electron sets its own handlers before it is ready.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => app.quit())
    registerIpc()
    registerBrowserIpc()
    panel.applyShortcut()
    panelWanted = process.argv.includes(PANEL_ARG)
    buildMenu()
    // The windows of the last session, their databases locked (CR-059); a file asked for, in one window.
    if (restored.length) for (const w of restored) createWindow({ bounds: w.state, files: w.files, minimized })
    else createWindow({ files: pendingOpenPaths.splice(0), minimized })
    // Windows: the panel from the taskbar's menu.
    if (process.platform === 'win32' && app.isPackaged)
      app.setUserTasks([{ program: process.execPath, arguments: PANEL_ARG, title: t('menu.searchPanel'), description: t('panel.taskText'), iconPath: process.execPath, iconIndex: 0 }])
    startLockMonitor()
    applyBrowserIntegration()
    updates.start()
    // Keep the registered program path current if KeeStore was moved or updated. (Not for
    // development copies: the manifests are shared, and a test profile must not take them over.)
    if (app.isPackaged) void refreshBrowserHosts()
    app.on('activate', (_e, hasVisibleWindows) => {
      // The panel is a window too, often hidden.
      if (!appWindows().length) createWindow()
      // Launched minimized on macOS: the Dock icon shows the windows.
      else if (!hasVisibleWindows) for (const w of appWindows()) if (!w.win.isVisible()) w.win.show()
    })
  })

  // Clear a pending secret and finish saving settings before quitting: hold the quit briefly.
  let holdingQuit = false
  let readyToQuit = false
  app.on('before-quit', (e) => {
    if (readyToQuit) {
      // Let this one through. If the user then cancels (unsaved changes), the next quit is held again.
      readyToQuit = false
      return
    }
    saveWindowState()
    // The windows closing now stay in the session.
    quitting = true
    const clearing = lastSecret !== null && settings.clipboardClearOnQuit
    if (!clearing && pendingSettingsWrites === 0) return
    e.preventDefault()
    if (holdingQuit) return
    holdingQuit = true
    const clear = clearing ? clearSecretFromClipboard() : Promise.resolve()
    void Promise.allSettled([clear, settingsWrite]).then(() => {
      holdingQuit = false
      readyToQuit = true
      app.quit()
    })
  })
  app.on('window-all-closed', () => {
    if (!isMac) app.quit()
  })
  // The windows are closed: take the keys out of the SSH agent before leaving.
  let sshDone = false
  app.on('will-quit', (e) => {
    openedFiles.forgetAll()
    browserServer.stop()
    globalShortcut.unregisterAll()
    if (sshDone || !settings.sshAgent) return
    e.preventDefault()
    sshDone = true
    void ssh.releaseAll()
    const giveUp = new Promise((resolve) => setTimeout(resolve, 3000))
    // Not before this quit is really stopped: a quit asked during it is ignored.
    void Promise.race([ssh.settled(), giveUp]).then(() => setTimeout(() => app.quit(), 0))
  })
}
