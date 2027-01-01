// Settings → Account in the main process (CR-072 addition): sign-in by code, the device key kept encrypted, signed
// requests, sign out, and a device removed elsewhere. The service is a stand-in that checks the signatures itself;
// the secret store is the tests' stand-in (KEESTORE_FAKE_SECRET_STORE): the Keychain is never touched.
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountInfo, AccountResult, AccountState } from '../src/shared/account'

type Handler = (e: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, Handler>()
const userData = mkdtempSync(join(tmpdir(), 'keestore-account-'))

process.env.KEESTORE_SHARE_URL = 'http://share.test'
process.env.KEESTORE_FAKE_SECRET_STORE = '1'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => userData },
  ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
  // Must never be reached: the tests use the stand-in store.
  safeStorage: Object.fromEntries(
    ['isAsyncEncryptionAvailable', 'encryptStringAsync', 'decryptStringAsync', 'isEncryptionAvailable', 'encryptString', 'decryptString'].map((name) => [
      name,
      () => {
        throw new Error('real secret store used')
      }
    ])
  ),
  net: {},
  session: {}
}))

/** The service: accounts, devices with their public keys, codes, seen signatures. */
const service = {
  codes: new Map<string, string>(),
  devices: new Map<string, { email: string; publicKey: string; name: string; removed: boolean }>(),
  seen: new Set<string>(),
  clockOff: false,
  requests: [] as { method: string; path: string; signed: boolean }[],
  /** CR-074: the challenges given, used once; low difficulty for speed. */
  challenges: new Map<string, boolean>(),
  bits: 8,
  /** Answers puzzle-expired this many times. */
  expire: 0,
  /** CR-079: browser sessions of the website, by account address. */
  sessions: new Map<string, { email: string; name: string }>(),
  /** CR-083: devices' encryption keys, shares sent to addresses with their key copies (by key), other keys. */
  encKeys: new Map<string, string>(),
  received: [] as { id: string; email: string; copies: Map<string, string> }[],
  otherKeys: [] as string[],
  added: [] as { id: string; copies: { key: string; wrapped: string }[] }[],
  encFails: 0,
  /** CR-081: the account's name. */
  name: null as string | null
}

/** Checks a solution the way the service does, rebuilt here rather than with the app's own helper. */
function solved(challenge: string, email: string, solution: string, bits: number): boolean {
  const hash = createHash('sha256').update(`${challenge}\n${email}\n${solution}`).digest()
  let zeros = 0
  for (const byte of hash) {
    if (byte === 0) zeros += 8
    else {
      zeros += Math.clz32(byte) - 24
      break
    }
  }
  return zeros >= bits
}

interface Answer {
  status: number
  body: Buffer
}
const answer = (status: number, v?: unknown): Answer => ({ status, body: Buffer.from(v === undefined ? '' : JSON.stringify(v)) })

/** Checks a signature the way the service does, rebuilt here rather than with the app's own helper. */
function checkSignature(auth: string | undefined, method: string, path: string, body: Uint8Array | null): string | { error: string } {
  const m = /^KeeStore-Device ([A-Za-z0-9_-]+):(\d+):([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]+)$/.exec(auth ?? '')
  if (!m) return { error: 'bad-signature' }
  const device = service.devices.get(m[1])
  if (!device) return { error: 'unknown-device' }
  if (device.removed) return { error: 'device-removed' }
  if (service.clockOff || Math.abs(Date.now() / 1000 - Number(m[2])) > 300) return { error: 'stale' }
  const text = `${method}\n${path}\n${m[2]}\n${m[3]}\n${createHash('sha256').update(body ?? Buffer.alloc(0)).digest('hex')}`
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: device.publicKey }, format: 'jwk' })
  if (!verify(null, Buffer.from(text), key, Buffer.from(m[4], 'base64url'))) return { error: 'bad-signature' }
  if (service.seen.has(m[4])) return { error: 'replayed' }
  service.seen.add(m[4])
  return m[1]
}

