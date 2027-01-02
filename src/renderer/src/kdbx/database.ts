import * as kdbxweb from 'kdbxweb'
import { argon2d, argon2id } from 'hash-wasm'
import type { GeneratorPreset } from '../../../shared/api'
import type { CipherName, CustomField, DatabaseSettings, EntryDraft, GroupDraft, KdfName, WindowAssociation } from '../../../shared/engine'
import { t } from '../../../shared/i18n'
import { browserOptions, collectAccess, combineAccess, setBrowserOptions } from './browserAccess'
import { customDataRead, customDataWriting, customDataWritten, mergeWithCustomData } from './customData'
import { hasMoreThanDisk, keepDiskVersions } from './diskDiff'
import { carryHistory, itemsBefore, pushHistory, settleItems } from './itemData'
import { notesMonospace, setNotesMonospace } from './notes'
import { groupShareExcludeOf, setGroupShareExclude, setShareExclude, shareExcludeOf } from './shareExclude'
import { parseTotp, readTotp, type Totp } from './totp'
import { isBareStart, isUrlField, storedFields } from './urls'

export type Kdbx = kdbxweb.Kdbx
export type Group = kdbxweb.KdbxGroup
export type Entry = kdbxweb.KdbxEntry

export const isGroup = (item: Entry | Group): item is Group => item instanceof kdbxweb.KdbxGroup

/**
 * kdbxweb drops a window association without a sequence when it reads a file. They are valid: in that
 * window, the entry's own sequence is typed. A window is enough here (CR-030),
 * so that saving keeps them.
 */
;(kdbxweb.KdbxEntry.prototype as unknown as { readAutoTypeItem(this: Entry, node: Element): void }).readAutoTypeItem = function (node) {
  let window = ''
  let keystrokeSequence = ''
  for (const child of Array.from(node.childNodes) as Element[]) {
    if (child.tagName === 'Window') window = child.textContent ?? ''
    else if (child.tagName === 'KeystrokeSequence') keystrokeSequence = child.textContent ?? ''
  }
  if (window) this.autoType.items.push({ window, keystrokeSequence })
}

/** The file changed elsewhere, and so did its master key: it can't be read to merge it. */
export class OtherMasterKeyError extends Error {}

let cryptoReady = false

/** kdbxweb ships without Argon2; plug in the WebAssembly implementation from hash-wasm. */
export function initCrypto(): void {
  if (cryptoReady) return
  kdbxweb.CryptoEngine.setArgon2Impl(async (password, salt, memory, iterations, length, parallelism, type, version) => {
    if (version !== 0x13) throw new Error(t('error.argonVersion'))
    const fn = type === kdbxweb.CryptoEngine.Argon2TypeArgon2id ? argon2id : argon2d
    const hash = await fn({
      password: new Uint8Array(password),
      salt: new Uint8Array(salt),
      memorySize: memory, // kdbxweb already passes KiB
      iterations,
      parallelism,
      hashLength: length,
      outputType: 'binary'
    })
    return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength) as ArrayBuffer
  })
  cryptoReady = true
}

export function makeCredentials(password: string, keyFile?: ArrayBuffer | null): kdbxweb.KdbxCredentials {
  return new kdbxweb.Credentials(password ? kdbxweb.ProtectedValue.fromString(password) : null, keyFile ?? null)
}

/** What unlocks a database, without the password itself: the hashes of the password and of the key file. */
export function exportKey(from: Kdbx | kdbxweb.KdbxCredentials): ArrayBuffer {
  const c = 'credentials' in from ? from.credentials : from
  const parts = [c.passwordHash, c.keyFileHash].map((h) => h?.getBinary() ?? null)
  const out = new Uint8Array(parts.reduce((n, p) => n + 3 + (p?.length ?? 0), 0))
  let i = 0
  for (const p of parts) {
    out.set([p ? 1 : 0, (p?.length ?? 0) >> 8, (p?.length ?? 0) & 255], i)
    if (p) out.set(p, i + 3)
    i += 3 + (p?.length ?? 0)
    p?.fill(0)
  }
  return out.buffer
}

/** Credentials from exportKey's bytes, which are erased. */
export function importKey(key: ArrayBuffer): kdbxweb.KdbxCredentials {
  const bytes = new Uint8Array(key)
  const credentials = makeCredentials('')
  let i = 0
  const read = (): kdbxweb.ProtectedValue | undefined => {
    const n = (bytes[i + 1] << 8) | bytes[i + 2]
    const value = bytes[i] ? kdbxweb.ProtectedValue.fromBinary(bytes.slice(i + 3, i + 3 + n).buffer) : undefined
    i += 3 + n
    return value
  }
  credentials.passwordHash = read()
  credentials.keyFileHash = read()
  bytes.fill(0)
  return credentials
}

/** `key`: the master password, or credentials. */
export async function openDatabase(data: ArrayBuffer, key: string | kdbxweb.KdbxCredentials, keyFile?: ArrayBuffer | null): Promise<Kdbx> {
  initCrypto()
  try {
    const db = await kdbxweb.Kdbx.load(data, typeof key === 'string' ? makeCredentials(key, keyFile) : key)
    customDataRead(db)
    return db
  } catch (err) {
    if (err instanceof kdbxweb.KdbxError && err.code === kdbxweb.Consts.ErrorCodes.InvalidKey) {
      throw new WrongKeyError(t('error.wrongKey'))
    }
    if (err instanceof kdbxweb.KdbxError && err.code === kdbxweb.Consts.ErrorCodes.BadSignature) {
      throw new NotKeePassError(t('error.notKeePass'))
    }
    throw err
  }
}

export class WrongKeyError extends Error {}
/** The file isn't a KeePass database. */
export class NotKeePassError extends Error {}

export interface KdfStrength {
  memoryMiB: number
  iterations: number
  parallelism: number
}

export const defaultKdf: KdfStrength = { memoryMiB: 64, iterations: 4, parallelism: 2 }

/** kdbxweb names a new bin in English. */
function nameRecycleBin(db: Kdbx): void {
  const bin = recycleBin(db)
  if (bin) bin.name = t('new.bin')
}

export function createDatabase(name: string, password: string, keyFile?: ArrayBuffer | null, kdf: KdfStrength = defaultKdf): Kdbx {
  initCrypto()
  const db = kdbxweb.Kdbx.create(makeCredentials(password, keyFile), name)
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id)
  const p = db.header.kdfParameters!
  p.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(kdf.memoryMiB * 1024 * 1024))
  p.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(kdf.iterations))
  p.set('P', kdbxweb.VarDictionary.ValueType.UInt32, kdf.parallelism)
  db.getDefaultGroup().icon = 48
  nameRecycleBin(db)
  return db
}

