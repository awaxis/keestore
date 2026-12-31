/**
 * Passkeys (WebAuthn credentials) for the KeePassXC-Browser extension (CR-023).
 *
 * KeeStore acts as the authenticator: it makes the key pair, keeps it in an entry and signs
 * the sites' challenges. The entry fields have KeePassXC's names, so a passkey made here
 * works in KeePassXC, Strongbox and KeePassDX, and the other way round. Keys are made and
 * used with the window's WebCrypto: the private key never leaves the window.
 */
import * as kdbxweb from 'kdbxweb'
import { getDomain, getPublicSuffix, parse } from 'tldts'
import { addEntry, fieldText, isExpired, isInside, recycleBin, StdField, templatesGroup, type Entry, type Group, type Kdbx } from './database'
import { withoutReferences } from './fieldRefs'
import { pushHistory } from './itemData'

// ---------------------------------------------------------------- protocol

/** Bytes backed by a plain ArrayBuffer, as WebCrypto takes them. */
type Bytes = Uint8Array<ArrayBuffer>

/** KeePassXC-Browser's passkey error codes. */
export const PASSKEY_ERR = {
  NO_LOGINS_FOUND: 15,
  CREDENTIAL_IS_EXCLUDED: 21,
  REQUEST_CANCELED: 22,
  EMPTY_PUBLIC_KEY: 24,
  INVALID_URL_PROVIDED: 25,
  ORIGIN_NOT_ALLOWED: 26,
  DOMAIN_IS_NOT_VALID: 27,
  DOMAIN_RPID_MISMATCH: 28,
  NO_SUPPORTED_ALGORITHMS: 29,
  UNKNOWN_ERROR: 31,
  INVALID_CHALLENGE: 32,
  INVALID_USER_ID: 33
} as const

/** Thrown by the checks below with the code the extension expects. */
export class PasskeyError extends Error {
  constructor(readonly code: number) {
    super(`Passkey error ${code}`)
  }
}

// ---------------------------------------------------------------- entry fields

export const PK = {
  USERNAME: 'KPEX_PASSKEY_USERNAME',
  CREDENTIAL_ID: 'KPEX_PASSKEY_CREDENTIAL_ID',
  PRIVATE_KEY: 'KPEX_PASSKEY_PRIVATE_KEY_PEM',
  RELYING_PARTY: 'KPEX_PASSKEY_RELYING_PARTY',
  USER_HANDLE: 'KPEX_PASSKEY_USER_HANDLE',
  FLAG_BE: 'KPEX_PASSKEY_FLAG_BE',
  FLAG_BS: 'KPEX_PASSKEY_FLAG_BS',
  /** Strongbox's names, read but never written. */
  GENERATED_USER_ID: 'KPEX_PASSKEY_GENERATED_USER_ID',
  STRONGBOX_USERNAME: 'KPXC_PASSKEY_USERNAME'
} as const

/** Every field of a passkey: hidden from the custom fields, shown in the Passkey section. */
export const isPasskeyField = (key: string): boolean => key.startsWith('KPEX_PASSKEY_') || key === PK.STRONGBOX_USERNAME

/** The group new passkeys go to when the extension names none, as in KeePassXC. */
export const PASSKEY_GROUP_NAME = 'KeePassXC-Browser Passkeys'
export const PASSKEY_TAG = 'Passkey'
export const PASSKEY_ICON = 13

/** KeePassXC's authenticator model ID: sites see the same authenticator whichever app made the passkey. */
const AAGUID = hexBytes('fdb141b25d84443e8a354698c205a502')

export interface PasskeyInfo {
  relyingParty: string
  username: string
  credentialId: string
  userHandle: string
}

export const hasPasskey = (e: Entry): boolean => !!fieldText(e, PK.PRIVATE_KEY).trim() && !!credentialIdOf(e)

const credentialIdOf = (e: Entry): string => fieldText(e, PK.GENERATED_USER_ID) || fieldText(e, PK.CREDENTIAL_ID)

/** What the interface shows of an entry's passkey: never the private key. */
export function passkeyInfo(e: Entry): PasskeyInfo | null {
  if (!hasPasskey(e)) return null
  return {
    relyingParty: fieldText(e, PK.RELYING_PARTY),
    username: fieldText(e, PK.USERNAME) || fieldText(e, PK.STRONGBOX_USERNAME),
    credentialId: credentialIdOf(e),
    userHandle: fieldText(e, PK.USER_HANDLE)
  }
}

