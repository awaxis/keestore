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

/** Bytes of the link key. */
export const LINK_KEY_BYTES = 32

/** Ids are 128-bit random, base64url (22 characters); the service may use up to 64. */
const SHARE_ID = /^[A-Za-z0-9_-]{16,64}$/
/** 32 bytes in base64url without padding. */
const LINK_KEY = /^[A-Za-z0-9_-]{43}$/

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

export function shareLink(service: string, id: string, key: Uint8Array): string {
  return `${service.replace(/\/+$/, '')}/s/${id}#${base64url(key)}`
}

export interface ParsedLink {
  /** The service's address, such as https://share.keestore.app. */
  service: string
  id: string
  key: Uint8Array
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
  if (url.username || url.password || url.search) return null
  const m = /^\/s\/([^/]+)\/?$/.exec(url.pathname)
  const key = url.hash.slice(1)
  if (!m || !isShareId(m[1]) || !LINK_KEY.test(key)) return null
  return { service: url.origin, id: m[1], key: fromBase64url(key) }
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
}

/** A share made, as the window shows it: the link holds the key, shown and copied, never stored by the window. */
export interface ShareMade {
  link: string
  id: string
  expires: string
  views: number
  entries: number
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
}

/** A share as the window lists it: no owner token. `viewsLeft`: as the service last said this session (CR-076). */
export type ShareListed = Omit<ShareRecord, 'token'> & { viewsLeft?: number | null }

/** CR-076: what the service says of a share this session: gone (revoked, burned, expired), or its views left. */
export interface ShareStatus {
  id: string
  gone: boolean
  /** null: without limit. */
  viewsLeft: number | null
  /** Why it is gone, when the service says (its account's list); null: not said. */
  reason?: ShareGoneReason | null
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
}

/** Why a share can't be had: gone (expired, burned or revoked), unknown, or the service failed or can't be reached. */
export type ShareProblem = 'gone' | 'unknown' | 'too-big' | 'signed-out' | 'failed'

/** The Share… and Open Shared Link… results the window gets. */
export type ShareResult<T> = { ok: true; value: T } | { ok: false; problem: ShareProblem; cause?: string }

/** The biggest share the app sends or reads: the Pro limit. The service applies its own limits. */
export const SHARE_MAX_BYTES = 25 * 1024 * 1024