export async function saveDatabase(db: Kdbx): Promise<ArrayBuffer> {
  customDataWriting(db)
  return db.save()
}

/**
 * Changes the master key. `keyFile`: new key file bytes, `null` to remove the key file,
 * or `'keep'` to keep the current one. Takes effect on the next save.
 */
export async function changeMasterKey(db: Kdbx, password: string, keyFile: ArrayBuffer | null | 'keep'): Promise<void> {
  if (!password && (keyFile === null || (keyFile === 'keep' && !db.credentials.keyFileHash))) {
    throw new Error(t('key.needed'))
  }
  await db.credentials.setPassword(password ? kdbxweb.ProtectedValue.fromString(password) : null)
  if (keyFile !== 'keep') await db.credentials.setKeyFile(keyFile)
  db.meta.keyChanged = new Date()
}

export const hasKeyFile = (db: Kdbx): boolean => !!db.credentials.keyFileHash

// ---------------------------------------------------------------- database settings

const MiB = 1024 * 1024
const num = (v: unknown): number => (v instanceof kdbxweb.Int64 ? v.value : Number(v ?? 0))

export function formatVersion(db: Kdbx): string {
  return `KDBX ${db.header.versionMajor}.${db.header.versionMinor}`
}

export function databaseSettings(db: Kdbx): DatabaseSettings {
  const p = db.header.kdfParameters
  const kdfId = p ? kdbxweb.ByteUtils.bytesToBase64(p.get('$UUID') as ArrayBuffer) : kdbxweb.Consts.KdfId.Aes
  const kdf: KdfName = kdfId === kdbxweb.Consts.KdfId.Argon2id ? 'argon2id' : kdfId === kdbxweb.Consts.KdfId.Argon2d ? 'argon2d' : 'aes'
  const isArgon = kdf !== 'aes'
  return {
    name: db.meta.name ?? '',
    description: db.meta.desc ?? '',
    defaultUser: db.meta.defaultUser ?? '',
    cipher: db.header.dataCipherUuid?.id === kdbxweb.Consts.CipherId.ChaCha20 ? 'chacha20' : 'aes',
    kdf,
    argonMemoryMiB: isArgon ? Math.round(num(p!.get('M')) / MiB) : defaultKdf.memoryMiB,
    argonIterations: isArgon ? num(p!.get('I')) : defaultKdf.iterations,
    argonParallelism: isArgon ? num(p!.get('P')) : defaultKdf.parallelism,
    aesRounds: !isArgon ? (p ? num(p.get('R')) : (db.header.keyEncryptionRounds ?? 60000)) : 600000,
    recycleBinEnabled: binEnabled(db),
    recycleBinGroup: recycleBinId(db),
    templatesGroup: templatesGroup(db)?.uuid.id ?? null,
    historyMaxItems: db.meta.historyMaxItems ?? 10,
    historyMaxSizeMiB: db.meta.historyMaxSize === undefined || db.meta.historyMaxSize < 0 ? -1 : Math.round(db.meta.historyMaxSize / MiB)
  }
}

/** The group of the templates. None if it was deleted, or if it can't be one: the root, the bin and what is in it. */
export function templatesGroup(db: Kdbx): Group | undefined {
  const id = db.meta.entryTemplatesGroup
  const group = id && !id.empty ? db.getGroup(id) : undefined
  return group && group !== db.getDefaultGroup() && !isInside(group, recycleBin(db)) ? group : undefined
}

function recycleBinId(db: Kdbx): string | null {
  const id = db.meta.recycleBinUuid
  return id && !id.empty && db.getGroup(id) ? id.id : null
}

/** Applies database settings in memory; they are written on the next save. */
export function applyDatabaseSettings(db: Kdbx, s: DatabaseSettings): void {
  const now = new Date()
  if ((db.meta.name ?? '') !== s.name) db.meta.name = s.name
  if ((db.meta.desc ?? '') !== s.description) db.meta.desc = s.description
  if ((db.meta.defaultUser ?? '') !== s.defaultUser) db.meta.defaultUser = s.defaultUser

  if (db.header.versionMajor >= 4) {
    db.header.dataCipherUuid = new kdbxweb.KdbxUuid(s.cipher === 'chacha20' ? kdbxweb.Consts.CipherId.ChaCha20 : kdbxweb.Consts.CipherId.Aes)
    const kdfId = s.kdf === 'argon2id' ? kdbxweb.Consts.KdfId.Argon2id : s.kdf === 'argon2d' ? kdbxweb.Consts.KdfId.Argon2d : kdbxweb.Consts.KdfId.Aes
    const current = db.header.kdfParameters ? kdbxweb.ByteUtils.bytesToBase64(db.header.kdfParameters.get('$UUID') as ArrayBuffer) : null
    if (current !== kdfId) db.setKdf(kdfId)
    const p = db.header.kdfParameters!
    if (s.kdf === 'aes') {
      p.set('R', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(clampInt(s.aesRounds, 1000, 1e9)))
    } else {
      p.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(clampInt(s.argonMemoryMiB, 1, 4096) * MiB))
      p.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(clampInt(s.argonIterations, 1, 1000)))
      p.set('P', kdbxweb.VarDictionary.ValueType.UInt32, clampInt(s.argonParallelism, 1, 64))
    }
  } else {
    db.header.keyEncryptionRounds = clampInt(s.aesRounds, 1000, 1e9)
  }

  if (db.meta.recycleBinEnabled !== s.recycleBinEnabled || recycleBinId(db) !== s.recycleBinGroup) {
    db.meta.recycleBinEnabled = s.recycleBinEnabled
    db.meta.recycleBinUuid = s.recycleBinGroup ? new kdbxweb.KdbxUuid(s.recycleBinGroup) : undefined
    db.meta.recycleBinChanged = now
  }
  if ((templatesGroup(db)?.uuid.id ?? null) !== s.templatesGroup) {
    // An unused setting is an empty UUID, as kdbxweb writes in a new database.
    db.meta.entryTemplatesGroup = s.templatesGroup ? new kdbxweb.KdbxUuid(s.templatesGroup) : new kdbxweb.KdbxUuid()
    db.meta.entryTemplatesGroupChanged = now
  }
  db.meta.historyMaxItems = s.historyMaxItems < 0 ? -1 : clampInt(s.historyMaxItems, 0, 10000)
  db.meta.historyMaxSize = s.historyMaxSizeMiB < 0 ? -1 : clampInt(s.historyMaxSizeMiB, 0, 1024) * MiB
  db.meta.settingsChanged = now
  for (const e of db.getDefaultGroup().allEntries()) trimHistory(db, e)
}

const clampInt = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, Math.round(Number.isFinite(v) ? v : min)))

