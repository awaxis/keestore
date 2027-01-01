/**
 * The share.keestore.app account (CR-072 addition: accounts and device keys). Sign-in is by a code emailed to the
 * address; this computer is then a device of the account, with its own Ed25519 key. The private key never leaves
 * the computer (kept encrypted with the system's secret store) and signs the uploads, which then get the account's
 * plan limits. KeeStore never handles an account password: there is none.
 */

/** The limits of a plan, as the service gives them. maxViews null: without limit. */
export interface AccountLimits {
  maxBytes: number
  /** Seconds. */
  maxExpires: number
  maxViews: number | null
  /** CR-077: shares that never expire are allowed (absent from services before it: not allowed). */
  allowNever?: boolean
  /** CR-078: the longest re-open delay, in minutes (absent from services before it: none offered). */
  maxReopenMinutes?: number
  maxDevices: number
  /** CR-083: the most recipients a share may be sent to (absent or 0: none; Free only receives). */
  maxRecipients?: number
}

export interface AccountDevice {
  id: string
  name: string
  created: string
  lastUsed: string | null
  /** This computer. */
  current: boolean
}

/** CR-079: a browser signed in to the account on share.keestore.app. */
export interface AccountSession {
  id: string
  /** The browser and system: "Firefox on macOS". */
  name: string
  created: string
  lastUsed: string
}

/** What the window shows of the account. */
export interface AccountInfo {
  email: string
  /** CR-081: the name the account gave itself on the website (null: none, or a service before it). */
  name: string | null
  /** CR-081: the website's Profile page, where the name is changed. */
  profileUrl: string
  plan: string
  limits: AccountLimits
  /** CR-100: the service has hosted databases. */
  hosted: boolean
  devices: AccountDevice[]
  /** CR-079: its browser sessions on the website (none from services before it). */
  sessions: AccountSession[]
}

/** What the window knows without asking the service: whether this computer is signed in, and as whom. */
export interface AccountState {
  signedIn: boolean
  email?: string
  /** CR-092: the account's name, once the service gave it (Settings → Account). */
  name?: string
  /** CR-092: the account's page on the website. */
  webUrl: string
  deviceId?: string
  deviceName?: string
  /** The secret store can keep the device key safely; false on Linux without one (asks before signing in). */
  secureStore: boolean
  /** The computer's name, the device name proposed at sign-in. */
  computerName: string
  /** The plan's limits as last given by the service (sign-in, Settings → Account): for Share… without a request. */
  limits?: AccountLimits
  /** BUG-022: signed out because the service said this session it doesn't know the device; its key is kept. */
  refused?: { email: string; deviceName: string; name?: string }
}

/**
 * Why an account call failed. bad-code: wrong, expired or used code; too-many-devices: the plan's limit;
 * signed-out: the service no longer knows this device (removed from another one), so the app signed out;
 * clock: this computer's clock is more than 5 minutes off (signed requests are refused);
 * off: the service has sign-in turned off; weak-store: no secret store and not confirmed;
 * puzzle: the check before a code (CR-074) failed; cancelled: the user stopped it.
 */
export type AccountProblem = 'bad-email' | 'bad-code' | 'too-many-devices' | 'too-many' | 'signed-out' | 'clock' | 'off' | 'weak-store' | 'puzzle' | 'cancelled' | 'failed'

/** The solved check (CR-074) that goes with a code request: nothing secret, it only shows the work was done. */
export interface PuzzleProof {
  challenge: string
  solution: string
}

export const isPuzzleProof = (v: unknown): v is PuzzleProof => {
  const p = v as PuzzleProof | null
  return !!p && typeof p.challenge === 'string' && p.challenge.length <= 200 && typeof p.solution === 'string' && /^\d{1,20}$/.test(p.solution)
}

export type AccountResult<T> = { ok: true; value: T } | { ok: false; problem: AccountProblem; cause?: string }

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const isEmail = (v: unknown): v is string => typeof v === 'string' && v.trim().length <= 254 && EMAIL_PATTERN.test(v.trim())
export const isCode = (v: unknown): v is string => typeof v === 'string' && /^\d{6}$/.test(v)

/** Device names: what the service keeps (64 characters, no control characters). */
export function cleanDeviceName(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64) : ''
}

/**
 * What a device signs for a request, as the service checks it: method, path with its query, time (Unix seconds), a
 * nonce (16 random bytes, base64url: Ed25519 signatures are deterministic, so two identical requests in the same
 * second would otherwise sign the same text and the second would be refused as a replay) and the body's SHA-256
 * (hex), joined by "\n". The header is `Authorization: KeeStore-Device <id>:<time>:<nonce>:<sig>`.
 */
export function signedText(method: string, path: string, time: number, nonce: string, bodySha256Hex: string): string {
  return [method.toUpperCase(), path, String(time), nonce, bodySha256Hex].join('\n')
}

/** The refusals meaning the service no longer knows this device: only these sign the computer out. */
export const isDeviceGone = (reason: string): boolean => reason === 'unknown-device' || reason === 'device-removed'
