import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, powerMonitor, screen, session, shell } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { readFile, rename, stat, writeFile, mkdir, unlink } from 'node:fs/promises'
import { unwatchFile, watchFile, type Stats } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { defaultSettings, sanitizeDecisions, sanitizePresets, type BrowserReply, type ContextMenuItem, type LockReason, type MenuCommand, type Settings, type Theme } from '../shared/api'
import { DEFAULT_WINDOW, MIN_WINDOW, placeWindow, sanitizeWindowState } from '../shared/windowState'
import { isNativeMessagingHost, runNativeMessagingHost } from './browser/host'
import { BrowserServer, ERR } from './browser/server'
import { browserHosts, refreshBrowserHosts, setBrowserHost } from './browser/install'

// Keep settings in a "KeeStore" folder even when Electron is started on a bare script path.
app.setName('KeeStore')
// Unpackaged builds can use a separate profile (settings, single-instance lock) for automated tests.
const testProfile = !app.isPackaged ? process.env.KEESTORE_USER_DATA : undefined
app.setPath('userData', testProfile || join(app.getPath('appData'), 'KeeStore'))

/** Started by a browser as the KeePassXC-Browser native messaging host: relay only, no window. */
const nativeHost = isNativeMessagingHost(process.argv)
if (nativeHost) {
  app.disableHardwareAcceleration()
  app.dock?.hide()
}

const isMac = process.platform === 'darwin'
const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL

let mainWindow: BrowserWindow | null = null
let settings: Settings = { ...defaultSettings }
let documentState = { title: 'KeeStore', edited: false, open: false, browserDoc: null as string | null }
let pendingOpenPath: string | null = null

/**
 * The window may only read or write database files that the user picked in a dialog,
 * opened from the OS, or that are in the recent-files list. This keeps a compromised
 * renderer from reading arbitrary files.
 */
const allowedPaths = new Set<string>()
/** Key files the user picked in a dialog during this session: only these may be remembered. */
const chosenKeyFiles = new Set<string>()
/** Database files watched for changes made elsewhere. */
const watchedFiles = new Set<string>()

// ---------------------------------------------------------------- settings

const settingsPath = (): string => join(app.getPath('userData'), 'settings.json')

const isTheme = (v: unknown): v is Theme => v === 'system' || v === 'light' || v === 'dark'

async function loadSettings(): Promise<void> {
  try {
    const raw = JSON.parse(await readFile(settingsPath(), 'utf8'))
    settings = { ...defaultSettings, ...raw }
    if (!settings.keyFiles || typeof settings.keyFiles !== 'object') settings.keyFiles = {}
    if (!settings.recentSearches || typeof settings.recentSearches !== 'object') settings.recentSearches = {}
    settings.generatorPresets = sanitizePresets(settings.generatorPresets)
    settings.browserDecisions = sanitizeDecisions(settings.browserDecisions)
    settings.windowState = sanitizeWindowState(settings.windowState)
    if (!isTheme(settings.theme)) settings.theme = defaultSettings.theme
  } catch {
    settings = { ...defaultSettings }
  }
  nativeTheme.themeSource = settings.theme
  settings.recentFiles.forEach((p) => allowedPaths.add(p))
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

function sanitizeSettings(patch: Partial<Settings>): Partial<Settings> {
  const out: Partial<Settings> = {}
  if (isTheme(patch.theme)) out.theme = patch.theme
  if (patch.toolbarPosition === 'top' || patch.toolbarPosition === 'bottom') out.toolbarPosition = patch.toolbarPosition
  if (patch.toolbarStyle === 'icons-text' || patch.toolbarStyle === 'icons' || patch.toolbarStyle === 'hidden') out.toolbarStyle = patch.toolbarStyle
  if (typeof patch.showInspector === 'boolean') out.showInspector = patch.showInspector
  if (typeof patch.lockOnSleep === 'boolean') out.lockOnSleep = patch.lockOnSleep
  if (Number.isFinite(patch.clipboardClearSeconds)) out.clipboardClearSeconds = Math.max(0, Math.min(600, Math.round(patch.clipboardClearSeconds!)))
  if (typeof patch.browserIntegration === 'boolean') out.browserIntegration = patch.browserIntegration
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
  if (Number.isFinite(patch.lockAfterIdleMinutes)) out.lockAfterIdleMinutes = Math.max(0, Math.min(1440, Math.round(patch.lockAfterIdleMinutes!)))
  return out
}

/** Applies a settings change, saves it, and refreshes the menu checkmarks. */
async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  settings = { ...settings, ...sanitizeSettings(patch ?? {}) }
  // Also switches menus, dialogs and the title bar, and the window's prefers-color-scheme.
  nativeTheme.themeSource = settings.theme
  await saveSettings()
  buildMenu()
  applyBrowserIntegration()
  return settings
}