/** Converts a KDBX 3.1 database to KDBX 4, which allows Argon2 and ChaCha20. */
export function upgradeToKdbx4(db: Kdbx): void {
  if (db.header.versionMajor >= 4) return
  db.upgrade()
  useArgon2(db)
}

/** Derives the key with Argon2id, at the default strength. */
function useArgon2(db: Kdbx): void {
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id)
  const p = db.header.kdfParameters!
  p.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(defaultKdf.memoryMiB * MiB))
  p.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(defaultKdf.iterations))
  p.set('P', kdbxweb.VarDictionary.ValueType.UInt32, defaultKdf.parallelism)
}

/** Whether the database is KDBX 4 with Argon2, which a hosted database must be (CR-100). */
export const isStrong = (s: Pick<DatabaseSettings, 'kdf'>, kdbx4: boolean): boolean => kdbx4 && s.kdf !== 'aes'

/** The database encrypted with its own master key, as KDBX 4 with Argon2: changed in a copy, never in the database. */
export async function strongCopy(db: Kdbx): Promise<ArrayBuffer> {
  const data = await saveDatabase(db)
  if (isStrong(databaseSettings(db), db.header.versionMajor >= 4)) return data
  const copy = await kdbxweb.Kdbx.load(data, db.credentials)
  if (copy.header.versionMajor < 4) upgradeToKdbx4(copy)
  else useArgon2(copy)
  return copy.save()
}

/** Time in milliseconds to derive a key with these Argon2 settings on this computer. */
export async function benchmarkArgon2(s: Pick<DatabaseSettings, 'kdf' | 'argonMemoryMiB' | 'argonIterations' | 'argonParallelism'>): Promise<number> {
  const fn = s.kdf === 'argon2d' ? argon2d : argon2id
  const start = performance.now()
  await fn({
    password: 'benchmark',
    salt: new Uint8Array(32),
    memorySize: clampInt(s.argonMemoryMiB, 1, 4096) * 1024,
    iterations: clampInt(s.argonIterations, 1, 1000),
    parallelism: clampInt(s.argonParallelism, 1, 64),
    hashLength: 32,
    outputType: 'binary'
  })
  return performance.now() - start
}

// ---------------------------------------------------------------- history

/** Approximate size in bytes of one entry version (fields and attachments). */
function entrySize(e: Entry): number {
  let size = 0
  for (const [k, v] of e.fields) size += k.length + (v instanceof kdbxweb.ProtectedValue ? v.byteLength : v.length)
  for (const b of e.binaries.values()) {
    const value = 'hash' in b ? b.value : b
    size += value instanceof kdbxweb.ProtectedValue ? value.byteLength : value.byteLength
  }
  return size
}

/** Removes the oldest versions beyond the database's history limits. */
export function trimHistory(db: Kdbx, entry: Entry): void {
  const maxItems = db.meta.historyMaxItems
  if (typeof maxItems === 'number' && maxItems >= 0 && entry.history.length > maxItems) {
    entry.removeHistory(0, entry.history.length - maxItems)
  }
  const maxSize = db.meta.historyMaxSize
  if (typeof maxSize === 'number' && maxSize >= 0) {
    let total = entry.history.reduce((sum, h) => sum + entrySize(h), 0)
    while (entry.history.length && total > maxSize) {
      total -= entrySize(entry.history[0])
      entry.removeHistory(0)
    }
  }
}

/**
 * Makes an old version current again. The current version goes into the history first,
 * so restoring can itself be undone.
 */
export function restoreHistory(db: Kdbx, entry: Entry, index: number): void {
  const version = entry.history[index]
  if (version) restoreValues(db, entry, version)
}

/** A copy of an entry's current values, outside any group and without its history (CR-048). */
export function entrySnapshot(entry: Entry): Entry {
  const copy = new kdbxweb.KdbxEntry()
  copy.copyFrom(entry)
  // Not copied by kdbxweb: the undo of an edit reads the browser options and monospace notes in it.
  copy.customData = entry.customData ? new Map(entry.customData) : undefined
  copy.history = []
  return copy
}

/** Gives an entry the values of a version or a snapshot, as an edit: the current values go into the history. */
export function restoreValues(db: Kdbx, entry: Entry, version: Entry): void {
  pushHistory(entry)
  const { uuid, times } = entry
  const customData = entry.customData
  entry.copyFrom(version)
  entry.uuid = uuid
  entry.customData = customData
  setNotesMonospace(entry, notesMonospace(version))
  times.expires = version.times.expires
  times.expiryTime = version.times.expiryTime
  entry.times = times
  entry.times.update()
  trimHistory(db, entry)
}

export function deleteHistory(entry: Entry, index: number): void {
  if (entry.history[index]) entry.removeHistory(index)
}

/** A file's name and content, as attachments are edited. */
export interface FileData {
  name: string
  data: ArrayBuffer
}

/** Attachments with new files added; a name already used gets a number: "scan.pdf (2)". */
export function withAttachments(list: FileData[], files: FileData[]): FileData[] {
  const out = [...list]
  for (const f of files) {
    let name = f.name
    for (let i = 2; out.some((x) => x.name === name); i++) name = `${f.name} (${i})`
    out.push({ name, data: f.data })
  }
  return out
}

// ---------------------------------------------------------------- placement (CR-048)

/** Where an entry or a group is: its group and its position there; no group once deleted for good. */
export interface Placement {
  parent: Group | null
  index: number
}

const siblingsOf = (item: Entry | Group, parent: Group): (Entry | Group)[] => (item instanceof kdbxweb.KdbxGroup ? parent.groups : parent.entries)

export function placementOf(item: Entry | Group): Placement {
  const parent = item.parentGroup ?? null
  return { parent, index: parent ? siblingsOf(item, parent).indexOf(item) : -1 }
}

const withContents = (item: Entry | Group): (Entry | Group)[] => (item instanceof kdbxweb.KdbxGroup ? [...item.allGroupsAndEntries()] : [item])

/**
 * Puts items at the given places, as undo and redo need: back into a group after being deleted for good
 * (their deletion records go), or deleted for good (recorded, as kdbxweb does). All items leave their place
 * first, then go in by position, so several items of one group get their positions back.
 */
