/**
 * The account calls to the share service (CR-072 addition: accounts and device keys), through the share requests'
 * own session (shareNet.ts). Nothing is sent unless the user signs in, opens Settings → Account, renames or removes
 * a device, or signs out.
 *
 * - POST /api/login/challenge: { challenge, difficulty, expires }, the puzzle to solve before a code (CR-074).
 * - POST /api/login/code { email, deviceName, challenge, solution }: the service emails a 6-digit code. 202;
 *   400 puzzle or puzzle-expired when the solution is wrong, or its challenge expired or was used.
 * - POST /api/login/device { email, code, publicKey, name }: 201 { account, device }.
 * - GET /api/account (signed): the account, its plan and limits, its devices.
 * - PATCH /api/devices/{id} (signed) { name }; DELETE /api/devices/{id} (signed).
 * - DELETE /api/sessions/{id} (signed): ends a browser session on the website (CR-079; listed by GET /api/account).
 * - CR-083: PUT /api/devices/{id}/encryption-key (signed) { publicKey }; POST /api/keys (signed) { emails }: KEYS
 *   keys per address, the same shape whether it has an account or not; GET /api/shared-with-me (signed);
 *   GET /api/shared-with-me/{id}/key (signed): this device's copy of a share's key; GET /api/account/keys and
 *   POST /api/shared-with-me/{id}/copies (signed): copies for the account's other keys.
 */
import type { AccountDevice, AccountInfo, AccountLimits, PuzzleProof, AccountSession } from '../shared/account'
import { isShareId, type SharedWithMe } from '../shared/share'
import { isEncryptionKey } from '../shared/shareWrap'
import { DeviceRefusedError, ShareNetError, errorOf, json, send, type Authorize } from './shareNet'

const MAX_JSON = 64 * 1024

/** A refusal with the service's error code: bad-code, too-many-devices, sign-in-off... */
export class AccountNetError extends Error {
  constructor(
    readonly status: number,
    readonly code: string
  ) {
    super(code || `HTTP ${status}`)
  }
}

const api = (service: string, path: string): string => `${service.replace(/\/+$/, '')}/api${path}`

const body = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v))

async function call(service: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload: unknown, authorize?: Authorize) {
  const data = payload === undefined ? null : body(payload)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (data) headers['Content-Type'] = 'application/json'
  const a = await send(method, api(service, path), headers, data, MAX_JSON, authorize)
  if (a.status === 401 && authorize) throw new DeviceRefusedError(errorOf(a))
  if (a.status < 200 || a.status > 299) throw new AccountNetError(a.status, errorOf(a))
  return a
}

function limitsOf(v: unknown): AccountLimits {
  const l = (v ?? {}) as Record<string, unknown>
  const n = (x: unknown): number => (Number.isSafeInteger(x) && (x as number) >= 0 ? (x as number) : 0)
  return { maxBytes: n(l.maxBytes), maxExpires: n(l.maxExpires), maxViews: l.maxViews === null ? null : n(l.maxViews), allowNever: l.allowNever === true, ...(Number.isSafeInteger(l.maxReopenMinutes) && (l.maxReopenMinutes as number) >= 0 ? { maxReopenMinutes: l.maxReopenMinutes as number } : {}), maxDevices: n(l.maxDevices), ...(Number.isSafeInteger(l.maxRecipients) && (l.maxRecipients as number) > 0 ? { maxRecipients: Math.min(l.maxRecipients as number, 10) } : {}) }
}

const text = (v: unknown, max = 256): string => (typeof v === 'string' ? v.slice(0, max) : '')

export async function requestChallenge(service: string): Promise<{ challenge: string; difficulty: number }> {
  const v = json(await call(service, 'POST', '/login/challenge', undefined))
  const challenge = text(v.challenge, 200)
  if (!challenge || !Number.isInteger(v.difficulty)) throw new ShareNetError('failed', 'bad answer')
  return { challenge, difficulty: v.difficulty as number }
}

export async function requestCode(service: string, email: string, deviceName: string, proof: PuzzleProof): Promise<void> {
  await call(service, 'POST', '/login/code', { email, deviceName, challenge: proof.challenge, solution: proof.solution })
}

export async function registerDevice(service: string, o: { email: string; code: string; publicKey: string; name: string }): Promise<{ email: string; deviceId: string; deviceName: string; limits: AccountLimits; hosted: boolean }> {
  const v = json(await call(service, 'POST', '/login/device', o))
  const account = (v.account ?? {}) as Record<string, unknown>
  const device = (v.device ?? {}) as Record<string, unknown>
  const deviceId = text(device.id, 64)
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(deviceId) || typeof account.email !== 'string') throw new ShareNetError('failed', 'bad answer')
  return { email: text(account.email, 254), deviceId, deviceName: text(device.name, 64) || o.name, limits: limitsOf(account.limits), hosted: account.hosted === true }
}

