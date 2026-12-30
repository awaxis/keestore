/**
 * This computer's device keys for share service accounts (CR-072 addition; one per service since CR-075). An Ed25519
 * key pair made at sign-in: the service keeps the public key, the private key stays here, encrypted with the system's
 * secret store (Electron safeStorage: Keychain on macOS, DPAPI on Windows, libsecret on Linux), in `device-keys.json`
 * in the settings folder, one record per service (by its origin). It can't be exported from the app. Signing out of
 * a service deletes its record; the file goes with the last one.
 *
 * One record per service (CR-075): signing in to another service (a local one in development, a white-label one)
 * leaves the others as they are. Only the record of the service in use is read or changed.
 *
 * The address, the device id and its name are kept beside the key in clear, so Settings shows the account without
 * asking the secret store; only signing a request decrypts the key.
 *
 * CR-083: beside it, the device's encryption key (X25519): the service keeps its public part, and the shares sent to
 * the account come with their key encrypted to it. Its private part is kept the same way, and only opens those copies.
 */
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { signedText, type AccountLimits } from '../shared/account'
import { t } from '../shared/i18n'
import { importEncryptionKey, isEncryptionKey, newEncryptionKeyPair, unwrapShareKey, wrapShareKey } from '../shared/shareWrap'

export interface DeviceRecord {
  /** The service the device belongs to (share.keestore.app, or KEESTORE_SHARE_URL in development). */
  service: string
  email: string
  deviceId: string
  deviceName: string
  /** The plan's limits as last given by the service, for Share… (the service checks them anyway). */
  limits?: AccountLimits
  /** CR-092: the account's name as last given by the service, for the avatar. */
  name?: string
}

interface Stored extends DeviceRecord {
  /** The private key (PKCS#8 DER, base64), encrypted by the secret store, base64. */
  key: string
  /** CR-083: the encryption key: its private part (PKCS#8, base64) encrypted by the secret store, its public part. */
  enc?: { key: string; publicKey: string; registered: boolean }
}

/** device-keys.json: the records by service origin. */
interface StoredFile {
  v: 2
  devices: Record<string, Stored>
}

/** The system's secret store, through Electron's asynchronous safeStorage calls (the synchronous ones are deprecated). */
export interface SecretStore {
  /** Encryption is possible at all. */
  available(): Promise<boolean>
  /** It is backed by a real secret store (not Linux's fixed-key fallback). */
  secure(): Promise<boolean>
  encrypt(text: string): Promise<Buffer>
  /** `reEncrypt`: the store's key changed (rotated, or a better one is available); encrypt the text again. */
  decrypt(data: Buffer): Promise<{ text: string; reEncrypt: boolean }>
}

/**
 * The tests' stand-in, in development builds only (KEESTORE_FAKE_SECRET_STORE=1, =weak for a store without
 * protection, =rotate for a store whose key changed: what it encrypted before must be encrypted again): the tests
 * never touch the real Keychain, credential store or keyring.
 */
function fakeStore(): SecretStore | null {
  const mode = !app.isPackaged ? process.env.KEESTORE_FAKE_SECRET_STORE : undefined
  if (!mode) return null
  const prefix = mode === 'rotate' ? 'fake2:' : 'fake:'
  return {
    available: async () => true,
    secure: async () => mode !== 'weak',
    encrypt: async (text) => Buffer.from(`${prefix}${Buffer.from(text).toString('base64')}`),
    decrypt: async (data) => {
      const m = /^(fake2?:)(.*)$/s.exec(data.toString())
      if (!m) throw new Error(t('account.noSecretStore'))
      return { text: Buffer.from(m[2], 'base64').toString(), reEncrypt: m[1] !== prefix }
    }
  }
}

export function secretStore(): SecretStore {
  const fake = fakeStore()
  if (fake) return fake
  const available = (): Promise<boolean> => safeStorage.isAsyncEncryptionAvailable()
  return {
    available,
    secure: async () => (await available()) && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encrypt: (text) => safeStorage.encryptStringAsync(text),
    decrypt: async (data) => {
      const r = await safeStorage.decryptStringAsync(data)
      return { text: r.result, reEncrypt: r.shouldReEncrypt }
    }
  }
}

const file = (): string => join(app.getPath('userData'), 'device-keys.json')
/** Before CR-075: one record, whatever its service. Moved into device-keys.json at first read. */
const oldFile = (): string => join(app.getPath('userData'), 'device-key.json')

/** The record's key: the service's origin, so a trailing slash or an upper-case host is the same service. */
export function serviceKey(service: string): string {
  try {
    const origin = new URL(service).origin
    if (origin !== 'null') return origin
  } catch {
    // Not a URL: kept as given, trimmed.
  }
  return service.trim().replace(/\/+$/, '').toLowerCase()
}

