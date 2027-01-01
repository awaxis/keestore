/**
 * The network side of secure sharing (CR-072). Only encrypted shares, their settings and owner tokens are sent;
 * the link key never leaves the computer. Nothing is sent unless the user creates, opens or revokes a share.
 *
 * The service's API (see the page "share.keestore.app: service design"):
 * - POST /api/shares: the encrypted share; headers X-Share-Expires (seconds, or "never": CR-077), X-Share-Views,
 *   X-Share-Password (1/0).
 *   Answers 201 { id, ownerToken, expires }.
 * - GET /api/shares/{id}: what it is, without using a view. Answers { expires, viewsLeft, passwordNeeded, size }.
 * - POST /api/shares/{id}/open: the encrypted share; uses a view (none with `Authorization: Owner <token>`, CR-078).
 *   CR-082: X-Share-Check, the key check (shareKeyCheck), sent with the upload and with each open: a wrong key is
 *   refused (403 bad-key) before a view is counted or the share sent.
 *   CR-079: X-Share-Subject, what the sender calls the share (percent-encoded), kept for the account's history.
 *   A share may have a re-open delay (X-Share-Reopen, minutes): the viewer's browser then opens it again for free.
 * - DELETE /api/shares/{id}, with `Authorization: Owner <token>`: revokes it.
 * 404: unknown; 410: expired, burned or revoked; 413: too big.
 *
 * Signed in to an account (accountNet.ts), uploads are signed by this computer's device key and get the account's
 * plan limits; the service answers 401 when it no longer knows the device.
 *
 * CR-083: POST /api/shares/{id}/recipients (signed): the recipients, each with the share's key encrypted to its
 * account's keys; the service mails each its link with a token. DELETE /api/shares/{id}/recipients/{rid} (owner
 * token): revokes one. A recipient opens with X-Share-Recipient (its link's token), or signed by its own account.
 */
import { net, session, type Session } from 'electron'
import { SHARE_MAX_BYTES, SHARE_NEVER, SHARE_SERVICE, SHARE_UNLIMITED, isRecipientToken, isShareId, type ShareInfo, type ShareProblem, type ShareRecipientStatus, type ShareStatus } from '../shared/share'

const TIMEOUT = 30_000
/** Answers other than a share's bytes are small JSON. */
const MAX_JSON = 64 * 1024
/** GET /api/shares: up to 1000 shares of about 220 bytes each. */
const MAX_LIST = 512 * 1024

/** The service: KEESTORE_SHARE_URL in tests and development, else share.keestore.app. */
export function shareService(): string {
  const env = process.env.KEESTORE_SHARE_URL
  return (env && /^https?:\/\//.test(env) ? env : SHARE_SERVICE).replace(/\/+$/, '')
}

export class ShareNetError extends Error {
  constructor(
    readonly problem: ShareProblem,
    detail = ''
  ) {
    super(detail || problem)
  }
}

/** The service refused this device's signature (401): removed from another device, unknown, or a bad clock. */
export class DeviceRefusedError extends Error {
  constructor(readonly reason: string) {
    super(`device refused: ${reason}`)
  }
}

/** Signs a request for the device, or null when not signed in (the request then goes unsigned). */
export type Authorize = (method: string, path: string, body: Uint8Array | null) => Promise<string | null> | string | null

let shareSession: Session | null = null

/** In memory, without a cache or cookies, and apart from the window's session. */
function getSession(): Session {
  if (!shareSession) {
    shareSession = session.fromPartition('share', { cache: false })
    shareSession.setUserAgent('KeeStore', 'en')
    shareSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    shareSession.setCertificateVerifyProc((_req, cb) => cb(-3))
  }
  return shareSession
}

export interface Answer {
  status: number
  body: Buffer
  headers: Record<string, string | string[]>
}

/** How long to wait for an answer to start, and for each part of it. */
export interface Waiting {
  answer: number
  part: number
}

/** A request to the service, in its own session. With `authorize`, signed for the device (the path as sent). */
export async function send(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, headers: Record<string, string>, body: Uint8Array | null, max: number, authorize?: Authorize, waiting?: Waiting): Promise<Answer> {
  if (authorize) {
    const u = new URL(url)
    const auth = await authorize(method, u.pathname + u.search, body)
    if (auth) headers = { ...headers, Authorization: auth }
  }
  const ses = getSession()
  return new Promise<Answer>((resolve, reject) => {
    const request = net.request({ method, url, session: ses, redirect: 'manual', credentials: 'omit', useSessionCookies: false, referrerPolicy: 'no-referrer', cache: 'no-store' })
    for (const [k, v] of Object.entries(headers)) request.setHeader(k, v)
    let settled = false
    const end = (err: Error | null, answer?: Answer): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(answer!)
    }
    const give = (): void => {
      request.abort()
      end(new ShareNetError('failed', 'timeout'))
    }
    let timer = setTimeout(give, waiting?.answer ?? TIMEOUT)
    const more = (): void => {
      if (!waiting || settled) return
      clearTimeout(timer)
      timer = setTimeout(give, waiting.part)
    }
    request.on('redirect', () => {
      request.abort()
      end(new ShareNetError('failed', 'redirect'))
    })
    // No password is ever given, to the service or to a proxy.
    request.on('login', (_info, callback) => callback())
    request.on('response', (response) => {
      const parts: Buffer[] = []
      let length = 0
      more()
      response.on('data', (chunk) => {
        more()
        length += chunk.length
        if (length > max) {
          request.abort()
          return end(new ShareNetError('too-big'))
        }
        parts.push(chunk)
      })
      response.on('end', () => end(null, { status: response.statusCode, body: Buffer.concat(parts), headers: response.headers }))
      response.on('aborted', () => end(new ShareNetError('failed', 'aborted')))
      response.on('error', (err) => end(new ShareNetError('failed', err.message)))
    })
    request.on('error', (err) => end(new ShareNetError('failed', err.message)))
    if (body) request.write(Buffer.from(body))
    request.end()
  })
}

