/**
 * Secure sharing (CR-072): the link format and what the app, the vault engine and the viewer agree on.
 *
 * A share is a small KDBX 4 database encrypted with a random 256-bit link key (given to KeePass as a key file) and,
 * optionally, a share password. The link is `<service>/s/<id>#<link key>`: browsers never send the part after `#`,
 * so the service only ever stores ciphertext.
 */

/** The share service. Tests and development point KEESTORE_SHARE_URL at a local one. */
export const SHARE_SERVICE = 'https://share.keestore.app'

/** The location of a share opened in the app: served from memory by the main process, read only. */
export const SHARE_SCHEME = 'keestore-share://'

export const isShareLocation = (location: string | null | undefined): boolean => !!location && location.startsWith(SHARE_SCHEME)

export const shareLocation = (id: string): string => `${SHARE_SCHEME}${id}`

export const shareIdOf = (location: string): string => location.slice(SHARE_SCHEME.length)

/** Bytes of the link key: 160 bits (CR-082; 32 characters to type). Links made before with 32 bytes still open. */
export const LINK_KEY_BYTES = 20
/** The key sizes a link may carry: today's, and the 32 bytes of the links made before CR-082. */
const KEY_SIZES: readonly number[] = [LINK_KEY_BYTES, 32]

/** Ids are 128-bit random, base64url (22 characters); the service may use up to 64. */
const SHARE_ID = /^[A-Za-z0-9_-]{16,64}$/
/** 20 bytes (or 32, older links) in base64url without padding. */
const LINK_KEY = /^(?:[A-Za-z0-9_-]{27}|[A-Za-z0-9_-]{43})$/

export const isShareId = (v: unknown): v is string => typeof v === 'string' && SHARE_ID.test(v)

export function base64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function fromBase64url(text: string): Uint8Array {
  const s = atob(text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4))
  return Uint8Array.from(s, (c) => c.charCodeAt(0))
}

/** CR-083: a recipient's token, in its link as ?r= (32 bytes, base64url). */
const RECIPIENT_TOKEN = /^[A-Za-z0-9_-]{43}$/
export const isRecipientToken = (v: unknown): v is string => typeof v === 'string' && RECIPIENT_TOKEN.test(v)

/** CR-083: a link's query: none, or exactly a recipient's token. Undefined: not acceptable. */
function recipientOfQuery(url: URL): string | null | undefined {
  if (!url.search) return null
  const keys = [...url.searchParams.keys()]
  const r = url.searchParams.get('r')
  return keys.length === 1 && keys[0] === 'r' && isRecipientToken(r) ? r : undefined
}

export function shareLink(service: string, id: string, key: Uint8Array, recipient?: string | null): string {
  return `${shareAddress(service, id, recipient)}#${base64url(key)}`
}

/** CR-082: the link without its key, for a key sent separately. CR-083: with a recipient's token. */
export function shareAddress(service: string, id: string, recipient?: string | null): string {
  return `${service.replace(/\/+$/, '')}/s/${id}${recipient ? `?r=${recipient}` : ''}`
}

/** CR-082: a share's address, with its key when the link carries one. */
export interface ParsedAddress {
  service: string
  id: string
  key: Uint8Array | null
  /** CR-083: a recipient's link: its token. */
  recipient?: string
}

/**
 * CR-082: a share link with or without its key, as pasted. Null when it isn't one, or when it carries a key that
 * isn't one (of the wrong size).
 */
export function parseShareAddress(text: string): ParsedAddress | null {
  const trimmed = text.trim().replace(/^[<"']+|[>"']+$/g, '')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null
  const recipient = recipientOfQuery(url)
  if (url.username || url.password || recipient === undefined) return null
  const m = /^\/s\/([^/]+)\/?$/.exec(url.pathname)
  if (!m || !isShareId(m[1])) return null
  const key = url.hash.slice(1)
  const r = recipient ? { recipient } : {}
  if (!key) return { service: url.origin, id: m[1], key: null, ...r }
  return LINK_KEY.test(key) ? { service: url.origin, id: m[1], key: fromBase64url(key), ...r } : null
}

/** CR-082: the link with a key given separately. */
export const withKey = (address: string, key: Uint8Array): string => `${address.trim().replace(/#.*$/, '')}#${base64url(key)}`

/** Crockford's base32: no I, L, O or U, so a key read out loud or typed isn't mistaken. */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** CR-082: a link key as shown on its own: Crockford's base32 in groups of 4 (32 characters for 160 bits). */
export function formatShareKey(key: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const b of key) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31]
  return out.match(/.{1,4}/g)!.join('-')
}

/**
 * CR-082: a link key as typed or pasted: the grouped form (case, spaces and dashes ignored; O read as 0, I and L as
 * 1), the key as a link carries it, or a whole link with its key. Null when it isn't a key.
 */
