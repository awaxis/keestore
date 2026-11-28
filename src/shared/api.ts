export type ToolbarPosition = 'top' | 'bottom'
export type ToolbarStyle = 'icons-text' | 'icons' | 'hidden'

export interface Settings {
  toolbarPosition: ToolbarPosition
  toolbarStyle: ToolbarStyle
  showInspector: boolean
  /** Seconds before a copied secret is cleared from the clipboard. 0 disables clearing. */
  clipboardClearSeconds: number
  /** Minutes of system idle time before the database locks. 0 disables auto-lock. */
  lockAfterIdleMinutes: number
  lockOnSleep: boolean
  /** Answer the KeePassXC-Browser extension. */
  browserIntegration: boolean
  recentFiles: string[]
}

export const defaultSettings: Settings = {
  toolbarPosition: 'top',
  toolbarStyle: 'icons-text',
  showInspector: true,
  clipboardClearSeconds: 30,
  lockAfterIdleMinutes: 10,
  lockOnSleep: true,
  browserIntegration: false,
  recentFiles: []
}

export type MenuCommand =
  | 'new-database'
  | 'open-database'
  | 'save'
  | 'save-as'
  | 'close-database'
  | 'lock'
  | 'add-entry'
  | 'add-group'
  | 'delete'
  | 'edit'
  | 'duplicate'
  | 'copy-item'
  | 'paste-item'
  | 'find'
  | 'copy-username'
  | 'copy-password'
  | 'copy-url'
  | 'toggle-inspector'
  | 'password-generator'
  | 'preferences'
  | 'database-settings'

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
}

/** The renderer's answer: the reply's parameters, or a KeePassXC-Browser error code. */
export type BrowserReply = { params: Record<string, unknown> } | { error: number }

export interface BrowserHostStatus {
  id: string
  name: string
  /** The browser seems to be installed for this user. */
  available: boolean
  /** KeeStore is registered as this browser's KeePassXC-Browser host. */
  installed: boolean
  /** Another app (KeePassXC) is registered instead. */
  otherHost: boolean
}

export type LockReason = 'idle' | 'sleep' | 'screen-lock'

export interface KeeStoreApi {
  platform: 'darwin' | 'win32' | 'linux' | (string & {})
  openDatabaseDialog(): Promise<string | null>
  saveDatabaseDialog(defaultName: string): Promise<string | null>
  /** Opens a key file chosen by the user and returns its bytes. */
  openKeyFileDialog(): Promise<{ name: string; data: ArrayBuffer } | null>
  /** Saves a newly generated key file through a save dialog. */
  saveKeyFileDialog(data: ArrayBuffer): Promise<string | null>
  readDatabase(path: string): Promise<ArrayBuffer>
  writeDatabase(path: string, data: ArrayBuffer): Promise<void>
  saveAttachment(name: string, data: ArrayBuffer): Promise<boolean>
  openAttachmentDialog(): Promise<{ name: string; data: ArrayBuffer } | null>
  /** Lets the user pick an image (PNG, JPEG, GIF, WebP, ICO, SVG) of at most 2 MB. */
  openImageDialog(): Promise<{ name: string; data: ArrayBuffer } | null>
  /** Shows a native context menu at the mouse and resolves with the chosen item's id. */
  showContextMenu(items: ContextMenuItem[]): Promise<string | null>
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  copySecret(text: string): Promise<void>
  copyText(text: string): Promise<void>
  setDocumentState(state: { title: string; edited: boolean; open: boolean }): void
  onMenuCommand(cb: (cmd: MenuCommand) => void): () => void
  onLockRequest(cb: (reason: LockReason) => void): () => void
  onOpenFile(cb: (path: string) => void): () => void
  /** Settings changed from the main process (for example from the View menu). */
  onSettingsChanged(cb: (settings: Settings) => void): () => void
  /** Requests from the browser extension. Answer each with replyToBrowser. */
  onBrowserRequest(cb: (request: BrowserRequest) => void): () => void
  replyToBrowser(id: number, reply: BrowserReply): void
  getBrowserHosts(): Promise<BrowserHostStatus[]>
  setBrowserHost(id: string, enabled: boolean): Promise<BrowserHostStatus[]>
  /** Brings the KeeStore window to the front. */
  focusWindow(): void
}