/** The answer's problem, for an answer that isn't a success. */
function problemOf(status: number): ShareNetError {
  if (status === 404) return new ShareNetError('unknown')
  if (status === 410) return new ShareNetError('gone')
  if (status === 413) return new ShareNetError('too-big')
  return new ShareNetError('failed', `HTTP ${status}`)
}

/** The error code of a refused answer ({ error }), or ''. */
export function errorOf(a: Answer): string {
  try {
    const v: unknown = JSON.parse(a.body.toString('utf8'))
    return v && typeof v === 'object' && typeof (v as { error?: unknown }).error === 'string' ? ((v as { error: string }).error).slice(0, 64) : ''
  } catch {
    return ''
  }
}

export function json(a: Answer): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(a.body.toString('utf8'))
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  } catch {
    // Below.
  }
  throw new ShareNetError('failed', 'bad answer')
}

const url = (service: string, path: string): string => `${service.replace(/\/+$/, '')}/api/shares${path}`

const isDate = (v: unknown): v is string => typeof v === 'string' && v.length <= 64 && !Number.isNaN(new Date(v).getTime())

/** Uploads an encrypted share; signed by the device when `authorize` gives a signature. */
export async function uploadShare(
  service: string,
  data: Uint8Array,
  o: { expires: number; views: number; password: boolean; reopen?: number; subject?: string; check?: string },
  authorize?: Authorize
): Promise<{ id: string; token: string; expires: string }> {
  if (data.byteLength > SHARE_MAX_BYTES) throw new ShareNetError('too-big')
  const a = await send('POST', url(service, ''), { 'Content-Type': 'application/octet-stream', 'X-Share-Expires': o.expires === SHARE_NEVER ? 'never' : String(o.expires), 'X-Share-Views': o.views === SHARE_UNLIMITED ? 'unlimited' : String(o.views), 'X-Share-Password': o.password ? '1' : '0', ...(o.reopen ? { 'X-Share-Reopen': String(o.reopen) } : {}), ...(o.subject ? { 'X-Share-Subject': encodeURIComponent(o.subject) } : {}), ...(o.check ? { 'X-Share-Check': o.check } : {}) }, data, MAX_JSON, authorize)
  if (a.status === 401) throw new DeviceRefusedError(errorOf(a))
  if (a.status !== 201 && a.status !== 200) throw problemOf(a.status)
  const v = json(a)
  if (!isShareId(v.id) || typeof v.ownerToken !== 'string' || !v.ownerToken || v.ownerToken.length > 256 || !isDate(v.expires)) throw new ShareNetError('failed', 'bad answer')
  return { id: v.id, token: v.ownerToken, expires: new Date(v.expires).toISOString() }
}

/** CR-076: the account's shares as the service tells them, live and gone (signed by the device). */
export async function listShares(service: string, authorize: Authorize): Promise<ShareStatus[]> {
  const a = await send('GET', url(service, ''), { Accept: 'application/json' }, null, MAX_LIST, authorize)
  if (a.status === 401) throw new DeviceRefusedError(errorOf(a))
  if (a.status !== 200) throw problemOf(a.status)
  const list = json(a).shares
  if (!Array.isArray(list)) throw new ShareNetError('failed', 'bad answer')
  const out: ShareStatus[] = []
  for (const v of list as Record<string, unknown>[]) {
    const views = v?.viewsLeft
    if (!isShareId(v?.id) || !(views === null || (Number.isSafeInteger(views) && (views as number) >= 0))) continue
    const reason = v.goneReason === 'revoked' || v.goneReason === 'burned' || v.goneReason === 'expired' ? v.goneReason : null
    const recipients = recipientsOf(v.recipients)
    out.push({ id: v.id, gone: v.goneAt !== null && v.goneAt !== undefined, viewsLeft: views as number | null, reason, ...(recipients.length ? { recipients } : {}) })
  }
  return out
}

