/**
 * Does for the compact search panel (CR-020) what only the main window can: unlocking, showing and editing an
 * entry, opening the last database. What the panel shows and copies the main process asks of the vault (CR-057 part 4).
 */
import { t } from '@shared/i18n'
import type { PanelReply, PanelRequest } from '@shared/panel'
import { beginEdit, errorMessage, showInGroup, showOpenFile, showToast, switchTab, unlock, unlockBusy, unlockWithTouchId, useStore } from './store'

const api = window.keestore

/** A tab of the main window, ready to unlock. */
function unlockScreen(doc: string): boolean {
  switchTab(doc)
  const s = useStore.getState()
  return s.docId === doc && s.view === 'unlock' && !unlockBusy(s)
}

async function show(doc: string, id: string, edit: boolean): Promise<PanelReply> {
  switchTab(doc)
  if (useStore.getState().docId !== doc) return { error: t('panel.busy') }
  await showInGroup(id)
  if (edit && useStore.getState().selectedEntryId === id) void beginEdit()
  return { ok: true }
}

export async function handlePanel(request: PanelRequest): Promise<PanelReply> {
  try {
    switch (request.type) {
      case 'action':
        return await show(request.doc, request.id, request.action === 'edit')
      case 'unlock': {
        if (!unlockScreen(request.doc)) return { error: t('panel.busy') }
        const path = useStore.getState().filePath!
        const status = await api.keyFileStatus(path).catch(() => null)
        const keyFile = status?.exists ? { path: status.path, db: path } : null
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

/** What the panel copied, said as when this window copies it. */
function copied(what: 'user' | 'password' | 'url' | 'totp'): void {
  const secs = useStore.getState().settings.clipboardClearSeconds
  if (what === 'user') showToast(t('toast.username'))
  else if (what === 'url') showToast(t('toast.url'))
  else if (what === 'password') showToast(secs ? t('toast.passwordClears', { n: secs }) : t('toast.password'))
  else if (what === 'totp') showToast(secs ? t('toast.totpClears', { n: secs }) : t('toast.totp'))
}

/** Starts answering the panel. Returns the function that stops it. */
export function startPanelBridge(): () => void {
  const stopRequests = api.onPanelRequest(({ id, request }) => void handlePanel(request).then((reply) => api.replyToPanel(id, reply)))
  const stopCopied = api.onPanelCopied(copied)
  return () => {
    stopRequests()
    stopCopied()
  }
}
