/** Private keys in OpenSSH's own format (PROTOCOL.key). */
import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto'
import { t } from '../../shared/i18n'
import { bcryptPbkdf } from './bcrypt'
import { findPem, readPem } from './pem'
import { Reader, string } from './wire'

export const KEY_LIMIT = 64 * 1024
/** ssh-keygen's default is 24. More than this would take minutes. */
const MAX_ROUNDS = 2000
const MAGIC = Buffer.from('openssh-key-v1\0')

/** Key and IV sizes. */
const CIPHERS: Record<string, { name: string; key: number; iv: number; tag: number; block: number }> = {
  'aes128-ctr': { name: 'aes-128-ctr', key: 16, iv: 16, tag: 0, block: 16 },
  'aes192-ctr': { name: 'aes-192-ctr', key: 24, iv: 16, tag: 0, block: 16 },
  'aes256-ctr': { name: 'aes-256-ctr', key: 32, iv: 16, tag: 0, block: 16 },
  'aes128-cbc': { name: 'aes-128-cbc', key: 16, iv: 16, tag: 0, block: 16 },
  'aes192-cbc': { name: 'aes-192-cbc', key: 24, iv: 16, tag: 0, block: 16 },
  'aes256-cbc': { name: 'aes-256-cbc', key: 32, iv: 16, tag: 0, block: 16 },
  'aes128-gcm@openssh.com': { name: 'aes-128-gcm', key: 16, iv: 12, tag: 16, block: 16 },
  'aes256-gcm@openssh.com': { name: 'aes-256-gcm', key: 32, iv: 12, tag: 16, block: 16 }
}

const ECDSA: Record<string, number> = { nistp256: 256, nistp384: 384, nistp521: 521 }

export interface PublicInfo {
  type: string
  bits: number
  /** SHA256:… as ssh-keygen prints it. */
  fingerprint: string
  /** The line of an authorized_keys file. */
  publicKey: string
  encrypted: boolean
  /** A PEM key encrypted the old OpenSSL way (MD5): worth converting (CR-042). */
  oldEncryption: boolean
  /** Known only when the key isn't encrypted. */
  comment: string | null
  /** The public key as the agent knows it. */
  blob: Buffer
}

export interface PrivateKey {
  blob: Buffer
  comment: string
  /** Type and private fields, as the agent wants them. Erase it after use. */
  fields: Buffer
}

interface Envelope {
  cipher: string
  kdf: string
  kdfOptions: Buffer
  blob: Buffer
  secret: Buffer
  tag: Buffer
}

const fail = (): never => {
  throw new Error(t('ssh.badFormat'))
}

function envelope(file: Uint8Array): Envelope {
  if (file.length > KEY_LIMIT) return fail()
  const text = Buffer.from(file).toString('latin1')
  const m = /-----BEGIN OPENSSH PRIVATE KEY-----([A-Za-z0-9+/=\s]*)-----END OPENSSH PRIVATE KEY-----/.exec(text)
  if (!m) return fail()
  try {
    const r = new Reader(Buffer.from(m[1], 'base64'))
    if (!r.bytes(MAGIC.length).equals(MAGIC)) return fail()
    const cipher = r.text()
    const kdf = r.text()
    const kdfOptions = r.string()
    if (r.uint32() !== 1) return fail()
    const blob = r.string()
    const secret = r.string()
    return { cipher, kdf, kdfOptions, blob, secret, tag: r.bytes(CIPHERS[cipher]?.tag ?? 0) }
  } catch {
    return fail()
  }
}

/** Reads a public key blob: only the kinds KeeStore handles. */
function describe(blob: Buffer): { type: string; bits: number } {
  const unsupported = (type: string): never => {
    throw new Error(t('ssh.badType', { type }))
  }
  const r = new Reader(blob)
  const type = r.text()
  let bits: number
  if (type === 'ssh-ed25519') bits = r.string().length === 32 ? 256 : fail()
  else if (type.startsWith('ecdsa-sha2-') && type.slice(11) in ECDSA) {
    if (r.text() !== type.slice(11)) return fail()
    r.string()
    bits = ECDSA[type.slice(11)]
  } else if (type === 'ssh-rsa') {
    r.string()
    const n = r.string()
    const first = n.findIndex((b) => b !== 0)
    bits = first < 0 ? fail() : (n.length - first) * 8 - Math.clz32(n[first]) + 24
  } else return unsupported(type)
  if (r.left) return fail()
  return { type, bits }
}

export const fingerprintOf = (blob: Buffer): string => `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`

/** Never trust the sizes in a file: a truncated one is not a key. */
function guarded<T>(f: () => T): T {
  try {
    return f()
  } catch (err) {
    if (err instanceof RangeError) return fail()
    throw err
  }
}