/** A settings change made from the menu: the window has to hear about it. */
function updateSettingsFromMenu(patch: Partial<Settings>): void {
  void updateSettings(patch).then((s) => send('settings:changed', s))
}

function addRecent(path: string): void {
  allowedPaths.add(path)
  if (settings.recentFiles[0] !== path) {
    settings.recentFiles = [path, ...settings.recentFiles.filter((p) => p !== path)].slice(0, 10)
    buildMenu()
    send('settings:changed', settings)
  }
  if (isMac || process.platform === 'win32') app.addRecentDocument(path)
  void saveSettings()
}

// ---------------------------------------------------------------- window

/** Remembers the window's size and position, for the next start. */
function saveWindowState(): void {
  clearTimeout(windowStateTimer)
  const w = mainWindow
  if (!w || w.isDestroyed()) return
  const old = settings.windowState
  // Full screen is not restored: keep what came before it.
  if (w.isFullScreen() || (isMac && w.isMinimized())) return
  // On macOS a zoomed window is an ordinary size.
  const { x, y, width, height } = isMac ? w.getBounds() : w.getNormalBounds()
  const maximized = !isMac && (w.isMinimized() ? (old?.maximized ?? false) : w.isMaximized())
  if (old && old.x === x && old.y === y && old.width === width && old.height === height && old.maximized === maximized) return
  settings.windowState = { x, y, width, height, maximized }
  void saveSettings().catch(() => undefined)
}

let windowStateTimer: NodeJS.Timeout | undefined

/** Moving and resizing send many events: save once they stop. */
function windowChanged(): void {
  clearTimeout(windowStateTimer)
  windowStateTimer = setTimeout(saveWindowState, 500)
}

function createWindow(): void {
  const saved = settings.windowState
  const primary = screen.getPrimaryDisplay()
  const others = screen.getAllDisplays().filter((d) => d.id !== primary.id)
  const bounds = saved && placeWindow(saved, [primary, ...others].map((d) => d.workArea))
  mainWindow = new BrowserWindow({
    ...(bounds ?? DEFAULT_WINDOW),
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    show: false,
    title: 'KeeStore',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: isDev
    }
  })

  // On Windows the size given above is scaled for the primary screen: set it again where the window is.
  if (bounds) mainWindow.setBounds(bounds)
  mainWindow.once('ready-to-show', () => {
    if (saved?.maximized && !isMac) mainWindow?.maximize()
    mainWindow?.show()
    mainWindow?.on('resize', windowChanged)
    mainWindow?.on('move', windowChanged)
    mainWindow?.on('maximize', windowChanged)
    mainWindow?.on('unmaximize', windowChanged)
  })
  // The window title follows the open database (set over IPC), not the page's <title>.
  mainWindow.on('page-title-updated', (e) => e.preventDefault())

  // Never navigate away from the app or open new windows inside it.
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault())
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.on('close', (e) => {
    saveWindowState()
    if (!documentState.edited || !mainWindow) return
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['Cancel', 'Discard Changes'],
      defaultId: 0,
      cancelId: 0,
      message: 'Some databases have unsaved changes.',
      detail: 'Save them with Ctrl+S / ⌘S before closing (tabs with changes show a dot), or discard the changes.'
    })
    if (choice === 0) e.preventDefault()
  })
  mainWindow.on('closed', () => {
    mainWindow = null
    failBrowserRequests()
  })
  // A reloaded page has forgotten the requests it was answering.
  mainWindow.webContents.on('did-start-loading', failBrowserRequests)
  mainWindow.webContents.on('render-process-gone', failBrowserRequests)

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.webContents.once('did-finish-load', () => {
    if (pendingOpenPath) {
      sendOpenFile(pendingOpenPath)
      pendingOpenPath = null
    }
  })
}

