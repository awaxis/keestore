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
import { SHARE_MAX_EXPIRES, SHARE_NEVER, SHARE_REOPEN_MAX, SHARE_REOPEN_ONCE_MAX, SHARE_SUBJECT_MAX, SHARE_UNLIMITED, SHARE_VIEW_CHOICES, isShareLocation, parseShareAddress, parseShareLink, shareIdOf, shareKeyCheck, shareLink, shareLocation, type ShareInfo, type ShareMade, type ShareExclude, type ShareRecord, type ShareGone, type ShareResult, type ShareStatus } from '../shared/share'
import type { StorageProvider } from './storage'
import { DeviceRefusedError, ShareNetError, listShares, openShare, revokeShare, shareInfo, shareService, uploadShare } from './shareNet'
import { deviceAuthorize } from './account'
import { currentDevice, refuseDevice, serviceKey } from './deviceKey'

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

/**
 * CR-076: what the service said of shares this session, by service. The account's list is asked once per session
 * and service; shares not in it (made by another account, or older than its tombstones) are looked up one by one,
 * at most LOOKUPS per session.
 */
interface SessionStatus {
  listed: boolean
  known: Map<string, ShareStatus>
  lookups: number
}
const sessions = new Map<string, SessionStatus>()
export const LOOKUPS = 20

function sessionOf(service: string): SessionStatus {
  const k = serviceKey(service)
  let s = sessions.get(k)
  if (!s) sessions.set(k, (s = { listed: false, known: new Map(), lookups: 0 }))
  return s
}

/** The statuses of these shares, asking the service only what this session doesn't know yet. */
async function statusesOf(service: string, ids: string[]): Promise<ShareStatus[]> {
  const session = sessionOf(service)
  if (!session.listed && currentDevice(service)) {
    // Once per session, even if it fails: nothing is asked again until the app starts again.
    session.listed = true
    try {
      for (const s of await listShares(service, deviceAuthorize(service))) session.known.set(s.id, s)
    } catch (err) {
      if (err instanceof DeviceRefusedError) refuseDevice(service, err.reason)
    }
  }
  for (const id of ids) {
    if (session.known.has(id) || session.lookups >= LOOKUPS) continue
    session.lookups++
    try {
      await lookUp(session, service, id)
    } catch {
      // Not reached (offline, failed): left as it is.
    }
  }
  return ids.flatMap((id) => session.known.get(id) ?? [])
}

/** Asks the service about one share, without using a view; gone or unknown to it: gone (why isn't said). */
async function lookUp(session: SessionStatus, service: string, id: string): Promise<void> {
  try {
    const viewsLeft = (await shareInfo(service, id)).viewsLeft
    // A share the service doesn't give out any more (no views left) is gone too.
    session.known.set(id, viewsLeft === 0 ? { id, gone: true, viewsLeft: 0, reason: 'burned' } : { id, gone: false, viewsLeft })
  } catch (err) {
    if (err instanceof ShareNetError && (err.problem === 'gone' || err.problem === 'unknown')) return void session.known.set(id, { id, gone: true, viewsLeft: 0, reason: null })
    throw err
  }
}

/** The most shares the Share dialog asks again about when it opens. */
export const REFRESHED = 10

const fail = (err: unknown): { ok: false; problem: ShareNetError['problem']; cause?: string } =>
  err instanceof ShareNetError ? { ok: false, problem: err.problem, cause: err.message } : { ok: false, problem: 'failed', cause: err instanceof Error ? err.message : String(err) }

const MAX_ID = 64
const isId = (v: unknown): v is string => typeof v === 'string' && !!v && v.length <= MAX_ID

/** CR-077: an expiry a request may ask: never, or seconds up to SHARE_MAX_EXPIRES (the service holds it to the plan). */
const isExpiry = (v: unknown): v is number => v === SHARE_NEVER || (Number.isSafeInteger(v) && (v as number) >= 60 && (v as number) <= SHARE_MAX_EXPIRES)

/** CR-078: a re-open delay a request may ask, in minutes; none: off. */
const isReopen = (v: unknown, views: unknown): boolean =>
  v === undefined || (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= (views === 1 ? SHARE_REOPEN_ONCE_MAX : SHARE_REOPEN_MAX))

/** CR-079: a subject a request may send: text of 200 characters at most. */
const isSubject = (v: unknown): boolean => v === undefined || (typeof v === 'string' && [...v].length <= SHARE_SUBJECT_MAX)

