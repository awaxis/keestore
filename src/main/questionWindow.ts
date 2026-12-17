/**
 * The browser extension's questions, in a small window of their own (CR-069): above every window, on the screen
 * with the mouse pointer, so they are seen where the user is, wherever the main window is. Its page gets only what a
 * question shows (sites, entry titles and user names), never a password, and gives the answer to the main process.
 */
import { app, BrowserWindow, ipcMain, screen, type IpcMainEvent } from 'electron'
import { join } from 'node:path'
import type { BrowserQuestion } from '../shared/engine'
import { QuestionQueue } from './browser/questions'

export const QUESTION_WIDTH = 480
const MIN_HEIGHT = 120
const MAX_HEIGHT = 640

export interface QuestionHost {
  isMac: boolean
  isDev: boolean
  locale(): string
  /** Settings → Language. */
  language(): string
}

export class QuestionWindow {
  private window: BrowserWindow | null = null
  private loaded: Promise<void> | null = null
  private readonly queue = new QuestionQueue(() => void this.update())

  /** macOS: whether KeeStore is the active app, and whether it was when the questions came up. */
  private appActive = false
  private wasActive = true

  constructor(private readonly host: QuestionHost) {
    if (host.isMac) {
      app.on('did-become-active', () => (this.appActive = true))
      app.on('did-resign-active', () => (this.appActive = false))
    }
  }

  /** Asks the user; null when the question goes unanswered. */
  ask(question: BrowserQuestion): Promise<unknown> {
    return this.queue.ask(question)
  }

  /** Every waiting question goes unanswered. */
  cancelAll(): void {
    this.queue.cancelAll()
  }

  get visible(): boolean {
    return !!this.window && !this.window.isDestroyed() && this.window.isVisible()
  }

  isQuestionWindow(sender: Electron.WebContents): boolean {
    return !!this.window && !this.window.isDestroyed() && sender === this.window.webContents
  }

  private create(): BrowserWindow {
    const w = new BrowserWindow({
      width: QUESTION_WIDTH,
      height: 200,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      ...(this.host.isMac ? { type: 'panel' as const } : {}),
      roundedCorners: true,
      title: 'KeeStore',
      backgroundColor: '#00000000',
      webPreferences: {
        preload: join(__dirname, '../preload/question.js'),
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
    w.webContents.on('will-navigate', (e) => e.preventDefault())
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // Closed (or its page gone): its questions go unanswered rather than wait for ever.
    w.on('closed', () => {
      if (this.window !== w) return
      this.window = null
      this.loaded = null
      this.queue.cancelAll()
    })
    w.webContents.on('render-process-gone', () => w.destroy())
    this.loaded = new Promise((resolve) => w.webContents.once('did-finish-load', () => resolve()))
    if (process.env.ELECTRON_RENDERER_URL) void w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/question.html`)
    else void w.loadFile(join(__dirname, '../renderer/question.html'))
    return w
  }

  /** Centred in the upper third of the screen with the pointer, as the search panel. */
  private place(w: BrowserWindow): void {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const { height } = w.getBounds()
    w.setBounds({ x: Math.round(area.x + (area.width - QUESTION_WIDTH) / 2), y: Math.round(area.y + area.height * 0.2), width: QUESTION_WIDTH, height })
  }

  private async update(): Promise<void> {
    const shown = this.queue.current
    if (!shown) {
      if (this.visible) this.leave(this.window!)
      return
    }
    let w = this.window
    if (!w || w.isDestroyed()) w = this.window = this.create()
    await this.loaded
    if (w.isDestroyed()) return
    w.webContents.send('question:show', shown)
    if (!w.isVisible()) {
      this.wasActive = !this.host.isMac || this.appActive
      this.place(w)
      // As the search panel: a panel takes the keys without making KeeStore the active app, so once
      // answered the browser is in front again, not the main window (macOS brings forward the active
      // app's next window).
      w.show()
      w.focus()
    }
  }

  /**
   * Hides the window. On macOS, moving it by its top line makes KeeStore the active app: hidden then, macOS would
   * bring the main window forward, over the browser. So when KeeStore wasn't active before the questions and the user
   * is still in this window, KeeStore hides (as Cmd-H) and the browser comes back in front.
   */
  private leave(w: BrowserWindow): void {
    const giveBack = this.host.isMac && !this.wasActive && this.appActive && w.isFocused()
    w.hide()
    if (giveBack) app.hide()
  }

  register(): void {
    const fromWindow =
      <A extends unknown[]>(fn: (...args: A) => void) =>
      (e: IpcMainEvent, ...args: A): void => {
        if (this.isQuestionWindow(e.sender)) fn(...args)
      }
    ipcMain.handle('question:language', (e) => (this.isQuestionWindow(e.sender) ? this.host.language() : 'system'))
    ipcMain.on(
      'question:answer',
      fromWindow((key: unknown, answer: unknown) => {
        if (typeof key === 'number') this.queue.answer(key, answer)
      })
    )
    ipcMain.on(
      'question:resize',
      fromWindow((height: unknown) => {
        const w = this.window
        if (!w || typeof height !== 'number' || !Number.isFinite(height)) return
        const h = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(height)))
        const b = w.getBounds()
        if (b.height !== h) w.setBounds({ ...b, height: h })
      })
    )
  }
}
