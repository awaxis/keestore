/**
 * Time-based one-time passwords (RFC 6238) and the fields that hold them. Several conventions exist:
 * - `otp`: an otpauth:// URI (KeePassXC, KeeWeb and most mobile apps), `key=…&step=…&size=…`, or a bare secret
 * - `TimeOtp-Secret…`, `TimeOtp-Period`, `TimeOtp-Length`, `TimeOtp-Algorithm` (KeePass 2)
 * - `TOTP Seed` and `TOTP Settings` (older plugins)
 * All are read. Editing keeps the conventions an entry already uses; a new secret goes to `otp`.
 */
import type { CustomField } from './database'

export type TotpAlgorithm = 'SHA-1' | 'SHA-256' | 'SHA-512'

export interface Totp {
  secret: Uint8Array
  period: number
  digits: number
  algorithm: TotpAlgorithm
  /** Steam Guard codes: five letters and digits, always SHA-1. */
  steam: boolean
}

export const STEAM_DIGITS = 5
const defaults = { period: 30, digits: 6, algorithm: 'SHA-1' as TotpAlgorithm, steam: false }

const OTP = 'otp'
const SEED = 'TOTP Seed'
const SEED_SETTINGS = 'TOTP Settings'
const TIME_SECRETS = ['TimeOtp-Secret', 'TimeOtp-Secret-Hex', 'TimeOtp-Secret-Base32', 'TimeOtp-Secret-Base64']
const TIME_PERIOD = 'TimeOtp-Period'
const TIME_LENGTH = 'TimeOtp-Length'
const TIME_ALGORITHM = 'TimeOtp-Algorithm'

const timeKeys = [...TIME_SECRETS, TIME_PERIOD, TIME_LENGTH, TIME_ALGORITHM]
const totpKeys = new Set([OTP, SEED, SEED_SETTINGS, ...timeKeys])

/** Whether a custom field name belongs to a one-time password. */
export const isTotpField = (key: string): boolean => totpKeys.has(key)

/**
 * The names of the fields that hold a one-time password KeeStore can read. Others are ordinary data
 * (a counter-based `otp`, a broken secret): they are shown as custom fields and never rewritten.
 */
export function usedTotpFields(fields: CustomField[]): Set<string> {
  const get = (key: string): string => fields.find((f) => f.key === key)?.value ?? ''
  const used = new Set<string>()
  if (parseTotp(get(OTP))) used.add(OTP)
  if (readTimeOtp(get)) for (const k of timeKeys) used.add(k)
  if (readSeed(get)) for (const k of [SEED, SEED_SETTINGS]) used.add(k)
  return used
}

// ---------------------------------------------------------------- encodings

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** Spaces, dashes, padding and case do not matter. Null when it is not Base32 or holds no byte. */
export function decodeBase32(text: string): Uint8Array | null {
  const clean = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase()
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (const c of clean) {
    const v = BASE32.indexOf(c)
    if (v < 0) return null
    buffer = ((buffer << 5) | v) & 0xfff
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return out.length ? Uint8Array.from(out) : null
}

export function encodeBase32(data: Uint8Array): string {
  let out = ''
  let buffer = 0
  let bits = 0
  for (const b of data) {
    buffer = ((buffer << 8) | b) & 0xfff
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += BASE32[(buffer >> bits) & 31]
    }
  }
  if (bits) out += BASE32[(buffer << (5 - bits)) & 31]
  return out
}

function decodeHex(text: string): Uint8Array | null {
  const clean = text.replace(/\s/g, '')
  if (!clean || clean.length % 2 || /[^0-9a-f]/i.test(clean)) return null
  return Uint8Array.from(clean.match(/../g)!, (h) => parseInt(h, 16))
}