export function placeAll(db: Kdbx, moves: { item: Entry | Group; to: Placement }[]): void {
  for (const { item } of moves) {
    const from = item.parentGroup
    if (from) {
      const list = siblingsOf(item, from)
      list.splice(list.indexOf(item), 1)
    } else {
      const ids = new Set(withContents(item).map((x) => x.uuid.id))
      db.deletedObjects = db.deletedObjects.filter((d) => !d.uuid || !ids.has(d.uuid.id))
    }
    item.previousParentGroup = from?.uuid
  }
  const now = new Date()
  for (const { item, to } of [...moves].sort((a, b) => a.to.index - b.to.index)) {
    if (to.parent) {
      const list = siblingsOf(item, to.parent)
      list.splice(to.index < 0 ? list.length : Math.min(to.index, list.length), 0, item)
      item.parentGroup = to.parent
    } else {
      item.parentGroup = undefined
      for (const x of withContents(item)) db.addDeletedObject(x.uuid, now)
    }
    item.times.locationChanged = now
  }
}

/** Where removing an item puts it: the recycle bin (made when needed), or nowhere when it is deleted for good. */
export function removalPlacement(db: Kdbx, item: Entry | Group): Placement {
  if (deletesPermanently(db, item)) return { parent: null, index: -1 }
  if (!recycleBin(db)) {
    db.createRecycleBin()
    nameRecycleBin(db)
  }
  const bin = recycleBin(db)!
  return { parent: bin, index: siblingsOf(item, bin).length }
}

// ---------------------------------------------------------------- fields

export const StdField = { Title: 'Title', UserName: 'UserName', Password: 'Password', URL: 'URL', Notes: 'Notes' } as const
const stdFieldNames = new Set<string>(Object.values(StdField))

export function fieldText(entry: Entry, key: string): string {
  const v = entry.fields.get(key)
  if (v === undefined) return ''
  return v instanceof kdbxweb.ProtectedValue ? v.getText() : v
}

export function isProtected(entry: Entry, key: string): boolean {
  return entry.fields.get(key) instanceof kdbxweb.ProtectedValue
}

/** A field that describes a template or names one, see templates.ts. */
export const isMetaField = (key: string): boolean => key.startsWith('_etm_')

export type { CipherName, CustomField, DatabaseSettings, EntryDraft, GroupDraft, KdfName, WindowAssociation }


export function customFields(entry: Entry): CustomField[] {
  return [...entry.fields.keys()]
    .filter((k) => !stdFieldNames.has(k))
    .map((key) => ({ key, value: fieldText(entry, key), protected: isProtected(entry, key) }))
}

export interface Attachment {
  name: string
  size: number
}

function binaryBytes(b: kdbxweb.KdbxBinary | kdbxweb.KdbxBinaryWithHash): ArrayBuffer {
  const value = 'hash' in b ? b.value : b
  if (!(value instanceof kdbxweb.ProtectedValue)) return value
  const u = value.getBinary()
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
}

export function attachments(entry: Entry): Attachment[] {
  return [...entry.binaries.entries()].map(([name, b]) => ({ name, size: binaryBytes(b).byteLength }))
}

export function attachmentData(entry: Entry, name: string): ArrayBuffer | null {
  const b = entry.binaries.get(name)
  return b ? binaryBytes(b) : null
}

// ---------------------------------------------------------------- editing


/** The standard KDBX AutoType/Association elements of an entry. */
export const associations = (entry: Entry): WindowAssociation[] => entry.autoType.items.map((i) => ({ window: i.window ?? '', sequence: i.keystrokeSequence ?? '' }))


/** Whether the one-time password secret being typed cannot be read. */
export const invalidTotp = (d: EntryDraft): boolean => !!d.totpText?.trim() && !parseTotp(d.totpText)

/** The one-time password set up in an entry. */
export const entryTotp = (entry: Entry): Totp | null => readTotp(customFields(entry))

export function entryDraft(entry: Entry): EntryDraft {
  return {
    icon: entry.icon ?? 0,
    customIcon: entry.customIcon?.id ?? null,
    title: fieldText(entry, StdField.Title),
    username: fieldText(entry, StdField.UserName),
    password: fieldText(entry, StdField.Password),
    url: fieldText(entry, StdField.URL),
    notes: fieldText(entry, StdField.Notes),
    notesMonospace: notesMonospace(entry),
    tags: [...entry.tags],
    expires: !!entry.times.expires,
    expiryTime: entry.times.expiryTime ?? null,
    autoType: entry.autoType.enabled,
    autoTypeSeq: entry.autoType.defaultSequence ?? '',
    windows: associations(entry),
    custom: customFields(entry).map((f) => (isUrlField(f.key) ? { ...f, url: true } : f)),
    attachments: [...entry.binaries.keys()].map((name) => ({ name, data: attachmentData(entry, name)! })),
    fgColor: entry.fgColor ?? '',
    bgColor: entry.bgColor ?? '',
    browser: browserOptions(entry),
    shareExclude: shareExcludeOf(entry)
  }
}

// ---------------------------------------------------------------- colors (CR-031)

/** A color as the file keeps it, `#RRGGBB` in capitals, or null when it can't be read. */
export function entryColor(value: string | undefined | null): string | null {
  const v = (value ?? '').trim()
  return /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : null
}

/** Black or white, whichever reads better on a background. */
export function textOn(background: string): '#000000' | '#FFFFFF' {
  const c = entryColor(background)
  if (!c) return '#000000'
  const lin = (i: number): number => {
    const v = parseInt(c.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  const l = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5)
  // Contrast with black (l + 0.05) / 0.05 against white 1.05 / (l + 0.05).
  return (l + 0.05) * (l + 0.05) > 0.0525 ? '#000000' : '#FFFFFF'
}

/** The colors an entry's row is drawn with, or null for the usual ones. */
export const rowColors = (entry: Entry): { color?: string; background?: string } | null => rowColorsOf(entry.fgColor, entry.bgColor)

/** The same, from the stored values. */
export function rowColorsOf(fgColor: string | undefined, bgColor: string | undefined): { color?: string; background?: string } | null {
  const fg = entryColor(fgColor)
  const bg = entryColor(bgColor)
  if (!fg && !bg) return null
  return { ...(bg ? { background: bg } : {}), ...(fg ? { color: fg } : bg ? { color: textOn(bg) } : {}) }
}

function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false
  const x = new Uint8Array(a)
  const y = new Uint8Array(b)
  return x.every((v, i) => v === y[i])
}

