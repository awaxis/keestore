/**
 * Secure sharing in the main process (CR-072). Share…: the vault engine makes the share database, encrypted with a
 * new link key; it is uploaded here and recorded in the source database to be revoked later. Open Shared Link…: the
 * encrypted share is fetched once and kept in memory for the session, under a keestore-share:// location served read
 * only. Its link key is given to the vault engine as the key file, as a remembered key file is: never to a window.
 *
 * CR-083: a share may be sent to recipients: their keys are asked for before the upload, the link key is encrypted to
 * each (in this process, never in a window), and the service mails each its own link, without the key.
 */
import { ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import type { EngineResult } from '../shared/api'
import type { EngineRequest, ShareBuilt } from '../shared/engine'
import { t } from '../shared/i18n'
import { SHARE_MAX_EXPIRES, SHARE_NEVER, SHARE_RECIPIENTS_MAX, SHARE_REOPEN_MAX, SHARE_REOPEN_ONCE_MAX, SHARE_SUBJECT_MAX, SHARE_UNLIMITED, SHARE_VIEW_CHOICES, isShareLocation, parseShareAddress, parseShareKey, parseShareLink, shareAddress, shareIdOf, shareKeyCheck, shareLink, shareLocation, type ShareInfo, type ShareMade, type ShareExclude, type ShareRecord, type ShareRecipientMade, type ShareGone, type ShareResult, type ShareStatus } from '../shared/share'
import { wrapShareKey } from '../shared/shareWrap'
import type { StorageProvider } from './storage'
import { DeviceRefusedError, ShareNetError, listShares, openShare, postRecipients, revokeRecipient, revokeShare, shareInfo, shareService, uploadShare } from './shareNet'
import { AccountNetError, addKeyCopies, lookupKeys, sharedKeyCopy } from './accountNet'
import { deviceAuthorize, encryptionKeyReady } from './account'
import { currentDevice, encryptionPublicKey, openKeyCopy, refuseDevice, serviceKey } from './deviceKey'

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
    // CR-083: its recipients, as the account's list said (not in this answer), are kept.
    const recipients = session.known.get(id)?.recipients
    const r = recipients ? { recipients } : {}
    // A share the service doesn't give out any more (no views left) is gone too; one with recipients alive isn't.
    const alive = recipients?.some((x) => !x.revoked && x.viewsLeft !== 0)
    session.known.set(id, viewsLeft === 0 && !alive ? { id, gone: true, viewsLeft: 0, reason: 'burned', ...r } : { id, gone: false, viewsLeft, ...r })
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

/** CR-083: an address as the service keeps it (trimmed, lower case); null: not one. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export function recipientEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const email = v.trim().toLowerCase()
  return email.length <= 254 && EMAIL.test(email) ? email : null
}

/** CR-083: the recipients a request names: none, or distinct addresses up to SHARE_RECIPIENTS_MAX. Null: not valid. */
function recipientsOf(v: unknown): string[] | null {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > SHARE_RECIPIENTS_MAX) return null
  const emails = v.map(recipientEmail)
  if (emails.some((e) => e === null)) return null
  return [...new Set(emails as string[])]
}

