/**
 * This computer's device key for the share service account (CR-072 addition). An Ed25519 key pair made at sign-in:
 * the service keeps the public key, the private key stays here, encrypted with the system's secret store (Electron
 * safeStorage: Keychain on macOS, DPAPI on Windows, libsecret on Linux), in `device-key.json` in the settings
 * folder. It can't be exported from the app. Sign out deletes the file.
 *
 * The address, the device id and its name are kept beside it in clear, so Settings shows the account without
 * asking the secret store; only signing a request decrypts the key.
 */
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { signedText, type AccountLimits } from '../shared/account'
import { t } from '../shared/i18n'

export interface DeviceRecord {
  /** The service the device belongs to (share.keestore.app, or KEESTORE_SHARE_URL in development). */
  service: string
  email: string
  deviceId: string
  deviceName: string
  /** The plan's limits as last given by the service, for Share… (the service checks them anyway). */
  limits?: AccountLimits
}

interface Stored extends DeviceRecord {
  v: 1
  /** The private key (PKCS#8 DER, base64), encrypted by the secret store, base64. */
  key: string
}

interface SecretStore {
  /** Encryption is possible at all. */
  available: boolean
  /** It is backed by a real secret store (not Linux's fixed-key fallback). */
  secure: boolean
  encrypt(text: string): Buffer
  decrypt(data: Buffer): string
}

/**
 * The tests' stand-in, in development builds only (KEESTORE_FAKE_SECRET_STORE=1, or =weak for a store without
 * protection): the tests never touch the real Keychain, credential store or keyring.
 */
function fakeStore(): SecretStore | null {
  const mode = !app.isPackaged ? process.env.KEESTORE_FAKE_SECRET_STORE : undefined
  if (!mode) return null
  return {
    available: true,
    secure: mode !== 'weak',
    encrypt: (text) => Buffer.from(`fake:${Buffer.from(text).toString('base64')}`),
    decrypt: (data) => {
      const s = data.toString()
      if (!s.startsWith('fake:')) throw new Error(t('account.noSecretStore'))
      return Buffer.from(s.slice(5), 'base64').toString()
    }
  }
}

export function secretStore(): SecretStore {
  const fake = fakeStore()
  if (fake) return fake
  const available = safeStorage.isEncryptionAvailable()
  const secure = available && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  return { available, secure, encrypt: (text) => safeStorage.encryptString(text), decrypt: (data) => safeStorage.decryptString(data) }
}

const file = (): string => join(app.getPath('userData'), 'device-key.json')

let cached: Stored | null | undefined

function readStored(): Stored | null {
  if (cached !== undefined) return cached
  try {
    const v = JSON.parse(readFileSync(file(), 'utf8')) as Partial<Stored>
    cached =
      v.v === 1 && typeof v.service === 'string' && typeof v.email === 'string' && typeof v.deviceId === 'string' && typeof v.deviceName === 'string' && typeof v.key === 'string'
        ? (v as Stored)
        : null
  } catch {
    cached = null
  }
  return cached
}

/** This computer's device for the service, if signed in to it. */
export function currentDevice(service: string): DeviceRecord | null {
  const s = readStored()
  return s && s.service === service ? { service: s.service, email: s.email, deviceId: s.deviceId, deviceName: s.deviceName, ...(s.limits ? { limits: s.limits } : {}) } : null
}

/** A new key pair: the public key raw (32 bytes, base64url) for the service, the private key for saveDevice. */
export function newDeviceKey(): { publicKey: string; privateKey: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { publicKey: publicKey.export({ format: 'jwk' }).x as string, privateKey }
}

export function saveDevice(record: DeviceRecord, privateKey: KeyObject): void {
  const store = secretStore()
  if (!store.available) throw new Error(t('account.noSecretStore'))
  const der = privateKey.export({ format: 'der', type: 'pkcs8' })
  const stored: Stored = { v: 1, ...record, key: store.encrypt(der.toString('base64')).toString('base64') }
  der.fill(0)
  const path = file()
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(stored), { mode: 0o600 })
  renameSync(tmp, path)
  cached = stored
}

function update(change: Partial<DeviceRecord>): void {
  const s = readStored()
  if (!s) return
  const stored: Stored = { ...s, ...change }
  writeFileSync(file(), JSON.stringify(stored), { mode: 0o600 })
  cached = stored
}

export const renameCurrentDevice = (deviceName: string): void => update({ deviceName })

/** Keeps the plan's limits the service last gave. */
export const keepLimits = (limits: AccountLimits): void => update({ limits })

/** Sign out, or the service no longer knows the device: the key is deleted. */
export function forgetDevice(): void {
  rmSync(file(), { force: true })
  cached = null
}

/** The Authorization header of a signed request, or null when not signed in to this service. */
export function signRequest(service: string, method: string, path: string, body: Uint8Array | null): string | null {
  const s = readStored()
  if (!s || s.service !== service) return null
  const der = Buffer.from(secretStore().decrypt(Buffer.from(s.key, 'base64')), 'base64')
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

/** The name proposed for this device: the computer's, without a .local suffix. */
export function computerName(): string {
  return hostname().replace(/\.local$/i, '').slice(0, 64) || 'KeeStore'
}
