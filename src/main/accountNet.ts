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
 */
import type { AccountDevice, AccountInfo, AccountLimits, PuzzleProof, AccountSession } from '../shared/account'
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

async function call(service: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload: unknown, authorize?: Authorize) {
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
  return { maxBytes: n(l.maxBytes), maxExpires: n(l.maxExpires), maxViews: l.maxViews === null ? null : n(l.maxViews), allowNever: l.allowNever === true, ...(Number.isSafeInteger(l.maxReopenMinutes) && (l.maxReopenMinutes as number) >= 0 ? { maxReopenMinutes: l.maxReopenMinutes as number } : {}), maxDevices: n(l.maxDevices) }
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

export async function registerDevice(service: string, o: { email: string; code: string; publicKey: string; name: string }): Promise<{ email: string; deviceId: string; deviceName: string; limits: AccountLimits }> {
  const v = json(await call(service, 'POST', '/login/device', o))
  const account = (v.account ?? {}) as Record<string, unknown>
  const device = (v.device ?? {}) as Record<string, unknown>
  const deviceId = text(device.id, 64)
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(deviceId) || typeof account.email !== 'string') throw new ShareNetError('failed', 'bad answer')
  return { email: text(account.email, 254), deviceId, deviceName: text(device.name, 64) || o.name, limits: limitsOf(account.limits) }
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
  return { email: text(v.email, 254), name: name ? [...name].slice(0, 100).join('') : null, profileUrl: `${service}/account/profile`, plan: text(v.plan, 32) || 'free', limits: limitsOf(v.limits), devices, sessions }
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
