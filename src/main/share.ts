/**
 * Secure sharing in the main process (CR-072). Share…: the vault engine makes the share database, encrypted with a
 * new link key; it is uploaded here and recorded in the source database to be revoked later. Open Shared Link…: the
 * encrypted share is fetched once and kept in memory for the session, under a keestore-share:// location served read
 * only. Its link key is given to the vault engine as the key file, as a remembered key file is: never to a window.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { EngineResult } from '../shared/api'
import type { EngineRequest, ShareBuilt } from '../shared/engine'
import { t } from '../shared/i18n'
import { SHARE_EXPIRY_CHOICES, SHARE_VIEW_CHOICES, isShareLocation, parseShareLink, shareIdOf, shareLink, shareLocation, type ShareInfo, type ShareMade, type ShareRecord, type ShareResult } from '../shared/share'
import type { StorageProvider } from './storage'
import { DeviceRefusedError, ShareNetError, openShare, revokeShare, shareInfo, shareService, uploadShare } from './shareNet'
import { deviceAuthorize } from './account'
import { currentDevice, forgetDevice } from './deviceKey'
import { isDeviceGone } from '../shared/account'

export interface ShareHost {
  ask(request: EngineRequest, as?: string): Promise<EngineResult>
  windowOf(e: IpcMainInvokeEvent): { key: string } | null
  /** A share location may be read by windows from now on (not a recent file). */
  allow(location: string): void
}

/** Shares opened in this session: the encrypted database and its link key. */
const opened = new Map<string, { data: Uint8Array; key: Uint8Array }>()

/** The KDBX signature: what the service stores is checked to be a KeePass database, nothing else is opened. */
const KDBX_SIGNATURE = [0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5]
const isKdbx = (data: Uint8Array): boolean => data.length > 12 && KDBX_SIGNATURE.every((b, i) => data[i] === b)

const own = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer

/** The link key of a share opened in this session, as the key file to open it with. Null if not opened. */
export function shareKeyFor(location: unknown): ArrayBuffer | null {
  if (typeof location !== 'string' || !isShareLocation(location)) return null
  const share = opened.get(location)
  return share ? own(share.key) : null
}

/** Shares opened in this session, read only and from memory: reading again never uses a view. */
export const shareProvider: StorageProvider = {
  handles: (location) => isShareLocation(location),
  name: () => t('share.tabName'),
  async read(location) {
    const share = opened.get(location)
    if (!share) throw new Error(t('share.notOpen'))
    return { data: own(share.data), version: `share-${shareIdOf(location)}`, readOnly: true }
  },
  async write() {
    throw new Error(t('share.readOnlyWrite'))
  },
  watch: () => () => undefined
}

const fail = (err: unknown): { ok: false; problem: ShareNetError['problem']; cause?: string } =>
  err instanceof ShareNetError ? { ok: false, problem: err.problem, cause: err.message } : { ok: false, problem: 'failed', cause: err instanceof Error ? err.message : String(err) }

const MAX_ID = 64
const isId = (v: unknown): v is string => typeof v === 'string' && !!v && v.length <= MAX_ID

/** A link the app may open: of the share service it uses. */
function linkOf(raw: unknown): ReturnType<typeof parseShareLink> {
  const parsed = typeof raw === 'string' && raw.length <= 2048 ? parseShareLink(raw) : null
  return parsed && parsed.service === shareService() ? parsed : null
}

