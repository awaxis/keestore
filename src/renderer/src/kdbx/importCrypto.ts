/**
 * Decryption of encrypted exports (CR-064), with the platform's Web Crypto: 1Password vaults (.opvault, "opdata01")
 * and Bitwarden password-protected exports. Runs in the vault engine; nothing here keeps a key.
 */
import { argon2id } from 'hash-wasm'

/** The password given can't open the export. */
export class WrongPasswordError extends Error {
  constructor() {
    super('wrong password')
  }
}

type Bytes = Uint8Array<ArrayBuffer>

const subtle = (): SubtleCrypto => globalThis.crypto.subtle
const bytes = (b: ArrayBuffer | Uint8Array): Bytes => (b instanceof Uint8Array ? new Uint8Array(b) : new Uint8Array(b))
const utf8 = (text: string): Bytes => new TextEncoder().encode(text) as Bytes

export function fromBase64(text: string): Bytes {
  const s = text.replace(/[\s]/g, '').replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)) as Bytes
}

export function toBase64Url(data: Uint8Array): string {
  return btoa(Array.from(data, (b) => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out as Bytes
}

/** Compares in constant time. */
function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const k = await subtle().importKey('raw', bytes(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await subtle().sign('HMAC', k, bytes(data))) as Bytes
}

async function aesKey(key: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey('raw', bytes(key), 'AES-CBC', false, ['encrypt', 'decrypt'])
}

/** AES-CBC with PKCS #7 padding. */
export async function aesCbcDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await subtle().decrypt({ name: 'AES-CBC', iv: bytes(iv) }, await aesKey(key), bytes(data))) as Bytes
}

/**
 * AES-CBC without padding, which Web Crypto doesn't offer: a block is added that decrypts to a full padding
 * block (E(last block XOR 0x10…), made by encrypting that padding with the last block as IV), then taken off.
 */
export async function aesCbcDecryptRaw(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Bytes> {
  if (data.length === 0 || data.length % 16) throw new WrongPasswordError()
  const k = await aesKey(key)
  const last = data.slice(data.length - 16)
  const pad = new Uint8Array(16).fill(16)
  const extra = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv: bytes(last) }, k, pad)).slice(0, 16)
  return new Uint8Array(await subtle().decrypt({ name: 'AES-CBC', iv: bytes(iv) }, k, concat(data, extra))) as Bytes
}

export async function pbkdf2(password: Uint8Array, salt: Uint8Array, iterations: number, hash: 'SHA-256' | 'SHA-512', length: number): Promise<Bytes> {
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 10_000_000) throw new WrongPasswordError()
  const k = await subtle().importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', salt: bytes(salt), iterations, hash }, k, length * 8)) as Bytes
}

// ---------------------------------------------------------------- 1Password vaults (opdata01)

export interface KeyPair {
  enc: Bytes
  mac: Bytes
}

/** The keys from the vault's master password: PBKDF2-SHA512 into an encryption and a MAC key. */
export async function opvaultKeys(password: string, salt: Uint8Array, iterations: number): Promise<KeyPair> {
  const key = await pbkdf2(utf8(password), salt, iterations, 'SHA-512', 64)
  return { enc: key.slice(0, 32) as Bytes, mac: key.slice(32) as Bytes }
}

/** An "opdata01" blob: header, plaintext length, IV, ciphertext and HMAC-SHA256 over the rest. */
export async function opdata01(blob: Uint8Array, keys: KeyPair): Promise<Bytes> {
  if (blob.length < 64 || new TextDecoder().decode(blob.slice(0, 8)) !== 'opdata01') throw new WrongPasswordError()
  const body = blob.slice(0, blob.length - 32)
  if (!same(await hmacSha256(keys.mac, body), blob.slice(blob.length - 32))) throw new WrongPasswordError()
  const length = Number(new DataView(blob.buffer, blob.byteOffset + 8, 8).getBigUint64(0, true))
  const plain = await aesCbcDecryptRaw(keys.enc, blob.slice(16, 32), blob.slice(32, blob.length - 32))
  if (length > plain.length) throw new WrongPasswordError()
  // Random padding comes first.
  return plain.slice(plain.length - length) as Bytes
}

/** A key kept as opdata01 (the master and overview keys): SHA-512 of its plaintext gives the two keys. */
export async function opdataKeys(blob: Uint8Array, keys: KeyPair): Promise<KeyPair> {
  const hash = new Uint8Array(await subtle().digest('SHA-512', await opdata01(blob, keys)))
  return { enc: hash.slice(0, 32) as Bytes, mac: hash.slice(32) as Bytes }
}

/** An item's own keys ("k"): IV, 64 bytes encrypted with the master key, HMAC-SHA256. */
export async function opvaultItemKeys(k: Uint8Array, master: KeyPair): Promise<KeyPair> {
  if (k.length < 112) throw new WrongPasswordError()
  if (!same(await hmacSha256(master.mac, k.slice(0, k.length - 32)), k.slice(k.length - 32))) throw new WrongPasswordError()
  const plain = await aesCbcDecryptRaw(master.enc, k.slice(0, 16), k.slice(16, k.length - 32))
  return { enc: plain.slice(0, 32) as Bytes, mac: plain.slice(32, 64) as Bytes }
}

// ---------------------------------------------------------------- Bitwarden password-protected exports

export interface BitwardenKdf {
  salt: string
  kdfType: number
  kdfIterations: number
  kdfMemory?: number
  kdfParallelism?: number
}

/** HKDF-Expand with SHA-256, for one block: what Bitwarden calls stretching a key. */
async function hkdfExpand(prk: Uint8Array, info: string): Promise<Bytes> {
  return hmacSha256(prk, concat(utf8(info), new Uint8Array([1])))
}

/** The keys from a Bitwarden export password: PBKDF2-SHA256 or Argon2id, then stretched. */
export async function bitwardenKeys(password: string, kdf: BitwardenKdf): Promise<KeyPair> {
  let key: Bytes
  if (kdf.kdfType === 0) key = await pbkdf2(utf8(password), utf8(kdf.salt), kdf.kdfIterations, 'SHA-256', 32)
  else if (kdf.kdfType === 1) {
    const memory = kdf.kdfMemory ?? 64
    const parallelism = kdf.kdfParallelism ?? 4
    if (memory < 1 || memory > 4096 || parallelism < 1 || parallelism > 64 || kdf.kdfIterations < 1 || kdf.kdfIterations > 100) throw new WrongPasswordError()
    const salt = new Uint8Array(await subtle().digest('SHA-256', utf8(kdf.salt)))
    key = (await argon2id({ password: utf8(password), salt, parallelism, iterations: kdf.kdfIterations, memorySize: memory * 1024, hashLength: 32, outputType: 'binary' })) as Bytes
  } else throw new WrongPasswordError()
  return { enc: await hkdfExpand(key, 'enc'), mac: await hkdfExpand(key, 'mac') }
}

/** A Bitwarden "2.iv|data|mac" string (AES-256-CBC with HMAC-SHA256), as text. */
export async function bitwardenDecrypt(encString: string, keys: KeyPair): Promise<string> {
  const m = /^2\.([^|]+)\|([^|]+)\|([^|]+)$/.exec(encString.trim())
  if (!m) throw new WrongPasswordError()
  const [iv, data, mac] = [fromBase64(m[1]), fromBase64(m[2]), fromBase64(m[3])]
  if (!same(await hmacSha256(keys.mac, concat(iv, data)), mac)) throw new WrongPasswordError()
  return new TextDecoder().decode(await aesCbcDecrypt(keys.enc, iv, data))
}
