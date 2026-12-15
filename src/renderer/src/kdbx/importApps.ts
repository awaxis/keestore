/**
 * Imports from other password managers' own exports (CR-064): 1Password (.1pux, .opvault), Bitwarden (.json,
 * password protected or not) and Proton Pass (.zip, .json). Each item becomes an entry; vaults and folders become
 * groups; what has no place in KeePass becomes a custom field (protected when the app hides it), so nothing is lost.
 */
import type { ImportKind } from '@shared/engine'
import type { Kdbx } from './database'
import { bitwardenDecrypt, bitwardenKeys, fromBase64, opdata01, opdataKeys, opvaultItemKeys, opvaultKeys, toBase64Url, WrongPasswordError, type BitwardenKdf, type KeyPair } from './importCrypto'
import { emptyEntry, FieldNames, giveTitle, pkcs8Pem, type ImportedEntry } from './importEntry'
import { isKdb, KeePassRefused, readKdb, readKdbx, readKeePass1Xml, readKeePass2Xml, xmlRoot, type ImportedGroup } from './importKeePass'
import { newSettings, writeSettings } from './ssh'
import { isZip, readZip, ZipError } from './zip'

/** Why an export can't be read. */
export type ImportRefusal = 'account-encrypted' | 'pgp' | 'twofish' | 'not-format' | 'damaged'

export class ImportRefused extends Error {
  constructor(
    readonly reason: ImportRefusal,
    detail = ''
  ) {
    super(detail || reason)
  }
}

/** The export is encrypted and no password was given. */
export class NeedsPasswordError extends Error {}

export { WrongPasswordError }

/** What an app's export holds, read. */
export interface AppImport {
  entries: ImportedEntry[]
  /** Items by kind ("Login", "Secure Note"…). */
  kinds: Record<string, number>
  /** Items left out: archived, or in the trash. */
  left: { archived: number; deleted: number }
  /** What couldn't come along. */
  lost: { attachments: number; passkeys: number }
  /** The export was encrypted: no passwords in clear on the disk. */
  encrypted: boolean
  /** Groups to make even when empty, with their icons (KeePass 1.x). */
  groups?: ImportedGroup[]
  /** A KeePass 2.x file, read as a database: copied whole rather than as `entries` (CR-065). */
  kdbx?: Kdbx
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '')
const text = (data: ArrayBuffer | undefined): string => (data ? new TextDecoder().decode(data) : '')
const parseJson = (source: string): Json => {
  try {
    return obj(JSON.parse(source))
  } catch {
    throw new ImportRefused('not-format')
  }
}
/** Seconds since 1970 (or an ISO date) as a date. */
const dateOf = (v: unknown): Date | null => {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v < 1e11 ? v * 1000 : v)
  if (typeof v === 'string' && v) {
    const t = Date.parse(v)
    return Number.isNaN(t) ? null : new Date(t)
  }
  return null
}
/** "phoneNumber" → "Phone Number". */
const words = (key: string): string => key.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).trim()

function result(): AppImport {
  return { entries: [], kinds: {}, left: { archived: 0, deleted: 0 }, lost: { attachments: 0, passkeys: 0 }, encrypted: false }
}
const count = (r: AppImport, kind: string): void => void (r.kinds[kind] = (r.kinds[kind] ?? 0) + 1)

/** An SSH private key as the entry's key file, with KeeAgent settings: offered to the agent, not added at open (CR-008). */
function addSshKey(e: ImportedEntry, names: FieldNames, privateKey: string, label: string): void {
  if (!privateKey.trim()) return
  names.attach(`${label || 'id'}.key`, new TextEncoder().encode(privateKey.endsWith('\n') ? privateKey : `${privateKey}\n`).buffer as ArrayBuffer)
  const file = e.attachments[e.attachments.length - 1].name
  e.attachments = writeSettings(e.attachments, { ...newSettings(file), addAtOpen: false, removeAtClose: false })
}

// ---------------------------------------------------------------- 1Password

