/**
 * Private keys in the PEM formats (CR-042): PKCS#1 (`RSA PRIVATE KEY`, also with the old OpenSSL
 * encryption), PKCS#8 (`PRIVATE KEY`, `ENCRYPTED PRIVATE KEY`) and SEC1 (`EC PRIVATE KEY`).
 * OpenSSL reads them; the key is taken out as DER, into buffers that are erased after use, and
 * put in the form the agent wants. The file itself is never changed.
 */
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto'
import { t } from '../../shared/i18n'
import { string } from './wire'

const LABELS = ['RSA PRIVATE KEY', 'PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'EC PRIVATE KEY'] as const
const CURVES: Record<string, string> = { prime256v1: 'nistp256', secp384r1: 'nistp384', secp521r1: 'nistp521' }

export interface PemKey {
  /** The PEM block alone. */
  text: string
  encrypted: boolean
  /** Encrypted the old OpenSSL way: MD5 from the passphrase, worth converting. */
  oldEncryption: boolean
}

/** The PEM private key in a file, or null if there is none. */
export function findPem(file: Uint8Array): PemKey | null {
  const text = Buffer.from(file).toString('latin1')
  for (const label of LABELS) {
    const m = new RegExp(`-----BEGIN ${label}-----[\\s\\S]*?-----END ${label}-----`).exec(text)
    if (!m) continue
    const oldEncryption = label === 'RSA PRIVATE KEY' || label === 'EC PRIVATE KEY' ? /Proc-Type:\s*4,ENCRYPTED/.test(m[0]) : false
    return { text: m[0], encrypted: label === 'ENCRYPTED PRIVATE KEY' || oldEncryption, oldEncryption }
  }
  return null
}

const badFormat = (): never => {
  throw new Error(t('ssh.badFormat'))
}

/** One DER element: its tag and its content. */
function der(data: Buffer, at: number): { tag: number; body: Buffer; next: number } {
  if (at + 2 > data.length) return badFormat()
  const tag = data[at]
  let length = data[at + 1]
  let from = at + 2
  if (length & 0x80) {
    const n = length & 0x7f
    if (n < 1 || n > 4 || from + n > data.length) return badFormat()
    length = 0
    for (let i = 0; i < n; i++) length = length * 256 + data[from + i]
    from += n
  }
  if (from + length > data.length) return badFormat()
  return { tag, body: data.subarray(from, from + length), next: from + length }
}

/** The elements of a DER sequence. */
function items(sequence: Buffer): { tag: number; body: Buffer }[] {
  const outer = der(sequence, 0)
  if (outer.tag !== 0x30) return badFormat()
  const out: { tag: number; body: Buffer }[] = []
  for (let at = 0; at < outer.body.length; ) {
    const e = der(outer.body, at)
    out.push(e)
    at = e.next
  }
  return out
}

/** A positive number as SSH writes it: no leading zeros, but a zero byte before a high bit. */
function mpint(bytes: Buffer): Buffer {
  let i = 0
  while (i < bytes.length - 1 && bytes[i] === 0) i++
  const n = bytes.subarray(i)
  const pad = n[0] & 0x80 ? 1 : 0
  const out = Buffer.alloc(4 + pad + n.length)
  out.writeUInt32BE(pad + n.length)
  n.copy(out, 4 + pad)
  return out
}

/** Builds a buffer from parts and erases the parts. */
function joined(parts: Buffer[]): Buffer {
  const out = Buffer.concat(parts)
  for (const p of parts) p.fill(0)
  return out
}

function open(pem: PemKey, passphrase: string): KeyObject {
  if (pem.encrypted && !passphrase) throw new Error(t('ssh.noPassphrase'))
  const secret = Buffer.from(passphrase)
  try {
    return createPrivateKey({ key: pem.text, format: 'pem', passphrase: pem.encrypted ? secret : undefined })
  } catch {
    throw new Error(pem.encrypted ? t('ssh.badPassphrase') : t('ssh.badFormat'))
  } finally {
    secret.fill(0)
  }
}

/** The public blob and the private fields, as the agent wants them. Erase `fields` after use. */
export function readPem(pem: PemKey, passphrase: string): { blob: Buffer; fields: Buffer } {
  const key = open(pem, passphrase)
  const kind = key.asymmetricKeyType
  if (kind === 'rsa') {
    const data = key.export({ format: 'der', type: 'pkcs1' })
    try {
      const [, n, e, d, p, q, , , qi] = items(data).map((x) => x.body)
      if (!qi) return badFormat()
      const type = string('ssh-rsa')
      return {
        blob: Buffer.concat([type, mpint(e), mpint(n)]),
        fields: joined([type, mpint(n), mpint(e), mpint(d), mpint(qi), mpint(p), mpint(q)])
      }
    } finally {
      data.fill(0)
    }
  }
  if (kind === 'ec') {
    const curve = CURVES[key.asymmetricKeyDetails?.namedCurve ?? '']
    if (!curve) throw new Error(t('ssh.badType', { type: key.asymmetricKeyDetails?.namedCurve ?? 'EC' }))
    const data = key.export({ format: 'der', type: 'sec1' })
    try {
      const parts = items(data)
      const d = parts[1]?.body
      const tagged = parts.find((x) => x.tag === 0xa1)
      if (!d || !tagged) return badFormat()
      const bits = der(tagged.body, 0)
      if (bits.tag !== 0x03 || bits.body[0] !== 0) return badFormat()
      const q = bits.body.subarray(1)
      const head = [string(`ecdsa-sha2-${curve}`), string(curve), string(q)]
      return { blob: Buffer.concat(head), fields: joined([...head.map((b) => Buffer.from(b)), mpint(d)]) }
    } finally {
      data.fill(0)
    }
  }
  if (kind === 'ed25519') {
    const data = key.export({ format: 'der', type: 'pkcs8' })
    try {
      // PKCS#8 for Ed25519: the seed is the last 32 bytes (RFC 8410).
      if (data.length !== 48) return badFormat()
      const seed = data.subarray(16)
      const pub = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32)
      const type = string('ssh-ed25519')
      const both = Buffer.alloc(4 + 64)
      both.writeUInt32BE(64)
      seed.copy(both, 4)
      pub.copy(both, 36)
      return { blob: Buffer.concat([type, string(pub)]), fields: joined([Buffer.from(type), string(pub), both]) }
    } finally {
      data.fill(0)
    }
  }
  throw new Error(t('ssh.badType', { type: (kind ?? '?').toUpperCase() }))
}
