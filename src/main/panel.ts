/**
 * The compact search panel (CR-020): a small window that a global shortcut brings up over any
 * application. It holds no database: the main process asks the vault engine for what it shows, and copies
 * and types from there (CR-057 part 4). Unlocking, showing and editing are done by the main window's page.
 */
import { BrowserWindow, globalShortcut, ipcMain, screen, type IpcMainInvokeEvent, type IpcMainEvent } from 'electron'
import { join } from 'node:path'
import { unlockedDocs, type DocumentState, type EngineResult, type Settings, type VaultCopyResult } from '../shared/api'
import type { EngineRequest } from '../shared/engine'
import { sanitizeSteps, type TypeResult, type TypeStep } from '../shared/autotype'
import { t } from '../shared/i18n'
import { defaultPanelShortcut, PANEL_ACTIONS, sanitizePanelRequest, sanitizeShortcut, sanitizeTotp, sanitizeTypeRequest, searchReply, type LockedDatabase, type PanelAction, type PanelChip, type PanelReply, type PanelRequest, type PanelSearchReply, type PanelState, type ShortcutStatus } from '../shared/panel'
import type { Leaving } from './native/typist'

export const PANEL_WIDTH = 640

const fileName = (path: string): string => path.split(/[\\/]/).pop() ?? path
const MIN_HEIGHT = 64
const MAX_HEIGHT = 560

export interface PanelHost {
  isMac: boolean
  isDev: boolean
  wayland(): boolean
  locale(): string
  settings(): Settings
  /**
   * The window showing a database (CR-059), or the window in front for `null`, if its page has loaded. It unlocks,
   * shows and edits for the panel.
   */
  mainPage(doc: string | null): BrowserWindow | null
  /** Brings up the window showing a database (the one in front for none), opening one if there is none. */
  showMain(doc?: string): void
  /** Opens a database from the recent list in the main window. */
  openRecent(path: string): void
  /** What the main window holds: its tabs, which are unlocked, its search options. */
  documents(): DocumentState
  /** Asks the vault engine as the main process. */
  vault(request: EngineRequest): Promise<EngineResult>
  /** Copies a field of an entry ('totp': its current code) from the vault to the clipboard. */
  copy(doc: string, entry: string, field: 'UserName' | 'Password' | 'URL' | 'totp'): Promise<VaultCopyResult>
  /** An entry was copied from, typed, or its website opened (CR-096). */
  used(entry: string): void
  /** The window showing the database says what was copied, as when it copies itself. */
  copied(what: 'user' | 'password' | 'url' | 'totp', doc: string): void
  /** Whether Touch ID can unlock this database now. */
  touchIdReady(doc: string): boolean
  /** Opens an http(s) address in the browser. */
  openExternal(url: string): void
  /**
   * What to type for an entry (CR-057 part 3: asked of the vault engine, never of a window). `sequence`: null for the
   * association matching `window`, else the entry's own.
   */
  steps(doc: string, entry: string, sequence: string | null, window: string | null): Promise<{ steps: unknown } | { error: string }>
  /** Types into the application in front, getting out of its way first. */
  type(window: BrowserWindow, leaving: Leaving, steps: TypeStep[]): Promise<TypeResult | 'library'>
  /** macOS: shows where KeeStore may be allowed to type. */
  autoTypePermission(): void
  /** The title of the window in front (CR-030), null when it can't be read. */
  windowTitle(): string | null
}

/** Why auto-type did nothing, as the main window says it. */
export function typeMessage(result: Exclude<TypeResult, 'done'> | 'library'): string {
  switch (result) {
    case 'busy':
      return t('autotype.busy')
    case 'no-app':
      return t('autotype.no-app')
    case 'modifiers':
      return t('autotype.modifiers')
    case 'pressed':
      return t('autotype.pressed')
    case 'blocked':
      return t('autotype.blocked')
    case 'wayland':
      return t('autotype.wayland')
    case 'characters':
      return t('autotype.characterRoom')
    case 'library':
      return t('autotype.library')
    case 'untrusted':
      return t('autotype.permissionText')
    case 'stopped':
      return t('autotype.stopped')
    default:
      return t('autotype.failed')
  }
}