/** The passkey of an entry being shown or edited, from its fields. */
export function draftPasskey(fields: { key: string; value: string }[]): PasskeyInfo | null {
  const get = (k: string): string => fields.find((f) => f.key === k)?.value ?? ''
  const credentialId = get(PK.GENERATED_USER_ID) || get(PK.CREDENTIAL_ID)
  if (!get(PK.PRIVATE_KEY).trim() || !credentialId) return null
  return { relyingParty: get(PK.RELYING_PARTY), username: get(PK.USERNAME) || get(PK.STRONGBOX_USERNAME), credentialId, userHandle: get(PK.USER_HANDLE) }
}

/** A passkey as KeePassXC keeps it, private key included: what a .passkey file holds (CR-067). */
export interface StoredPasskey extends PasskeyInfo {
  /** PKCS#8, PEM. */
  privateKey: string
  /** Made with other backup flags than KeePassXC's (both set): sites refuse a passkey whose flags change. */
  backup?: { eligible: boolean; state: boolean }
}

/** Puts a passkey's fields on an entry, with KeePassXC's names, in place of any passkey it had, and tags it. */
export function setPasskeyFields(entry: Entry, p: StoredPasskey): void {
  for (const k of [...entry.fields.keys()]) if (isPasskeyField(k)) entry.fields.delete(k)
  const protect = (v: string): kdbxweb.ProtectedValue => kdbxweb.ProtectedValue.fromString(v)
  // A site or a file chose it: never a reference to another entry (CR-068).
  entry.fields.set(PK.USERNAME, withoutReferences(p.username))
  entry.fields.set(PK.CREDENTIAL_ID, protect(p.credentialId))
  entry.fields.set(PK.PRIVATE_KEY, protect(p.privateKey))
  entry.fields.set(PK.RELYING_PARTY, p.relyingParty)
  entry.fields.set(PK.USER_HANDLE, protect(p.userHandle))
  entry.fields.set(PK.FLAG_BE, (p.backup?.eligible ?? true) ? '1' : '0')
  entry.fields.set(PK.FLAG_BS, (p.backup?.state ?? true) ? '1' : '0')
  if (!entry.tags.includes(PASSKEY_TAG)) entry.tags = [...entry.tags, PASSKEY_TAG]
}

/** An entry's passkey with its private key: for a .passkey file only, made for the main process. */
export function storedPasskey(e: Entry): StoredPasskey | null {
  const info = passkeyInfo(e)
  return info && { ...info, privateKey: fieldText(e, PK.PRIVATE_KEY).trim() }
}

// ---------------------------------------------------------------- encodings

export function b64url(bytes: Uint8Array | ArrayBuffer): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Decodes base64url (or plain base64). Null when it isn't valid. */
export function unb64url(text: unknown): Bytes | null {
  if (typeof text !== 'string') return null
  const s = text.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
  if (!/^[A-Za-z0-9+/]*$/.test(s) || s.length % 4 === 1) return null
  try {
    const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4))
    return Uint8Array.from(bin, (c) => c.charCodeAt(0))
  } catch {
    return null
  }
}

function hexBytes(hex: string): Bytes {
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16))
}

function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

const utf8 = (s: string): Bytes => new TextEncoder().encode(s)
const sha256 = async (data: Bytes): Promise<Bytes> => new Uint8Array(await crypto.subtle.digest('SHA-256', data))

/** The little CBOR WebAuthn needs: integers, byte and text strings, maps with keys in the order given. */
export type Cbor = number | string | Bytes | Map<number | string, Cbor>

export function cbor(value: Cbor): Bytes {
  const head = (major: number, n: number): Bytes => {
    const m = major << 5
    if (n < 24) return Uint8Array.of(m | n)
    if (n < 0x100) return Uint8Array.of(m | 24, n)
    if (n < 0x10000) return Uint8Array.of(m | 25, n >> 8, n & 0xff)
    return Uint8Array.of(m | 26, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff)
  }
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value)
  if (typeof value === 'string') {
    const b = utf8(value)
    return concat(head(3, b.length), b)
  }
  if (value instanceof Uint8Array) return concat(head(2, value.length), value)
  return concat(head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)]))
}