/** CR-083: a share's recipients as the account's list gives them. */
function recipientsOf(v: unknown): ShareRecipientStatus[] {
  if (!Array.isArray(v)) return []
  return v.slice(0, 20).flatMap((r: Record<string, unknown>) => {
    const views = r?.viewsLeft
    if (!isShareId(r?.id) || typeof r.email !== 'string' || r.email.length > 254 || !(views === null || (Number.isSafeInteger(views) && (views as number) >= 0))) return []
    return [{ id: r.id, email: r.email, viewsLeft: views as number | null, revoked: r.revoked === true }]
  })
}

/** CR-083: a recipient named for a share just made. */
export interface RecipientSent {
  id: string
  email: string
  token: string
  mailed: boolean
}

/** CR-083: names the recipients of a share just made (signed): each with the key's copies for its keys. */
export async function postRecipients(service: string, id: string, recipients: { email: string; copies: { key: string; wrapped: string }[] }[], authorize: Authorize): Promise<RecipientSent[]> {
  const body = new TextEncoder().encode(JSON.stringify({ recipients }))
  const a = await send('POST', url(service, `/${id}/recipients`), { 'Content-Type': 'application/json', Accept: 'application/json' }, body, MAX_JSON, authorize)
  if (a.status === 401) throw new DeviceRefusedError(errorOf(a))
  if (a.status !== 201) throw new ShareNetError('failed', errorOf(a) || `HTTP ${a.status}`)
  const list = json(a).recipients
  if (!Array.isArray(list)) throw new ShareNetError('failed', 'bad answer')
  return list.slice(0, 20).flatMap((r: Record<string, unknown>) =>
    isShareId(r?.id) && typeof r.email === 'string' && isRecipientToken(r.token) ? [{ id: r.id, email: r.email.slice(0, 254), token: r.token, mailed: r.mailed === true }] : []
  )
}

/** CR-083: revokes one recipient of a share (its owner token). One already revoked is revoked. */
export async function revokeRecipient(service: string, id: string, recipientId: string, token: string): Promise<void> {
  const a = await send('DELETE', url(service, `/${id}/recipients/${recipientId}`), { Authorization: `Owner ${token}` }, null, MAX_JSON)
  if (a.status === 204 || a.status === 200 || a.status === 410) return
  throw problemOf(a.status)
}

/** CR-083: how a share is opened: by its sender's app (owner token), a recipient's link (token), or a recipient's account. */
export interface OpenAs {
  ownerToken?: string
  recipient?: string
  authorize?: Authorize
}

/** What a share is, without using a view. CR-083: as a recipient, its own views. */
export async function shareInfo(service: string, id: string, recipient?: string): Promise<ShareInfo> {
  const a = await send('GET', url(service, `/${id}`), { Accept: 'application/json', ...(recipient ? { 'X-Share-Recipient': recipient } : {}) }, null, MAX_JSON)
  if (a.status !== 200) throw problemOf(a.status)
  const v = json(a)
  const views = v.viewsLeft
  if (!isDate(v.expires) || !(views === null || (Number.isSafeInteger(views) && (views as number) >= 0)) || typeof v.passwordNeeded !== 'boolean' || !Number.isSafeInteger(v.size)) {
    throw new ShareNetError('failed', 'bad answer')
  }
  return { expires: new Date(v.expires).toISOString(), viewsLeft: views as number | null, passwordNeeded: v.passwordNeeded, size: v.size as number, ...(v.keyCheck === true ? { keyCheck: true } : {}), ...(v.recipient === true ? { recipient: true } : {}) }
}

/**
 * The encrypted share: uses a view, unless the sender's owner token is given (CR-078). CR-082: `check` proves the key.
 * CR-083: a recipient's link (its token) or account (signed) uses the recipient's own views.
 */
export async function openShare(service: string, id: string, check: string, as: OpenAs = {}): Promise<Uint8Array> {
  const headers = { Accept: 'application/octet-stream', 'X-Share-Check': check, ...(as.ownerToken ? { Authorization: `Owner ${as.ownerToken}` } : as.recipient ? { 'X-Share-Recipient': as.recipient } : {}) }
  const a = await send('POST', url(service, `/${id}/open`), headers, null, SHARE_MAX_BYTES, as.ownerToken || as.recipient ? undefined : as.authorize)
  if (a.status === 401 && as.authorize) throw new DeviceRefusedError(errorOf(a))
  if (a.status === 403 && errorOf(a) === 'bad-key') throw new ShareNetError('bad-key')
  if (a.status !== 200) throw problemOf(a.status)
  return new Uint8Array(a.body)
}

/** Revokes a share. One already gone or unknown is revoked as far as the app is concerned. */
export async function revokeShare(service: string, id: string, token: string): Promise<void> {
  const a = await send('DELETE', url(service, `/${id}`), { Authorization: `Owner ${token}` }, null, MAX_JSON)
  if (a.status === 200 || a.status === 204 || a.status === 404 || a.status === 410) return
  throw problemOf(a.status)
}
