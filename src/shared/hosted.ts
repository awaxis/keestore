/**
 * Hosted databases (CR-100): encrypted databases kept by the user's account, with their versions. The app encrypts and
 * decrypts, never the service. A hosted database has a location of its own, as a file has its path.
 */
export const HOSTED_SCHEME = 'keestore-hosted://'

/** The ids the service gives. */
export const isHostedId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(v)

export const isHostedLocation = (location: string | null | undefined): boolean => !!location && location.startsWith(HOSTED_SCHEME)

export const hostedLocation = (id: string): string => `${HOSTED_SCHEME}${id}`
export const hostedIdOf = (location: string): string => location.slice(HOSTED_SCHEME.length)

/** An earlier version of a hosted database, opened read only: `keestore-version://<id>/<number>`. */
export const VERSION_SCHEME = 'keestore-version://'
export const versionLocation = (location: string, n: number): string => `${VERSION_SCHEME}${hostedIdOf(location)}/${n}`

export function parseVersion(location: string | null | undefined): { database: string; n: number } | null {
  const m = /^keestore-version:\/\/([A-Za-z0-9_-]{16,64})\/([1-9]\d{0,8})$/.exec(location ?? '')
  return m && { database: hostedLocation(m[1]), n: Number(m[2]) }
}

/** Characters in a name, as the service counts them. */
export const HOSTED_NAME_MAX = 100

/** A name as the service takes it: no control characters, at most HOSTED_NAME_MAX characters. */
export const hostedName = (v: unknown): string =>
  typeof v === 'string' ? [...v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()].slice(0, HOSTED_NAME_MAX).join('').trim() : ''

/**
 * Where a hosted database stands. saved: the same as the service's, as far as is known; offline: the service couldn't
 * be reached; signed-out: this computer isn't signed in to its account; read-only: the plan has no hosted databases any
 * more; gone: deleted from the account; refused: the service doesn't take its changes (too big for the plan).
 */
export type HostedStatus = 'saved' | 'offline' | 'signed-out' | 'read-only' | 'gone' | 'refused'

export interface HostedState {
  location: string
  name: string
  /** The account's address. */
  account: string
  status: HostedStatus
  /** The copy on this computer has changes the service hasn't. */
  unsent: boolean
  /** The service gave an older version (`got`) than the last one seen here (`seen`): said until dismissed. */
  older: { seen: number; got: number } | null
}

/** What every window knows of them without asking the service. */
export interface HostedOverview {
  /** The service has hosted databases: the commands show. */
  offered: boolean
  databases: HostedState[]
}

/** A database of the account, as the service lists it. */
export interface HostedListed {
  location: string
  name: string
  version: number
  size: number
  /** When, and by which device, its latest version was saved. */
  saved: string
  device: string | null
}

/** A deleted one, which can be brought back until `goes`. */
export interface HostedDeleted {
  location: string
  name: string
  goes: string
}

export interface HostedVersion {
  location: string
  number: number
  size: number
  created: string
  device: string | null
  /** It was made by restoring this version. */
  restoredFrom: number | null
}

export interface HostedList {
  /** False: the service couldn't be reached, and these are the ones with a copy on this computer. */
  online: boolean
  account: string
  /** How many databases the plan allows; 0: none. Null when not known (offline). */
  max: number | null
  readOnly: boolean
  databases: HostedListed[]
  /** None when offline. */
  deleted: HostedDeleted[]
}

/**
 * Why a hosted call failed. weak-encryption: not KDBX 4 with Argon2; too-many-deleted: the account deleted as many as it
 * may have waiting; gone: the database or version isn't there any more; unsent: it has changes to send first.
 */
export type HostedProblem = 'signed-out' | 'offline' | 'clock' | 'plan' | 'too-many-databases' | 'too-many-deleted' | 'weak-encryption' | 'too-big' | 'gone' | 'unsent' | 'failed'

export type HostedResult<T> = { ok: true; value: T } | { ok: false; problem: HostedProblem; cause?: string }

const KDBX = [0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5]
const ARGON2 = ['ef636ddf8c29444b91f7a9a403e30a0c', '9e298b1956db4773b23dfc3ec6f0a1e6']
/** The unencrypted header's field with the key derivation's settings. */
const KDF_FIELD = 11

/** Whether the bytes are a KDBX 4 database whose key is derived with Argon2, by its unencrypted header. */
export function isKdbx4Argon2(data: Uint8Array): boolean {
  if (data.length < 12 || !KDBX.every((b, i) => data[i] === b) || (data[10] | (data[11] << 8)) !== 4) return false
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let at = 12; at + 5 <= data.length; ) {
    const id = data[at]
    const length = view.getUint32(at + 1, true)
    const start = at + 5
    if (id === 0 || start + length > data.length) return false
    if (id === KDF_FIELD) return ARGON2.includes(kdfId(data.subarray(start, start + length)))
    at = start + length
  }
  return false
}

/** The `$UUID` of a variant dictionary, in hex; '' without one. */
function kdfId(dict: Uint8Array): string {
  const view = new DataView(dict.buffer, dict.byteOffset, dict.byteLength)
  for (let at = 2; at + 5 <= dict.length && dict[at] !== 0; ) {
    const nameLength = view.getUint32(at + 1, true)
    const name = at + 5
    if (name + nameLength + 4 > dict.length) return ''
    const length = view.getUint32(name + nameLength, true)
    const value = name + nameLength + 4
    if (value + length > dict.length) return ''
    if (String.fromCharCode(...dict.subarray(name, name + nameLength)) === '$UUID') return [...dict.subarray(value, value + length)].map((b) => b.toString(16).padStart(2, '0')).join('')
    at = value + length
  }
  return ''
}