// ---------------------------------------------------------------- origins

/** The page's host, when the page may use passkeys: https, or localhost as browsers allow. */
export function effectiveDomain(origin: unknown): string {
  if (typeof origin !== 'string' || !origin) throw new PasskeyError(PASSKEY_ERR.ORIGIN_NOT_ALLOWED)
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    throw new PasskeyError(PASSKEY_ERR.INVALID_URL_PROVIDED)
  }
  const host = url.hostname.toLowerCase()
  const local = host === 'localhost' || host.endsWith('.localhost')
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new PasskeyError(PASSKEY_ERR.INVALID_URL_PROVIDED)
  if (!host || host.endsWith('.') || parse(host).isIp || /^\[/.test(host)) throw new PasskeyError(PASSKEY_ERR.DOMAIN_IS_NOT_VALID)
  return host
}

/**
 * The relying party a page may use: its own host, or a parent domain that isn't a public suffix
 * (login.example.com may use example.com, but a site on github.io may not use github.io).
 */
export function relyingParty(requested: unknown, host: string): string {
  if (requested === undefined || requested === null || requested === '') return host
  if (typeof requested !== 'string') throw new PasskeyError(PASSKEY_ERR.DOMAIN_RPID_MISMATCH)
  const rp = requested.toLowerCase()
  if (rp === host) return rp
  const opts = { allowPrivateDomains: true }
  const registrable = getDomain(host, opts)
  const ok =
    host.endsWith(`.${rp}`) &&
    !!registrable &&
    (rp === registrable || rp.endsWith(`.${registrable}`)) &&
    getPublicSuffix(rp, opts) !== rp
  if (!ok) throw new PasskeyError(PASSKEY_ERR.DOMAIN_RPID_MISMATCH)
  return rp
}

function checkChallenge(challenge: unknown): string {
  if (typeof challenge !== 'string' || challenge.length < 16 || !unb64url(challenge)) throw new PasskeyError(PASSKEY_ERR.INVALID_CHALLENGE)
  return challenge
}

// ---------------------------------------------------------------- keys

export const ALG = { ES256: -7, EDDSA: -8, RS256: -257 } as const
type Alg = (typeof ALG)[keyof typeof ALG]
const SUPPORTED: number[] = [ALG.ES256, ALG.EDDSA, ALG.RS256]

/** The first algorithm the site lists that KeeStore supports. No list means ES256 or RS256. */
export function chooseAlgorithm(params: unknown): Alg {
  if (params === undefined || (Array.isArray(params) && !params.length)) return ALG.ES256
  if (!Array.isArray(params)) throw new PasskeyError(PASSKEY_ERR.NO_SUPPORTED_ALGORITHMS)
  for (const p of params) {
    const alg = Number(p?.alg)
    if (p?.type === 'public-key' && SUPPORTED.includes(alg)) return alg as Alg
  }
  throw new PasskeyError(PASSKEY_ERR.NO_SUPPORTED_ALGORITHMS)
}

