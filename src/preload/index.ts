import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { ClipboardClear } from '../shared/clipboardClear'
import type { EngineApi, EngineResult, KeeStoreApi, LockReason, MenuCommand, Settings, TabHandoff, UsedEntry } from '../shared/api'
import type { BrowserQuestion, EngineReply } from '../shared/engine'
import type { HostedOverview } from '../shared/hosted'
import type { PanelRequest } from '../shared/panel'
import type { UpdateNotice } from '../shared/updates'

const LOCALE_ARG = '--keestore-locale='
const VERSION_ARG = '--keestore-version='
const WINDOW_ARG = '--keestore-window='

function subscribe<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, value: T): void => cb(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

/**
 * The port to the vault engine (CR-057). It stays here: the page only gets `request`. A request
 * made before the port arrives waits for it; one pending when the engine stops fails.
 */
function engineLink(): EngineApi {
  let port: MessagePort | null = null
  let nextId = 1
  const pending = new Map<number, (result: EngineResult) => void>()
  const waiting: (() => void)[] = []
  const failAll = (): void => {
    for (const resolve of pending.values()) resolve({ ok: false, error: 'failed' })
    pending.clear()
  }
  ipcRenderer.on('engine:port', (e) => {
    if (e.ports.length !== 1) return
    port?.close()
    failAll()
    port = e.ports[0]
    port.onmessage = (m: MessageEvent) => {
      const reply = m.data as EngineReply
      const resolve = pending.get(reply?.id)
      if (!resolve) return
      pending.delete(reply.id)
      resolve(reply.ok ? { ok: true, value: reply.value } : { ok: false, error: reply.error, ...(typeof reply.detail === 'string' ? { detail: reply.detail } : {}) })
    }
    port.start()
    for (const go of waiting.splice(0)) go()
  })
  ipcRenderer.on('engine:gone', () => {
    port?.close()
    port = null
    failAll()
  })
  ipcRenderer.send('engine:connect')
  return {
    request: (request) =>
      new Promise<EngineResult>((resolve) => {
        const send = (): void => {
          const id = nextId++
          pending.set(id, resolve)
          port!.postMessage({ id, request })
        }
        if (port) send()
        else waiting.push(send)
      })
  }
}

const api: KeeStoreApi = {
  engine: engineLink(),
  platform: process.platform,
  systemLocale: process.argv.find((a) => a.startsWith(LOCALE_ARG))?.slice(LOCALE_ARG.length) ?? 'en',
  version: process.argv.find((a) => a.startsWith(VERSION_ARG))?.slice(VERSION_ARG.length) ?? '',
  windowSerial: Number(process.argv.find((a) => a.startsWith(WINDOW_ARG))?.slice(WINDOW_ARG.length)) || 1,
  openDatabaseDialog: () => ipcRenderer.invoke('dialog:open-database'),
  saveDatabaseDialog: (name) => ipcRenderer.invoke('dialog:save-database', name),
  openKeyFileDialog: () => ipcRenderer.invoke('dialog:open-keyfile'),
  createKeyFile: () => ipcRenderer.invoke('keyfile:create'),
  importFile: (kind) => ipcRenderer.invoke('vault:import-file', kind),
  exportFile: (request) => ipcRenderer.invoke('vault:export', request),
  passkeysLoad: (paths, several) => ipcRenderer.invoke('vault:passkey-load', paths, several ?? true),
  passkeyExport: (doc, entry) => ipcRenderer.invoke('vault:passkey-export', doc, entry),
  pathsOfFiles: (files) => files.map((f) => webUtils.getPathForFile(f)).filter((p) => !!p),
  vaultKeyed: (request) => ipcRenderer.invoke('vault:keyed', request),
  shareCreate: (request) => ipcRenderer.invoke('share:create', request),
  shareRevoke: (doc, id) => ipcRenderer.invoke('share:revoke', doc, id),
  shareInfo: (link, doc) => ipcRenderer.invoke('share:info', link, doc ?? null),
  shareStatus: (doc) => ipcRenderer.invoke('share:status', doc),
  shareRefresh: (doc, ids) => ipcRenderer.invoke('share:refresh', doc, ids),
  shareOpen: (link, doc) => ipcRenderer.invoke('share:open', link, doc ?? null),
  shareRevokeRecipient: (doc, id, recipient) => ipcRenderer.invoke('share:revokeRecipient', doc, id, recipient),
  shareOpenShared: (id, key) => ipcRenderer.invoke('share:openShared', id, key ?? null),
  shareMailKey: (to, subject, body) => ipcRenderer.invoke('share:mailKey', to, subject, body),
  accountState: () => ipcRenderer.invoke('account:state'),
  accountCheck: (email) => ipcRenderer.invoke('account:check', email),
  accountCancelCheck: () => ipcRenderer.invoke('account:cancelCheck'),
  accountRequestCode: (email, deviceName, proof) => ipcRenderer.invoke('account:requestCode', email, deviceName, proof),
  accountSignIn: (email, code, name, allowWeakStore) => ipcRenderer.invoke('account:signIn', email, code, name, allowWeakStore),
  accountInfo: () => ipcRenderer.invoke('account:info'),
  accountRename: (id, name) => ipcRenderer.invoke('account:rename', id, name),
  accountRemove: (id) => ipcRenderer.invoke('account:remove', id),
  accountEndSession: (id) => ipcRenderer.invoke('account:endSession', id),
  accountSignOut: () => ipcRenderer.invoke('account:signOut'),
  accountRetry: () => ipcRenderer.invoke('account:retry'),
  accountSharedWithMe: () => ipcRenderer.invoke('account:sharedWithMe'),
  accountMakeReadable: () => ipcRenderer.invoke('account:makeReadable'),
  vaultKeepKeys: (docs) => ipcRenderer.invoke('vault:keep-keys', docs),
  vaultCopy: (doc, entry, field, version) => ipcRenderer.invoke('vault:copy', doc, entry, field, version ?? null),
  vaultAutoType: (doc, entry, sequence) => ipcRenderer.invoke('vault:auto-type', doc, entry, sequence),
  vaultSshInfo: (doc, entry) => ipcRenderer.invoke('vault:ssh-info', doc, entry),
  vaultSshAdd: (doc, entry) => ipcRenderer.invoke('vault:ssh-add', doc, entry),
  vaultSshRemove: (doc, entry) => ipcRenderer.invoke('vault:ssh-remove', doc, entry),
  vaultSshAddAtOpen: (doc) => ipcRenderer.invoke('vault:ssh-add-at-open', doc),
  keyFileStatus: (db) => ipcRenderer.invoke('keyfile:status', db),
  rememberKeyFile: (db, key) => ipcRenderer.invoke('keyfile:remember', db, key),
  forgetAllKeyFiles: () => ipcRenderer.invoke('keyfile:forget-all'),
  hostedOverview: () => ipcRenderer.invoke('hosted:overview'),
  onHostedChanged: (cb) => subscribe<HostedOverview>('hosted:changed', cb),
  hostedList: () => ipcRenderer.invoke('hosted:list'),
  hostedCreate: (name, data) => ipcRenderer.invoke('hosted:create', name, data),
  hostedVersions: (location) => ipcRenderer.invoke('hosted:versions', location),
  hostedRestore: (location, n) => ipcRenderer.invoke('hosted:restore', location, n),
  hostedRename: (location, name) => ipcRenderer.invoke('hosted:rename', location, name),
  hostedDelete: (location, forever) => ipcRenderer.invoke('hosted:delete', location, forever),
  hostedUndelete: (location) => ipcRenderer.invoke('hosted:undelete', location),
  hostedSend: () => ipcRenderer.invoke('hosted:send'),
  hostedDismissOlder: (location) => ipcRenderer.send('hosted:dismiss-older', location),
  readDatabase: (location, have) => ipcRenderer.invoke('db:read', location, have ?? null),
  writeDatabase: (location, data, expected) => ipcRenderer.invoke('db:write', location, data, expected),
  saveAttachment: (name, data) => ipcRenderer.invoke('dialog:save-attachment', name, data),
  openAttachmentDialog: () => ipcRenderer.invoke('dialog:open-attachment'),
  openAttachment: (owner, name, data) => ipcRenderer.invoke('attachment:open', owner, name, data),
  forgetOpenedFiles: (owner) => void ipcRenderer.invoke('attachment:forget', owner),
  openImageDialog: () => ipcRenderer.invoke('dialog:open-image'),
  iconSets: () => ipcRenderer.invoke('icon-sets:list'),
  openIconSetDialog: () => ipcRenderer.invoke('dialog:open-icon-set'),
  installIconSet: (set) => ipcRenderer.invoke('icon-sets:install', set),
  removeIconSet: (id) => ipcRenderer.invoke('icon-sets:remove', id),
  wordLists: () => ipcRenderer.invoke('word-lists:list'),
  addWordList: () => ipcRenderer.invoke('word-lists:add'),
  wordListWords: (id) => ipcRenderer.invoke('word-lists:words', id),
  removeWordList: (id) => ipcRenderer.invoke('word-lists:remove', id),
  loadSiteIcon: (url) => ipcRenderer.invoke('icon:load', url),
  cancelSiteIcon: () => ipcRenderer.send('icon:cancel'),
  updateNotice: () => ipcRenderer.invoke('update:notice'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  answerUpdateCheck: (check) => ipcRenderer.send('update:answer', check),
  skipUpdate: (version) => ipcRenderer.send('update:skip', version),
  dismissUpdate: () => ipcRenderer.send('update:dismiss'),
  openReleasePage: (page) => ipcRenderer.send('update:open', page),
  sshStatus: () => ipcRenderer.invoke('ssh:status'),
  sshKeyInfo: (file, passphrase) => ipcRenderer.invoke('ssh:info', file, passphrase),
  sshRelease: (doc) => ipcRenderer.send('ssh:release', doc),
  touchIdAvailable: () => ipcRenderer.invoke('touch:available'),
  touchIdReady: (doc) => ipcRenderer.invoke('touch:ready', doc),
  touchIdForget: (doc) => ipcRenderer.send('touch:forget', doc),
  showContextMenu: (items, at) => ipcRenderer.invoke('menu:context', items, at),
  usedEntries: () => ipcRenderer.invoke('used:list'),
  noteUsed: (entry) => ipcRenderer.send('used:note', entry),
  clearUsed: () => ipcRenderer.invoke('used:clear'),
  onUsedEntries: (cb) => subscribe<UsedEntry[]>('used:changed', cb),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  copySecret: (text) => ipcRenderer.invoke('clipboard:copy-secret', text),
  copyText: (text) => ipcRenderer.invoke('clipboard:copy-text', text),
  clearSecret: () => ipcRenderer.invoke('clipboard:clear-secret'),
  checkClipboard: () => ipcRenderer.send('clipboard:check'),
  getClipboardClear: () => ipcRenderer.invoke('clipboard:get-clear-at'),
  onClipboardClear: (cb) => subscribe<ClipboardClear | null>('clipboard:clear-at', cb),
  clipboardHasImage: () => ipcRenderer.invoke('clipboard:has-image'),
  clipboardImage: () => ipcRenderer.invoke('clipboard:image'),
  setDocumentState: (state) => ipcRenderer.send('document:state', state),
  setTemplates: (items, enabled) => ipcRenderer.send('menu:templates', items, enabled),
  setUndoLabels: (labels) => ipcRenderer.send('menu:undo-labels', labels),
  onTemplate: (cb) => subscribe<string>('menu:template', cb),
  onMenuCommand: (cb) => subscribe<MenuCommand>('menu:command', cb),
  onLockRequest: (cb) => subscribe<LockReason>('app:lock', cb),
  onOpenFile: (cb) => subscribe<string>('app:open-file', cb),
  pageReady: () => ipcRenderer.send('window:ready'),
  titleColors: (color, symbolColor) => ipcRenderer.send('window:title-colors', color, symbolColor),
  menuBar: () => ipcRenderer.invoke('menu:bar'),
  openMenuBar: (index, x, y) => ipcRenderer.invoke('menu:open-bar', index, x, y),
  onFullScreen: (cb) => subscribe<boolean>('window:full-screen', cb),
  minimizeAfterUnlock: () => ipcRenderer.send('window:minimize'),
  newWindow: () => ipcRenderer.send('window:new'),
  openElsewhere: (path) => ipcRenderer.invoke('tab:open-elsewhere', path),
  tearOffTab: (doc, dragged) => ipcRenderer.send('tab:tear-off', doc, dragged),
  takeTab: (fromWindow, doc, index) => ipcRenderer.send('tab:take', fromWindow, doc, index),
  onShowTab: (cb) => subscribe<string>('tab:show', cb),
  onReleaseTab: (cb) => {
    const listener = (_e: IpcRendererEvent, id: number, doc: string): void => cb({ id, doc })
    ipcRenderer.on('tab:release', listener)
    return () => void ipcRenderer.removeListener('tab:release', listener)
  },
  tabReleased: (id, tab, remaining) => ipcRenderer.send('tab:released', id, tab, remaining),
  onAdoptTab: (cb) => {
    const listener = (_e: IpcRendererEvent, tab: TabHandoff, index: number | null): void => cb({ tab, index })
    ipcRenderer.on('tab:adopt', listener)
    return () => void ipcRenderer.removeListener('tab:adopt', listener)
  },
  onSettingsChanged: (cb) => subscribe<Settings>('settings:changed', cb),
  onAccountChanged: (cb) => subscribe<null>('account:changed', () => cb()),
  onUpdateNotice: (cb) => subscribe<UpdateNotice>('update:notice', cb),
  onBrowserQuestion: (cb) => {
    const listener = (_e: IpcRendererEvent, id: number, question: BrowserQuestion): void => cb({ id, question })
    ipcRenderer.on('browser:ask', listener)
    return () => void ipcRenderer.removeListener('browser:ask', listener)
  },
  answerBrowser: (id, answer) => ipcRenderer.send('browser:answer', id, answer),
  onBrowserChanged: (cb) => subscribe<string[]>('browser:changed', cb),
  onBrowserSaved: (cb) => subscribe<string[]>('browser:saved', cb),
  onBrowserLock: (cb) => subscribe<string>('browser:lock', cb),
  getBrowserHosts: () => ipcRenderer.invoke('browser:hosts'),
  setBrowserHost: (id, enabled, extension) => ipcRenderer.invoke('browser:set-host', id, enabled, extension),
  autoTypePermission: () => ipcRenderer.invoke('autotype:permission'),
  focusWindow: () => ipcRenderer.send('window:focus'),
  watchFiles: (locations) => ipcRenderer.send('db:watch', locations),
  onFileChanged: (cb) => subscribe<string>('db:changed', cb),
  onPanelRequest: (cb) => subscribe<{ id: number; request: PanelRequest }>('panel:request', cb),
  replyToPanel: (id, reply) => ipcRenderer.send('panel:reply', id, reply),
  onPanelCopied: (cb) => subscribe<'user' | 'password' | 'url' | 'totp'>('panel:copied', cb),
  panelShortcutStatus: () => ipcRenderer.invoke('panel:shortcut-status'),
  showPanel: () => ipcRenderer.send('panel:show')
}

contextBridge.exposeInMainWorld('keestore', api)
