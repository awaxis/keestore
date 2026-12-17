import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { QuestionApi } from '../shared/api'

/** The browser question window's page (CR-069): it shows the question it is given and sends back the answer. */
const LOCALE_ARG = '--keestore-locale='

const api: QuestionApi = {
  systemLocale: process.argv.find((a) => a.startsWith(LOCALE_ARG))?.slice(LOCALE_ARG.length) ?? 'en',
  language: () => ipcRenderer.invoke('question:language'),
  onShow: (cb) => {
    const listener = (_e: IpcRendererEvent, shown: Parameters<typeof cb>[0]): void => cb(shown)
    ipcRenderer.on('question:show', listener)
    return () => ipcRenderer.removeListener('question:show', listener)
  },
  answer: (key, answer) => ipcRenderer.send('question:answer', key, answer),
  resize: (height) => ipcRenderer.send('question:resize', height),
  onNotices: (cb) => {
    const listener = (_e: IpcRendererEvent, notices: Parameters<typeof cb>[0]): void => cb(notices)
    ipcRenderer.on('notice:show', listener)
    return () => ipcRenderer.removeListener('notice:show', listener)
  },
  dismissNotice: (id) => ipcRenderer.send('notice:dismiss', id),
  noticeResize: (height) => ipcRenderer.send('notice:resize', height)
}

contextBridge.exposeInMainWorld('keestoreQuestion', api)
