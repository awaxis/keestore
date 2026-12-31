/**
 * .passkey files (CR-067): one passkey in a JSON object, as KeePassXC exports and imports them, so a passkey goes
 * between the two apps, or between databases. The file holds the private key: it is read and written by the vault
 * engine for the main process only, never in a window.
 */
import { parse } from 'tldts'
import { ProtectedValue } from 'kdbxweb'
import { PASSKEY_FILE_MAX, type PasskeyFileProblem } from '../../../shared/engine'
import { addEntry, fieldText, StdField, type Entry, type Group, type Kdbx } from './database'
import { urlWithoutReferences, withoutReferences } from './fieldRefs'
import { pushHistory } from './itemData'
import { keyAlgorithm, PASSKEY_ICON, setPasskeyFields, storedPasskey, unb64url, type StoredPasskey } from './passkey'

/** The keys of the file, in KeePassXC's order. Each one must be there, even empty. */
const KEYS = ['relyingParty', 'url', 'username', 'credentialId', 'userHandle', 'privateKey'] as const

/** The names KeePassHelper gives the same values, in the text it asks the user to keep (CR-087). It has no URL. */
const HELPER_KEYS = { relyingParty: 'RELYING_PARTY', username: 'USERNAME', credentialId: 'CREDENTIAL_ID', userHandle: 'USER_HANDLE', privateKey: 'PRIVATE_KEY_PEM' } as const

/** KeePassHelper's passkey with KeePassXC's names; anything else as it is. */
function fromHelper(o: Record<string, unknown>): Record<string, unknown> {
  if (!(HELPER_KEYS.privateKey in o) || KEYS.some((k) => k in o)) return o
  const flags = Array.isArray(o.FLAGS) ? o.FLAGS : []
  return {
    url: '',
    ...Object.fromEntries(Object.entries(HELPER_KEYS).map(([to, from]) => [to, o[from]])),
    backup: { eligible: flags.includes('BE'), state: flags.includes('BE') && flags.includes('BS') }
  }
}

export class PasskeyFileError extends Error {
  constructor(readonly problem: Exclude<PasskeyFileProblem, 'too-big' | 'unreadable'>) {
    super(`Not a usable .passkey file: ${problem}`)
  }
}

/** A passkey read from a file, with the URL it names. */
export interface PasskeyFile extends StoredPasskey {
  url: string
  /** KeePassHelper's own text, kept in a field where that extension finds it. */
  helperText?: string
}

/** A relying party is a domain name (or localhost), as browsers allow: no IP address, no scheme, no port. */
function isDomain(rp: string): boolean {
  if (!/^[a-z0-9.-]+$/.test(rp) || rp.startsWith('.') || rp.endsWith('.') || rp.includes('..')) return false
  if (rp === 'localhost' || rp.endsWith('.localhost')) return true
  const p = parse(rp, { allowPrivateDomains: true })
  return !p.isIp && !!p.domain
}

/** Reads and checks a .passkey file: the JSON, each key, the relying party, the ids and a private key that can sign. */
export async function readPasskeyFile(data: ArrayBuffer): Promise<PasskeyFile> {
  if (data.byteLength > PASSKEY_FILE_MAX) throw new PasskeyFileError('not-json')
  let json: unknown
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^\uFEFF/, '').trim()
    json = JSON.parse(text)
  } catch {
    throw new PasskeyFileError('not-json')
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new PasskeyFileError('not-json')
  const o = fromHelper(json as Record<string, unknown>)
  const backup = o.backup as PasskeyFile['backup']
  const helper = HELPER_KEYS.privateKey in json
  if (KEYS.some((k) => typeof o[k] !== 'string')) throw new PasskeyFileError('missing')
  const get = (k: (typeof KEYS)[number]): string => (o[k] as string).trim()
  const relyingParty = get('relyingParty').toLowerCase()
  if (!isDomain(relyingParty)) throw new PasskeyFileError('relying-party')
  const credentialId = get('credentialId')
  if (!unb64url(credentialId)?.length) throw new PasskeyFileError('credential-id')
  const userHandle = get('userHandle')
  if (userHandle && !unb64url(userHandle)?.length) throw new PasskeyFileError('user-handle')
  const privateKey = get('privateKey')
  if (!privateKey.startsWith('-----BEGIN PRIVATE KEY-----') || !privateKey.endsWith('-----END PRIVATE KEY-----') || !(await keyAlgorithm(privateKey))) {
    throw new PasskeyFileError('key')
  }
  return { relyingParty, url: get('url'), username: get('username'), credentialId, userHandle, privateKey, ...(helper && backup ? { backup, helperText: text } : {}) }
}

/** An entry's passkey as a .passkey file, with the entry's URL; null if it has none. */
export function writePasskeyFile(e: Entry): string | null {
  const p = storedPasskey(e)
  if (!p) return null
  const file: Record<(typeof KEYS)[number], string> = {
    relyingParty: p.relyingParty,
    url: e.fields.get(StdField.URL)?.toString() ?? '',
    username: p.username,
    credentialId: p.credentialId,
    userHandle: p.userHandle,
    privateKey: p.privateKey
  }
  return JSON.stringify(file, null, 4) + '\n'
}

/** The name an exported file is offered with: `<relying party>-<user name>.passkey`, without characters systems refuse. */
export function passkeyFileName(e: Entry): string {
  const p = storedPasskey(e)
  const base = [p?.relyingParty, p?.username].filter(Boolean).join('-') || 'passkey'
  // eslint-disable-next-line no-control-regex
  return `${base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120)}.passkey`
}

/** The field in which KeePassHelper looks for its passkeys: KeeStore gives it the fields named "KPH: …". */
export const HELPER_FIELD = 'KPH: PASSKEY_STORAGE'

/**
 * Keeps KeePassHelper's text in a protected field, so a passkey it made also works with it. The same passkey's
 * is replaced; another one's stays, and this one takes the next name (the extension reads them all).
 */
function keepHelperText(entry: Entry, p: PasskeyFile): void {
  if (!p.helperText) return
  const free = (name: string): boolean => !entry.fields.has(name) || fieldText(entry, name).includes(`"${p.credentialId}"`)
  let name = HELPER_FIELD
  for (let n = 2; !free(name); n++) name = `${HELPER_FIELD} ${n}`
  // JSON: the escaped brace reads the same, without making a reference (CR-068).
  entry.fields.set(name, ProtectedValue.fromString(p.helperText.replace(/\{(?=REF:)/gi, '\\u007b')))
}

/** A new entry for a passkey read from a file, in `group`: titled after the relying party, with its user name and URL. */
export function addPasskeyEntry(db: Kdbx, group: Group, p: PasskeyFile): Entry {
  const entry = addEntry(db, group)
  entry.icon = PASSKEY_ICON
  // Text from a file: never a reference to another entry (CR-068).
  entry.fields.set(StdField.Title, withoutReferences(p.relyingParty))
  entry.fields.set(StdField.UserName, withoutReferences(p.username))
  entry.fields.set(StdField.URL, urlWithoutReferences(p.url || `https://${p.relyingParty}`))
  setPasskeyFields(entry, p)
  keepHelperText(entry, p)
  return entry
}

/** Puts a passkey read from a file on an existing entry, replacing the one it had; the entry keeps a version before. */
export function putPasskey(entry: Entry, p: PasskeyFile): void {
  pushHistory(entry)
  setPasskeyFields(entry, p)
  keepHelperText(entry, p)
  entry.times.update()
}