/** Applies a draft, keeping the previous version in the entry history. */
export async function applyEntryDraft(db: Kdbx, entry: Entry, d: EntryDraft): Promise<void> {
  pushHistory(entry)
  entry.icon = d.icon
  entry.customIcon = toUuid(d.customIcon)
  entry.fields.set(StdField.Title, d.title)
  entry.fields.set(StdField.UserName, d.username)
  entry.fields.set(StdField.Password, kdbxweb.ProtectedValue.fromString(d.password))
  entry.fields.set(StdField.URL, isBareStart(d.url) ? '' : d.url)
  entry.fields.set(StdField.Notes, d.notes)
  setNotesMonospace(entry, d.notesMonospace)
  // A value that can't be read is left as it was, unless changed.
  entry.fgColor = d.fgColor.trim() ? (entryColor(d.fgColor) ?? d.fgColor) : undefined
  entry.bgColor = d.bgColor.trim() ? (entryColor(d.bgColor) ?? d.bgColor) : undefined
  for (const key of [...entry.fields.keys()]) if (!stdFieldNames.has(key)) entry.fields.delete(key)
  for (const f of storedFields(d.custom)) {
    const key = f.key.trim()
    if (!key || stdFieldNames.has(key)) continue
    entry.fields.set(key, f.protected ? kdbxweb.ProtectedValue.fromString(f.value) : f.value)
  }
  entry.tags = d.tags.map((t) => t.trim()).filter(Boolean)
  entry.times.expires = d.expires
  if (d.expires && d.expiryTime) entry.times.expiryTime = d.expiryTime
  entry.autoType = {
    ...entry.autoType,
    enabled: d.autoType,
    defaultSequence: d.autoTypeSeq.trim() ? d.autoTypeSeq : undefined,
    items: d.windows.filter((w) => w.window.trim()).map((w) => ({ window: w.window.trim(), keystrokeSequence: w.sequence.trim() ? w.sequence : '' }))
  }
  const keep = new Set(d.attachments.map((a) => a.name))
  for (const name of [...entry.binaries.keys()]) if (!keep.has(name)) entry.binaries.delete(name)
  for (const a of d.attachments) {
    // A file removed and replaced by another of the same name has new content.
    const current = attachmentData(entry, a.name)
    if (!current || !sameBytes(current, a.data)) entry.binaries.set(a.name, await db.createBinary(a.data))
  }
  if (d.browser) setBrowserOptions(entry, d.browser)
  // After its fields and attachments: an exclusion of one no longer there goes (CR-077).
  if (d.shareExclude) setShareExclude(entry, d.shareExclude)
  entry.times.update()
  trimHistory(db, entry)
}

/** Gives an entry other tags, as an edit: the previous version goes into its history (CR-053). */
export function setEntryTags(db: Kdbx, entry: Entry, tags: string[]): void {
  pushHistory(entry)
  entry.tags = tags
  entry.times.update()
  trimHistory(db, entry)
}


export function groupDraft(group: Group): GroupDraft {
  return {
    icon: group.icon ?? 48,
    customIcon: group.customIcon?.id ?? null,
    name: group.name ?? '',
    notes: group.notes ?? '',
    notesMonospace: notesMonospace(group),
    expires: !!group.times.expires,
    expiryTime: group.times.expiryTime ?? null,
    enableAutoType: group.enableAutoType ?? null,
    defaultAutoTypeSeq: group.defaultAutoTypeSeq ?? '',
    enableSearching: group.enableSearching ?? null,
    shareExclude: groupShareExcludeOf(group)
  }
}

export function applyGroupDraft(group: Group, d: GroupDraft): void {
  group.icon = d.icon
  group.customIcon = toUuid(d.customIcon)
  group.name = d.name
  group.notes = d.notes
  setNotesMonospace(group, d.notesMonospace)
  group.times.expires = d.expires
  if (d.expires && d.expiryTime) group.times.expiryTime = d.expiryTime
  group.enableAutoType = d.enableAutoType
  group.defaultAutoTypeSeq = d.defaultAutoTypeSeq || undefined
  group.enableSearching = d.enableSearching
  // CR-080: custom data of groups came with KDBX 4.
  if (d.shareExclude) setGroupShareExclude(group, d.shareExclude)
  group.times.update()
}

// ---------------------------------------------------------------- custom icons

/** Custom icons are images stored in the database, such as website favicons. */
export interface CustomIconInfo {
  id: string
  name: string
  data: ArrayBuffer
}

export function customIconList(db: Kdbx): CustomIconInfo[] {
  return [...db.meta.customIcons.entries()].map(([id, icon]) => ({ id, name: icon.name ?? '', data: icon.data }))
}

/** The item's custom icon id, if it has one that exists in the database. */
export function customIconOf(db: Kdbx, item: { customIcon?: kdbxweb.KdbxUuid }): string | null {
  const id = item.customIcon?.id
  return id && db.meta.customIcons.has(id) ? id : null
}

/** `id`: a suggested icon's fixed one (CR-091), which may have been deleted from this database before. */
export function addCustomIcon(db: Kdbx, data: ArrayBuffer, name?: string, id?: string): string {
  const uuid = id ? new kdbxweb.KdbxUuid(id) : kdbxweb.KdbxUuid.random()
  if (id) db.deletedObjects = db.deletedObjects.filter((d) => d.uuid?.id !== id)
  db.meta.customIcons.set(uuid.id, { data, name: name || undefined, lastModified: new Date() })
  return uuid.id
}

/** The custom icon that is exactly this image, if the database has it. */
export function findCustomIcon(db: Kdbx, data: ArrayBuffer): string | null {
  const wanted = new Uint8Array(data)
  for (const [id, icon] of db.meta.customIcons) {
    const have = new Uint8Array(icon.data)
    if (have.length === wanted.length && have.every((b, i) => b === wanted[i])) return id
  }
  return null
}

/** Number of entries and groups (not history) that use a custom icon. */
export function customIconUsage(db: Kdbx, id: string): number {
  const root = db.getDefaultGroup()
  let n = 0
  for (const g of root.allGroups()) if (g.customIcon?.id === id) n++
  for (const e of root.allEntries()) if (e.customIcon?.id === id) n++
  return n
}

/**
 * Deletes a custom icon; entries and groups that used it fall back to their standard icon. The deletion is recorded,
 * so a merge with a copy that still has the icon doesn't bring it back.
 */
export function removeCustomIcon(db: Kdbx, id: string): void {
  const root = db.getDefaultGroup()
  for (const g of root.allGroups()) if (g.customIcon?.id === id) g.customIcon = undefined
  for (const e of root.allEntries()) if (e.customIcon?.id === id) e.customIcon = undefined
  if (db.meta.customIcons.delete(id)) db.addDeletedObject(new kdbxweb.KdbxUuid(id), new Date())
}

/**
 * Settles the custom icons after a merge: kdbxweb deletes those no item uses, on every merge. Here an icon stays unless
 * one side deleted it since. `before`: what iconsOf gave for each side.
 */