const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 1000 && v.every((x) => typeof x === 'string' && x.length <= 1024)
/** CR-077: what one shared entry keeps out, as the Share dialog asks; undefined when not given. Null: not valid. */
function excludeOf(v: unknown): ShareExclude | undefined | null {
  if (v === undefined) return undefined
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  return isNames(x.fields) && isNames(x.files) && Object.keys(x).length === 2 ? { fields: x.fields, files: x.files } : null
}

/** A link the app may open: of the share service it uses. */
function linkOf(raw: unknown): ReturnType<typeof parseShareLink> {
  const parsed = typeof raw === 'string' && raw.length <= 2048 ? parseShareLink(raw) : null
  return parsed && parsed.service === shareService() ? parsed : null
}

/** CR-082: a share address the app may look up, with or without its key: of the share service it uses. */
function addressOf(raw: unknown): ReturnType<typeof parseShareAddress> {
  const parsed = typeof raw === 'string' && raw.length <= 2048 ? parseShareAddress(raw) : null
  if (parsed && parsed.service === shareService()) return parsed
  parsed?.key?.fill(0)
  return null
}

/** A database's live shares of the service in use: ids and titles. */
async function liveShares(ask: (r: EngineRequest) => Promise<EngineResult>, doc: string): Promise<Omit<ShareGone, 'reason'>[]> {
  const r = await ask({ action: 'shareIds', doc })
  const service = serviceKey(shareService())
  const list = r.ok && Array.isArray(r.value) ? (r.value as { id: string; service: string; title: string; kind: string; item: unknown }[]) : []
  return list
    .filter((x) => serviceKey(x.service) === service)
    .map((x) => ({ id: x.id, title: typeof x.title === 'string' ? x.title : '', kind: x.kind === 'group' ? 'group' : 'entry', item: isId(x.item) ? x.item : null }))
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
      !isExpiry(r.expires) ||
      !(SHARE_VIEW_CHOICES as readonly unknown[]).includes(r.views) ||
      // A share that never expires has views without limit.
      (r.expires === SHARE_NEVER && r.views !== SHARE_UNLIMITED) ||
      typeof r.password !== 'string' ||
      excludeOf(r.exclude) === null ||
      !isReopen(r.reopen, r.views) ||
      !isSubject(r.subject) ||
      // Exclusions chosen in the dialog are for one entry, or one group (its own rules: fields only).
      (r.exclude !== undefined && (ids.length !== 1 || (r.kind === 'group' && (excludeOf(r.exclude)?.files.length ?? 0) > 0))) ||
      (r.keySeparate !== undefined && typeof r.keySeparate !== 'boolean')
    ) {
      return { ok: false, problem: 'failed', cause: 'bad request' }
    }
    const doc = r.doc
    const kind = r.kind
    // Sharing needs an account (the service refuses unsigned uploads): nothing is built while signed out.
    if (!currentDevice(shareService())) return { ok: false, problem: 'signed-out' }
    const exclude = excludeOf(r.exclude) ?? undefined
    const built = await ask({ action: 'shareBuild', doc, kind, ids: ids as string[], attachments: r.attachments, password: r.password, exclude: exclude ?? null })
    if (!built.ok) return { ok: false, problem: 'failed', cause: built.error }
    const share = built.value as ShareBuilt
    const key = new Uint8Array(share.key)
    try {
      const service = shareService()
      const data = new Uint8Array(share.data)
      // A share without view limit counts no opens: no re-open delay.
      const reopen = r.views === SHARE_UNLIMITED ? 0 : ((r.reopen as number | undefined) ?? 0)
      // CR-082: the key check, so the service refuses a wrong key before it counts a view.
      const check = await shareKeyCheck(key)
      const settings = { expires: r.expires as number, views: r.views as number, password: !!r.password, check, ...(reopen ? { reopen } : {}), ...(typeof r.subject === 'string' && r.subject.trim() ? { subject: r.subject.trim() } : {}) }
      let up: Awaited<ReturnType<typeof uploadShare>>
      try {
        // Signed by this computer's device key: the account's plan limits apply.
        up = await uploadShare(service, data, settings, deviceAuthorize(service))
      } catch (err) {
        if (!(err instanceof DeviceRefusedError)) throw err
        // Removed (key deleted) or unknown to this service (key kept, BUG-022): signed out, nothing shared.
        if (!refuseDevice(service, err.reason) && err.reason !== 'sign-in') throw err
        return { ok: false, problem: 'signed-out' }
      }
      const link = shareLink(service, up.id, key)
      const record: ShareRecord = { id: up.id, service, token: up.token, created: new Date().toISOString(), expires: up.expires, views: r.views as number, kind, items: ids as string[], title: share.title, link, ...(r.keySeparate === true ? { keySeparate: true } : {}) }
      // Shared even if the database went meanwhile; it just can't be revoked from it.
      await ask({ action: 'shareRecord', doc, record })
      sessionOf(service).known.set(up.id, { id: up.id, gone: false, viewsLeft: r.views === SHARE_UNLIMITED ? null : (r.views as number) })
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
      if (record) {
        await revokeShare(record.service, id, record.token)
        sessionOf(record.service).known.set(id, { id, gone: true, viewsLeft: 0 })
      }
      await ask({ action: 'shareForget', doc, id })
      return { ok: true, value: true }
    } catch (err) {
      return fail(err)
    }
  })

  // CR-076: after an unlock, what the service says of the database's live shares (once per session and service).
  // Answers whether anything shown may have changed (a share gone, views left known).
  // Also answers the shares found gone, with their titles, for the stripe that says so.
  handle('share:status', async (ask, doc: unknown): Promise<{ changed: boolean; gone: ShareGone[] }> => {
    const none = { changed: false, gone: [] }
    if (!isId(doc)) return none
    const live = await liveShares(ask, doc)
    if (!live.length) return none
    const statuses = await statusesOf(shareService(), live.map((x) => x.id))
    if (!statuses.length) return none
    await ask({ action: 'shareStatus', statuses })
    const gone = statuses.flatMap((s): ShareGone[] => {
      const x = live.find((l) => l.id === s.id)
      return s.gone && x ? [{ id: s.id, title: x.title, reason: s.reason ?? null, kind: x.kind, item: x.item }] : []
    })
    return { changed: true, gone }
  })

  // CR-076: the Share dialog opened with active links: asked again, so its views left are current.
  handle('share:refresh', async (ask, doc: unknown, ids: unknown): Promise<{ changed: boolean }> => {
    if (!isId(doc) || !Array.isArray(ids)) return { changed: false }
    const service = shareService()
    const session = sessionOf(service)
    const live = new Set((await liveShares(ask, doc)).map((x) => x.id))
    const asked = ids.filter((id): id is string => isId(id) && live.has(id)).slice(0, REFRESHED)
    for (const id of asked) await lookUp(session, service, id).catch(() => undefined)
    const statuses = asked.flatMap((id) => session.known.get(id) ?? [])
    if (!statuses.length) return { changed: false }
    await ask({ action: 'shareStatus', statuses })
    return { changed: true }
  })

  /** CR-078: the owner token of a share made from this database (the window's), to open it without a view. */
  const ownerToken = async (ask: (r: EngineRequest) => Promise<EngineResult>, doc: unknown, service: string, id: string): Promise<string | null> => {
    if (!isId(doc)) return null
    const r = await ask({ action: 'shareToken', doc, id })
    const record = r.ok ? (r.value as ShareRecord | null) : null
    return record && serviceKey(record.service) === serviceKey(service) ? record.token : null
  }

  // CR-082: a link without its key says what the share is too: the key is asked for afterwards.
  handle('share:info', async (ask, link: unknown, doc: unknown): Promise<ShareResult<ShareInfo>> => {
    const parsed = addressOf(link)
    if (!parsed) return { ok: false, problem: 'unknown', cause: 'link' }
    try {
      const owned = !!(await ownerToken(ask, doc, parsed.service, parsed.id))
      return { ok: true, value: { ...(await shareInfo(parsed.service, parsed.id)), ...(owned ? { owned } : {}) } }
    } catch (err) {
      return fail(err)
    } finally {
      parsed.key?.fill(0)
    }
  })

  handle('share:open', async (ask, link: unknown, doc: unknown): Promise<ShareResult<string>> => {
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
      // CR-078: a share made from this database opens with its owner token: no view used.
      // CR-082: the key check proves the key: a wrong one is refused before a view is counted.
      const data = await openShare(parsed.service, parsed.id, await shareKeyCheck(parsed.key), (await ownerToken(ask, doc, parsed.service, parsed.id)) ?? undefined)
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
