/**
 * KeeStore's own notifications (CR-069): small cards in the upper right corner of the screen with the mouse pointer,
 * closing by themselves. Used instead of the system's, which macOS shows only for signed apps, unless Settings →
 * Browser asks for system notifications. The window never takes the focus: the user stays in the browser.
 */
import { BrowserWindow, ipcMain, screen, type IpcMainEvent } from 'electron'
import { join } from 'node:path'

export const NOTICE_WIDTH = 340
const MARGIN = 12
const MAX_HEIGHT = 480
/** How long a notice stays. */
export const NOTICE_MS = 6000
/** At most this many at once: the oldest goes. */
const MAX_NOTICES = 4
/** The page's leaving animation: the window hides after it. */
export const LEAVE_MS = 200

export interface Notice {
  id: number
  title: string
  body: string
}

export interface NoticeHost {
  isMac: boolean
  isDev: boolean
}

export class NoticeWindow {
  private window: BrowserWindow | null = null
  private loaded: Promise<void> | null = null
  private notices: Notice[] = []
  private readonly timers = new Map<number, NodeJS.Timeout>()
  private nextId = 1
  private hiding: NodeJS.Timeout | null = null

  constructor(private readonly host: NoticeHost) {}

  /** Shows a notice; it closes after a few seconds, or when clicked. */
  show(title: string, body: string): void {
    const notice = { id: this.nextId++, title, body }
    this.notices = [...this.notices, notice].slice(-MAX_NOTICES)
    for (const id of this.timers.keys()) if (!this.notices.some((n) => n.id === id)) this.clearTimer(id)
    this.timers.set(
      notice.id,
      setTimeout(() => this.dismiss(notice.id), NOTICE_MS)
    )
    void this.update()
  }

  /** The notices shown, oldest first. */
  get shown(): readonly Notice[] {
    return this.notices
  }

  get visible(): boolean {
    return !!this.window && !this.window.isDestroyed() && this.window.isVisible()
  }

  private dismiss(id: number): void {
    this.clearTimer(id)
    const left = this.notices.filter((n) => n.id !== id)
    if (left.length === this.notices.length) return
    this.notices = left
    void this.update()
  }

  private clearTimer(id: number): void {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
  }

  private isNoticeWindow(sender: Electron.WebContents): boolean {
    return !!this.window && !this.window.isDestroyed() && sender === this.window.webContents
  }

  private create(): BrowserWindow {
    const w = new BrowserWindow({
      width: NOTICE_WIDTH,
      height: 80,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      ...(this.host.isMac ? { type: 'panel' as const } : {}),
      title: 'KeeStore',
      webPreferences: {
        preload: join(__dirname, '../preload/question.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        devTools: this.host.isDev
      }
    })
    if (this.host.isMac) w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    w.setAlwaysOnTop(true, 'pop-up-menu')
    w.webContents.on('will-navigate', (e) => e.preventDefault())
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.on('closed', () => {
      if (this.window !== w) return
      this.window = null
      this.loaded = null
    })
    w.webContents.on('render-process-gone', () => w.destroy())
    this.loaded = new Promise((resolve) => w.webContents.once('did-finish-load', () => resolve()))
    if (process.env.ELECTRON_RENDERER_URL) void w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/question.html#notice`)
    else void w.loadFile(join(__dirname, '../renderer/question.html'), { hash: 'notice' })
    return w
  }

  /** The upper right corner of the screen with the pointer. */
  private place(w: BrowserWindow, height: number): void {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    w.setBounds({ x: area.x + area.width - NOTICE_WIDTH - MARGIN, y: area.y + MARGIN, width: NOTICE_WIDTH, height })
  }

  private async update(): Promise<void> {
    if (this.hiding) clearTimeout(this.hiding)
    this.hiding = null
    if (this.notices.length === 0) {
      if (!this.visible) return
      const w = this.window!
      w.webContents.send('notice:show', [])
      this.hiding = setTimeout(() => {
        this.hiding = null
        if (this.notices.length === 0 && !w.isDestroyed()) w.hide()
      }, LEAVE_MS)
      return
    }
    let w = this.window
    if (!w || w.isDestroyed()) w = this.window = this.create()
    await this.loaded
    if (w.isDestroyed()) return
    w.webContents.send('notice:show', this.notices)
    if (!w.isVisible()) {
      this.place(w, w.getBounds().height)
      w.showInactive()
    }
  }

  register(): void {
    const fromWindow =
      <A extends unknown[]>(fn: (...args: A) => void) =>
      (e: IpcMainEvent, ...args: A): void => {
        if (this.isNoticeWindow(e.sender)) fn(...args)
      }
    ipcMain.on(
      'notice:dismiss',
      fromWindow((id: unknown) => {
        if (typeof id === 'number') this.dismiss(id)
      })
    )
    ipcMain.on(
      'notice:resize',
      fromWindow((height: unknown) => {
        const w = this.window
        if (!w || typeof height !== 'number' || !Number.isFinite(height)) return
        const h = Math.max(1, Math.min(MAX_HEIGHT, Math.ceil(height)))
        if (w.getBounds().height !== h) this.place(w, h)
      })
    )
  }
}
