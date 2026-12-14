/**
 * Answers the compact search panel (CR-020). The panel gets what it shows (titles, user names, groups,
 * icons) and asks for actions by entry, never for a secret; the vault answers what this page asks (CR-057).
 */
import { t } from '@shared/i18n'
import type { LockedDatabase, PanelAction, PanelChip, PanelReply, PanelRequest, PanelState, PanelTotp } from '@shared/panel'
import type { AutoTypeView, TotpView } from '@shared/engine'
import { vaultRequest } from './vaultLink'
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

/** A field of an entry, '' when it has none; null when the entry is gone. */
async function field(doc: string, id: string, name: 'UserName' | 'Password' | 'URL'): Promise<string | null> {
  const r = await vaultRequest({ action: 'reveal', doc, entry: id, field: name, version: null })
  if (r.ok) return r.value as string
  return r.error === 'unknown-item' && (await entryExists(doc, id)) ? '' : null
}

async function entryExists(doc: string, id: string): Promise<boolean> {
  const r = await vaultRequest({ action: 'itemsInfo', doc, kind: 'entry', ids: [id] })
  return r.ok && (r.value as unknown[]).length > 0
}

async function state(): Promise<PanelState> {
  const { tabs, settings } = useStore.getState()
  const docs = openDocs()
  if (docs.length) {
    const r = await vaultRequest({ action: 'panelChips', docs: docs.map((d) => d.id), hidePredefined: predefinedHidden() })
    if (r.ok) return { status: 'open', ...(r.value as { chips: PanelChip[]; tags: PanelChip[] }) }
  }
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
  if (!(await entryExists(doc, id))) return { error: t('panel.gone') }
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
      return copy((await field(doc, id, 'UserName')) ?? '', false, t('toast.username'))
    case 'password':
      return copy((await field(doc, id, 'Password')) ?? '', true, secs ? t('toast.passwordClears', { n: secs }) : t('toast.password'))
    case 'url':
      return copy((await field(doc, id, 'URL')) ?? '', false, t('toast.url'))
    case 'totp': {
      const r = await vaultRequest({ action: 'totp', doc, entry: id })
      if (!r.ok) return { error: t('toast.nothing') }
      return copy((r.value as TotpView).code, true, secs ? t('toast.totpClears', { n: secs }) : t('toast.totp'))
    }
    case 'open': {
      const url = (await field(doc, id, 'URL')) ?? ''
      if (!/^https?:\/\//i.test(url)) return { error: t('toast.nothing') }
      window.open(url)
      return { ok: true }
    }
    case 'show':
    case 'edit': {
      switchTab(doc)
      if (useStore.getState().docId !== doc) return { error: t('panel.busy') }
      await showInGroup(id)
      if (action === 'edit' && useStore.getState().selectedEntryId === id) void beginEdit()
      return { ok: true }
    }
  }
}

/** The entry's current one-time code, unless the setting hides it. */
async function currentTotp(doc: string, id: string): Promise<PanelTotp | null> {
  if (!useStore.getState().settings.panelTotp) return null
  const r = await vaultRequest({ action: 'panelTotp', doc, entry: id })
  return r.ok ? (r.value as PanelTotp | null) : null
}

export async function handlePanel(request: PanelRequest): Promise<PanelReply> {
  try {
    switch (request.type) {
      case 'state':
        return { state: await state() }
      case 'search': {
        const { settings, searchOptions } = useStore.getState()
        const r = await vaultRequest({
          action: 'panelSearch',
          docs: openDocs().map((d) => ({ doc: d.id, name: fileName(d.filePath) })),
          query: request.query,
          options: { ...searchOptions },
          window: request.window ?? null,
          byTitle: settings.matchWindowTitles
        })
        if (!r.ok) throw new Error(r.detail ?? r.error)
        return r.value as PanelReply
      }
      case 'action':
        return await act(request.doc, request.id, request.action)
      case 'totp':
        return { totp: await currentTotp(request.doc, request.id) }
      case 'steps': {
        // Enter: the sequence of the association that matches the window, else the entry's (CR-030).
        const r = await vaultRequest({ action: 'autoType', doc: request.doc, entry: request.id, sequence: request.sequence || null, window: request.window ?? null })
        if (!r.ok) return { error: t('panel.gone') }
        const typed = r.value as AutoTypeView
        return 'off' in typed ? { error: t('autotype.off') } : { steps: typed.steps }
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