function send(channel: string, value: unknown): void {
  mainWindow?.webContents.send(channel, value)
}

function sendOpenFile(path: string): void {
  allowedPaths.add(path)
  send('app:open-file', path)
}

function requestLock(reason: LockReason): void {
  if (documentState.open) send('app:lock', reason)
}

// ---------------------------------------------------------------- menu

/** File > Open Recent: the same list as the start screen. */
function recentMenu(): MenuItemConstructorOptions {
  const files = settings.recentFiles
  const label = (path: string): string => {
    const name = basename(path)
    // Two databases with the same name: show their folders too.
    const twin = files.some((p) => p !== path && basename(p) === name)
    return (twin ? `${name} — ${dirname(path)}` : name).replaceAll('&', '&&')
  }
  return {
    label: 'Open Recent',
    enabled: files.length > 0,
    submenu: [
      ...files.map((path): MenuItemConstructorOptions => ({ label: label(path), toolTip: path, click: () => openRecent(path) })),
      { type: 'separator' },
      { label: 'Clear Menu', click: clearRecent }
    ]
  }
}

function openRecent(path: string): void {
  if (mainWindow) return sendOpenFile(path)
  // macOS: the app keeps running without a window.
  pendingOpenPath = path
  createWindow()
}

function clearRecent(): void {
  settings.recentFiles = []
  app.clearRecentDocuments()
  void saveSettings()
  buildMenu()
  send('settings:changed', settings)
}