const genParams = (alg: Alg): RsaHashedKeyGenParams | EcKeyGenParams | Algorithm =>
  alg === ALG.ES256
    ? { name: 'ECDSA', namedCurve: 'P-256' }
    : alg === ALG.EDDSA
      ? { name: 'Ed25519' }
      : { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256' }

export interface NewKey {
  alg: Alg
  /** PKCS#8, PEM: how KeePassXC stores it. */
  pem: string
  /** SubjectPublicKeyInfo, DER. */
  spki: Bytes
  /** The public key as COSE, for the attested credential data. */
  cose: Bytes
}

export async function generateKey(alg: Alg): Promise<NewKey> {
  const pair = (await crypto.subtle.generateKey(genParams(alg), true, ['sign', 'verify'])) as CryptoKeyPair
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const b = (s: string | undefined): Bytes => unb64url(s) ?? new Uint8Array()
  const cose =
    alg === ALG.ES256
      ? new Map<number, Cbor>([[1, 2], [3, alg], [-1, 1], [-2, b(jwk.x)], [-3, b(jwk.y)]])
      : alg === ALG.EDDSA
        ? new Map<number, Cbor>([[1, 1], [3, alg], [-1, 6], [-2, b(jwk.x)]])
        : new Map<number, Cbor>([[1, 3], [3, alg], [-1, b(jwk.n)], [-2, b(jwk.e)]])
  return { alg, pem: toPem(pkcs8), spki, cose: cbor(cose) }
}

function toPem(der: Bytes): string {
  const body = btoa(String.fromCharCode(...der)).replace(/.{64}/g, '$&\n').trim()
  return `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`
}

function fromPem(pem: string): Bytes | null {
  const m = /-----BEGIN PRIVATE KEY-----([\s\S]*?)-----END PRIVATE KEY-----/.exec(pem)
  return m ? unb64url(m[1].replace(/\s+/g, '')) : null
}

const has = (der: Bytes, oid: Bytes): boolean => {
  outer: for (let i = 0; i + oid.length <= Math.min(der.length, 64); i++) {
    for (let j = 0; j < oid.length; j++) if (der[i + j] !== oid[j]) continue outer
    return true
  }
  return false
}
const OID_EC = hexBytes('2a8648ce3d0201')
const OID_ED25519 = hexBytes('2b6570')
const OID_RSA = hexBytes('2a864886f70d010101')

/** The algorithm of a stored private key, if WebCrypto can sign with it; null if not. */
export async function keyAlgorithm(pem: string): Promise<Alg | null> {
  try {
    return (await importKey(pem)).alg
  } catch {
    return null
  }
}

/** Reads a stored private key, whichever app made it. */
async function importKey(pem: string): Promise<{ key: CryptoKey; alg: Alg }> {
  const der = fromPem(pem)
  if (!der) throw new PasskeyError(PASSKEY_ERR.UNKNOWN_ERROR)
  const alg: Alg | null = has(der, OID_EC) ? ALG.ES256 : has(der, OID_ED25519) ? ALG.EDDSA : has(der, OID_RSA) ? ALG.RS256 : null
  if (alg === null) throw new PasskeyError(PASSKEY_ERR.UNKNOWN_ERROR)
  const params = alg === ALG.RS256 ? { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } : genParams(alg)
  try {
    return { key: await crypto.subtle.importKey('pkcs8', der, params, false, ['sign']), alg }
  } catch {
    throw new PasskeyError(PASSKEY_ERR.UNKNOWN_ERROR)
  }
}

/** WebCrypto's ECDSA signature (r‖s) in the DER form WebAuthn uses. */
export function ecdsaDer(raw: Bytes): Bytes {
  const int = (b: Bytes): Bytes => {
    let i = 0
    while (i < b.length - 1 && b[i] === 0) i++
    const v = b.slice(i)
    const n = v[0] & 0x80 ? concat(Uint8Array.of(0), v) : v
    return concat(Uint8Array.of(0x02, n.length), n)
  }
  const half = raw.length / 2
  const body = concat(int(raw.slice(0, half)), int(raw.slice(half)))
  return concat(Uint8Array.of(0x30, body.length), body)
}

async function sign(pem: string, data: Bytes): Promise<Bytes> {
  const { key, alg } = await importKey(pem)
  const params = alg === ALG.ES256 ? { name: 'ECDSA', hash: 'SHA-256' } : alg === ALG.EDDSA ? { name: 'Ed25519' } : { name: 'RSASSA-PKCS1-v1_5' }
  const sig = new Uint8Array(await crypto.subtle.sign(params, key, data))
  return alg === ALG.ES256 ? ecdsaDer(sig) : sig
}

// ---------------------------------------------------------------- authenticator data

const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40 } as const

export async function authenticatorData(rpId: string, flags: number, attested?: { credentialId: Bytes; cose: Bytes }): Promise<Bytes> {
  const parts = [await sha256(utf8(rpId)), Uint8Array.of(flags | (attested ? FLAG.AT : 0)), new Uint8Array(4)]
  if (attested) {
    const n = attested.credentialId.length
    parts.push(AAGUID, Uint8Array.of(n >> 8, n & 0xff), attested.credentialId, attested.cose)
  }
  return concat(...parts)
}

/** The page's view of the request, which the signature covers. */
export const clientDataJson = (type: 'webauthn.create' | 'webauthn.get', challenge: string, origin: string): Bytes =>
  utf8(JSON.stringify({ type, challenge, origin, crossOrigin: false }))