async function fakeSend(method: string, url: string, headers: Record<string, string>, body: Uint8Array | null, _max: number, authorize?: (m: string, p: string, b: Uint8Array | null) => Promise<string | null> | string | null): Promise<Answer> {
  const u = new URL(url)
  const path = u.pathname + u.search
  const auth = authorize ? ((await authorize(method, path, body)) ?? undefined) : headers.Authorization
  service.requests.push({ method, path, signed: !!auth })
  const json = body ? JSON.parse(Buffer.from(body).toString()) : {}
  if (method === 'POST' && path === '/api/login/challenge') {
    const challenge = randomBytes(16).toString('base64url')
    service.challenges.set(challenge, false)
    return answer(200, { challenge, difficulty: service.bits, expires: new Date(Date.now() + 300_000).toISOString() })
  }
  if (method === 'POST' && path === '/api/login/code') {
    if (service.expire > 0) {
      service.expire--
      return answer(400, { error: 'puzzle-expired' })
    }
    if (!service.challenges.has(json.challenge) || !solved(json.challenge, json.email, json.solution, service.bits)) return answer(400, { error: 'puzzle' })
    if (service.challenges.get(json.challenge)) return answer(400, { error: 'puzzle-expired' })
    service.challenges.set(json.challenge, true)
    service.codes.set(json.email, String(100000 + Math.floor(Math.random() * 899999)))
    return answer(202, { ok: true })
  }
  if (method === 'POST' && path === '/api/login/device') {
    if (service.codes.get(json.email) !== json.code) return answer(400, { error: 'bad-code' })
    service.codes.delete(json.email)
    const id = randomBytes(16).toString('base64url')
    service.devices.set(id, { email: json.email, publicKey: json.publicKey, name: json.name, removed: false })
    return answer(201, { account: { email: json.email, plan: 'free', limits: {} }, device: { id, name: json.name } })
  }
  const who = checkSignature(auth, method, path, body)
  if (typeof who !== 'string') return answer(401, who)
  const me = service.devices.get(who)!
  if (method === 'GET' && path === '/api/account') {
    const devices = [...service.devices.entries()].filter(([, d]) => d.email === me.email && !d.removed)
    return answer(200, {
      email: me.email,
      name: service.name,
      plan: 'pro',
      limits: { maxBytes: 25 * 1024 * 1024, maxExpires: 90 * 86_400, maxViews: null, maxDevices: 10 },
      devices: devices.map(([id, d]) => ({ id, name: d.name, created: new Date().toISOString(), lastUsed: null, current: id === who })),
      sessions: [...service.sessions.entries()].filter(([, s]) => s.email === me.email).map(([id, s]) => ({ id, name: s.name, created: '2026-12-20T10:00:00.000Z', lastUsed: '2026-12-24T10:00:00.000Z' }))
    })
  }
  const em = /^\/api\/devices\/([^/]+)\/encryption-key$/.exec(path)
  if (em && method === 'PUT') {
    if (em[1] !== who) return answer(403, { error: 'not-this-device' })
    if (service.encFails > 0) {
      service.encFails--
      return answer(503, { error: 'off' })
    }
    service.encKeys.set(who, json.publicKey)
    return answer(204)
  }
  const mine = service.encKeys.get(who)
  if (method === 'GET' && path === '/api/shared-with-me') {
    return answer(200, {
      shares: service.received
        .filter((r) => r.email === me.email)
        .map((r) => ({ id: r.id, subject: 'Wifi', sender: { name: 'Sam', email: 'sam@example.org' }, created: '2026-12-24T10:00:00.000Z', expires: '2026-12-30T10:00:00.000Z', viewsLeft: 3, goneAt: null, goneReason: null, passwordNeeded: false, keyCheck: true, readableHere: !!mine && r.copies.has(mine) }))
    })
  }
  const km = /^\/api\/shared-with-me\/([^/]+)\/(key|copies)$/.exec(path)
  if (km) {
    const r = service.received.find((x) => x.id === km[1] && x.email === me.email)
    if (!r) return answer(404, { error: 'unknown' })
    if (km[2] === 'key' && method === 'GET') return mine && r.copies.has(mine) ? answer(200, { wrapped: r.copies.get(mine) }) : answer(404, { error: 'no-copy' })
    if (km[2] === 'copies' && method === 'POST') {
      service.added.push({ id: r.id, copies: json.copies })
      return answer(204)
    }
  }
  if (method === 'GET' && path === '/api/account/keys') {
    return answer(200, { keys: [...(mine ? [{ key: mine, kind: 'device', name: me.name, current: true }] : []), ...service.otherKeys.map((key) => ({ key, kind: 'browser', name: 'Firefox', current: false }))] })
  }
  const sm = /^\/api\/sessions\/([^/]+)$/.exec(path)
  if (sm && method === 'DELETE') {
    const s = service.sessions.get(sm[1])
    if (!s || s.email !== me.email) return answer(404, { error: 'unknown' })
    service.sessions.delete(sm[1])
    return answer(204)
  }
  const dm = /^\/api\/devices\/([^/]+)$/.exec(path)
  if (dm && method === 'DELETE') {
    const d = service.devices.get(dm[1])
    if (!d || d.email !== me.email) return answer(404, { error: 'unknown' })
    d.removed = true
    return answer(204)
  }
  if (dm && method === 'PATCH') {
    const d = service.devices.get(dm[1])
    if (!d || d.email !== me.email) return answer(404, { error: 'unknown' })
    d.name = json.name
    return answer(200, { id: dm[1], name: json.name })
  }
  return answer(404, { error: 'unknown' })
}

