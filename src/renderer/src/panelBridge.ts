/**
 * Answers the compact search panel (CR-020). The databases stay in this page: the panel gets what
 * it shows (titles, user names, groups, icons) and asks for actions by entry, never for a secret.
 */
import { t } from '@shared/i18n'
import type { LockedDatabase, PanelAction, PanelReply, PanelRequest, PanelState, PanelTotp } from '@shared/panel'
import * as K from './kdbx/database'
import { entryTotpCode, panelChips, searchAll, windowResults } from './kdbx/panel'
import { autoTypeEnabled, autoTypeSteps } from './kdbx/autotype'
import { totpCode } from './kdbx/totp'
import { workerRegexTest } from './kdbx/regexRunner'
import { sequenceForWindow } from './kdbx/windowMatch'
import { customIconUrl } from './components/Icons'
import { beginEdit, errorMessage, fileName, openDocs, showInGroup, showOpenFile, showToast, switchTab, unlock, unlockWithTouchId, useStore } from './store'

const api = window.keestore

/** The sidebar's choice to hide the predefined searches applies to the panel too. */
function predefinedHidden(): boolean {
  try {
    return JSON.parse(localStorage.getItem('keestore.sidebarSections') ?? '{}').predefined === true
  } catch {
    return false
  }
}

function entryOf(doc: string, id: string): { db: K.Kdbx; entry: K.Entry } | null {
  const d = openDocs().find((o) => o.id === doc)
  const entry = d && K.findEntry(d.db, id)
  return d && entry ? { db: d.db, entry } : null
}

async function state(): Promise<PanelState> {
  const { tabs, settings } = useStore.getState()
  const docs = openDocs()
  if (docs.length) return { status: 'open', ...panelChips(docs.map((d) => d.db), predefinedHidden()) }
  if (!tabs.length) {
    const last = settings.recentFiles[0]
    return { status: 'none', last: last ? { path: last, name: fileName(last) } : null }
  }
  const locked: LockedDatabase[] = []
  for (const tab of tabs)
    if (tab.locked && tab.filePath)
      locked.push({ doc: tab.id, name: fileName(tab.filePath), path: tab.filePath, touchId: await api.touchIdReady(tab.id).catch(() => false) })
  return { status: 'locked', locked }
}

/** A tab of the main window, ready to unlock. */
function unlockScreen(doc: string): boolean {
  switchTab(doc)
  const s = useStore.getState()
  return s.docId === doc && s.view === 'unlock' && !s.busy
}

async function act(doc: string, id: string, action: Exclude<PanelAction, 'autotype'>): Promise<PanelReply> {
  const found = entryOf(doc, id)
  if (!found) return { error: t('panel.gone') }
  const { entry } = found
  const secs = useStore.getState().settings.clipboardClearSeconds
  const copy = async (value: string, secret: boolean, message: string): Promise<PanelReply> => {
    if (!value) return { error: t('toast.nothing') }
    if (secret) await api.copySecret(value)
    else await api.copyText(value)
    showToast(message)
    return { ok: true }
  }
  switch (action) {
    case 'user':
      return copy(K.fieldText(entry, 'UserName'), false, t('toast.username'))
    case 'password':
      return copy(K.fieldText(entry, 'Password'), true, secs ? t('toast.passwordClears', { n: secs }) : t('toast.password'))
    case 'url':
      return copy(K.fieldText(entry, 'URL'), false, t('toast.url'))
    case 'totp': {
      const totp = K.entryTotp(entry)
      if (!totp) return { error: t('toast.nothing') }
      return copy(await totpCode(totp), true, secs ? t('toast.totpClears', { n: secs }) : t('toast.totp'))
    }
    case 'open': {
      const url = K.fieldText(entry, 'URL')
      if (!/^https?:\/\//i.test(url)) return { error: t('toast.nothing') }
      window.open(url)
      return { ok: true }
    }
    case 'show':
    case 'edit': {
      switchTab(doc)
      if (useStore.getState().docId !== doc) return { error: t('panel.busy') }
      showInGroup(id)
      if (action === 'edit' && useStore.getState().selectedEntryId === id) void beginEdit()
      return { ok: true }
    }
  }
}

/** The entry's current one-time code, unless the setting hides it. */
async function currentTotp(doc: string, id: string): Promise<PanelTotp | null> {
  if (!useStore.getState().settings.panelTotp) return null
  const found = entryOf(doc, id)
  return found ? entryTotpCode(found.entry) : null
}

export async function handlePanel(request: PanelRequest): Promise<PanelReply> {
  try {
    switch (request.type) {
      case 'state':
        return { state: await state() }
      case 'search': {
        const docs = openDocs().map((d) => ({ id: d.id, db: d.db, name: fileName(d.filePath) }))
        // Without a query, the entries for the window in front (CR-030). Its title is used here, and kept nowhere.
        if (!request.query.trim() && request.window) return await windowResults(docs, request.window, useStore.getState().settings.matchWindowTitles, customIconUrl, workerRegexTest)
        return searchAll(
          docs,
          request.query,
          useStore.getState().searchOptions,
          customIconUrl
        )
      }
      case 'action':
        return await act(request.doc, request.id, request.action)
      case 'totp':
        return { totp: await currentTotp(request.doc, request.id) }
      case 'steps': {
        const found = entryOf(request.doc, request.id)
        if (!found) return { error: t('panel.gone') }
        if (!autoTypeEnabled(found.entry)) return { error: t('autotype.off') }
        // Enter: the sequence of the association that matches the window, else the entry's (CR-030).
        const forWindow = !request.sequence && request.window ? await sequenceForWindow(found.entry, request.window, workerRegexTest) : null
        return { steps: await autoTypeSteps(found.entry, request.sequence ?? forWindow ?? undefined) }
      }
      case 'unlock': {
        if (!unlockScreen(request.doc)) return { error: t('panel.busy') }
        const path = useStore.getState().filePath!
        const status = await api.keyFileStatus(path).catch(() => null)
        const keyFile = status?.exists ? (await api.readRememberedKeyFile(path)).data : null
        await unlock(request.password, keyFile)
        return { ok: true }
      }
      case 'touch-id': {
        if (!unlockScreen(request.doc)) return { error: t('panel.busy') }
        return (await unlockWithTouchId()) ? { ok: true } : { error: '' }
      }
      case 'open-last':
        showOpenFile(request.path)
        return { ok: true }
    }
  } catch (err) {
    return { error: errorMessage(err) }
  }
}

/** Starts answering the panel. Returns the function that stops it. */
export function startPanelBridge(): () => void {
  return api.onPanelRequest(({ id, request }) => void handlePanel(request).then((reply) => api.replyToPanel(id, reply)))
}
