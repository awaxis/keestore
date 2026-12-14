/**
 * Starts the vault engine and connects windows to it (CR-057).
 *
 * The engine is a hidden page, not a Node process: Electron's utility processes run without
 * Chromium's sandbox and can read files, start programs and reach the network. A hidden page with
 * `sandbox: true` can do none of that. Its session refuses every request that isn't one of its own
 * files, and it never navigates or opens windows.
 *
 * Each window gets its own MessagePort to the engine: requests and replies go straight between
 * them, not through this process.
 */
import { BrowserWindow, MessageChannelMain, session, type MessagePortMain, type WebContents } from 'electron'
import type { EngineResult } from '../shared/api'
import type { EngineReply, EngineRequest } from '../shared/engine'
import { join } from 'node:path'

export const ENGINE_PARTITION = 'keestore-engine'

/** The name the engine knows a window by (CR-059). */
export const clientKey = (wc: WebContents): string => `w${wc.id}`

export interface EngineHostOptions {
  /** Development: the Vite server the engine's page and its modules come from. */
  devUrl?: string
  devTools: boolean
}

export class EngineHost {
  private win: BrowserWindow | null = null
  private loaded: Promise<void> | null = null
  /** Windows connected to the engine: connected again if the engine has to be started again. */
  private readonly clients = new Set<WebContents>()
  /** The main process's own port to the engine (part 3): copies, auto-type, SSH keys and Touch ID ask through it. */
  private own: MessagePortMain | null = null
  private nextId = 1
  private readonly pending = new Map<number, (result: EngineResult) => void>()

  constructor(private readonly options: EngineHostOptions) {}

  /** Whether a request may leave the engine's session: only the engine's own page and modules. */
  allowed(url: string): boolean {
    if (url.startsWith('file:') || url.startsWith('devtools:')) return true
    const dev = this.options.devUrl
    if (!dev) return false
    const origin = new URL(dev)
    try {
      const u = new URL(url)
      return u.hostname === origin.hostname && u.port === origin.port && /^(https?|wss?):$/.test(u.protocol)
    } catch {
      return false
    }
  }

  private start(): Promise<void> {
    if (this.loaded) return this.loaded
    const ses = session.fromPartition(ENGINE_PARTITION)
    ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !this.allowed(details.url) }))
    ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
    ses.setPermissionCheckHandler(() => false)

    const win = new BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      paintWhenInitiallyHidden: false,
      webPreferences: {
        preload: join(__dirname, '../preload/engine.js'),
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        webgl: false,
        // Never shown: timers and messages must not be slowed down like a background tab's.
        backgroundThrottling: false,
        devTools: this.options.devTools
      }
    })
    this.win = win
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.webContents.on('will-attach-webview', (e) => e.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('render-process-gone', () => this.restart(win))

    const page = this.options.devUrl
      ? win.loadURL(new URL('engine.html', this.options.devUrl.endsWith('/') ? this.options.devUrl : this.options.devUrl + '/').href)
      : win.loadFile(join(__dirname, '../renderer/engine.html'))
    this.loaded = page.then(() => {
      if (this.win !== win || win.isDestroyed()) return
      const { port1, port2 } = new MessageChannelMain()
      win.webContents.postMessage('engine:port', 'main', [port1])
      port2.on('message', (e) => {
        const reply = e.data as EngineReply
        const resolve = this.pending.get(reply?.id)
        if (!resolve) return
        this.pending.delete(reply.id)
        resolve(reply.ok ? { ok: true, value: reply.value } : { ok: false, error: reply.error, ...(typeof reply.detail === 'string' ? { detail: reply.detail } : {}) })
      })
      port2.start()
      this.own = port2
    })
    return this.loaded
  }

  /**
   * Asks the engine as the main process: the secrets it hands on itself are in the answer. `as`: the window it asks
   * for (CR-059), which must own the databases named, and owns the one opened or created.
   */
  async request(request: EngineRequest, as?: string): Promise<EngineResult> {
    await this.start()
    const port = this.own
    if (!port) return { ok: false, error: 'failed' }
    return new Promise((resolve) => {
      const id = this.nextId++
      this.pending.set(id, resolve)
      port.postMessage(as === undefined ? { id, request } : { id, request, as })
    })
  }

  /** The engine's own port went with it: what was asked fails. */
  private dropOwn(): void {
    this.own?.close()
    this.own = null
    for (const resolve of this.pending.values()) resolve({ ok: false, error: 'failed' })
    this.pending.clear()
  }

  /** The engine stopped (crash, killed): its databases are gone. The windows are told, then connected again. */
  private restart(gone: BrowserWindow): void {
    if (this.win !== gone) return
    this.win = null
    this.loaded = null
    this.dropOwn()
    if (!gone.isDestroyed()) gone.destroy()
    for (const wc of [...this.clients]) {
      if (wc.isDestroyed()) continue
      wc.send('engine:gone')
      void this.connect(wc)
    }
  }

  /** Gives a window a new port to the engine. Its previous one, if any, stops answering. */
  async connect(wc: WebContents): Promise<void> {
    if (!this.clients.has(wc)) {
      this.clients.add(wc)
      wc.once('destroyed', () => this.clients.delete(wc))
    }
    await this.start()
    const win = this.win
    if (!win || win.isDestroyed() || wc.isDestroyed()) return
    const { port1, port2 } = new MessageChannelMain()
    win.webContents.postMessage('engine:port', clientKey(wc), [port1])
    wc.postMessage('engine:port', null, [port2])
  }

  /** A window's page reloaded or went away (`key`: its name, see clientKey): its databases lock, as before the engine. */
  reset(key: string): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('engine:reset', key)
  }

  /** The engine's page, for tests and the window list. */
  get webContents(): WebContents | null {
    return this.win && !this.win.isDestroyed() ? this.win.webContents : null
  }

  /** Closes the engine and everything it holds. */
  destroy(): void {
    const win = this.win
    this.win = null
    this.loaded = null
    this.dropOwn()
    this.clients.clear()
    if (win && !win.isDestroyed()) win.destroy()
  }
}