export function parseShareKey(text: string): Uint8Array | null {
  const raw = text.trim()
  if (LINK_KEY.test(raw)) return fromBase64url(raw)
  const linked = parseShareAddress(raw)
  if (linked) return linked.key
  const clean = raw.toUpperCase().replace(/[\s-]+/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  // 32 characters for a 20-byte key, 52 for the 32 bytes of older links.
  const size = Math.floor((clean.length * 5) / 8)
  if (!KEY_SIZES.includes(size) || Math.ceil((size * 8) / 5) !== clean.length || ![...clean].every((c) => CROCKFORD.includes(c))) return null
  const out = new Uint8Array(size)
  let bits = 0
  let value = 0
  let n = 0
  for (const c of clean) {
    value = ((value << 5) | CROCKFORD.indexOf(c)) & 0xffff
    bits += 5
    if (bits >= 8) {
      out[n++] = (value >>> (bits - 8)) & 255
      bits -= 8
    }
  }
  // 52 characters hold 260 bits: the last 4 are zero in a real key (32 characters hold 160 exactly).
  return n === size && (value & ((1 << bits) - 1)) === 0 ? out : null
}

/**
 * CR-082: what the service keeps to tell a right key from a wrong one before it counts a view or sends the share:
 * HKDF-SHA256 of the link key, which says nothing about the key itself. 128 bits: 22 characters, base64url.
 */
export async function shareKeyCheck(key: Uint8Array): Promise<string> {
  const ikm = await crypto.subtle.importKey('raw', key.slice(), 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('KeeStore share key check v1') }, ikm, 128)
  return base64url(new Uint8Array(bits))
}

export interface ParsedLink {
  /** The service's address, such as https://share.keestore.app. */
  service: string
  id: string
  key: Uint8Array
  /** CR-083: a recipient's link: its token (its own views are used). */
  recipient?: string
}

/**
 * A share link, as pasted: surrounding spaces and quotes are ignored. Null when it isn't one: another address, no
 * key, a key of the wrong size. Only https, or http to this computer (a local service for tests).
 */