vi.mock('../src/main/shareNet', async (original) => ({ ...(await original<typeof import('../src/main/shareNet')>()), send: fakeSend }))

const { registerAccount } = await import('../src/main/account')
const { signRequest } = await import('../src/main/deviceKey')
const told = vi.fn()
registerAccount({ windowOf: () => ({ key: 'w' }), changed: told, hosted: () => undefined, signedOut: async () => undefined })

const call = <T>(channel: string, ...args: unknown[]): Promise<T> => Promise.resolve(handlers.get(channel)!({}, ...args) as T)
const keyFile = join(userData, 'device-keys.json')
/** The record of a service in the device keys file (CR-075: one per service, by origin). */
const recordIn = (origin: string): Record<string, unknown> | undefined => (existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, 'utf8')).devices[origin] : undefined)

async function signIn(email = 'ada@example.org', name = 'Desk'): Promise<AccountState> {
  expect(await call<AccountResult<true>>('account:requestCode', email, name)).toEqual({ ok: true, value: true })
  const r = await call<AccountResult<AccountState>>('account:signIn', email, service.codes.get(email.trim().toLowerCase()), name, false)
  if (!r.ok) throw new Error(r.problem)
  return r.value
}

beforeEach(async () => {
  await call('account:signOut')
  service.codes.clear()
  service.devices.clear()
  service.seen.clear()
  service.requests.length = 0
  service.clockOff = false
  service.challenges.clear()
  service.bits = 8
  service.expire = 0
  service.encKeys.clear()
  service.received.length = 0
  service.otherKeys.length = 0
  service.added.length = 0
  service.encFails = 0
  service.name = null
  process.env.KEESTORE_FAKE_SECRET_STORE = '1'
  process.env.KEESTORE_SHARE_URL = 'http://share.test'
})