/** 1Password's categories. Logins and passwords are plain entries; the others are tagged with their kind. */
const CATEGORIES: Record<string, string> = {
  '001': 'Login',
  '002': 'Credit Card',
  '003': 'Secure Note',
  '004': 'Identity',
  '005': 'Password',
  '006': 'Document',
  '100': 'Software License',
  '101': 'Bank Account',
  '102': 'Database',
  '103': 'Driver License',
  '104': 'Outdoor License',
  '105': 'Membership',
  '106': 'Passport',
  '107': 'Reward Program',
  '108': 'Social Security Number',
  '109': 'Wireless Router',
  '110': 'Server',
  '111': 'Email Account',
  '112': 'API Credential',
  '113': 'Medical Record',
  '114': 'SSH Key',
  '115': 'Crypto Wallet'
}
const PLAIN = new Set(['Login', 'Password'])

/** A section field's value, in the form 1Password 8 (.1pux) or 1Password 7 (.opvault) keeps it. */
function fieldValue(kind: string, v: unknown): { text: string; secret?: boolean; totp?: boolean; file?: Json; ssh?: string } {
  const value = obj(v)
  switch (kind) {
    case 'concealed':
    case 'creditCardNumber':
    case 'ccnum':
      return { text: str(v), secret: true }
    case 'totp':
      return { text: str(v), totp: true }
    case 'email':
      return { text: typeof v === 'string' ? v : str(value.email_address) }
    case 'date':
      return { text: typeof v === 'number' ? new Date(v * 1000).toISOString().slice(0, 10) : str(v) }
    case 'monthYear': {
      const n = Number(v)
      return { text: Number.isInteger(n) && n > 99999 ? `${String(n % 100).padStart(2, '0')}/${Math.floor(n / 100)}` : str(v) }
    }
    case 'address':
      return { text: ['street', 'city', 'state', 'zip', 'country'].map((k) => str(value[k])).filter(Boolean).join(', ') }
    case 'sshKey':
      return { text: '', ssh: str(value.privateKey) }
    case 'file':
      return { text: '', file: value }
    default:
      return { text: typeof v === 'object' && v !== null ? JSON.stringify(v) : str(v) }
  }
}

interface OnePasswordItem {
  category: string
  overview: Json
  details: Json
  created: unknown
  updated: unknown
  path: string[]
}

/** One 1Password item as an entry. `file(id)`: an attached document's bytes, if the export has them. */
function onePasswordEntry(r: AppImport, item: OnePasswordItem, file: (id: string) => ArrayBuffer | undefined): void {
  const kind = CATEGORIES[item.category] ?? 'Other'
  count(r, kind)
  const e = emptyEntry()
  const names = new FieldNames(e)
  const { overview, details } = item
  e.path = item.path
  e.title = str(overview.title)
  e.tags = [...arr(overview.tags).map(str).filter(Boolean), ...(PLAIN.has(kind) ? [] : [kind])]
  e.created = dateOf(item.created)
  e.modified = dateOf(item.updated)
  e.notes = str(details.notesPlain)
  e.password = str(details.password)
  // Login fields: the user name and password by their designation; the others as fields.
  for (const f of arr(details.loginFields ?? details.fields).map(obj)) {
    const value = str(f.value)
    const designation = str(f.designation)
    if (designation === 'username' && !e.username) e.username = value
    else if (designation === 'password' && !e.password) e.password = value
    else if (value) names.add(str(f.name) || str(f.title) || str(f.id), value, str(f.fieldType ?? f.type) === 'P')
  }
  names.urls([...arr(overview.urls ?? overview.URLs).map((u) => str(obj(u).url ?? obj(u).u)), str(overview.url)])
  const attach = (meta: Json): void => {
    const data = file(str(meta.documentId ?? meta.document_id))
    if (data) names.attach(str(meta.fileName) || 'document', data)
    else r.lost.attachments++
  }
  if (details.documentAttributes) attach(obj(details.documentAttributes))
  for (const section of arr(details.sections).map(obj)) {
    for (const f of arr(section.fields).map(obj)) {
      // 1Password 8: { title, value: { kind: value } }; 1Password 7: { t, k, v, n }.
      const inner = obj(f.value)
      const [kind8] = Object.keys(inner)
      const kind = f.k !== undefined ? str(f.k) : (kind8 ?? 'string')
      const raw = f.k !== undefined ? f.v : inner[kind8]
      const name = str(f.title ?? f.t) || str(f.id ?? f.n)
      const v = fieldValue(kind, raw)
      if (v.file) attach(v.file)
      else if (v.ssh) addSshKey(e, names, v.ssh, e.title)
      else if (v.totp || (/^TOTP_/.test(str(f.n)) && /^otpauth:/i.test(v.text))) names.totp(v.text)
      else names.add(name, v.text, !!v.secret)
    }
  }
  r.entries.push(e)
}