export async function accountInfo(service: string, authorize: Authorize): Promise<AccountInfo> {
  const v = json(await call(service, 'GET', '/account', undefined, authorize))
  const devices: AccountDevice[] = (Array.isArray(v.devices) ? v.devices : []).slice(0, 100).map((d: Record<string, unknown>) => ({
    id: text(d.id, 64),
    name: text(d.name, 64),
    created: text(d.created, 64),
    lastUsed: typeof d.lastUsed === 'string' ? d.lastUsed.slice(0, 64) : null,
    current: d.current === true
  }))
  const sessions: AccountSession[] = (Array.isArray(v.sessions) ? v.sessions : []).slice(0, 100).map((s: Record<string, unknown>) => ({
    id: text(s.id, 64),
    name: text(s.name, 64),
    created: text(s.created, 64),
    lastUsed: text(s.lastUsed, 64)
  }))
  // CR-081: the name as the service keeps it (100 characters, no control characters); the page that changes it.
  const name = text(v.name, 400).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()
  return { email: text(v.email, 254), name: name ? [...name].slice(0, 100).join('') : null, profileUrl: `${service}/account/profile`, plan: text(v.plan, 32) || 'free', limits: limitsOf(v.limits), hosted: v.hosted === true, devices, sessions }
}

/** CR-079: ends a browser session of the account. */
export async function endSession(service: string, id: string, authorize: Authorize): Promise<void> {
  await call(service, 'DELETE', `/sessions/${encodeURIComponent(id)}`, undefined, authorize)
}

export async function renameDevice(service: string, id: string, name: string, authorize: Authorize): Promise<void> {
  await call(service, 'PATCH', `/devices/${encodeURIComponent(id)}`, { name }, authorize)
}

export async function removeDevice(service: string, id: string, authorize: Authorize): Promise<void> {
  await call(service, 'DELETE', `/devices/${encodeURIComponent(id)}`, undefined, authorize)
}

/** CR-083: gives the service this device's encryption key (public part). */
export async function registerEncryptionKey(service: string, deviceId: string, publicKey: string, authorize: Authorize): Promise<void> {
  await call(service, 'PUT', `/devices/${encodeURIComponent(deviceId)}/encryption-key`, { publicKey }, authorize)
}

/** CR-083: the keys of each address (KEYS each, real or stand-in: the answer doesn't tell). */
export async function lookupKeys(service: string, emails: string[], authorize: Authorize): Promise<Record<string, string[]>> {
  const v = json(await call(service, 'POST', '/keys', { emails }, authorize))
  const keys = (v.keys ?? {}) as Record<string, unknown>
  const out: Record<string, string[]> = {}
  for (const email of emails) {
    const list = keys[email]
    out[email] = Array.isArray(list) ? list.slice(0, 20).filter(isEncryptionKey) : []
  }
  return out
}

const isoOrNull = (v: unknown): string | null => (typeof v === 'string' && v.length <= 64 && !Number.isNaN(Date.parse(v)) ? v : null)

/** CR-083: the shares sent to the account's address. */
export async function sharedWithMe(service: string, authorize: Authorize): Promise<SharedWithMe[]> {
  const v = json(await call(service, 'GET', '/shared-with-me', undefined, authorize))
  const list = Array.isArray(v.shares) ? (v.shares as Record<string, unknown>[]) : []
  return list.slice(0, 500).flatMap((s): SharedWithMe[] => {
    const views = s?.viewsLeft
    const created = isoOrNull(s?.created)
    const expires = isoOrNull(s?.expires)
    if (!isShareId(s?.id) || !created || !expires || !(views === null || (Number.isSafeInteger(views) && (views as number) >= 0))) return []
    const sender = s.sender && typeof s.sender === 'object' ? (s.sender as Record<string, unknown>) : null
    const reason = s.goneReason === 'revoked' || s.goneReason === 'burned' || s.goneReason === 'expired' ? s.goneReason : null
    const clean = (x: unknown, max: number): string | null => (typeof x === 'string' && x.trim() ? [...x.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()].slice(0, max).join('') : null)
    return [
      {
        id: s.id,
        subject: clean(s.subject, 200),
        sender: sender && typeof sender.email === 'string' ? { name: clean(sender.name, 100), email: sender.email.slice(0, 254) } : null,
        created,
        expires,
        viewsLeft: views as number | null,
        goneAt: isoOrNull(s.goneAt),
        goneReason: reason,
        passwordNeeded: s.passwordNeeded === true,
        readableHere: s.readableHere === true
      }
    ]
  })
}

/** CR-083: this device's copy of a share's key, or null when there is none for it. */
export async function sharedKeyCopy(service: string, id: string, authorize: Authorize): Promise<string | null> {
  try {
    const v = json(await call(service, 'GET', `/shared-with-me/${encodeURIComponent(id)}/key`, undefined, authorize))
    return typeof v.wrapped === 'string' && /^[A-Za-z0-9_-]{60,200}$/.test(v.wrapped) ? v.wrapped : null
  } catch (err) {
    if (err instanceof AccountNetError && err.code === 'no-copy') return null
    throw err
  }
}

/** CR-083: the account's encryption keys in use (its devices' and browsers'). */
export async function accountKeys(service: string, authorize: Authorize): Promise<{ key: string; current: boolean }[]> {
  const v = json(await call(service, 'GET', '/account/keys', undefined, authorize))
  const list = Array.isArray(v.keys) ? (v.keys as Record<string, unknown>[]) : []
  return list.slice(0, 50).flatMap((k) => (isEncryptionKey(k?.key) ? [{ key: k.key, current: k.current === true }] : []))
}

/** CR-083: copies of a share's key for the account's other keys. */
export async function addKeyCopies(service: string, id: string, copies: { key: string; wrapped: string }[], authorize: Authorize): Promise<void> {
  await call(service, 'POST', `/shared-with-me/${encodeURIComponent(id)}/copies`, { copies }, authorize)
}