describe('account', () => {
  it('signs in with the emailed code and keeps the device key encrypted', async () => {
    expect((await call<AccountState>('account:state')).signedIn).toBe(false)
    const state = await signIn('Ada@Example.org ', 'Desk')
    expect(state).toMatchObject({ signedIn: true, email: 'ada@example.org', deviceName: 'Desk', secureStore: true })
    expect(JSON.parse(readFileSync(keyFile, 'utf8')).v).toBe(2)
    const stored = recordIn('http://share.test')!
    expect(stored).toMatchObject({ service: 'http://share.test', email: 'ada@example.org', deviceName: 'Desk' })
    // Only through the secret store (the stand-in marks what it encrypted).
    expect(Buffer.from(stored.key as string, 'base64').toString()).toMatch(/^fake:/)
    expect(JSON.stringify(stored)).not.toMatch(/PRIVATE KEY/)
    // The public key the service got is this device's.
    expect(service.devices.get(state.deviceId!)?.email).toBe('ada@example.org')
  })

  it('asks the service with signed requests: the account, rename, remove', async () => {
    const state = await signIn()
    const info = await call<AccountResult<AccountInfo>>('account:info')
    expect(info.ok && info.value).toMatchObject({ email: 'ada@example.org', plan: 'pro', limits: { maxViews: null } })
    expect(info.ok && info.value.devices.map((d) => [d.name, d.current])).toEqual([['Desk', true]])
    expect(service.requests.at(-1)).toMatchObject({ method: 'GET', path: '/api/account', signed: true })

    expect(await call('account:rename', state.deviceId, 'Work desk')).toEqual({ ok: true, value: true })
    expect(service.devices.get(state.deviceId!)?.name).toBe('Work desk')
    expect((await call<AccountState>('account:state')).deviceName).toBe('Work desk')
  })

  it('lists the website’s browser sessions and ends one, signed (CR-079)', async () => {
    await signIn()
    service.sessions.set('sessionOfAdaFirefox01', { email: 'ada@example.org', name: 'Firefox on macOS' })
    service.sessions.set('sessionOfSomeoneElse01', { email: 'bo@example.org', name: 'Safari on iOS' })
    const info = await call<AccountResult<AccountInfo>>('account:info')
    expect(info.ok && info.value.sessions).toEqual([{ id: 'sessionOfAdaFirefox01', name: 'Firefox on macOS', created: '2026-12-20T10:00:00.000Z', lastUsed: '2026-12-24T10:00:00.000Z' }])
    expect(await call('account:endSession', 'sessionOfAdaFirefox01')).toEqual({ ok: true, value: true })
    expect(service.requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/api/sessions/sessionOfAdaFirefox01', signed: true })
    expect(service.sessions.has('sessionOfAdaFirefox01')).toBe(false)
    expect(await call('account:endSession', 'sessionOfSomeoneElse01')).toMatchObject({ ok: false })
    expect(await call('account:endSession', '../devices/x')).toMatchObject({ ok: false, cause: 'bad request' })
    await call('account:signOut')
    expect(await call('account:endSession', 'sessionOfAdaFirefox01')).toEqual({ ok: false, problem: 'signed-out' })
  })

  it('keeps the account’s name for the avatar, and tells the windows when who is shown changes (CR-092)', async () => {
    told.mockClear()
    const state = await signIn()
    expect(told).toHaveBeenCalledTimes(1)
    expect(state).toMatchObject({ webUrl: 'http://share.test/account' })
    expect(state.name).toBeUndefined()
    service.name = 'Ada Lovelace'
    await call('account:info')
    expect((await call<AccountState>('account:state')).name).toBe('Ada Lovelace')
    expect(told).toHaveBeenCalledTimes(2)
    // Nothing new: nobody is told.
    await call('account:info')
    await call('account:rename', state.deviceId, 'Other desk')
    expect(told).toHaveBeenCalledTimes(2)
    // Unknown to the service: still shown, as refused.
    const known = service.devices.get(state.deviceId!)!
    service.devices.delete(state.deviceId!)
    await call('account:info')
    expect((await call<AccountState>('account:state')).refused).toMatchObject({ email: 'ada@example.org', name: 'Ada Lovelace' })
    expect(told).toHaveBeenCalledTimes(3)
    service.devices.set(state.deviceId!, known)
    await call('account:retry')
    expect(told).toHaveBeenCalledTimes(4)
    // The name removed on the website, then signed out: forgotten.
    service.name = null
    await call('account:info')
    expect((await call<AccountState>('account:state')).name).toBeUndefined()
    await call('account:signOut')
    expect(await call<AccountState>('account:state')).not.toHaveProperty('email')
    expect(told).toHaveBeenCalledTimes(6)
  })

  it('signs each request once: the same signature is never sent twice', async () => {
    await signIn()
    const a = await signRequest('http://share.test', 'GET', '/api/account', null)
    const b = await signRequest('http://share.test', 'POST', '/api/shares', new Uint8Array([1, 2, 3]))
    expect(a).toMatch(/^KeeStore-Device [A-Za-z0-9_-]{22}:\d+:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{86}$/)
    // The same request twice in one second: two different signatures (the nonce), both accepted.
    const again = [(await signRequest('http://share.test', 'GET', '/api/account', null))!, (await signRequest('http://share.test', 'GET', '/api/account', null))!]
    expect(again[0]).not.toBe(again[1])
    expect(again.map((h) => checkSignature(h, 'GET', '/api/account', null))).not.toContainEqual({ error: 'replayed' })
    expect(checkSignature(b!, 'POST', '/api/shares', new Uint8Array([1, 2, 3]))).not.toHaveProperty('error')
    // Changed body: refused.
    const c = await signRequest('http://share.test', 'POST', '/api/shares', new Uint8Array([1, 2, 3]))
    expect(checkSignature(c!, 'POST', '/api/shares', new Uint8Array([9]))).toEqual({ error: 'bad-signature' })
    // Another service: not signed.
    expect(await signRequest('https://elsewhere.test', 'GET', '/api/account', null)).toBeNull()
  })

  it('signs out: the key is deleted and the service removes the device', async () => {
    const state = await signIn()
    expect(await call('account:signOut')).toEqual({ ok: true, value: true })
    expect(existsSync(keyFile)).toBe(false)
    expect(service.devices.get(state.deviceId!)?.removed).toBe(true)
    expect((await call<AccountState>('account:state')).signedIn).toBe(false)
  })

  it('a device removed from another computer is signed out at its next request', async () => {
    const state = await signIn()
    service.devices.get(state.deviceId!)!.removed = true
    expect(await call<AccountResult<AccountInfo>>('account:info')).toMatchObject({ ok: false, problem: 'signed-out', cause: 'device-removed' })
    expect(existsSync(keyFile)).toBe(false)
  })

  it('a device unknown to the service keeps its key, signed out for the session (BUG-022)', async () => {
    const state = await signIn()
    const record = recordIn('http://share.test')
    const known = service.devices.get(state.deviceId!)!
    service.devices.delete(state.deviceId!)
    expect(await call('account:info')).toMatchObject({ ok: false, problem: 'signed-out', cause: 'unknown-device' })
    // The key is kept, but nothing is signed in its name meanwhile.
    expect(recordIn('http://share.test')).toEqual(record)
    expect(await call<AccountState>('account:state')).toMatchObject({ signedIn: false, refused: { email: 'ada@example.org', deviceName: 'Desk' } })
    expect(await call('account:info')).toMatchObject({ ok: false, problem: 'signed-out' })
    expect(service.requests.at(-1)?.path).toBe('/api/account')
    const asked = service.requests.length
    expect(await call('account:info')).toEqual({ ok: false, problem: 'signed-out' })
    expect(service.requests.length).toBe(asked)
    // Try Again while the service still doesn't know it: still refused, still kept.
    expect(await call('account:retry')).toMatchObject({ ok: false, problem: 'signed-out', cause: 'unknown-device' })
    expect((await call<AccountState>('account:state')).refused).toBeTruthy()
    // The right server back: Try Again signs in with the same device.
    service.devices.set(state.deviceId!, known)
    expect(await call<AccountResult<AccountState>>('account:retry')).toMatchObject({ ok: true, value: { signedIn: true, deviceId: state.deviceId } })
    expect((await call<AccountState>('account:state')).refused).toBeUndefined()
    expect(await call<AccountResult<AccountInfo>>('account:info')).toMatchObject({ ok: true })
  })

  it('Try Again that can\'t reach the service stays refused; signing in again replaces the kept key (BUG-022)', async () => {
    const state = await signIn()
    const known = service.devices.get(state.deviceId!)!
    service.devices.delete(state.deviceId!)
    await call('account:info')
    // Known again, but refused for another reason: not known to work yet, so still refused.
    service.devices.set(state.deviceId!, known)
    service.clockOff = true
    expect(await call('account:retry')).toMatchObject({ ok: false, problem: 'clock' })
    expect(await call<AccountState>('account:state')).toMatchObject({ signedIn: false, refused: { deviceName: 'Desk' } })
    service.clockOff = false
    const again = await signIn('ada@example.org', 'Desk')
    expect(again.deviceId).not.toBe(state.deviceId)
    expect(again.refused).toBeUndefined()
    expect(recordIn('http://share.test')).toMatchObject({ deviceId: again.deviceId })
  })

  it('signing out a device the service didn\'t know deletes its key (BUG-022)', async () => {
    const state = await signIn()
    service.devices.delete(state.deviceId!)
    await call('account:info')
    expect(await call('account:signOut')).toEqual({ ok: true, value: true })
    expect(existsSync(keyFile)).toBe(false)
    expect((await call<AccountState>('account:state')).refused).toBeUndefined()
  })

  it('a refusal for the clock keeps the device and says so', async () => {
    await signIn()
    service.clockOff = true
    expect(await call('account:info')).toMatchObject({ ok: false, problem: 'clock' })
    expect(existsSync(keyFile)).toBe(true)
  })

  it('loads the account twice at once without signing out', async () => {
    await signIn()
    const both = await Promise.all([call<AccountResult<AccountInfo>>('account:info'), call<AccountResult<AccountInfo>>('account:info')])
    expect(both.map((r) => r.ok)).toEqual([true, true])
    expect(existsSync(keyFile)).toBe(true)
  })

  it('keeps the plan limits for Share… without a request', async () => {
    const state = await signIn()
    expect(state.limits).toBeDefined()
    await call('account:info')
    expect((await call<AccountState>('account:state')).limits).toMatchObject({ maxViews: null, maxExpires: 90 * 86_400 })
  })

  it('removing this device from the list signs out too', async () => {
    const state = await signIn()
    expect(await call('account:remove', state.deviceId)).toEqual({ ok: true, value: true })
    expect(existsSync(keyFile)).toBe(false)
  })

  it('refuses a bad address or code before asking the service, and a wrong code from it', async () => {
    expect(await call('account:requestCode', 'not-an-email', 'x')).toEqual({ ok: false, problem: 'bad-email' })
    expect(await call('account:signIn', 'ada@example.org', '12ab56', 'x', false)).toEqual({ ok: false, problem: 'bad-code' })
    expect(service.requests).toHaveLength(0)
    await call('account:requestCode', 'ada@example.org', 'x')
    expect(await call('account:signIn', 'ada@example.org', '000000', 'x', false)).toMatchObject({ ok: false, problem: 'bad-code' })
    expect(existsSync(keyFile)).toBe(false)
  })

  it('without a real secret store, signs in only once the user accepts it', async () => {
    process.env.KEESTORE_FAKE_SECRET_STORE = 'weak'
    expect((await call<AccountState>('account:state')).secureStore).toBe(false)
    await call('account:requestCode', 'ada@example.org', 'x')
    const code = service.codes.get('ada@example.org')
    expect(await call('account:signIn', 'ada@example.org', code, 'x', false)).toEqual({ ok: false, problem: 'weak-store' })
    expect((await call<AccountResult<AccountState>>('account:signIn', 'ada@example.org', code, 'x', true)).ok).toBe(true)
  })

  it('solves the check before a code, and sends the code with it (CR-074)', async () => {
    const proof = await call<AccountResult<{ challenge: string; solution: string }>>('account:check', 'Ada@Example.org')
    if (!proof.ok) throw new Error(proof.problem)
    expect(solved(proof.value.challenge, 'ada@example.org', proof.value.solution, 8)).toBe(true)
    expect(await call('account:requestCode', 'ada@example.org', 'Desk', proof.value)).toEqual({ ok: true, value: true })
    expect(service.codes.has('ada@example.org')).toBe(true)
    // The same proof again (Send Again with it): solved again once, silently.
    expect(await call('account:requestCode', 'ada@example.org', 'Desk', proof.value)).toEqual({ ok: true, value: true })
    expect(service.requests.filter((r) => r.path === '/api/login/challenge')).toHaveLength(2)
  })

  it('solves again once when the challenge expired, then gives up', async () => {
    service.expire = 1
    expect(await call('account:requestCode', 'ada@example.org', 'Desk')).toEqual({ ok: true, value: true })
    service.expire = 2
    expect(await call('account:requestCode', 'ada@example.org', 'Desk')).toMatchObject({ ok: false, problem: 'puzzle' })
  })

  it('stops the check on Cancel, and refuses a difficulty nobody could wait for', async () => {
    service.bits = 27
    const pending = call<AccountResult<unknown>>('account:check', 'ada@example.org')
    await new Promise((r) => setTimeout(r, 100))
    await call('account:cancelCheck')
    expect(await pending).toEqual({ ok: false, problem: 'cancelled' })
    service.bits = 40
    expect(await call('account:check', 'ada@example.org')).toMatchObject({ ok: false, problem: 'puzzle' })
  })

  it('keeps one device per service: signing in to another leaves this one (CR-075)', async () => {
    const a = await signIn('ada@example.org', 'Desk')
    process.env.KEESTORE_SHARE_URL = 'http://other.test/'
    expect((await call<AccountState>('account:state')).signedIn).toBe(false)
    const b = await signIn('ada@other.example', 'Desk (test)')
    expect(b.deviceId).not.toBe(a.deviceId)
    // Each service signs with its own device.
    expect(await signRequest('http://other.test', 'GET', '/api/account', null)).toContain(`KeeStore-Device ${b.deviceId}:`)
    expect(await signRequest('http://share.test', 'GET', '/api/account', null)).toContain(`KeeStore-Device ${a.deviceId}:`)
    process.env.KEESTORE_SHARE_URL = 'http://share.test'
    expect(await call<AccountState>('account:state')).toMatchObject({ signedIn: true, email: 'ada@example.org', deviceId: a.deviceId, deviceName: 'Desk' })
    expect(service.devices.get(a.deviceId!)?.removed).toBe(false)
    // Renamed here: the other service's record keeps its name.
    await call('account:rename', a.deviceId, 'Work desk')
    expect(recordIn('http://other.test')).toMatchObject({ deviceName: 'Desk (test)' })
  })

  it('signing out of a service, or its refusal of the device, leaves the others signed in (CR-075)', async () => {
    const a = await signIn()
    process.env.KEESTORE_SHARE_URL = 'http://other.test'
    const b = await signIn('ada@other.example')
    service.devices.get(b.deviceId!)!.removed = true
    expect(await call('account:info')).toMatchObject({ ok: false, problem: 'signed-out', cause: 'device-removed' })
    expect(recordIn('http://other.test')).toBeUndefined()
    await signIn('ada@other.example')
    expect(await call('account:signOut')).toEqual({ ok: true, value: true })
    expect(recordIn('http://other.test')).toBeUndefined()
    process.env.KEESTORE_SHARE_URL = 'http://share.test'
    expect(await call<AccountState>('account:state')).toMatchObject({ signedIn: true, deviceId: a.deviceId })
    expect(await call<AccountResult<AccountInfo>>('account:info')).toMatchObject({ ok: true })
    // The last record gone, the file goes too.
    await call('account:signOut')
    expect(existsSync(keyFile)).toBe(false)
  })

  it('gives the service an encryption key at sign-in, once, its private part kept by the secret store (CR-083)', async () => {
    const state = await signIn()
    const publicKey = service.encKeys.get(state.deviceId!)
    expect(publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const enc = recordIn('http://share.test')!.enc as { key: string; publicKey: string; registered: boolean }
    expect(enc).toMatchObject({ publicKey, registered: true })
    expect(Buffer.from(enc.key, 'base64').toString()).toMatch(/^fake:/)
    await call('account:info')
    expect(service.requests.filter((r) => r.method === 'PUT')).toHaveLength(1)
  })

  it('an encryption key the service didn’t take is given again with the account (CR-083)', async () => {
    service.encFails = 1
    const state = await signIn()
    expect(service.encKeys.get(state.deviceId!)).toBeUndefined()
    expect((recordIn('http://share.test')!.enc as { registered: boolean }).registered).toBe(false)
    await call('account:info')
    expect(service.encKeys.get(state.deviceId!)).toBe((recordIn('http://share.test')!.enc as { publicKey: string }).publicKey)
  })

  it('lists the shares sent to the account, opens their key copy, and makes them readable elsewhere (CR-083)', async () => {
    const state = await signIn()
    const { wrapShareKey, newEncryptionKeyPair, importEncryptionKey, unwrapShareKey } = await import('../src/shared/shareWrap')
    const { openKeyCopy } = await import('../src/main/deviceKey')
    const shareKey = Uint8Array.from({ length: 20 }, (_, i) => 100 + i)
    const mine = service.encKeys.get(state.deviceId!)!
    service.received.push({ id: 'SharedToAdaNumber001', email: 'ada@example.org', copies: new Map([[mine, (await wrapShareKey(shareKey, mine))!]]) })
    service.received.push({ id: 'SharedToAdaNumber002', email: 'ada@example.org', copies: new Map() })
    service.received.push({ id: 'SharedToBoNumber0001', email: 'bo@example.org', copies: new Map() })
    const list = await call<AccountResult<{ id: string; readableHere: boolean; sender: unknown }[]>>('account:sharedWithMe')
    expect(list.ok && list.value.map((s) => [s.id, s.readableHere])).toEqual([
      ['SharedToAdaNumber001', true],
      ['SharedToAdaNumber002', false]
    ])
    expect(list.ok && list.value[0].sender).toEqual({ name: 'Sam', email: 'sam@example.org' })
    expect(await openKeyCopy('http://share.test', service.received[0].copies.get(mine)!)).toEqual(shareKey)
    // Another key's copy isn't for this device.
    const other = await newEncryptionKeyPair()
    expect(await openKeyCopy('http://share.test', (await wrapShareKey(shareKey, other.publicKey))!)).toBeNull()
    // Made readable for the account's other keys: only the shares readable here.
    service.otherKeys.push(other.publicKey)
    expect(await call('account:makeReadable')).toEqual({ ok: true, value: 1 })
    expect(service.added.map((a) => [a.id, a.copies.map((c) => c.key)])).toEqual([['SharedToAdaNumber001', [other.publicKey]]])
    expect(await unwrapShareKey(service.added[0].copies[0].wrapped, await importEncryptionKey(other.privateKey), other.publicKey)).toEqual(shareKey)
  })

  it('needs a window to answer', async () => {
    handlers.clear()
    registerAccount({ windowOf: () => null, changed: told, hosted: () => undefined, signedOut: async () => undefined })
    await expect(Promise.resolve().then(() => handlers.get('account:state')!({}))).rejects.toThrow()
    handlers.clear()
    registerAccount({ windowOf: () => ({ key: 'w' }), changed: told, hosted: () => undefined, signedOut: async () => undefined })
  })
})