const flagOn = (e: Entry, key: string): boolean => fieldText(e, key) !== '0'

// ---------------------------------------------------------------- finding passkeys

/** The passkeys of a relying party in a database, outside the recycle bin and templates, not expired. */
export function passkeyEntries(db: Kdbx, rpId: string): Entry[] {
  const bin = recycleBin(db)
  const templates = templatesGroup(db)
  const rp = rpId.toLowerCase()
  return [...db.getDefaultGroup().allEntries()].filter(
    (e) => hasPasskey(e) && fieldText(e, PK.RELYING_PARTY).toLowerCase() === rp && !isInside(e, bin) && !isInside(e, templates) && !isExpired(e)
  )
}

/** The credential IDs a request lists, keeping those this authenticator could hold. */
function listedIds(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  return list
    .filter((c) => c && c.type === 'public-key' && typeof c.id === 'string' && c.id)
    .filter((c) => !Array.isArray(c.transports) || !c.transports.length || c.transports.some((t: unknown) => t === 'internal' || t === 'usb' || t === 'nfc'))
    .map((c) => c.id as string)
}

/** The ids are compared as bytes: base64url and base64 spell the same id differently. */
const sameId = (a: string, b: string): boolean => {
  const x = unb64url(a)
  const y = unb64url(b)
  return !!x && !!y && x.length === y.length && x.every((v, i) => v === y[i])
}

// ---------------------------------------------------------------- registration

export interface RegisterRequest {
  rpId: string
  rpName: string
  origin: string
  challenge: string
  userId: string
  userName: string
  alg: Alg
  excluded: string[]
  credProps: boolean
}

/** Checks a passkeys-register message. Throws a PasskeyError for the extension. */
export function readRegister(publicKey: Record<string, unknown>, origin: unknown): RegisterRequest {
  const host = effectiveDomain(origin)
  const rp = (publicKey.rp ?? {}) as Record<string, unknown>
  const user = (publicKey.user ?? {}) as Record<string, unknown>
  const rpId = relyingParty(rp.id, host)
  const challenge = checkChallenge(publicKey.challenge)
  const userId = typeof user.id === 'string' ? user.id : ''
  const idBytes = unb64url(userId)
  if (!idBytes || idBytes.length < 1 || idBytes.length > 64) throw new PasskeyError(PASSKEY_ERR.INVALID_USER_ID)
  const ext = (publicKey.extensions ?? {}) as Record<string, unknown>
  return {
    rpId,
    rpName: typeof rp.name === 'string' && rp.name.trim() ? rp.name.trim() : rpId,
    origin: origin as string,
    challenge,
    userId,
    userName: typeof user.name === 'string' ? user.name : typeof user.displayName === 'string' ? user.displayName : '',
    alg: chooseAlgorithm(publicKey.pubKeyCredParams),
    excluded: listedIds(publicKey.excludeCredentials),
    credProps: ext.credProps === true
  }
}

/** Whether a database already holds one of the passkeys the site says this user has. */
export function isExcluded(db: Kdbx, req: RegisterRequest): boolean {
  if (!req.excluded.length) return false
  return passkeyEntries(db, req.rpId).some((e) => req.excluded.some((id) => sameId(id, credentialIdOf(e))))
}

/** Entries a new passkey may be added to: the site's existing passkeys for this user, then its logins. */
export function registerCandidates(db: Kdbx, req: RegisterRequest, logins: Entry[]): Entry[] {
  const same = passkeyEntries(db, req.rpId).filter((e) => fieldText(e, PK.USER_HANDLE) === req.userId)
  return [...same, ...logins.filter((e) => !same.includes(e) && !hasPasskey(e))]
}

export interface RegisterResult {
  entry: Entry
  response: Record<string, unknown>
}