/** How long the main window's page may take to answer. Unlocking derives a key; Touch ID waits for a finger. */
const timeoutOf = (r: PanelRequest): number => (r.type === 'unlock' || r.type === 'touch-id' ? 120_000 : 15_000)

export class SearchPanel {
  private window: BrowserWindow | null = null
  private next = 1
  private readonly pending = new Map<number, { resolve: (reply: PanelReply | null) => void; from: Electron.WebContents }>()
  /** While above zero, losing the focus does not hide the panel: a menu or Touch ID is up. */
  private holding = 0
  private shortcut: string | null = null
  private status: ShortcutStatus = 'off'
  /**
   * The title of the window that was in front when the panel came up (CR-030). Kept in memory until the
   * panel comes up again; given to the main window's page only, never to the panel, never stored or logged.
   */
  private title: string | null = null

  constructor(private readonly host: PanelHost) {}

  // ---------------------------------------------------------------- window

  private create(): BrowserWindow {
    const w = new BrowserWindow({
      width: PANEL_WIDTH,
      height: 120,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // macOS: a panel comes up over full-screen applications and leaves the one in front active.
      ...(this.host.isMac ? { type: 'panel' as const } : {}),
      roundedCorners: true,
      title: 'KeeStore',
      backgroundColor: '#00000000',
      webPreferences: {
        preload: join(__dirname, '../preload/panel.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        devTools: this.host.isDev,
        additionalArguments: [`--keestore-locale=${this.host.locale()}`]
      }
    })
    if (this.host.isMac) w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    w.setAlwaysOnTop(true, 'pop-up-menu')
    w.on('blur', () => {
      if (this.holding === 0) w.hide()
    })
    // The page drops the one-time code it showed.
    w.on('hide', () => {
      if (!w.isDestroyed()) w.webContents.send('panel:hidden', { keepSearch: this.host.settings().panelKeepSearch === true })
    })
    w.webContents.on('will-navigate', (e) => e.preventDefault())
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.on('closed', () => {
      if (this.window === w) this.window = null
    })
    if (process.env.ELECTRON_RENDERER_URL) void w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/panel.html`)
    else void w.loadFile(join(__dirname, '../renderer/panel.html'))
    return w
  }

  isPanel(sender: Electron.WebContents): boolean {
    return !!this.window && !this.window.isDestroyed() && sender === this.window.webContents
  }

  get visible(): boolean {
    return !!this.window && !this.window.isDestroyed() && this.window.isVisible()
  }

  /** Centred on the screen with the pointer, in its upper third, as Spotlight. */
  private place(w: BrowserWindow): void {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const { height } = w.getBounds()
    w.setBounds({
      x: Math.round(area.x + (area.width - PANEL_WIDTH) / 2),
      y: Math.round(area.y + area.height * 0.2),
      width: PANEL_WIDTH,
      height
    })
  }

  /** `forBrowser`: shown for the browser extension, to unlock a database (CR-069). */
  show(forBrowser = false): void {
    // Read before the panel is in front: the window it types into is the one in front now.
    if (!this.visible) this.title = this.readTitle()
    let w = this.window
    if (!w || w.isDestroyed()) w = this.window = this.create()
    const shown = w
    const reveal = (): void => {
      if (shown.isDestroyed()) return
      this.place(shown)
      shown.webContents.send('panel:shown', { keepSearch: this.host.settings().panelKeepSearch === true, forBrowser })
      shown.show()
      shown.focus()
    }
    if (shown.webContents.isLoading()) shown.webContents.once('did-finish-load', reveal)
    else reveal()
  }

  private readTitle(): string | null {
    try {
      return this.host.windowTitle()
    } catch {
      // A library that can't be loaded, or an application that doesn't answer: no title.
      return null
    }
  }

  toggle(): void {
    if (this.visible && this.window!.isFocused()) this.hide()
    else this.show()
  }

  hide(): void {
    if (this.visible) this.window!.hide()
  }

  /** The main window's page is gone: its answers will not come. */
  pageGone(): void {
    for (const { resolve } of this.pending.values()) resolve(null)
    this.pending.clear()
    this.changed()
  }

  /** Databases were opened, closed, locked or unlocked. */
  changed(): void {
    if (this.visible) this.window!.webContents.send('panel:changed')
  }

  destroy(): void {
    this.pageGone()
    if (this.window && !this.window.isDestroyed()) this.window.destroy()
    this.window = null
  }

  /** Keeps the panel up while `during` runs, even if it loses the focus. */
  async hold<T>(during: Promise<T>): Promise<T> {
    this.holding++
    try {
      return await during
    } finally {
      this.holding--
    }
  }

  // ---------------------------------------------------------------- shortcut

  /** Registers the shortcut chosen in the settings, replacing the one before. */
  applyShortcut(): void {
    const chosen = this.host.settings().panelShortcut
    const wanted = chosen === null ? defaultPanelShortcut(process.platform) : sanitizeShortcut(chosen) || ''
    if (wanted === this.shortcut && this.status === 'ok') return
    if (this.shortcut) globalShortcut.unregister(this.shortcut)
    this.shortcut = null
    if (!wanted) {
      this.status = 'off'
      return
    }
    let ok = false
    try {
      ok = globalShortcut.register(wanted, () => this.toggle())
    } catch {
      ok = false
    }
    if (ok) this.shortcut = wanted
    // Most Wayland compositors give no global shortcut to applications.
    this.status = ok ? 'ok' : this.host.wayland() ? 'unsupported' : 'taken'
  }

  shortcutStatus(): ShortcutStatus {
    return this.status
  }

  /** The shortcut in use, to show in the menu. */
  activeShortcut(): string | null {
    return this.status === 'ok' ? this.shortcut : null
  }

  // ---------------------------------------------------------------- questions to the main window

  /** Asks the main window's page. Null if it can't answer. */
  private ask(request: PanelRequest): Promise<PanelReply | null> {
    const main = this.host.mainPage('doc' in request ? request.doc : null)
    if (!main) return Promise.resolve(null)
    const id = this.next++
    const from = main.webContents
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve(null)
      }, timeoutOf(request))
      this.pending.set(id, {
        from,
        resolve: (reply) => {
          clearTimeout(timer)
          resolve(reply)
        }
      })
      from.send('panel:request', { id, request })
    })
  }

  /** The window's page answers: only the one asked. */
  private reply(e: IpcMainEvent, id: unknown, reply: unknown): void {
    const asked = typeof id === 'number' ? this.pending.get(id) : undefined
    if (!asked || e.sender !== asked.from) return
    this.pending.delete(id as number)
    asked.resolve(reply && typeof reply === 'object' ? (reply as PanelReply) : null)
  }

  private async state(): Promise<PanelState> {
    const docs = this.host.documents()
    const unlocked = unlockedDocs(docs)
    if (unlocked.length) {
      const r = await this.host.vault({ action: 'panelChips', docs: unlocked.map((d) => d.doc), hidePredefined: docs.hidePredefined, hidden: docs.hiddenSearches })
      if (r.ok) return { status: 'open', ...(r.value as { chips: PanelChip[]; tags: PanelChip[] }) }
    }
    if (!docs.tabs.length) {
      const last = this.host.settings().recentFiles[0]
      return { status: 'none', last: last ? { path: last, name: fileName(last) } : null }
    }
    const locked: LockedDatabase[] = docs.tabs
      .filter((tab) => tab.locked && tab.path)
      .map((tab) => ({ doc: tab.id, name: tab.name, path: tab.path!, touchId: this.host.touchIdReady(tab.id) }))
    return { status: 'locked', locked }
  }

  private async search(query: unknown): Promise<ReturnType<typeof searchReply>> {
    if (typeof query !== 'string' || query.length > 1000) return searchReply(null)
    const docs = this.host.documents()
    const r = await this.host.vault({
      action: 'panelSearch',
      docs: unlockedDocs(docs).map(({ doc, name }) => ({ doc, name })),
      query,
      options: { ...docs.searchOptions },
      // Without a query: the entries for the window in front (CR-030). Its title goes to the vault only.
      window: query.trim() ? null : this.title,
      byTitle: this.host.settings().matchWindowTitles
    } as EngineRequest)
    if (!r.ok) return { results: [], error: r.detail ?? t('panel.noAnswer'), forWindow: false }
    return searchReply(r.value as PanelSearchReply)
  }

  /** Whether the entry is in a database the main window has unlocked. */
  private unlocked(doc: unknown, id: unknown): doc is string {
    return typeof doc === 'string' && typeof id === 'string' && id.length > 0 && id.length <= 64 && unlockedDocs(this.host.documents()).some((d) => d.doc === doc)
  }

  /** Copies or opens from the vault; null when done, or the reason. */
  private async fromVault(doc: string, id: string, action: 'user' | 'password' | 'url' | 'totp' | 'open'): Promise<string | null> {
    if (action === 'open') {
      const r = await this.host.vault({ action: 'forClipboard', doc, entry: id, field: 'URL', version: null })
      const value = r.ok ? (r.value as { text: string; viaSecret?: boolean }) : null
      // A secret of another entry never goes into an address (CR-068).
      const url = value && !value.viaSecret ? value.text.trim() : ''
      if (!/^https?:\/\//i.test(url)) return t('toast.nothing')
      this.host.openExternal(url)
      this.host.used(id)
      return null
    }
    const field = ({ user: 'UserName', password: 'Password', url: 'URL', totp: 'totp' } as const)[action]
    const result = await this.host.copy(doc, id, field)
    if (result === 'gone') return t('panel.gone')
    if (result === 'empty') return t('toast.nothing')
    this.host.used(id)
    this.host.copied(action, doc)
    return null
  }

  private async act(doc: unknown, id: unknown, raw: unknown): Promise<string | null> {
    const action = PANEL_ACTIONS.find((a) => a === raw && a !== 'autotype')
    if (!action) return t('autotype.failed')
    if (action === 'show' || action === 'edit') {
      const error = await this.simple(sanitizePanelRequest({ type: 'action', doc, id, action }))
      if (error === null) this.host.showMain(doc as string)
      return error
    }
    if (!this.unlocked(doc, id)) return t('panel.gone')
    try {
      return await this.fromVault(doc, id as string, action as Exclude<PanelAction, 'autotype' | 'show' | 'edit'>)
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    }
  }

  private async totp(doc: unknown, id: unknown): Promise<ReturnType<typeof sanitizeTotp>> {
    // Only while the panel is up, and only the code and its end reach it.
    if (!this.visible || !this.host.settings().panelTotp || !this.unlocked(doc, id)) return null
    const r = await this.host.vault({ action: 'panelTotp', doc, entry: id as string })
    const totp = r.ok ? sanitizeTotp(r.value) : null
    return totp && { ...totp, hidden: this.host.settings().hideTotp !== false }
  }

  /** Null when done, or the reason. */
  private async simple(request: PanelRequest | null): Promise<string | null> {
    if (!request) return t('autotype.failed')
    const reply = await (request.type === 'touch-id' ? this.hold(this.ask(request)) : this.ask(request))
    if (!reply) return t('panel.noAnswer')
    return 'error' in reply ? reply.error : null
  }

  private async autoType(raw: unknown): Promise<{ message: string; permission?: true } | null> {
    const request = sanitizeTypeRequest(raw)
    const w = this.window
    if (!request || !w || !w.isVisible()) return { message: t('autotype.failed') }
    // Enter: the sequence of the entry's window association, if one matches the window (CR-030).
    const reply = await this.host.steps(request.doc, request.id, request.sequence, request.sequence === null ? this.title : null)
    if ('error' in reply) return { message: reply.error }
    const steps = sanitizeSteps(reply.steps)
    if (!steps) return { message: t('autotype.failed') }
    // Typed only while the panel is up and in front: the user is looking at what will be typed.
    if (w.isDestroyed() || !w.isVisible() || !w.isFocused()) return { message: t('autotype.stopped') }
    const main = this.host.mainPage(null)
    const leaving: Leaving = { leave: () => w.hide(), windows: main ? [w, main] : [w] }
    let result: TypeResult | 'library'
    try {
      result = await this.host.type(w, leaving, steps)
    } catch (err) {
      console.error(err)
      result = 'failed'
    }
    if (result === 'done') {
      this.host.used(request.id)
      return null
    }
    // Back, to say why.
    if (!w.isDestroyed() && !w.isVisible()) {
      w.show()
      w.focus()
    }
    return result === 'untrusted' ? { message: typeMessage(result), permission: true } : { message: typeMessage(result) }
  }

  registerIpc(): void {
    const fromPanel =
      <A extends unknown[], R>(fallback: R, handler: (...args: A) => R | Promise<R>) =>
      (e: IpcMainInvokeEvent, ...args: A): R | Promise<R> =>
        this.isPanel(e.sender) ? handler(...args) : fallback
    const onPanel =
      <A extends unknown[]>(handler: (...args: A) => void) =>
      (e: IpcMainEvent, ...args: A): void => {
        if (this.isPanel(e.sender)) handler(...args)
      }

    ipcMain.on('panel:reply', (e, id: unknown, reply: unknown) => this.reply(e, id, reply))
    ipcMain.handle('panel:state', fromPanel(null, () => this.state()))
    ipcMain.handle('panel:search', fromPanel(searchReply(null), (query: unknown) => this.search(query)))
    ipcMain.handle(
      'panel:act',
      fromPanel(null, async (doc: unknown, id: unknown, action: unknown) => {
        const error = await this.act(doc, id, action)
        if (error === null) this.hide()
        return error
      })
    )
    ipcMain.handle('panel:totp', fromPanel(null, (doc: unknown, id: unknown) => this.totp(doc, id)))
    ipcMain.handle('panel:autotype', fromPanel({ message: '' }, (request: unknown) => this.autoType(request)))
    ipcMain.handle('panel:unlock', fromPanel(null, (doc: unknown, password: unknown) => this.simple(sanitizePanelRequest({ type: 'unlock', doc, password }))))
    ipcMain.handle('panel:touch-id', fromPanel(null, (doc: unknown) => this.simple(sanitizePanelRequest({ type: 'touch-id', doc }))))
    ipcMain.handle(
      'panel:open-last',
      fromPanel(undefined, async (path: unknown) => {
        // Only the database the panel was told about: the most recent one.
        if (typeof path !== 'string' || path !== this.host.settings().recentFiles[0]) return
        if (this.host.mainPage(null)) await this.simple(sanitizePanelRequest({ type: 'open-last', path }))
        else this.host.openRecent(path)
      })
    )
    ipcMain.handle('panel:language', fromPanel('system', () => this.host.settings().language))
    ipcMain.on('panel:autotype-permission', onPanel(() => this.host.autoTypePermission()))
    ipcMain.on(
      'panel:resize',
      onPanel((height: unknown) => {
        const w = this.window
        if (!w || typeof height !== 'number' || !Number.isFinite(height)) return
        const h = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(height)))
        const b = w.getBounds()
        if (b.height !== h) w.setBounds({ ...b, height: h })
      })
    )
    ipcMain.on('panel:hide', onPanel(() => this.hide()))
    ipcMain.on(
      'panel:show-main',
      onPanel(() => {
        this.hide()
        this.host.showMain()
      })
    )
  }
}