function isStored(v: unknown): v is Stored {
  const r = (v ?? {}) as Partial<Stored>
  return typeof r.service === 'string' && typeof r.email === 'string' && typeof r.deviceId === 'string' && typeof r.deviceName === 'string' && typeof r.key === 'string'
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

let cached: Record<string, Stored> | undefined

function writeAll(devices: Record<string, Stored>): void {
  const path = file()
  if (Object.keys(devices).length === 0) rmSync(path, { force: true })
  else {
    const tmp = `${path}.tmp`
    writeFileSync(tmp, JSON.stringify({ v: 2, devices } satisfies StoredFile), { mode: 0o600 })
    renameSync(tmp, path)
  }
  cached = devices
}

function readAll(): Record<string, Stored> {
  if (cached !== undefined) return cached
  const v = readJson(file()) as Partial<StoredFile> | null
  const devices: Record<string, Stored> = {}
  if (v?.v === 2 && v.devices && typeof v.devices === 'object') {
    for (const [k, r] of Object.entries(v.devices)) if (isStored(r) && serviceKey(r.service) === k) devices[k] = r
  }
  const old = readJson(oldFile()) as (Partial<Stored> & { v?: number }) | null
  if (old !== null) {
    // An earlier version's record becomes its service's, unless that service already has a newer one.
    const { v: version, ...record } = old
    if (version === 1 && isStored(record) && !devices[serviceKey(record.service)]) devices[serviceKey(record.service)] = record
    writeAll(devices)
    rmSync(oldFile(), { force: true })
  }
  cached = devices
  return devices
}

const recordOf = (service: string): Stored | null => readAll()[serviceKey(service)] ?? null

/** CR-083: a record's encryption key, when it's one (anything else is made again). */
function encOf(s: Stored | null): Stored['enc'] | undefined {
  const e = s?.enc
  return e && typeof e === 'object' && typeof e.key === 'string' && isEncryptionKey(e.publicKey) && typeof e.registered === 'boolean' ? e : undefined
}

/**
 * BUG-022: services that answered this session that they don't know this computer's device (`unknown-device`). Its
 * key is kept: another server on the same address, or a mistake on the service's side, must not make every app
 * lose its device. Signed out until Try Again or the next app start; signing in again or out ends it.
 */
const refused = new Set<string>()

/** CR-092: told when this computer signs in or out, is refused, or its record changes. */
let changed: () => void = () => {}
export const onDeviceChange = (told: () => void): void => void (changed = told)

const asRecord = (s: Stored): DeviceRecord => ({ service: s.service, email: s.email, deviceId: s.deviceId, deviceName: s.deviceName, ...(s.limits ? { limits: s.limits } : {}), ...(typeof s.name === 'string' ? { name: s.name } : {}) })

/** This computer's device for the service, if signed in to it (and the service hasn't refused it this session). */
export function currentDevice(service: string): DeviceRecord | null {
  const s = recordOf(service)
  return s && !refused.has(serviceKey(service)) ? asRecord(s) : null
}

/** The device the service said it doesn't know this session (its key kept), or null. */
export function refusedDevice(service: string): DeviceRecord | null {
  const s = recordOf(service)
  return s && refused.has(serviceKey(service)) ? asRecord(s) : null
}

/**
 * The service refused the device. `device-removed` (signed out, or removed from another device): its key is deleted.
 * `unknown-device`: its key is kept, signed out for this session. Answers whether this computer is now signed out.
 */
export function refuseDevice(service: string, reason: string): boolean {
  if (reason === 'device-removed') forgetDevice(service)
  else if (reason === 'unknown-device') {
    refused.add(serviceKey(service))
    changed()
  } else return false
  return true
}

/** Try Again: the kept device is used again, until the service refuses it again. */
export function retryDevice(service: string): boolean {
  const was = refused.delete(serviceKey(service))
  if (was) changed()
  return was
}

/** A new key pair: the public key raw (32 bytes, base64url) for the service, the private key for saveDevice. */
export function newDeviceKey(): { publicKey: string; privateKey: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { publicKey: publicKey.export({ format: 'jwk' }).x as string, privateKey }
}

/** Signed in to `record.service`: replaces that service's record only. */
export async function saveDevice(record: DeviceRecord, privateKey: KeyObject): Promise<void> {
  const store = secretStore()
  if (!(await store.available())) throw new Error(t('account.noSecretStore'))
  const der = privateKey.export({ format: 'der', type: 'pkcs8' })
  let key: string
  try {
    key = (await store.encrypt(der.toString('base64'))).toString('base64')
  } finally {
    der.fill(0)
  }
  writeAll({ ...readAll(), [serviceKey(record.service)]: { ...record, key } })
  refused.delete(serviceKey(record.service))
  changed()
}

/** The secret store asked for it: the key is kept encrypted again, with the store's current key. */
async function reseal(service: string, deviceId: string, text: string): Promise<void> {
  const key = (await secretStore().encrypt(text)).toString('base64')
  const s = recordOf(service)
  // Unless the record changed meanwhile (signed out, or signed in again).
  if (s && s.deviceId === deviceId) writeAll({ ...readAll(), [serviceKey(service)]: { ...s, key } })
}

function update(service: string, change: Partial<DeviceRecord>): void {
  const s = recordOf(service)
  if (!s) return
  writeAll({ ...readAll(), [serviceKey(service)]: { ...s, ...change } })
  changed()
}

export const renameCurrentDevice = (service: string, deviceName: string): void => update(service, { deviceName })

/** Keeps the plan's limits and the account's name the service last gave. */
export const keepAccount = (service: string, { limits, name }: { limits: AccountLimits; name: string | null }): void => update(service, { limits, name: name ?? undefined })

/** Sign out of the service, or it removed the device: its key is deleted, the other services' stay. */
export function forgetDevice(service: string): void {
  refused.delete(serviceKey(service))
  const { [serviceKey(service)]: gone, ...rest } = readAll()
  if (!gone) return
  writeAll(rest)
  changed()
}

/** The Authorization header of a signed request, or null when not signed in to this service. */
export async function signRequest(service: string, method: string, path: string, body: Uint8Array | null): Promise<string | null> {
  const s = recordOf(service)
  if (!s) return null
  const { text, reEncrypt } = await secretStore().decrypt(Buffer.from(s.key, 'base64'))
  if (reEncrypt) await reseal(service, s.deviceId, text)
  const der = Buffer.from(text, 'base64')
  try {
    const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
    const time = Math.floor(Date.now() / 1000)
    const hash = createHash('sha256')
      .update(body ?? new Uint8Array())
      .digest('hex')
    const nonce = randomBytes(16).toString('base64url')
    const sig = sign(null, Buffer.from(signedText(method, path, time, nonce, hash)), key).toString('base64url')
    return `KeeStore-Device ${s.deviceId}:${time}:${nonce}:${sig}`
  } finally {
    der.fill(0)
  }
}

/**
 * CR-083: this device's encryption key, made and kept on first use, and given to the service (`register`) until it
 * took it. Answers its public part; null when not signed in.
 */
export async function ensureEncryptionKey(service: string, register: (publicKey: string) => Promise<void>): Promise<string | null> {
  let s = recordOf(service)
  if (!s) return null
  if (!encOf(s)) {
    const { publicKey, privateKey } = await newEncryptionKeyPair()
    let sealed: string
    try {
      sealed = (await secretStore().encrypt(Buffer.from(privateKey).toString('base64'))).toString('base64')
    } finally {
      privateKey.fill(0)
    }
    const now = recordOf(service)
    // Unless the record changed meanwhile (signed out, or signed in again).
    if (!now || now.deviceId !== s.deviceId) return null
    s = { ...now, enc: { key: sealed, publicKey, registered: false } }
    writeAll({ ...readAll(), [serviceKey(service)]: s })
  }
  const enc = encOf(s) as NonNullable<Stored['enc']>
  if (!enc.registered) {
    await register(enc.publicKey)
    const now = recordOf(service)
    if (now?.enc?.publicKey === enc.publicKey) writeAll({ ...readAll(), [serviceKey(service)]: { ...now, enc: { ...now.enc, registered: true } } })
  }
  return enc.publicKey
}

/** CR-083: this device's encryption key, as the service has it (null: none yet, or not taken yet). */
export function encryptionPublicKey(service: string): string | null {
  const enc = encOf(recordOf(service))
  return enc?.registered ? enc.publicKey : null
}

/** CR-083: runs `use` with this device's private encryption key; null when it has none. */
async function withEncryptionKey<T>(service: string, use: (key: CryptoKey, publicKey: string) => Promise<T>): Promise<T | null> {
  const enc = encOf(recordOf(service))
  if (!enc) return null
  const { text } = await secretStore().decrypt(Buffer.from(enc.key, 'base64'))
  const der = Buffer.from(text, 'base64')
  try {
    return await use(await importEncryptionKey(der), enc.publicKey)
  } finally {
    der.fill(0)
  }
}

/** CR-083: a share's key from its copy for this device; null when it isn't for this device's key. */
export const openKeyCopy = async (service: string, wrapped: string): Promise<Uint8Array | null> =>
  (await withEncryptionKey(service, (key, publicKey) => unwrapShareKey(wrapped, key, publicKey))) ?? null

/** CR-083: re-encrypts a copy for this device to other keys of the account ("Make my shares readable"). */
export async function reWrapKeyCopy(service: string, wrapped: string, to: string[]): Promise<{ key: string; wrapped: string }[]> {
  const shareKey = await openKeyCopy(service, wrapped)
  if (!shareKey) return []
  try {
    const out: { key: string; wrapped: string }[] = []
    for (const key of to) {
      const w = await wrapShareKey(shareKey, key)
      if (w) out.push({ key, wrapped: w })
    }
    return out
  } finally {
    shareKey.fill(0)
  }
}

/** The name proposed for this device: the computer's, without a .local suffix. */
export function computerName(): string {
  return hostname().replace(/\.local$/i, '').slice(0, 64) || 'KeeStore'
}