export function settleIcons(db: Kdbx, before: IconState[]): void {
  const used = new Set<string>()
  for (const item of db.getDefaultGroup().allGroupsAndEntries()) {
    if (item.customIcon) used.add(item.customIcon.id)
    if (item instanceof kdbxweb.KdbxEntry) for (const h of item.history) if (h.customIcon) used.add(h.customIcon.id)
  }
  const icons: IconState['icons'] = new Map()
  const deleted: IconState['deleted'] = new Map()
  const time = (d: Date | undefined): number => d?.getTime() ?? 0
  for (const side of before) {
    for (const [id, icon] of side.icons) {
      const have = icons.get(id)
      if (!have || time(icon.lastModified) > time(have.lastModified)) icons.set(id, icon)
    }
    for (const [id, at] of side.deleted) if (time(at) >= time(deleted.get(id))) deleted.set(id, at)
  }
  // What kdbxweb recorded for them is replaced by what the two sides said.
  db.deletedObjects = db.deletedObjects.filter((d) => !d.uuid || !icons.has(d.uuid.id))
  db.meta.customIcons.clear()
  for (const [id, icon] of icons) {
    const gone = deleted.get(id)
    if (used.has(id) || !gone || time(icon.lastModified) > time(gone)) db.meta.customIcons.set(id, icon)
    else db.addDeletedObject(new kdbxweb.KdbxUuid(id), gone)
  }
}

export interface IconState {
  icons: Map<string, kdbxweb.KdbxCustomIcon>
  deleted: Map<string, Date>
}

/** A database's custom icons, and what it says was deleted and when. */
export function iconsOf(db: Kdbx): IconState {
  const deleted: IconState['deleted'] = new Map()
  for (const d of db.deletedObjects) if (d.uuid) deleted.set(d.uuid.id, d.deletionTime ?? new Date(0))
  return { icons: new Map(db.meta.customIcons), deleted }
}

const toUuid = (id: string | null): kdbxweb.KdbxUuid | undefined => (id ? new kdbxweb.KdbxUuid(id) : undefined)

// ---------------------------------------------------------------- copy, paste, duplicate

function freshTimes(src: kdbxweb.KdbxTimes): kdbxweb.KdbxTimes {
  const t = src.clone()
  const now = new Date()
  t.creationTime = now
  t.lastModTime = now
  t.lastAccessTime = now
  t.locationChanged = now
  t.usageCount = 0
  return t
}

function attach(item: Entry | Group, parent: Group | undefined, index: number | undefined): void {
  item.parentGroup = parent
  if (!parent) return
  const list: (Entry | Group)[] = item instanceof kdbxweb.KdbxGroup ? parent.groups : parent.entries
  list.splice(index ?? list.length, 0, item)
}

/**
 * Copies an entry with a new identity and no history. With `parent` it is inserted
 * there (at `index`, or last). Without one it stays detached, which is how the
 * in-app clipboard keeps a snapshot.
 */
export function cloneEntry(src: Entry, parent?: Group, index?: number): Entry {
  const e = new kdbxweb.KdbxEntry()
  e.copyFrom(src)
  e.uuid = kdbxweb.KdbxUuid.random()
  e.times = freshTimes(src.times)
  e.history = []
  e.customData = src.customData ? new Map(src.customData) : undefined
  e.qualityCheck = src.qualityCheck
  attach(e, parent, index)
  return e
}

/** Copies a group and everything inside it, with new identities. See {@link cloneEntry}. */
export function cloneGroup(src: Group, parent?: Group, index?: number): Group {
  const g = new kdbxweb.KdbxGroup()
  g.copyFrom(src)
  g.uuid = kdbxweb.KdbxUuid.random()
  g.times = freshTimes(src.times)
  g.tags = [...src.tags]
  g.customData = src.customData ? new Map(src.customData) : undefined
  g.groups = []
  g.entries = []
  for (const e of src.entries) cloneEntry(e, g)
  for (const c of src.groups) cloneGroup(c, g)
  attach(g, parent, index)
  return g
}

/** Duplicates an item next to the original, adding " - Copy" (in the current language) to its name. */
export function duplicateItem(item: Entry | Group): Entry | Group | undefined {
  const parent = item.parentGroup
  if (!parent) return undefined
  if (item instanceof kdbxweb.KdbxGroup) {
    const copy = cloneGroup(item, parent, parent.groups.indexOf(item) + 1)
    copy.name = t('new.copy', { title: item.name ?? '' })
    return copy
  }
  const copy = cloneEntry(item, parent, parent.entries.indexOf(item) + 1)
  copy.fields.set(StdField.Title, t('new.copy', { title: fieldText(item, StdField.Title) }))
  return copy
}

export function addEntry(db: Kdbx, group: Group): Entry {
  const entry = db.createEntry(group)
  entry.fields.set(StdField.Title, t('new.entry'))
  entry.icon = 0
  return entry
}

export function addGroup(db: Kdbx, parent: Group): Group {
  const group = db.createGroup(parent, t('new.group'))
  group.icon = 48
  return group
}

/**
 * A new entry made apart from the database: it knows its group (for its path and inherited settings) but isn't in it.
 * It goes in with {@link insertNew} when the user applies it; given up, it leaves no trace.
 */
export function newEntry(db: Kdbx, group: Group): Entry {
  const entry = kdbxweb.KdbxEntry.create(db.meta, group)
  entry.fields.set(StdField.Title, t('new.entry'))
  entry.icon = 0
  return entry
}

/** A new group made apart from the database, as {@link newEntry}. */
export function newGroup(parent: Group): Group {
  const group = kdbxweb.KdbxGroup.create(t('new.group'), parent)
  group.icon = 48
  return group
}

/** Puts an item made apart into its group, last; into the root if that group is gone or in the recycle bin. */
export function insertNew(db: Kdbx, item: Entry | Group): void {
  const root = db.getDefaultGroup()
  const asked = item.parentGroup
  const parent = asked && findGroup(db, asked.uuid.id) === asked && !isInside(asked, recycleBin(db)) ? asked : root
  item.parentGroup = parent
  if (item instanceof kdbxweb.KdbxGroup) parent.groups.push(item)
  else parent.entries.push(item)
}

/**
 * The entries or groups an action on several applies to: those that still exist, without the
 * root, the bin and the groups inside another one of them.
 */
export function itemsOf(db: Kdbx, kind: 'entry' | 'group', ids: string[]): (Entry | Group)[] {
  if (kind === 'entry') return ids.flatMap((id) => findEntry(db, id) ?? [])
  const groups = ids.flatMap((id) => findGroup(db, id) ?? []).filter((g) => g !== db.getDefaultGroup() && g !== recycleBin(db))
  return groups.filter((g) => !groups.some((other) => other !== g && isInside(g, other)))
}

/** Where dropped groups go, next to a group or inside it (CR-038). */
export type Place = 'before' | 'after' | 'into'

