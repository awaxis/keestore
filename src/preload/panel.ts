import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { PanelApi } from '../shared/api'

/** The search panel's page: it can only ask the main process, which asks the vault engine (CR-057 part 4). */
const LOCALE_ARG = '--keestore-locale='

function subscribe<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, value: T): void => cb(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: PanelApi = {
  platform: process.platform,
  systemLocale: process.argv.find((a) => a.startsWith(LOCALE_ARG))?.slice(LOCALE_ARG.length) ?? 'en',
  getState: () => ipcRenderer.invoke('panel:state'),
  search: (query) => ipcRenderer.invoke('panel:search', query),
  act: (doc, id, action) => ipcRenderer.invoke('panel:act', doc, id, action),
  totp: (doc, id) => ipcRenderer.invoke('panel:totp', doc, id),
  autoType: (request) => ipcRenderer.invoke('panel:autotype', request),
  unlock: (doc, password) => ipcRenderer.invoke('panel:unlock', doc, password),
  touchId: (doc) => ipcRenderer.invoke('panel:touch-id', doc),
  openLast: (path) => ipcRenderer.invoke('panel:open-last', path),
  autoTypePermission: () => ipcRenderer.send('panel:autotype-permission'),
  showContextMenu: (items) => ipcRenderer.invoke('menu:context', items),
  language: () => ipcRenderer.invoke('panel:language'),
  resize: (height) => ipcRenderer.send('panel:resize', height),
  hide: () => ipcRenderer.send('panel:hide'),
  onShown: (cb) => subscribe<{ keepSearch: boolean; forBrowser?: boolean } | undefined>('panel:shown', cb),
  onHidden: (cb) => subscribe<{ keepSearch: boolean } | undefined>('panel:hidden', cb),
  onChanged: (cb) => subscribe<void>('panel:changed', cb),
  showMain: () => ipcRenderer.send('panel:show-main')
}

contextBridge.exposeInMainWorld('keestorePanel', api)