function decodeBase64(text: string): Uint8Array | null {
  try {
    const bin = atob(text.trim())
    return bin ? Uint8Array.from(bin, (c) => c.charCodeAt(0)) : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------- reading

/** A setting that is absent takes the default; one that makes no sense makes the whole secret unusable. */
function integer(text: string | null | undefined, fallback: number, max: number): number | null {
  if (!text?.trim()) return fallback
  const n = /^\s*\d+\s*$/.test(text) ? Number(text) : 0
  return n >= 1 && n <= max ? n : null
}

function algorithmOf(text: string | null | undefined): TotpAlgorithm | null {
  if (!text?.trim()) return defaults.algorithm
  const m = /^(?:hmac-?)?sha-?(1|256|512)$/i.exec(text.trim())
  return m ? (`SHA-${m[1]}` as TotpAlgorithm) : null
}

function make(secret: Uint8Array | null, period: number | null, digits: number | null, algorithm: TotpAlgorithm | null, steam = false): Totp | null {
  if (!secret || period === null) return null
  if (steam) return { secret, period, digits: STEAM_DIGITS, algorithm: 'SHA-1', steam }
  return digits === null || algorithm === null ? null : { secret, period, digits, algorithm, steam }
}

const MAX_PERIOD = 86400
const MAX_DIGITS = 10
const URI = /^otpauth:\/\/([^/?]+)(\/[^?#]*)?\?([^#]*)/i

function parseUri(text: string): Totp | null {
  const m = URI.exec(text)
  const type = m?.[1].toLowerCase()
  if (!m || (type !== 'totp' && type !== 'steam')) return null
  const q = new URLSearchParams(m[3])
  const steam = type === 'steam' || q.get('encoder')?.toLowerCase() === 'steam'
  return make(decodeBase32(q.get('secret') ?? ''), integer(q.get('period'), defaults.period, MAX_PERIOD), integer(q.get('digits'), defaults.digits, MAX_DIGITS), algorithmOf(q.get('algorithm')), steam)
}

/** Reads what a user may paste or an `otp` field may hold: a URI, `key=…` or a Base32 secret. */
export function parseTotp(text: string): Totp | null {
  const t = text.trim()
  if (/^otpauth:/i.test(t)) return parseUri(t)
  if (/(^|&)key=/i.test(t)) {
    const q = new URLSearchParams(t)
    if (q.get('type') && q.get('type')!.toLowerCase() !== 'totp') return null
    return make(decodeBase32(q.get('key') ?? ''), integer(q.get('step'), defaults.period, MAX_PERIOD), integer(q.get('size'), defaults.digits, MAX_DIGITS), algorithmOf(q.get('otpHashMode')))
  }
  return make(decodeBase32(t), defaults.period, defaults.digits, defaults.algorithm)
}

/** Why the text of a QR code can't set up a one-time password (CR-056). */
export type QrRefusal = 'hotp' | 'migration' | 'other'

/**
 * What a QR code holds: a one-time password when it is an otpauth://totp (or steam) address with a
 * readable secret; otherwise why not. Counter codes and authenticator app exports are named apart.
 */
export function totpFromQr(text: string): { totp: Totp; uri: string } | { refused: QrRefusal } {
  const uri = text.trim()
  if (/^otpauth-migration:/i.test(uri)) return { refused: 'migration' }
  if (/^otpauth:\/\/hotp\b/i.test(uri)) return { refused: 'hotp' }
  const totp = URI.test(uri) ? parseUri(uri) : null
  return totp ? { totp, uri } : { refused: 'other' }
}

function readTimeOtp(get: (key: string) => string): Totp | null {
  const [utf8, hex, base32, base64] = TIME_SECRETS.map(get)
  const secret = base32 ? decodeBase32(base32) : hex ? decodeHex(hex) : base64 ? decodeBase64(base64) : utf8 ? new TextEncoder().encode(utf8) : null
  return make(secret, integer(get(TIME_PERIOD), defaults.period, MAX_PERIOD), integer(get(TIME_LENGTH), defaults.digits, MAX_DIGITS), algorithmOf(get(TIME_ALGORITHM)))
}

function readSeed(get: (key: string) => string): Totp | null {
  const [period, digits] = get(SEED_SETTINGS).split(';')
  return make(decodeBase32(get(SEED)), integer(period, defaults.period, MAX_PERIOD), integer(digits === 'S' ? '' : digits, defaults.digits, MAX_DIGITS), 'SHA-1', digits === 'S')
}

/** The one-time password set up in an entry's custom fields, if any can be read. */
export function readTotp(fields: CustomField[]): Totp | null {
  const get = (key: string): string => fields.find((f) => f.key === key)?.value ?? ''
  return (get(OTP) ? parseTotp(get(OTP)) : null) ?? readTimeOtp(get) ?? readSeed(get)
}

// ---------------------------------------------------------------- writing

function uriFor(t: Totp, current: string, title: string, username: string): string {
  const m = URI.exec(current.trim())
  // The label, the issuer and parameters of other apps are kept.
  const q = new URLSearchParams(m?.[3] ?? '')
  const label = m?.[2] ?? `/${[title, username].filter(Boolean).map(encodeURIComponent).join(':') || 'KeeStore'}`
  q.set('secret', encodeBase32(t.secret))
  q.set('period', String(t.period))
  q.set('digits', String(t.digits))
  if (t.algorithm === 'SHA-1') q.delete('algorithm')
  else q.set('algorithm', t.algorithm.replace('-', ''))
  if (t.steam) q.set('encoder', 'steam')
  else q.delete('encoder')
  if (!m && title) q.set('issuer', title)
  // URLSearchParams writes spaces as "+", which other apps may take literally.
  return `otpauth://totp${label}?${q.toString().replace(/\+/g, '%20')}`
}

/** The custom fields with the one-time password set up as `t`, or removed when null. Other fields are kept as they are. */
export function writeTotp(fields: CustomField[], t: Totp | null, title: string, username: string): CustomField[] {
  const used = usedTotpFields(fields)
  const rest = fields.filter((f) => !used.has(f.key))
  if (!t) return rest
  const get = (key: string): string => fields.find((f) => f.key === key)?.value ?? ''
  const out: CustomField[] = []
  const add = (key: string, value: string, isProtected = false): number => out.push({ key, value, protected: isProtected })
  // KeePass 2 has no Steam codes and at most 8 digits; the older plugins only use SHA-1.
  if (used.has(TIME_PERIOD) && !t.steam && t.digits <= 8) {
    add('TimeOtp-Secret-Base32', encodeBase32(t.secret), true)
    if (t.period !== defaults.period) add(TIME_PERIOD, String(t.period))
    if (t.digits !== defaults.digits) add(TIME_LENGTH, String(t.digits))
    if (t.algorithm !== defaults.algorithm) add(TIME_ALGORITHM, `HMAC-${t.algorithm}`)
  }
  if (used.has(SEED) && t.algorithm === 'SHA-1') {
    add(SEED, encodeBase32(t.secret), true)
    add(SEED_SETTINGS, `${t.period};${t.steam ? 'S' : t.digits}`)
  }
  // Only a new secret with nowhere else to go replaces an `otp` that cannot be read.
  if (used.has(OTP) || !out.length) add(OTP, uriFor(t, used.has(OTP) ? get(OTP) : '', title, username), true)
  return [...rest.filter((f) => !out.some((o) => o.key === f.key)), ...out]
}

// ---------------------------------------------------------------- codes

const STEAM_CHARS = '23456789BCDFGHJKMNPQRTVWXY'

/** The code valid at `time` (milliseconds). */
export async function totpCode(t: Totp, time = Date.now()): Promise<string> {
  const counter = Math.floor(time / 1000 / t.period)
  const message = new DataView(new ArrayBuffer(8))
  message.setUint32(0, Math.floor(counter / 2 ** 32))
  message.setUint32(4, counter % 2 ** 32)
  const key = await crypto.subtle.importKey('raw', new Uint8Array(t.secret), { name: 'HMAC', hash: t.algorithm }, false, ['sign'])
  const mac = new DataView(await crypto.subtle.sign('HMAC', key, message.buffer))
  let n = mac.getUint32(mac.getUint8(mac.byteLength - 1) & 15) & 0x7fffffff
  if (!t.steam) return String(n % 10 ** t.digits).padStart(t.digits, '0')
  let code = ''
  for (let i = 0; i < STEAM_DIGITS; i++) {
    code += STEAM_CHARS[n % STEAM_CHARS.length]
    n = Math.floor(n / STEAM_CHARS.length)
  }
  return code
}

/** Seconds before the code changes, from `period` down to 1. */
export const totpRemaining = (t: Totp, time = Date.now()): number => t.period - (Math.floor(time / 1000) % t.period)