/** A 1Password 8 export: a ZIP with export.data (JSON) and the documents in files/. */
export async function read1pux(data: ArrayBuffer): Promise<AppImport> {
  const files = await unzip(data)
  const exported = files.get('export.data')
  if (!exported) throw new ImportRefused('not-format')
  const json = parseJson(text(exported))
  const documents = new Map<string, ArrayBuffer>()
  for (const [name, bytes] of files) if (name.startsWith('files/')) documents.set(name.slice(6).split('__')[0], bytes)
  const r = result()
  const accounts = arr(json.accounts).map(obj)
  for (const account of accounts) {
    for (const vault of arr(account.vaults).map(obj)) {
      const vaultName = str(obj(vault.attrs).name) || 'Vault'
      const path = accounts.length > 1 ? [str(obj(account.attrs).accountName) || str(obj(account.attrs).name) || 'Account', vaultName] : [vaultName]
      for (const item of arr(vault.items).map(obj)) {
        if (item.state === 'archived') r.left.archived++
        else if (item.trashed === true || item.state === 'deleted') r.left.deleted++
        else onePasswordEntry(r, { category: str(item.categoryUuid), overview: obj(item.overview), details: obj(item.details), created: item.createdAt, updated: item.updatedAt, path }, (id) => documents.get(id))
      }
    }
  }
  return r
}

/** The JSON in a 1Password 7 vault file: `var profile={…};`, `loadFolders({…});`, `ld({…});`. */
function vaultJson(data: ArrayBuffer | undefined): Json {
  const source = text(data)
  const start = source.indexOf('{')
  const end = source.lastIndexOf('}')
  if (start < 0 || end < start) throw new ImportRefused('not-format')
  return parseJson(source.slice(start, end + 1))
}

/** A 1Password 7 vault (.opvault folder): its files by name (profile.js, folders.js, band_*.js), and its password. */
export async function readOpvault(files: Map<string, ArrayBuffer>, password: string | null): Promise<AppImport> {
  if (!files.has('profile.js')) throw new ImportRefused('not-format')
  if (password === null) throw new NeedsPasswordError()
  const profile = vaultJson(files.get('profile.js'))
  const keys = await opvaultKeys(password, fromBase64(str(profile.salt)), Number(profile.iterations))
  const master = await opdataKeys(fromBase64(str(profile.masterKey)), keys)
  const overview = await opdataKeys(fromBase64(str(profile.overviewKey)), keys)
  const json = async (b64: unknown, k: KeyPair): Promise<Json> => parseJson(new TextDecoder().decode(await opdata01(fromBase64(str(b64)), k)))

  const folders = new Map<string, { name: string; parent: string }>()
  if (files.has('folders.js')) {
    for (const [id, f] of Object.entries(vaultJson(files.get('folders.js'))).map(([k, v]) => [k, obj(v)] as const)) {
      if (f.trashed === true) continue
      folders.set(id, { name: str((await json(f.overview, overview)).title) || 'Folder', parent: str(f.parent) })
    }
  }
  const pathOf = (id: string): string[] => {
    const path: string[] = []
    for (let f = folders.get(id), depth = 0; f && depth < 50; f = folders.get(f.parent), depth++) path.unshift(f.name)
    return path
  }

  const r = result()
  r.encrypted = true
  const attachments = new Map<string, number>()
  for (const name of files.keys()) {
    const m = /^([0-9A-F]{32})_[0-9A-F]{32}\.attachment$/i.exec(name)
    if (m) attachments.set(m[1].toUpperCase(), (attachments.get(m[1].toUpperCase()) ?? 0) + 1)
  }
  for (const [name, data] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    if (!/^band_[0-9A-F]\.js$/i.test(name)) continue
    for (const [id, raw] of Object.entries(vaultJson(data))) {
      const item = obj(raw)
      // Category 099: a deleted item's tombstone.
      if (str(item.category) === '099') continue
      if (item.trashed === true) {
        r.left.deleted++
        continue
      }
      const itemKeys = await opvaultItemKeys(fromBase64(str(item.k)), master)
      onePasswordEntry(r, { category: str(item.category), overview: await json(item.o, overview), details: await json(item.d, itemKeys), created: item.created, updated: item.updated, path: pathOf(str(item.folder)) }, () => undefined)
      // Their files are kept in another encrypted form: not imported.
      r.lost.attachments += attachments.get(id.toUpperCase()) ?? 0
    }
  }
  return r
}