/** A group's children as the tree shows them: the recycle bin last. */
export function childGroups(db: Kdbx, parent: Group): Group[] {
  const bin = recycleBin(db)
  return [...parent.groups.filter((g) => g !== bin), ...parent.groups.filter((g) => g === bin)]
}

/**
 * Puts groups before, after or into a group, in their tree order (CR-038). The recycle bin stays
 * last among its siblings, and the root has no before or after. Into keeps the groups already
 * there where they are. False, with nothing changed, if one can't go there or nothing moves.
 */
export function placeGroups(db: Kdbx, groups: Group[], target: Group, place: Place): boolean {
  const root = db.getDefaultGroup()
  const bin = recycleBin(db)
  const parent = place === 'into' ? target : target.parentGroup
  if (!parent || !groups.length) return false
  if (groups.some((g) => g === root || g === bin || g === target || isInside(parent, g))) return false
  const order = [...root.allGroups()]
  const moving = [...groups].sort((a, b) => order.indexOf(a) - order.indexOf(b))
  const children = childGroups(db, parent).filter((g) => g !== bin)
  let placed = moving
  let wanted: Group[]
  if (place === 'into') {
    placed = moving.filter((g) => g.parentGroup !== parent)
    wanted = [...children, ...placed]
  } else {
    const stay = children.filter((g) => !moving.includes(g))
    const at = target === bin ? stay.length : stay.indexOf(target) + (place === 'after' ? 1 : 0)
    wanted = [...stay.slice(0, at), ...moving, ...stay.slice(at)]
  }
  if (!placed.length) return false
  // Dropped where they already are.
  if (placed.every((g) => g.parentGroup === parent) && wanted.every((g, i) => children[i] === g)) return false
  const final = bin && parent.groups.includes(bin) ? [...wanted, bin] : wanted
  for (const g of placed) db.move(g, parent)
  parent.groups.splice(0, parent.groups.length, ...final)
  return true
}

/** Moves a group one place up or down among its siblings, never past the recycle bin (CR-038). */
export function moveGroupBy(db: Kdbx, group: Group, delta: -1 | 1): boolean {
  const parent = group.parentGroup
  if (!parent) return false
  const siblings = childGroups(db, parent).filter((g) => g !== recycleBin(db))
  const next = siblings[siblings.indexOf(group) + delta]
  return !!next && placeGroups(db, [group], next, delta < 0 ? 'before' : 'after')
}

/** Moves to the recycle bin, or deletes permanently when already inside it. */
export function removeItem(db: Kdbx, item: Entry | Group): void {
  if (!deletesPermanently(db, item)) {
    // Enabled but not there yet: "Create one when needed".
    if (!recycleBin(db)) {
      db.createRecycleBin()
      nameRecycleBin(db)
    }
    db.move(item, recycleBin(db))
  } else {
    // kdbxweb's remove() would move it into the bin again; detach it and record the deletion.
    db.move(item, null)
  }
}

/** Deletes everything in the recycle bin for good. Returns how many items were in it. */
export function emptyRecycleBin(db: Kdbx): number {
  const bin = recycleBin(db)
  if (!bin) return 0
  const items = [...bin.groups, ...bin.entries]
  for (const item of items) db.move(item, null)
  return items.length
}

/** Copies a group's properties, entries and subgroups from another database into `to`. */
/** `copied`: told each entry and its copy (CR-080: a share finds what each copy inherited in the source). */
type Copied = (from: Entry, copy: Entry) => void

function copyGroupInto(db: Kdbx, src: Kdbx, from: Group, to: Group, skip?: Group, copied?: Copied): void {
  to.name = from.name
  to.notes = from.notes
  to.icon = from.icon
  to.tags = [...from.tags]
  to.expanded = from.expanded
  to.times.expires = from.times.expires
  to.times.expiryTime = from.times.expiryTime
  to.enableAutoType = from.enableAutoType
  to.defaultAutoTypeSeq = from.defaultAutoTypeSeq
  to.enableSearching = from.enableSearching
  to.customData = from.customData ? new Map(from.customData) : undefined
  if (from.customIcon) {
    const icon = src.meta.customIcons.get(from.customIcon.id)
    if (icon) {
      db.meta.customIcons.set(from.customIcon.id, icon)
      to.customIcon = from.customIcon
    }
  }
  for (const e of from.entries) {
    const copy = importItem(db, src, e, to)
    copied?.(e, copy)
  }
  for (const g of from.groups) if (g !== skip) copyGroupInto(db, src, g, db.createGroup(to, g.name ?? ''), skip, copied)
}

/**
 * Copies an entry or a group from another database into `parent`, with the attachments
 * and custom icons it uses, under new identities.
 */
export function importItem<T extends Entry | Group>(db: Kdbx, src: Kdbx, item: T, parent: Group): T {
  if (item instanceof kdbxweb.KdbxEntry) {
    const e = db.importEntry(item, parent, src)
    e.customData = item.customData ? new Map(item.customData) : undefined
    e.qualityCheck = item.qualityCheck
    carryHistory(item, e)
    return e as T
  }
  const g = db.createGroup(parent, item.name ?? '')
  copyGroupInto(db, src, item as Group, g)
  return g as T
}

/**
 * A new database holding a copy of a group: its entries (with history and attachments),
 * its subgroups and the custom icons they use. The group becomes the new root. `skip`: a group left out, with
 * what it holds (a share leaves the recycle bin out, CR-072).
 */
export function exportGroup(src: Kdbx, group: Group, password: string, keyFile: ArrayBuffer | null, kdf: KdfStrength = defaultKdf, skip?: Group, copied?: Copied): Kdbx {
  const out = createDatabase(group.name || 'Export', password, keyFile, kdf)
  copyGroupInto(out, src, group, out.getDefaultGroup(), skip, copied)
  // As the root, a group left out of searches would make the whole database unsearchable.
  out.getDefaultGroup().enableSearching = null
  return out
}

// ---------------------------------------------------------------- changes on disk