export function registerShare(host: ShareHost): void {
  const handle = <A extends unknown[], R>(channel: string, handler: (ask: (r: EngineRequest) => Promise<EngineResult>, ...args: A) => Promise<R>): void => {
    ipcMain.handle(channel, async (e, ...args) => {
      const w = host.windowOf(e)
      if (!w) throw new Error(t('main.notFromWindow'))
      return handler((request) => host.ask(request, w.key), ...(args as A))
    })
  }

  handle('share:create', async (ask, raw: unknown): Promise<ShareResult<ShareMade>> => {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const ids = Array.isArray(r.ids) ? r.ids : []
    if (
      !isId(r.doc) ||
      (r.kind !== 'entry' && r.kind !== 'group') ||
      !ids.length ||
      ids.length > 10_000 ||
      !ids.every(isId) ||
      typeof r.attachments !== 'boolean' ||
      !(SHARE_EXPIRY_CHOICES as readonly unknown[]).includes(r.expires) ||
      !(SHARE_VIEW_CHOICES as readonly unknown[]).includes(r.views) ||
      typeof r.password !== 'string'
    ) {
      return { ok: false, problem: 'failed', cause: 'bad request' }
    }
    const doc = r.doc
    const kind = r.kind
    // Sharing needs an account (the service refuses unsigned uploads): nothing is built while signed out.
    if (!currentDevice(shareService())) return { ok: false, problem: 'signed-out' }
    const built = await ask({ action: 'shareBuild', doc, kind, ids: ids as string[], attachments: r.attachments, password: r.password })
    if (!built.ok) return { ok: false, problem: 'failed', cause: built.error }
    const share = built.value as ShareBuilt
    const key = new Uint8Array(share.key)
    try {
      const service = shareService()
      const data = new Uint8Array(share.data)
      const settings = { expires: r.expires as number, views: r.views as number, password: !!r.password }
      let up: Awaited<ReturnType<typeof uploadShare>>
      try {
        // Signed by this computer's device key: the account's plan limits apply.
        up = await uploadShare(service, data, settings, deviceAuthorize(service))
      } catch (err) {
        if (!(err instanceof DeviceRefusedError) || !(isDeviceGone(err.reason) || err.reason === 'sign-in')) throw err
        // The service no longer knows this device (removed from another one): signed out, nothing shared.
        if (isDeviceGone(err.reason)) forgetDevice(service)
        return { ok: false, problem: 'signed-out' }
      }
      const link = shareLink(service, up.id, key)
      const record: ShareRecord = { id: up.id, service, token: up.token, created: new Date().toISOString(), expires: up.expires, views: r.views as number, kind, items: ids as string[], title: share.title, link }
      // Shared even if the database went meanwhile; it just can't be revoked from it.
      await ask({ action: 'shareRecord', doc, record })
      return { ok: true, value: { link, id: up.id, expires: up.expires, views: r.views as number, entries: share.entries } }
    } catch (err) {
      return fail(err)
    } finally {
      key.fill(0)
    }
  })

  handle('share:revoke', async (ask, doc: unknown, id: unknown): Promise<ShareResult<true>> => {
    if (!isId(doc) || !isId(id)) return { ok: false, problem: 'failed', cause: 'bad request' }
    const r = await ask({ action: 'shareToken', doc, id })
    const record = r.ok ? (r.value as ShareRecord | null) : null
    try {
      if (record) await revokeShare(record.service, id, record.token)
      await ask({ action: 'shareForget', doc, id })
      return { ok: true, value: true }
    } catch (err) {
      return fail(err)
    }
  })

  handle('share:info', async (_ask, link: unknown): Promise<ShareResult<ShareInfo>> => {
    const parsed = linkOf(link)
    if (!parsed) return { ok: false, problem: 'unknown', cause: 'link' }
    try {
      return { ok: true, value: await shareInfo(parsed.service, parsed.id) }
    } catch (err) {
      return fail(err)
    } finally {
      parsed.key.fill(0)
    }
  })

  handle('share:open', async (_ask, link: unknown): Promise<ShareResult<string>> => {
    const parsed = linkOf(link)
    if (!parsed) return { ok: false, problem: 'unknown', cause: 'link' }
    const location = shareLocation(parsed.id)
    // Opened before in this session: no view is used again.
    if (opened.has(location)) {
      parsed.key.fill(0)
      host.allow(location)
      return { ok: true, value: location }
    }
    try {
      const data = await openShare(parsed.service, parsed.id)
      if (!isKdbx(data)) return { ok: false, problem: 'failed', cause: 'not a share' }
      opened.set(location, { data, key: parsed.key })
      host.allow(location)
      return { ok: true, value: location }
    } catch (err) {
      parsed.key.fill(0)
      return fail(err)
    }
  })
}