// ---------------------------------------------------------------- Bitwarden

const BITWARDEN_KINDS: Record<number, string> = { 1: 'Login', 2: 'Secure Note', 3: 'Card', 4: 'Identity', 5: 'SSH Key' }
const IDENTITY_FIELDS: [string, string, boolean?][] = [
  ['title', 'Title (person)'],
  ['firstName', 'First Name'],
  ['middleName', 'Middle Name'],
  ['lastName', 'Last Name'],
  ['company', 'Company'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['address1', 'Address 1'],
  ['address2', 'Address 2'],
  ['address3', 'Address 3'],
  ['city', 'City'],
  ['state', 'State'],
  ['postalCode', 'Postal Code'],
  ['country', 'Country'],
  ['ssn', 'Social Security Number', true],
  ['passportNumber', 'Passport Number', true],
  ['licenseNumber', 'License Number', true]
]

/** A Bitwarden credential ID: a GUID, or "b64." and base64url. KeePassXC keeps base64url. */
function credentialId(id: string): string {
  if (id.startsWith('b64.')) return id.slice(4)
  const hex = id.replace(/-/g, '')
  if (!/^[0-9a-f]{32}$/i.test(hex)) return id
  return toBase64Url(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)))
}

function bitwardenEntry(r: AppImport, item: Json, path: string[]): void {
  const type = Number(item.type)
  const kind = BITWARDEN_KINDS[type] ?? 'Other'
  count(r, kind)
  const e = emptyEntry()
  const names = new FieldNames(e)
  e.path = path
  e.title = str(item.name)
  e.notes = str(item.notes)
  e.created = dateOf(item.creationDate)
  e.modified = dateOf(item.revisionDate)
  if (type !== 1) e.tags = [kind]
  const login = obj(item.login)
  e.username = str(login.username)
  e.password = str(login.password)
  names.urls(arr(login.uris).map((u) => str(obj(u).uri)))
  for (const p of arr(login.fido2Credentials).map(obj)) {
    const key = str(p.keyValue)
    if (!key || e.fields.some((f) => f.key.startsWith('KPEX_PASSKEY_'))) {
      r.lost.passkeys++
      continue
    }
    names.passkey({ rpId: str(p.rpId), username: str(p.userName), credentialId: credentialId(str(p.credentialId)), userHandle: str(p.userHandle), privateKeyPem: pkcs8Pem(fromBase64(key)) })
  }
  const card = obj(item.card)
  names.add('Cardholder Name', str(card.cardholderName))
  names.add('Brand', str(card.brand))
  names.add('Card Number', str(card.number), true)
  if (card.expMonth || card.expYear) names.add('Expiration', [str(card.expMonth).padStart(2, '0'), str(card.expYear)].filter(Boolean).join('/'))
  names.add('Security Code', str(card.code), true)
  const identity = obj(item.identity)
  for (const [key, label, secret] of IDENTITY_FIELDS) names.add(label, str(identity[key]), !!secret)
  if (identity.username && !e.username) e.username = str(identity.username)
  const ssh = obj(item.sshKey)
  if (ssh.privateKey) {
    addSshKey(e, names, str(ssh.privateKey), e.title)
    names.add('Public Key', str(ssh.publicKey))
    names.add('Fingerprint', str(ssh.keyFingerprint))
  }
  for (const f of arr(item.fields).map(obj)) {
    // 3: a linked field, pointing at another field of the item: nothing of its own.
    if (Number(f.type) === 3) continue
    names.add(str(f.name), str(f.value), Number(f.type) === 1)
  }
  names.totp(str(login.totp))
  r.entries.push(e)
}