/** What a PEM key gives: no comment. An encrypted one shows nothing without its passphrase. */
function pemInfo(file: Uint8Array, passphrase: string): PublicInfo | null {
  if (file.length > KEY_LIMIT) return null
  const pem = findPem(file)
  if (!pem) return null
  const { blob, fields } = readPem(pem, passphrase)
  fields.fill(0)
  const { type, bits } = guarded(() => describe(blob))
  return { type, bits, fingerprint: fingerprintOf(blob), publicKey: `${type} ${blob.toString('base64')}`, encrypted: pem.encrypted, oldEncryption: pem.oldEncryption, comment: null, blob }
}

/**
 * The public side of a key file. `passphrase` is needed only for an encrypted PEM key, whose
 * public key is encrypted too (CR-042).
 */
export function publicInfo(file: Uint8Array, passphrase = ''): PublicInfo {
  const pem = pemInfo(file, passphrase)
  if (pem) return pem
  return guarded(() => {
    const e = envelope(file)
    const { type, bits } = describe(e.blob)
    const encrypted = e.cipher !== 'none'
    let comment: string | null = null
    if (!encrypted) {
      const key = readPrivate(e.secret, e.blob)
      comment = key.comment
      key.fields.fill(0)
    }
    const line = `${type} ${e.blob.toString('base64')}`
    return { type, bits, fingerprint: fingerprintOf(e.blob), publicKey: comment ? `${line} ${comment.replace(/[\r\n]+/g, ' ')}` : line, encrypted, oldEncryption: false, comment, blob: e.blob }
  })
}

/** Reads the private part, once decrypted, and checks that it belongs to the public key. */
function readPrivate(secret: Buffer, blob: Buffer): PrivateKey {
  const r = new Reader(secret)
  if (r.uint32() !== r.uint32()) throw new Error(t('ssh.badPassphrase'))
  const from = r.offset
  const type = r.text()
  let pub: Buffer
  if (type === 'ssh-ed25519') {
    const q = r.string()
    const k = r.string()
    if (k.length !== 64 || !k.subarray(32).equals(q)) return fail()
    pub = Buffer.concat([string(type), string(q)])
  } else if (type.startsWith('ecdsa-sha2-')) {
    const curve = r.string()
    const q = r.string()
    r.string()
    pub = Buffer.concat([string(type), string(curve), string(q)])
  } else if (type === 'ssh-rsa') {
    const n = r.string()
    const e = r.string()
    for (let i = 0; i < 4; i++) r.string()
    pub = Buffer.concat([string(type), string(e), string(n)])
  } else throw new Error(t('ssh.badType', { type }))
  if (pub.length !== blob.length || !timingSafeEqual(pub, blob)) return fail()
  const fields = Buffer.from(r.since(from))
  const comment = r.text()
  for (let i = 1; r.left; i++) if (r.byte() !== (i & 0xff)) return fail()
  return { blob, comment, fields }
}

export async function privateKey(file: Uint8Array, passphrase: string, stop?: () => boolean): Promise<PrivateKey> {
  const pem = file.length <= KEY_LIMIT ? findPem(file) : null
  if (pem) {
    const { blob, fields } = readPem(pem, passphrase)
    guarded(() => describe(blob))
    return { blob, comment: '', fields }
  }
  const e = envelope(file)
  guarded(() => describe(e.blob))
  if (e.cipher === 'none') return guarded(() => readPrivate(e.secret, e.blob))

  const c = Object.hasOwn(CIPHERS, e.cipher) ? CIPHERS[e.cipher] : undefined
  if (!c || e.kdf !== 'bcrypt') throw new Error(t('ssh.badCipher', { cipher: e.cipher }))
  if (!passphrase) throw new Error(t('ssh.noPassphrase'))
  const { salt, rounds } = guarded(() => {
    const o = new Reader(e.kdfOptions)
    return { salt: o.string(), rounds: o.uint32() }
  })
  if (!salt.length || rounds < 1 || e.secret.length % c.block) return fail()
  if (rounds > MAX_ROUNDS) throw new Error(t('ssh.tooManyRounds', { n: rounds }))
  const derived = await bcryptPbkdf(Buffer.from(passphrase), salt, c.key + c.iv, rounds, stop)
  let plain: Buffer | null = null
  try {
    const d = createDecipheriv(c.name, derived.subarray(0, c.key), derived.subarray(c.key))
    if (c.tag) (d as ReturnType<typeof createDecipheriv> & { setAuthTag(tag: Buffer): void }).setAuthTag(e.tag)
    else d.setAutoPadding(false)
    const decrypted = d.update(e.secret)
    plain = decrypted
    try {
      d.final()
    } catch {
      throw new Error(t('ssh.badPassphrase'))
    }
    return guarded(() => readPrivate(decrypted, e.blob))
  } finally {
    derived.fill(0)
    plain?.fill(0)
  }
}