/** Makes the passkey, stores it in `entry` (or a new entry in `group`) and builds the reply. */
export async function register(db: Kdbx, req: RegisterRequest, target: { entry: Entry } | { group: Group }): Promise<RegisterResult> {
  const key = await generateKey(req.alg)
  const credentialId = crypto.getRandomValues(new Uint8Array(32))
  const id = b64url(credentialId)
  const flags = FLAG.UP | FLAG.UV | FLAG.BE | FLAG.BS
  const authData = await authenticatorData(req.rpId, flags, { credentialId, cose: key.cose })
  const attestation = cbor(
    new Map<string, Cbor>([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', authData]
    ])
  )
  const clientData = clientDataJson('webauthn.create', req.challenge, req.origin)

  let entry: Entry
  if ('entry' in target) {
    entry = target.entry
    pushHistory(entry)
    for (const k of [...entry.fields.keys()]) if (isPasskeyField(k)) entry.fields.delete(k)
    entry.times.update()
  } else {
    entry = addEntry(db, target.group)
    entry.icon = PASSKEY_ICON
    entry.fields.set(StdField.Title, withoutReferences(`${req.rpName} (Passkey)`))
    entry.fields.set(StdField.UserName, withoutReferences(req.userName))
    entry.fields.set(StdField.URL, req.origin)
  }
  setPasskeyFields(entry, { relyingParty: req.rpId, username: req.userName, credentialId: id, userHandle: req.userId, privateKey: key.pem })

  const extensions = req.credProps ? { credProps: { rk: true } } : {}
  return {
    entry,
    response: {
      authenticatorAttachment: 'platform',
      id,
      type: 'public-key',
      clientExtensionResults: extensions,
      response: {
        attestationObject: b64url(attestation),
        clientDataJSON: b64url(clientData),
        authenticatorData: b64url(authData),
        publicKey: b64url(key.spki),
        publicKeyAlgorithm: req.alg,
        clientExtensionResults: extensions
      }
    }
  }
}

/** Where a new passkey goes: the group the extension names, else KeePassXC's passkey group. */
export function passkeyGroup(db: Kdbx, path: string): Group {
  const bin = recycleBin(db)
  const names = (path.trim() || PASSKEY_GROUP_NAME).split('/').filter(Boolean)
  let g = db.getDefaultGroup()
  for (const name of names) {
    const found = g.groups.find((c) => c.name === name && c !== bin)
    if (found) {
      g = found
      continue
    }
    g = db.createGroup(g, name)
    if (!path.trim()) g.icon = PASSKEY_ICON
  }
  return g
}

// ---------------------------------------------------------------- sign-in

export interface GetRequest {
  rpId: string
  origin: string
  challenge: string
  /** The credentials the site accepts; empty means any of this site's. */
  allowed: string[]
  /** The site listed credentials, none of which this authenticator could hold. */
  noneUsable: boolean
}

export function readGet(publicKey: Record<string, unknown>, origin: unknown): GetRequest {
  const host = effectiveDomain(origin)
  const rpId = relyingParty(publicKey.rpId, host)
  const challenge = checkChallenge(publicKey.challenge)
  const listed = Array.isArray(publicKey.allowCredentials) ? publicKey.allowCredentials : []
  const allowed = listedIds(listed)
  return { rpId, origin: origin as string, challenge, allowed, noneUsable: listed.length > 0 && !allowed.length }
}

/** The passkeys a sign-in may use. */
export function getCandidates(db: Kdbx, req: GetRequest): Entry[] {
  if (req.noneUsable) return []
  const all = passkeyEntries(db, req.rpId)
  if (req.allowed.length) return all.filter((e) => req.allowed.some((id) => sameId(id, credentialIdOf(e))))
  // Discoverable credentials: the site will find the user from the user handle.
  return all.filter((e) => e.fields.has(PK.USER_HANDLE))
}

/** Signs the site's challenge with an entry's passkey. */
export async function assert(e: Entry, req: GetRequest): Promise<Record<string, unknown>> {
  const flags = FLAG.UP | FLAG.UV | (flagOn(e, PK.FLAG_BE) ? FLAG.BE : 0) | (flagOn(e, PK.FLAG_BS) ? FLAG.BS : 0)
  const authData = await authenticatorData(req.rpId, flags)
  const clientData = clientDataJson('webauthn.get', req.challenge, req.origin)
  const signature = await sign(fieldText(e, PK.PRIVATE_KEY), concat(authData, await sha256(clientData)))
  const userHandle = fieldText(e, PK.USER_HANDLE)
  return {
    authenticatorAttachment: 'platform',
    id: credentialIdOf(e),
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      authenticatorData: b64url(authData),
      clientDataJSON: b64url(clientData),
      signature: b64url(signature),
      userHandle: userHandle || null,
      clientExtensionResults: {}
    }
  }
}
