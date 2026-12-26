/**
 * CR-083: a share's key encrypted to a recipient's encryption key, so an account opens the shares sent to it without
 * the key changing hands. WebCrypto only: the same code runs in the app's main process and in the browser.
 *
 * Each device (app) or browser has an X25519 key pair; the service keeps the public part. A copy is made for one
 * public key: an ephemeral X25519 key pair, the shared secret through HKDF-SHA256 (salt: both public keys, info
 * "KeeStore share key wrap v1") into an AES-256-GCM key, which seals the share's key. Laid out as
 *   version (1) | ephemeral public key (32) | nonce (12) | sealed key with its tag
 * in base64url. Only the holder of the private key opens it; the service can't.
 */
import { base64url, fromBase64url } from './share'

const VERSION = 1
const INFO = new TextEncoder().encode('KeeStore share key wrap v1')

const subtle = (): SubtleCrypto => globalThis.crypto.subtle

/** A raw X25519 public key as given to the service (32 bytes, base64url). */
export const isEncryptionKey = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v)

/** A new key pair: the public key for the service, the private key as PKCS#8 to keep (encrypted) on the device. */
export async function newEncryptionKeyPair(): Promise<{ publicKey: string; privateKey: Uint8Array }> {
  const pair = (await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits'])) as unknown as { publicKey: CryptoKey; privateKey: CryptoKey }
  const publicKey = base64url(new Uint8Array(await subtle().exportKey('raw', pair.publicKey)))
  const privateKey = new Uint8Array(await subtle().exportKey('pkcs8', pair.privateKey))
  return { publicKey, privateKey }
}

/** A kept private key, usable only to open copies (not exportable again). */
export const importEncryptionKey = (pkcs8: Uint8Array): Promise<CryptoKey> =>
  subtle().importKey('pkcs8', pkcs8.slice(), { name: 'X25519' }, false, ['deriveBits'])

/** The AES key a copy is sealed with, from the shared secret and both public keys. */
async function sealingKey(secret: ArrayBuffer, ephemeral: Uint8Array, recipient: Uint8Array): Promise<CryptoKey> {
  const ikm = await subtle().importKey('raw', secret, 'HKDF', false, ['deriveKey'])
  const salt = new Uint8Array(64)
  salt.set(ephemeral, 0)
  salt.set(recipient, 32)
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: INFO }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

/**
 * The share's key encrypted to one public key. Null when that key can't be used (a malformed or degenerate key, as a
 * stand-in could in theory be): nothing is sent for it.
 */
export async function wrapShareKey(shareKey: Uint8Array, recipientPublicKey: string): Promise<string | null> {
  if (!isEncryptionKey(recipientPublicKey)) return null
  try {
    const recipient = fromBase64url(recipientPublicKey)
    if (recipient.length !== 32) return null
    const pub = await subtle().importKey('raw', recipient.slice(), { name: 'X25519' }, false, [])
    const eph = (await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits'])) as unknown as { publicKey: CryptoKey; privateKey: CryptoKey }
    const ephPub = new Uint8Array(await subtle().exportKey('raw', eph.publicKey))
    const secret = await subtle().deriveBits({ name: 'X25519', public: pub }, eph.privateKey, 256)
    const key = await sealingKey(secret, ephPub, recipient)
    const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12))
    const sealed = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce }, key, shareKey.slice()))
    const out = new Uint8Array(1 + 32 + 12 + sealed.length)
    out[0] = VERSION
    out.set(ephPub, 1)
    out.set(nonce, 33)
    out.set(sealed, 45)
    return base64url(out)
  } catch {
    return null
  }
}

/** Opens a copy with this device's private key (and its public key, part of the sealing); null if it isn't for it. */
export async function unwrapShareKey(wrapped: string, privateKey: CryptoKey, ownPublicKey: string): Promise<Uint8Array | null> {
  try {
    const raw = fromBase64url(wrapped)
    const own = fromBase64url(ownPublicKey)
    if (raw[0] !== VERSION || raw.length < 1 + 32 + 12 + 16 + 1 || own.length !== 32) return null
    const ephPub = raw.slice(1, 33)
    const eph = await subtle().importKey('raw', ephPub, { name: 'X25519' }, false, [])
    const secret = await subtle().deriveBits({ name: 'X25519', public: eph }, privateKey, 256)
    const key = await sealingKey(secret, ephPub, own)
    return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: raw.slice(33, 45) }, key, raw.slice(45)))
  } catch {
    return null
  }
}