/** A Bitwarden JSON export; a password-protected one needs `password`. */
export async function readBitwarden(data: ArrayBuffer, password: string | null): Promise<AppImport> {
  let json = parseJson(text(data))
  const encrypted = json.encrypted === true
  if (encrypted) {
    if (json.passwordProtected !== true) throw new ImportRefused('account-encrypted')
    if (password === null) throw new NeedsPasswordError()
    const keys = await bitwardenKeys(password, json as unknown as BitwardenKdf)
    await bitwardenDecrypt(str(json.encKeyValidation_DO_NOT_EDIT), keys)
    json = parseJson(await bitwardenDecrypt(str(json.data), keys))
  }
  if (!Array.isArray(json.items)) throw new ImportRefused('not-format')
  const folders = new Map(arr(json.folders).map((f) => [str(obj(f).id), str(obj(f).name)]))
  const collections = new Map(arr(json.collections).map((c) => [str(obj(c).id), str(obj(c).name)]))
  const r = result()
  r.encrypted = encrypted
  for (const item of arr(json.items).map(obj)) {
    if (item.deletedDate) {
      r.left.deleted++
      continue
    }
    // Bitwarden nests folders by naming them "Parent/Child".
    const place = folders.get(str(item.folderId)) ?? collections.get(str(arr(item.collectionIds)[0])) ?? ''
    bitwardenEntry(r, item, place.split('/').map((p) => p.trim()).filter(Boolean))
  }
  return r
}

// ---------------------------------------------------------------- Proton Pass

const PROTON_KINDS: Record<string, string> = { login: 'Login', note: 'Note', alias: 'Alias', creditCard: 'Credit Card', identity: 'Identity', wifi: 'Wi-Fi', sshKey: 'SSH Key', custom: 'Custom' }

function protonEntry(r: AppImport, item: Json, path: string[]): void {
  const data = obj(item.data)
  const type = str(data.type)
  const kind = PROTON_KINDS[type] ?? words(type || 'Other')
  count(r, kind)
  const e = emptyEntry()
  const names = new FieldNames(e)
  const meta = obj(data.metadata)
  const content = obj(data.content)
  e.path = path
  e.title = str(meta.name)
  e.notes = str(meta.note)
  e.created = dateOf(item.createTime)
  e.modified = dateOf(item.modifyTime)
  if (type !== 'login') e.tags = [kind]
  switch (type) {
    case 'login': {
      const email = str(content.itemEmail)
      e.username = str(content.itemUsername) || str(content.username) || email
      if (email && e.username !== email) names.add('Email', email)
      e.password = str(content.password)
      names.urls(arr(content.urls).map(str))
      // Proton keeps passkeys in a form of its own.
      r.lost.passkeys += arr(content.passkeys).length
      break
    }
    case 'alias':
      e.username = str(item.aliasEmail)
      break
    case 'creditCard':
      names.add('Cardholder Name', str(content.cardholderName))
      names.add('Card Number', str(content.number), true)
      names.add('Expiration', str(content.expirationDate))
      names.add('Security Code', str(content.verificationNumber), true)
      names.add('PIN', str(content.pin), true)
      break
    case 'wifi':
      names.add('SSID', str(content.ssid))
      e.password = str(content.password)
      names.add('Security', str(content.security))
      break
    case 'sshKey':
      addSshKey(e, names, str(content.privateKey), e.title)
      names.add('Public Key', str(content.publicKey))
      break
    default:
      for (const [key, value] of Object.entries(content)) if (typeof value === 'string' || typeof value === 'number') names.add(words(key), str(value))
  }
  for (const f of arr(data.extraFields).map(obj)) {
    const fieldData = obj(f.data)
    if (f.type === 'totp') names.totp(str(fieldData.totpUri))
    else names.add(str(f.fieldName), str(fieldData.content), f.type === 'hidden')
  }
  names.totp(str(content.totpUri))
  r.entries.push(e)
}