/** CR-083: why recipients couldn't be named, as the window says it. */
function recipientsProblemOf(err: unknown): string {
  const code = err instanceof AccountNetError ? err.code : err instanceof ShareNetError ? err.message : ''
  return ['plan', 'too-many', 'too-many-recipients', 'bad-address', 'too-late'].includes(code) ? code : 'failed'
}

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
      (r.keySeparate !== undefined && typeof r.keySeparate !== 'boolean') ||
      recipientsOf(r.recipients) === null
    ) {
      return { ok: false, problem: 'failed', cause: 'bad request' }
    }
    const doc = r.doc
    const kind = r.kind
    // Sharing needs an account (the service refuses unsigned uploads): nothing is built while signed out.
    if (!currentDevice(shareService())) return { ok: false, problem: 'signed-out' }
    // CR-083: the recipients' keys first: when they can't be had (the plan, a limit), nothing is shared.
    const recipients = recipientsOf(r.recipients) as string[]
    let keys: Record<string, string[]> = {}
    if (recipients.length) {
      try {
        keys = await lookupKeys(shareService(), recipients, deviceAuthorize(shareService()))
      } catch (err) {
        if (err instanceof DeviceRefusedError) {
          if (!refuseDevice(shareService(), err.reason) && err.reason !== 'sign-in') return fail(err)
          return { ok: false, problem: 'signed-out' }
        }
        return { ok: false, problem: 'failed', cause: `recipients: ${recipientsProblemOf(err)}` }
      }
    }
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
      const viewsLeft = r.views === SHARE_UNLIMITED ? null : (r.views as number)
      // CR-083: the recipients, each with the key encrypted to its keys. The link is made even when this fails.
      let sent: ShareRecipientMade[] = []
      let recipientsProblem: string | undefined
      if (recipients.length) {
        try {
          const list = []
          for (const email of recipients) {
            const copies = []
            for (const k of keys[email] ?? []) {
              const wrapped = await wrapShareKey(key, k)
              if (wrapped) copies.push({ key: k, wrapped })
            }
            list.push({ email, copies })
          }
          sent = (await postRecipients(service, up.id, list, deviceAuthorize(service))).map((x) => ({ id: x.id, email: x.email, mailed: x.mailed, link: shareAddress(service, up.id, x.token) }))
        } catch (err) {
          recipientsProblem = recipientsProblemOf(err)
        }
      }
      const record: ShareRecord = { id: up.id, service, token: up.token, created: new Date().toISOString(), expires: up.expires, views: r.views as number, kind, items: ids as string[], title: share.title, link, ...(r.keySeparate === true ? { keySeparate: true } : {}), ...(sent.length ? { recipients: sent.map((x) => ({ id: x.id, email: x.email })) } : {}) }
      // Shared even if the database went meanwhile; it just can't be revoked from it.
      await ask({ action: 'shareRecord', doc, record })
      sessionOf(service).known.set(up.id, { id: up.id, gone: false, viewsLeft, ...(sent.length ? { recipients: sent.map((x) => ({ id: x.id, email: x.email, viewsLeft, revoked: false })) } : {}) })
      return { ok: true, value: { link, id: up.id, expires: up.expires, views: r.views as number, entries: share.entries, ...(sent.length ? { recipients: sent } : {}), ...(recipientsProblem ? { recipientsProblem } : {}) } }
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

  // CR-083: the key to the recipients, by the user's own mail app (never by the service). Only a mailto: address is
  // opened, to addresses that are ones.
  handle('share:mailKey', async (_ask, to: unknown, subject: unknown, body: unknown): Promise<boolean> => {
    if (!Array.isArray(to) || !to.length || to.length > SHARE_RECIPIENTS_MAX || typeof subject !== 'string' || subject.length > 200 || typeof body !== 'string' || body.length > 2000) return false
    const emails = to.map(recipientEmail)
    if (emails.some((e) => e === null)) return false
    if (process.env.KEESTORE_MAIL_LOG) {
      // Tests: what would be opened, written down instead of a mail app opened.
      const { appendFileSync } = await import('node:fs')
      appendFileSync(process.env.KEESTORE_MAIL_LOG, JSON.stringify({ to: emails, subject, body }) + '\n')
      return true
    }
    await shell.openExternal(`mailto:${emails.map((e) => encodeURIComponent(e as string)).join(',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`)
    return true
  })

  // CR-083: revokes one recipient of a share made from this database; the others and the link stay.
  handle('share:revokeRecipient', async (ask, doc: unknown, id: unknown, recipient: unknown): Promise<ShareResult<true>> => {
    if (!isId(doc) || !isId(id) || !isId(recipient)) return { ok: false, problem: 'failed', cause: 'bad request' }
    const r = await ask({ action: 'shareToken', doc, id })
    const record = r.ok ? (r.value as ShareRecord | null) : null
    if (!record || !record.recipients?.some((x) => x.id === recipient)) return { ok: false, problem: 'unknown' }
    try {
      await revokeRecipient(record.service, id, recipient, record.token)
      const session = sessionOf(record.service)
      const known = session.known.get(id)
      if (known?.recipients) {
        const status = { ...known, recipients: known.recipients.map((x) => (x.id === recipient ? { ...x, revoked: true } : x)) }
        session.known.set(id, status)
        await ask({ action: 'shareStatus', statuses: [status] })
      }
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
    // CR-083: shares with recipients: their views are only in the account's list, asked once for all of them.
    let listed = false
    if (asked.some((id) => session.known.get(id)?.recipients) && currentDevice(service)) {
      try {
        const list = await listShares(service, deviceAuthorize(service))
        for (const s of list) if (asked.includes(s.id)) session.known.set(s.id, s)
        // CR-084: one removed from the account's list (on the website) isn't in it any more: asked on its own.
        for (const id of asked) if (!list.some((s) => s.id === id)) await lookUp(session, service, id).catch(() => undefined)
        listed = true
      } catch (err) {
        if (err instanceof DeviceRefusedError) refuseDevice(service, err.reason)
      }
    }
    if (!listed) for (const id of asked) await lookUp(session, service, id).catch(() => undefined)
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
      return { ok: true, value: { ...(await shareInfo(parsed.service, parsed.id, parsed.recipient)), ...(owned ? { owned } : {}) } }
    } catch (err) {
      return fail(err)
    } finally {
      parsed.key?.fill(0)
    }
  })

  // CR-083: a share sent to the account (Shared with me), opened with its key's copy for this device, or with the key
  // typed (`keyText`). Its recipient's views are used (a signed open). Opened with a typed key, it gets a copy for this
  // device, so it opens here without the key next time.
  handle('share:openShared', async (_ask, id: unknown, keyText: unknown): Promise<ShareResult<string>> => {
    const service = shareService()
    if (!isId(id) || (keyText !== null && keyText !== undefined && (typeof keyText !== 'string' || keyText.length > 200))) return { ok: false, problem: 'failed', cause: 'bad request' }
    if (!currentDevice(service)) return { ok: false, problem: 'signed-out' }
    const location = shareLocation(id)
    if (opened.has(location)) {
      host.allow(location)
      return { ok: true, value: location }
    }
    let key: Uint8Array | null = null
    try {
      const typed = typeof keyText === 'string' && keyText ? parseShareKey(keyText) : null
      if (typeof keyText === 'string' && keyText && !typed) return { ok: false, problem: 'bad-key' }
      if (typed) key = typed
      else {
        const wrapped = await sharedKeyCopy(service, id, deviceAuthorize(service))
        key = wrapped ? await openKeyCopy(service, wrapped) : null
        if (!key) return { ok: false, problem: 'no-copy' }
      }
      const data = await openShare(service, id, await shareKeyCheck(key), { authorize: deviceAuthorize(service) })
      if (!isKdbx(data)) return { ok: false, problem: 'failed', cause: 'not a share' }
      if (typed) {
        const own = encryptionPublicKey(service) ?? (await encryptionKeyReady(service))
        const wrapped = own ? await wrapShareKey(typed, own) : null
        if (wrapped) await addKeyCopies(service, id, [{ key: own as string, wrapped }], deviceAuthorize(service)).catch(() => undefined)
      }
      opened.set(location, { data, key })
      key = null
      host.allow(location)
      return { ok: true, value: location }
    } catch (err) {
      if (err instanceof DeviceRefusedError) {
        if (refuseDevice(service, err.reason)) return { ok: false, problem: 'signed-out' }
        return { ok: false, problem: 'failed', cause: err.reason }
      }
      if (err instanceof AccountNetError) return { ok: false, problem: err.status === 410 ? 'gone' : err.status === 404 ? 'unknown' : 'failed', cause: err.message }
      return fail(err)
    } finally {
      key?.fill(0)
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
      // CR-083: a recipient's link opens with its token: the recipient's own views.
      const owner = await ownerToken(ask, doc, parsed.service, parsed.id)
      const data = await openShare(parsed.service, parsed.id, await shareKeyCheck(parsed.key), owner ? { ownerToken: owner } : parsed.recipient ? { recipient: parsed.recipient } : {})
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