function buildMenu(): void {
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
              { role: 'about' },
              { type: 'separator' },
              cmd('preferences', 'Settings…', 'Cmd+,'),
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' }
            ]
          } as MenuItemConstructorOptions
        ]
      : []),
    {
      label: 'File',
      submenu: [
        cmd('new-database', 'New Database…', 'CmdOrCtrl+Shift+N'),
        cmd('open-database', 'Open Database…', 'CmdOrCtrl+O'),
        recentMenu(),
        { type: 'separator' },
        cmd('save', 'Save', 'CmdOrCtrl+S'),
        cmd('save-as', 'Save As…', 'CmdOrCtrl+Shift+S'),
        { type: 'separator' },
        cmd('database-settings', 'Database Settings…', 'CmdOrCtrl+Shift+,'),
        { type: 'separator' },
        cmd('lock', 'Lock Database', 'CmdOrCtrl+L'),
        cmd('close-database', 'Close Database', 'CmdOrCtrl+W'),
        ...(isMac ? [] : ([{ type: 'separator' }, cmd('preferences', 'Settings…', 'Ctrl+,'), { type: 'separator' }, { role: 'quit' }] as MenuItemConstructorOptions[]))
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        cmd('find', 'Find', 'CmdOrCtrl+F')
      ]
    },
    {
      label: 'Entry',
      submenu: [
        cmd('add-entry', 'Add Entry', 'CmdOrCtrl+N'),
        cmd('add-group', 'Add Group', 'CmdOrCtrl+Alt+N'),
        cmd('edit', 'Edit', 'CmdOrCtrl+E'),
        cmd('duplicate', 'Duplicate', 'CmdOrCtrl+D'),
        cmd('delete', 'Delete', isMac ? 'Cmd+Backspace' : 'Delete'),
        { type: 'separator' },
        // ⌘C / Ctrl+C in the entry list copies the password (as in KeePass, KeePassXC and KeeWeb),
        // so copying the item itself gets its own shortcut. ⌘V / Ctrl+V pastes when the list or tree has focus.
        cmd('copy-item', 'Copy Entry or Group', 'CmdOrCtrl+Alt+C'),
        cmd('paste-item', 'Paste Entry or Group'),
        { type: 'separator' },
        cmd('copy-username', 'Copy Username', 'CmdOrCtrl+B'),
        cmd('copy-password', 'Copy Password', 'CmdOrCtrl+Shift+C'),
        cmd('copy-totp', 'Copy One-Time Code', 'CmdOrCtrl+T'),
        cmd('copy-url', 'Copy URL', 'CmdOrCtrl+U'),
        { type: 'separator' },
        cmd('password-generator', 'Password Generator…', 'CmdOrCtrl+G')
      ]
    },
    {
      label: 'View',
      submenu: [
        cmd('toggle-inspector', 'Toggle Inspector', 'CmdOrCtrl+I'),
        {
          label: 'Toolbar',
          submenu: [
            ...(
              [
                ['icons-text', 'Icon and Text'],
                ['icons', 'Icon Only'],
                ['hidden', 'Hide Toolbar']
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
                ['top', 'Toolbar at Top'],
                ['bottom', 'Toolbar at Bottom']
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
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        // macOS adds a second item (Fn F) next to the role's own and doesn't always hide one of
        // them. It leaves an item with its own click handler alone.
        isMac
          ? {
              label: 'Toggle Full Screen',
              accelerator: 'Ctrl+Cmd+F',
              click: () => {
                const w = BrowserWindow.getFocusedWindow()
                if (w?.isFullScreenable()) w.setFullScreen(!w.isFullScreen())
              }
            }
          : { role: 'togglefullscreen' },
        ...(isDev ? ([{ role: 'reload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[]) : [])
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        // Tabs: one per open database.
        cmd('next-tab', 'Show Next Database', 'Ctrl+Tab'),
        cmd('previous-tab', 'Show Previous Database', 'Ctrl+Shift+Tab'),
        ...(isMac ? ([{ type: 'separator' }, { role: 'front' }] as MenuItemConstructorOptions[]) : [])
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ---------------------------------------------------------------- IPC

function requireAllowed(path: unknown): string {
  if (typeof path !== 'string' || !allowedPaths.has(path)) throw new Error('Access to this file was not granted.')
  return path
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

const kdbxFilters = [
  { name: 'KeePass Database', extensions: ['kdbx'] },
  { name: 'All Files', extensions: ['*'] }
]

let clipboardTimer: NodeJS.Timeout | null = null
let lastSecret: string | null = null

/** Clears the clipboard only if it still holds the secret KeeStore put there. */
async function clearSecretFromClipboard(): Promise<void> {
  const secret = lastSecret
  lastSecret = null
  if (clipboardTimer) clearTimeout(clipboardTimer)
  clipboardTimer = null
  if (secret !== null && (await clipboard.readText()) === secret) clipboard.clear()
}

function registerIpc(): void {
  ipcMain.handle('dialog:open-database', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, { properties: ['openFile'], filters: kdbxFilters })
    if (r.canceled || !r.filePaths[0]) return null
    allowedPaths.add(r.filePaths[0])
    return r.filePaths[0]
  })

  ipcMain.handle('dialog:save-database', async (_e, name: string) => {
    const r = await dialog.showSaveDialog(mainWindow!, {
      defaultPath: `${String(name || 'Database').replace(/[\\/:*?"<>|]/g, '_')}.kdbx`,
      filters: kdbxFilters
    })
    if (r.canceled || !r.filePath) return null
    allowedPaths.add(r.filePath)
    return r.filePath
  })

  ipcMain.handle('dialog:open-keyfile', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, { title: 'Choose Key File', properties: ['openFile'] })
    if (r.canceled || !r.filePaths[0]) return null
    chosenKeyFiles.add(r.filePaths[0])
    return { name: basename(r.filePaths[0]), path: r.filePaths[0], data: toArrayBuffer(await readFile(r.filePaths[0])) }
  })

  // Remembered key files: the window names a database it may open, never a key file path to read.
  ipcMain.handle('keyfile:status', async (_e, dbPath: unknown) => {
    const keyPath = settings.keyFiles[requireAllowed(dbPath)]
    if (!keyPath) return null
    const exists = await stat(keyPath).then((st) => st.isFile(), () => false)
    return { path: keyPath, exists }
  })
  ipcMain.handle('keyfile:read', async (_e, dbPath: unknown) => {
    const keyPath = settings.keyFiles[requireAllowed(dbPath)]
    if (!keyPath) throw new Error('No key file is remembered for this database.')
    return { name: basename(keyPath), data: toArrayBuffer(await readFile(keyPath)) }
  })
  ipcMain.handle('keyfile:remember', async (_e, dbPath: unknown, keyPath: unknown) => {
    const db = requireAllowed(dbPath)
    if (keyPath === null) {
      if (!(db in settings.keyFiles)) return settings
      delete settings.keyFiles[db]
    } else {
      if (typeof keyPath !== 'string' || (!chosenKeyFiles.has(keyPath) && settings.keyFiles[db] !== keyPath)) {
        throw new Error('Only a key file chosen in KeeStore can be remembered.')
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

  ipcMain.handle('dialog:save-keyfile', async (_e, data: ArrayBuffer) => {
    const r = await dialog.showSaveDialog(mainWindow!, { title: 'Save Key File', defaultPath: 'KeeStore.keyx' })
    if (r.canceled || !r.filePath) return null
    await writeFile(r.filePath, Buffer.from(data))
    return r.filePath
  })

  ipcMain.handle('dialog:save-attachment', async (_e, name: string, data: ArrayBuffer) => {
    const r = await dialog.showSaveDialog(mainWindow!, { defaultPath: basename(String(name)) })
    if (r.canceled || !r.filePath) return false
    await writeFile(r.filePath, Buffer.from(data))
    return true
  })

  ipcMain.handle('dialog:open-attachment', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, { title: 'Attach File', properties: ['openFile'] })
    if (r.canceled || !r.filePaths[0]) return null
    return { name: basename(r.filePaths[0]), data: toArrayBuffer(await readFile(r.filePaths[0])) }
  })

  ipcMain.handle('fs:read-database', async (_e, path: unknown) => {
    const p = requireAllowed(path)
    const data = toArrayBuffer(await readFile(p))
    addRecent(p)
    return data
  })

  ipcMain.handle('fs:write-database', async (_e, path: unknown, data: ArrayBuffer) => {
    const p = requireAllowed(path)
    // Write to a temporary file first, then rename, so a crash never leaves a half-written database.
    const tmp = `${p}.keestore-tmp`
    try {
      await writeFile(tmp, Buffer.from(data))
      await rename(tmp, p)
    } catch (err) {
      await unlink(tmp).catch(() => undefined)
      throw err
    }
    addRecent(p)
  })

  // Polling, rather than native file events: it also works for files that cloud drives
  // replace or update in the background, and for network folders.
  ipcMain.on('fs:watch', (_e, paths: unknown) => {
    const wanted = new Set(Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string' && allowedPaths.has(p)) : [])
    for (const p of watchedFiles) {
      if (!wanted.has(p)) {
        unwatchFile(p)
        watchedFiles.delete(p)
      }
    }
    for (const p of wanted) {
      if (watchedFiles.has(p)) continue
      watchedFiles.add(p)
      watchFile(p, { interval: 2000 }, (cur: Stats, prev: Stats) => {
        if (cur.mtimeMs !== prev.mtimeMs || cur.size !== prev.size) send('fs:changed', p)
      })
    }
  })

  ipcMain.handle('settings:get', () => settings)
  ipcMain.handle('settings:set', (_e, patch: Partial<Settings>) => updateSettings(patch))

  ipcMain.handle('dialog:open-image', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      title: 'Choose Icon Image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'svg', 'bmp'] }]
    })
    const path = r.filePaths[0]
    if (r.canceled || !path) return null
    if ((await stat(path)).size > 2 * 1024 * 1024) throw new Error('The image is larger than 2 MB.')
    return { name: basename(path), data: toArrayBuffer(await readFile(path)) }
  })

  ipcMain.handle('menu:context', (e, items: unknown) => showContextMenu(BrowserWindow.fromWebContents(e.sender), items))

  ipcMain.handle('clipboard:copy-text', (_e, text: string) => clipboard.writeText(String(text)))
  ipcMain.handle('clipboard:copy-secret', async (_e, text: string) => {
    if (clipboardTimer) clearTimeout(clipboardTimer)
    lastSecret = String(text)
    await clipboard.writeText(lastSecret)
    if (settings.clipboardClearSeconds > 0) {
      clipboardTimer = setTimeout(() => void clearSecretFromClipboard(), settings.clipboardClearSeconds * 1000)
    }
  })

  ipcMain.on('document:state', (_e, state: typeof documentState) => {
    const before = documentState.browserDoc
    const browserDoc = typeof state.browserDoc === 'string' ? state.browserDoc : null
    documentState = { title: String(state.title), edited: !!state.edited, open: !!state.open, browserDoc }
    // Like KeePassXC: the extension asks for the database hash again and re-tests its
    // connection whenever the database answering it changes (tab switch, lock, unlock).
    if (before !== browserDoc) browserServer.broadcastLockState(browserDoc !== null)
    mainWindow?.setTitle(documentState.title)
    if (isMac) mainWindow?.setDocumentEdited(documentState.edited)
  })
}

// ---------------------------------------------------------------- browser integration

const pendingBrowserRequests = new Map<number, (reply: BrowserReply) => void>()

const browserServer = new BrowserServer({
  isOpen: () => documentState.open && !!mainWindow,
  focus: focusWindow,
  handle: (request) =>
    new Promise<BrowserReply>((resolve) => {
      if (!mainWindow) return resolve({ error: ERR.DATABASE_NOT_OPENED })
      pendingBrowserRequests.set(request.id, resolve)
      send('browser:request', request)
    })
})

function failBrowserRequests(): void {
  for (const resolve of pendingBrowserRequests.values()) resolve({ error: ERR.TIMEOUT_OR_NOT_CONNECTED })
  pendingBrowserRequests.clear()
}

function applyBrowserIntegration(): void {
  if (settings.browserIntegration) browserServer.start()
  else {
    browserServer.stop()
    failBrowserRequests()
  }
}

function focusWindow(): void {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  if (isMac) app.focus({ steal: true })
  mainWindow.focus()
}

/** Keeps only a well-formed reply from the renderer. */
function sanitizeBrowserReply(reply: unknown): BrowserReply {
  const r = reply as { params?: unknown; error?: unknown } | null
  if (r && typeof r.error === 'number' && Number.isInteger(r.error)) return { error: r.error }
  if (r && r.params && typeof r.params === 'object' && !Array.isArray(r.params)) return { params: r.params as Record<string, unknown> }
  return { error: ERR.TIMEOUT_OR_NOT_CONNECTED }
}

function registerBrowserIpc(): void {
  ipcMain.on('browser:reply', (e, id: unknown, reply: unknown) => {
    if (e.sender !== mainWindow?.webContents || typeof id !== 'number') return
    const resolve = pendingBrowserRequests.get(id)
    if (!resolve) return
    pendingBrowserRequests.delete(id)
    resolve(sanitizeBrowserReply(reply))
  })
  ipcMain.handle('browser:hosts', () => browserHosts())
  ipcMain.handle('browser:set-host', (_e, id: unknown, enabled: unknown) => setBrowserHost(String(id), !!enabled))
  ipcMain.on('window:focus', focusWindow)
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

function showContextMenu(window: BrowserWindow | null, items: unknown): Promise<string | null> {
  return new Promise((resolve) => {
    let chosen: string | null = null
    const menu = Menu.buildFromTemplate(contextTemplate(items, (id) => (chosen = id)))
    if (!window || menu.items.length === 0) return resolve(null)
    // On some platforms the close callback runs before the click handler, so wait a tick.
    menu.popup({ window, callback: () => setTimeout(() => resolve(chosen), 0) })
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
    const file = fileFromArgv(argv)
    if (file) sendOpenFile(file)
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.on('open-file', (e, path) => {
    e.preventDefault()
    if (mainWindow) sendOpenFile(path)
    else pendingOpenPath = path
  })

  void app.whenReady().then(async () => {
    // A password manager never needs camera, notifications, geolocation…
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    await loadSettings()
    const argFile = fileFromArgv(process.argv)
    if (argFile) {
      allowedPaths.add(argFile)
      pendingOpenPath = argFile
    }
    registerIpc()
    registerBrowserIpc()
    buildMenu()
    createWindow()
    startLockMonitor()
    applyBrowserIntegration()
    // Keep the registered program path current if KeeStore was moved or updated. (Not for
    // development copies: the manifests are shared, and a test profile must not take them over.)
    if (app.isPackaged) void refreshBrowserHosts()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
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
    if (lastSecret === null && pendingSettingsWrites === 0) return
    e.preventDefault()
    if (holdingQuit) return
    holdingQuit = true
    const clear = lastSecret === null ? Promise.resolve() : clearSecretFromClipboard()
    void Promise.allSettled([clear, settingsWrite]).then(() => {
      holdingQuit = false
      readyToQuit = true
      app.quit()
    })
  })
  app.on('window-all-closed', () => {
    if (!isMac) app.quit()
  })
  app.on('will-quit', () => browserServer.stop())
}