export function parseShareLink(text: string): ParsedLink | null {
  const trimmed = text.trim().replace(/^[<"']+|[>"']+$/g, '')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null
  const recipient = recipientOfQuery(url)
  if (url.username || url.password || recipient === undefined) return null
  const m = /^\/s\/([^/]+)\/?$/.exec(url.pathname)
  const key = url.hash.slice(1)
  if (!m || !isShareId(m[1]) || !LINK_KEY.test(key)) return null
  return { service: url.origin, id: m[1], key: fromBase64url(key), ...(recipient ? { recipient } : {}) }
}

/** What the Share… dialog offers (CR-072): the free limits. Longer ones come with Pro (the service decides). */
export const SHARE_EXPIRIES = [3600, 86_400, 7 * 86_400] as const
export const SHARE_VIEWS = [1, 5, 10] as const
/** Views without limit, in a request and a record: the service is sent "unlimited". */
export const SHARE_UNLIMITED = 0
/** The choices a signed-in plan can add (CR-072 addition): the service checks them against the account's limits. */
export const SHARE_EXPIRIES_PLAN = [30 * 86_400, 90 * 86_400] as const
export const SHARE_EXPIRY_CHOICES: readonly number[] = [...SHARE_EXPIRIES, ...SHARE_EXPIRIES_PLAN]
export const SHARE_VIEW_CHOICES: readonly number[] = [...SHARE_VIEWS, SHARE_UNLIMITED]
/** CR-078: the re-open delays the Share dialog offers, in minutes; 0: off. A share that opens once: 10 at most. */
export const SHARE_REOPEN_CHOICES = [5, 10, 30, 60, 1440] as const
export const SHARE_REOPEN_MAX = 1440
export const SHARE_REOPEN_ONCE_MAX = 10
/** CR-079: the longest subject, in characters: the service keeps it, in plain text, for the account's history. */
export const SHARE_SUBJECT_MAX = 200
/** CR-077: a share that never expires, in a request (plans that allow it; its views are without limit). */
export const SHARE_NEVER = 0
/** The longest expiry a request may ask, in seconds (a specific date): the service holds it to the plan's. */
export const SHARE_MAX_EXPIRES = 3660 * 86_400
/** The expiry the service gives a share that never expires. */
export const SHARE_NEVER_EXPIRES = '9999-12-31T23:59:59.000Z'
/** Whether a share's expiry is the one of a share that never expires. */
export const neverExpires = (iso: string): boolean => Date.parse(iso) >= Date.UTC(9999, 0, 1)

/**
 * CR-077: what an entry keeps out of every share, by name: its fields (UserName, Password, URL with the additional
 * URLs, Notes, custom fields; SHARE_EXCLUDE_TOTP for its one-time password) and its attachments. The title is always
 * shared.
 */
export interface ShareExclude {
  fields: string[]
  files: string[]
}
export const SHARE_EXCLUDE_TOTP = '@totp'

/** What the window asks for when it shares. */
export interface ShareRequest {
  doc: string
  kind: 'entry' | 'group'
  ids: string[]
  attachments: boolean
  /** Seconds; SHARE_NEVER: never (CR-077). */
  expires: number
  views: number
  /** '' for none. */
  password: string
  /** CR-077: one entry shared: what this share keeps out, instead of the entry's own exclusions. */
  exclude?: ShareExclude
  /** CR-078: minutes the same browser may open it again without a view after a counted open; 0 or none: off. */
  reopen?: number
  /** CR-079: what the service keeps as the share's subject, seen only by the account; '' or none: no subject. */
  subject?: string
  /** CR-082: the key is sent separately (shown on its own, the link without it); otherwise in the link. */
  keySeparate?: boolean
  /** CR-083: addresses the service sends it to (plans with recipients), at most SHARE_RECIPIENTS_MAX. */
  recipients?: string[]
}

/** CR-083: the most recipients a share has. */
export const SHARE_RECIPIENTS_MAX = 10

/** CR-083: a recipient of a share just made: its own link (with its token, without the key), and whether it was mailed. */
export interface ShareRecipientMade {
  id: string
  email: string
  link: string
  mailed: boolean
}

/** A share made, as the window shows it: the link holds the key, shown and copied, never stored by the window. */
export interface ShareMade {
  link: string
  id: string
  expires: string
  views: number
  entries: number
  /** CR-083: the recipients it was sent to. */
  recipients?: ShareRecipientMade[]
  /** CR-083: the link was made but the recipients weren't sent (the plan, a limit, an address): why. */
  recipientsProblem?: string
}

/** CR-083: a recipient as the sender's lists show it: its views as the service last said this session. */
export interface ShareRecipientStatus {
  id: string
  email: string
  viewsLeft: number | null
  revoked: boolean
}

/**
 * A share made from a database, recorded in its custom data (`KeeStore.Shares`) so it can be revoked from any
 * computer that opens the database. `token`: the owner token the service gave, to revoke it.
 */
export interface ShareRecord {
  id: string
  service: string
  token: string
  created: string
  expires: string
  views: number
  kind: 'entry' | 'group'
  items: string[]
  title: string
  /** The full link, key included, to show it again (records made before 1.16 don't have it). */
  link?: string
  /** CR-082: made with the key sent separately: the link is shown without it, and the key on its own. */
  keySeparate?: boolean
  /** CR-083: its recipients (their tokens are only in their emails). */
  recipients?: { id: string; email: string }[]
}

/** A share as the window lists it: no owner token. `viewsLeft`: as the service last said this session (CR-076). */
export type ShareListed = Omit<ShareRecord, 'token'> & { viewsLeft?: number | null; recipientStatus?: ShareRecipientStatus[] }

/** CR-076: what the service says of a share this session: gone (revoked, burned, expired), or its views left. */
export interface ShareStatus {
  id: string
  gone: boolean
  /** null: without limit. */
  viewsLeft: number | null
  /** Why it is gone, when the service says (its account's list); null: not said. */
  reason?: ShareGoneReason | null
  /** CR-083: its recipients and their views (its account's list). */
  recipients?: ShareRecipientStatus[]
}

/** CR-083: a share sent to this account (Shared with me). */
export interface SharedWithMe {
  id: string
  subject: string | null
  sender: { name: string | null; email: string } | null
  /** When it was sent. */
  created: string
  expires: string
  viewsLeft: number | null
  goneAt: string | null
  goneReason: ShareGoneReason | null
  passwordNeeded: boolean
  /** Its key was encrypted to this computer's key: it opens without the key. */
  readableHere: boolean
}

export type ShareGoneReason = 'revoked' | 'burned' | 'expired'

/** A share of a database found gone at its unlock (CR-076): for the stripe that says so. */
export interface ShareGone {
  id: string
  title: string
  reason: ShareGoneReason | null
  /** What was shared, to show it from the stripe: its kind and its (first) item; null: not known. */
  kind: 'entry' | 'group'
  item: string | null
}

/** What the service says about a share before it is opened: opening it uses a view. */
export interface ShareInfo {
  expires: string
  /** null: unlimited. */
  viewsLeft: number | null
  passwordNeeded: boolean
  size: number
  /** CR-078: this browser opens it again without a view until then (the viewer only). */
  reopenUntil?: string | null
  /** CR-078: made from the database open in the app: opening it uses no view. */
  owned?: boolean
  /** CR-082: the service tells a wrong key before it counts a view (shares made before it don't). */
  keyCheck?: boolean
  /** CR-083: opened as one of its recipients (a recipient's link, or their account): the views are theirs. */
  recipient?: boolean
}

/** Why a share can't be had: gone (expired, burned or revoked), unknown, a wrong key (CR-082), or the service failed or can't be reached. */
export type ShareProblem = 'gone' | 'unknown' | 'too-big' | 'signed-out' | 'bad-key' | 'no-copy' | 'failed'

/** The Share… and Open Shared Link… results the window gets. */
export type ShareResult<T> = { ok: true; value: T } | { ok: false; problem: ShareProblem; cause?: string }

/** The biggest share the app sends or reads: the Pro limit. The service applies its own limits. */
export const SHARE_MAX_BYTES = 25 * 1024 * 1024