/** SHA-256 of a file's bytes, to notice when it changed on disk. */
export async function fileHash(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Merges the version of the database found on disk into the open one: newer changes
 * win item by item, deletions on either side are kept, and history is combined.
 * Returns whether the result has changes the file lacks, and so needs saving.
 */
/** A later version of an open database, opened with its master key. */
export async function laterVersion(db: Kdbx, data: ArrayBuffer): Promise<Kdbx> {
  initCrypto()
  try {
    return await kdbxweb.Kdbx.load(data, db.credentials)
  } catch (err) {
    if (err instanceof kdbxweb.KdbxError && err.code === kdbxweb.Consts.ErrorCodes.InvalidKey) throw new OtherMasterKeyError(t('error.otherKey'))
    throw err
  }
}

/** Differs once anything in the database was edited: when its items, settings and deletions last changed. */
export function editStamp(db: Kdbx): string {
  const root = db.getDefaultGroup()
  let count = 0
  let last = 0
  for (const item of [...root.allGroups(), ...root.allEntries()]) {
    count++
    last = Math.max(last, item.times.lastModTime?.getTime() ?? 0, item.times.locationChanged?.getTime() ?? 0)
  }
  const m = db.meta
  const meta = [m.settingsChanged, m.nameChanged, m.descChanged, m.keyChanged, m.recycleBinChanged, m.entryTemplatesGroupChanged].map((d) => d?.getTime() ?? 0)
  const custom = [...m.customData].map(([k, v]) => `${k}=${v.value ?? ''}`)
  return JSON.stringify([count, last, db.deletedObjects.length, meta, m.customIcons.size, custom])
}

export async function mergeFromDisk(db: Kdbx, data: ArrayBuffer): Promise<boolean> {
  const remote = await laterVersion(db, data)
  const local = collectAccess(db)
  const onDisk = collectAccess(remote)
  const [itemsHere, itemsOnDisk] = [itemsBefore(db), itemsBefore(remote)]
  mergeWithCustomData(db, remote)
  keepDiskVersions(db, remote)
  settleItems(db, itemsHere, itemsOnDisk)
  combineAccess(db, local, onDisk)
  return hasMoreThanDisk(db, remote, collectAccess(db), onDisk)
}

/**
 * Files store times to the second. Dropping the milliseconds here too keeps an entry edited
 * here from looking newer than itself in the file, which merging would add to its history.
 */
function truncateTimes(db: Kdbx): void {
  const truncate = (t: Date | undefined): Date | undefined => t && new Date(Math.floor(t.getTime() / 1000) * 1000)
  const truncateItem = ({ times }: Entry | Group): void => {
    times.lastModTime = truncate(times.lastModTime)
    times.locationChanged = truncate(times.locationChanged)
  }
  const root = db.getDefaultGroup()
  for (const g of root.allGroups()) truncateItem(g)
  for (const e of root.allEntries()) [e, ...e.history].forEach(truncateItem)
}

/** Call after a successful save: local edits are now part of the file. */
export function markSaved(db: Kdbx): void {
  db.removeLocalEditState()
  truncateTimes(db)
  customDataWritten(db)
}

/** Whether deleting this item is permanent (it is already in the recycle bin, or the bin is off). */
export function deletesPermanently(db: Kdbx, item: Entry | Group): boolean {
  return !binEnabled(db) || isInside(item, recycleBin(db))
}

// ---------------------------------------------------------------- queries

/** On unless the database says otherwise. */
const binEnabled = (db: Kdbx): boolean => db.meta.recycleBinEnabled !== false

export function recycleBin(db: Kdbx): Group | undefined {
  const id = db.meta.recycleBinUuid
  return binEnabled(db) && id && !id.empty ? db.getGroup(id) : undefined
}

export function isInside(item: Entry | Group, ancestor: Group | undefined): boolean {
  if (!ancestor) return false
  const start: Group | undefined = 'groups' in item ? item : item.parentGroup
  for (let g = start; g; g = g.parentGroup) {
    if (g === ancestor) return true
  }
  return false
}

/**
 * A UUID in the usual 8-4-4-4-12 hex form. KDBX files store the 16 raw bytes
 * (kdbxweb exposes them as base64).
 */
export function formatUuid(uuid: kdbxweb.KdbxUuid): string {
  const hex = [...new Uint8Array(uuid.bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
  if (hex.length !== 32) return uuid.id
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function findGroup(db: Kdbx, id: string | null): Group | undefined {
  return id ? db.getGroup(id) : undefined
}

export function findEntry(db: Kdbx, id: string | null): Entry | undefined {
  if (!id) return undefined
  for (const e of db.getDefaultGroup().allEntries()) if (e.uuid.id === id) return e
  return undefined
}

export function isExpired(item: Entry | Group, now = new Date()): boolean {
  return !!item.times.expires && !!item.times.expiryTime && item.times.expiryTime <= now
}

// ---------------------------------------------------------------- generator

/** What the generator needs from a preset. */
export type GeneratorOptions = Omit<GeneratorPreset, 'id' | 'name' | 'mode' | 'passphrase' | 'pattern'>

const SETS = {
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  lower: 'abcdefghijklmnopqrstuvwxyz',
  digits: '0123456789',
  symbols: '!#$%&()*+,-./:;<=>?@[]^_{|}~'
}
const AMBIGUOUS = /[Il1O0o|]/g

/** Unbiased random integer in [0, max). */
export function randomInt(max: number): number {
  const limit = Math.floor(0x1_0000_0000 / max) * max
  const buf = new Uint32Array(1)
  do {
    crypto.getRandomValues(buf)
  } while (buf[0] >= limit)
  return buf[0] % max
}

/** The same characters in a random order. */
export function shuffle(chars: string[]): string[] {
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars
}

/**
 * A random password with at least one character of each checked set. The additional
 * characters join the pool (look-alikes among them are kept: the user asked for them).
 */
export function generatePassword(o: GeneratorOptions): string {
  const sets = (['upper', 'lower', 'digits', 'symbols'] as const)
    .filter((k) => o[k])
    .map((k) => [...(o.excludeAmbiguous ? SETS[k].replace(AMBIGUOUS, '') : SETS[k])])
  const used = new Set(sets.flat())
  // Characters, not UTF-16 units, so "€" or an emoji stays whole; no control characters.
  const extra = [...new Set(o.include ?? '')].filter((c) => !used.has(c) && !/\p{Cc}/u.test(c))
  const all = [...sets.flat(), ...extra]
  if (!all.length) return ''
  const length = Math.max(sets.length, Math.min(256, Math.round(o.length)))
  // One character from each checked set, the rest from the whole pool, then shuffle.
  const chars = sets.map((s) => s[randomInt(s.length)])
  while (chars.length < length) chars.push(all[randomInt(all.length)])
  return shuffle(chars).join('')
}

/** Under this many bits a password is weak: the meter's red level. */
export const WEAK_BITS = 50

/** Rough entropy estimate in bits, for the strength meter. */
export function passwordEntropy(pw: string): number {
  if (!pw) return 0
  let pool = 0
  if (/[a-z]/.test(pw)) pool += 26
  if (/[A-Z]/.test(pw)) pool += 26
  if (/[0-9]/.test(pw)) pool += 10
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 33
  return Math.round(pw.length * Math.log2(pool || 1))
}

/** A new random key file in the KeePass 2.x XML format (version 2). */
export async function createKeyFile(): Promise<ArrayBuffer> {
  const u = await kdbxweb.Credentials.createRandomKeyFile(2)
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
}