/** A Proton Pass export: a ZIP with data.json, or data.json itself. A PGP-encrypted one is refused. */
export async function readProton(data: ArrayBuffer): Promise<AppImport> {
  let source: string
  if (isZip(data)) {
    const files = await unzip(data, (name) => name.endsWith('data.json') || name.endsWith('.pgp'))
    if ([...files.keys()].some((n) => n.endsWith('.pgp'))) throw new ImportRefused('pgp')
    const found = [...files].find(([n]) => n.endsWith('data.json'))
    if (!found) throw new ImportRefused('not-format')
    source = text(found[1])
  } else {
    source = text(data)
    if (source.trimStart().startsWith('-----BEGIN PGP')) throw new ImportRefused('pgp')
  }
  const json = parseJson(source)
  if (json.encrypted === true) throw new ImportRefused('pgp')
  if (!json.vaults || typeof json.vaults !== 'object') throw new ImportRefused('not-format')
  const r = result()
  for (const vault of Object.values(obj(json.vaults)).map(obj)) {
    const path = [str(vault.name) || 'Vault']
    for (const item of arr(vault.items).map(obj)) {
      // State 2: in the trash.
      if (Number(item.state) === 2) r.left.deleted++
      else protonEntry(r, item, path)
    }
  }
  return r
}

// ---------------------------------------------------------------- all

async function unzip(data: ArrayBuffer, wanted?: (name: string) => boolean): Promise<Map<string, ArrayBuffer>> {
  try {
    return await readZip(data, wanted)
  } catch (err) {
    if (err instanceof ZipError) throw new ImportRefused('damaged', err.message)
    throw err
  }
}

/** A KeePass file (CR-065): KeePass 1.x as entries and groups, KeePass 2.x as a database. */
async function readKeePass(kind: 'keepass-xml' | 'kdb' | 'kdbx', data: ArrayBuffer, password: string | null, keyFile: ArrayBuffer | null): Promise<AppImport> {
  const r = result()
  try {
    if (kind === 'keepass-xml') {
      const source = text(data)
      const root = xmlRoot(source)
      if (root === 'KeePassFile') r.kdbx = await readKeePass2Xml(source)
      else if (root === 'pwlist') {
        const read = readKeePass1Xml(source)
        r.entries = read.entries
        r.groups = read.groups
      } else throw new ImportRefused('not-format')
      return r
    }
    if (kind === 'kdb' && !isKdb(data)) throw new ImportRefused('not-format')
    if (password === null && !keyFile) throw new NeedsPasswordError()
    r.encrypted = true
    if (kind === 'kdbx') r.kdbx = await readKdbx(data, password, keyFile)
    else {
      const read = await readKdb(data, password, keyFile)
      r.entries = read.entries
      r.groups = read.groups
    }
    return r
  } catch (err) {
    if (err instanceof KeePassRefused) throw new ImportRefused(err.reason)
    throw err
  }
}

/**
 * Reads an app's export (not CSV) of the files loaded; `noTitle` for entries with nothing to name them by. `keyFile`:
 * a KeePass database's key file.
 */
export async function readApp(kind: Exclude<ImportKind, 'csv'>, files: { name: string; data: ArrayBuffer }[], password: string | null, noTitle: string, keyFile: ArrayBuffer | null = null): Promise<AppImport> {
  const first = files[0]?.data ?? new ArrayBuffer(0)
  let r: AppImport
  switch (kind) {
    case 'keepass-xml':
    case 'kdb':
    case 'kdbx':
      r = await readKeePass(kind, first, password, keyFile)
      break
    case '1pux':
      r = await read1pux(first)
      break
    case 'opvault':
      r = await readOpvault(new Map(files.map((f) => [f.name, f.data])), password)
      break
    case 'bitwarden':
      r = await readBitwarden(first, password)
      break
    case 'proton':
      r = await readProton(first)
      break
  }
  for (const e of r.entries) giveTitle(e, noTitle)
  return r
}
