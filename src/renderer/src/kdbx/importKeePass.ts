/**
 * Imports from KeePass (CR-065): KeePass 1.x databases (.kdb) and XML exports, KeePass 2.x XML exports and KDBX
 * databases. KeePass 1.x files become entries for the common import; KeePass 2.x files are read as databases and
 * copied whole (history, icons, attachments, auto-type), under new identities.
 */
import * as kdbxweb from 'kdbxweb'
import { makeCredentials, openDatabase, WrongKeyError, NotKeePassError, type Kdbx } from './database'
import { customDataRead } from './customData'
import { emptyEntry, FieldNames, type ImportedEntry } from './importEntry'
import { WrongPasswordError } from './importCrypto'

/** A group of a KeePass 1.x file: its path of names from the top, and its icon. */
export interface ImportedGroup {
  path: string[]
  icon: number
}

/** What a KeePass 1.x file holds. */
export interface KeePass1Import {
  entries: ImportedEntry[]
  groups: ImportedGroup[]
  /** Meta-stream entries (KeePass's own data: tree state, custom icons), left out. */
  meta: number
}

/** Why a KeePass file can't be read. */
export class KeePassRefused extends Error {
  constructor(readonly reason: 'twofish' | 'not-format' | 'damaged') {
    super(reason)
  }
}

type Bytes = Uint8Array<ArrayBuffer>
const subtle = (): SubtleCrypto => globalThis.crypto.subtle
const sha256 = async (...parts: Uint8Array[]): Promise<Bytes> => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    all.set(p, at)
    at += p.length
  }
  return new Uint8Array(await subtle().digest('SHA-256', all)) as Bytes
}

// ---------------------------------------------------------------- KeePass 1.x database (.kdb)

const KDB_SIG1 = 0x9aa2d903
const KDB_SIG2 = 0xb54bfb65
const FLAG_RIJNDAEL = 2
const FLAG_TWOFISH = 8
const HEADER_SIZE = 124
/** Beyond this, the file is taken as damaged rather than spending minutes on it. */
const MAX_ROUNDS = 200_000_000
/** Blocks encrypted per call while transforming the key. */
const CHUNK_BLOCKS = 1 << 16

/** Whether the data starts like a KeePass 1.x database. */
export const isKdb = (data: ArrayBuffer): boolean => data.byteLength >= 8 && new DataView(data).getUint32(0, true) === KDB_SIG1 && new DataView(data).getUint32(4, true) === KDB_SIG2

/**
 * `rounds` AES encryptions of a 16-byte block with `seed` as key (KeePass's key transformation). Web Crypto has no ECB,
 * but CBC with a zero IV over [x, 0, 0, …] gives E(x), E(E(x)), …: each block is the one before, encrypted again.
 */
async function transformBlock(block: Uint8Array, key: CryptoKey, rounds: number): Promise<Bytes> {
  let x = new Uint8Array(block) as Bytes
  const zero = new Uint8Array(16)
  for (let left = rounds; left > 0; ) {
    const n = Math.min(left, CHUNK_BLOCKS)
    const plain = new Uint8Array(n * 16)
    plain.set(x)
    const out = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv: zero }, key, plain))
    x = out.slice((n - 1) * 16, n * 16) as Bytes
    left -= n
  }
  return x
}

/** A KeePass 1.x key file's key: 32 bytes as they are, 64 hex digits decoded, anything else hashed. */
async function kdbKeyFileKey(data: ArrayBuffer): Promise<Bytes> {
  const bytes = new Uint8Array(data)
  if (bytes.length === 32) return new Uint8Array(bytes) as Bytes
  if (bytes.length === 64) {
    const hex = new TextDecoder().decode(bytes)
    if (/^[0-9a-f]{64}$/i.test(hex)) return Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)) as Bytes
  }
  return sha256(bytes)
}

/** The password as KeePass 1.x may have stored it: UTF-8, or Windows-1252 (older versions). */
function passwordForms(password: string): Uint8Array[] {
  const utf8 = new TextEncoder().encode(password)
  if (/^[\x20-\x7e]*$/.test(password)) return [utf8]
  const decoder = new TextDecoder('windows-1252')
  const table = new Map<string, number>()
  for (let b = 0; b < 256; b++) table.set(decoder.decode(new Uint8Array([b])), b)
  const ansi = [...password].map((c) => table.get(c))
  return ansi.every((b) => b !== undefined) ? [utf8, Uint8Array.from(ansi as number[])] : [utf8]
}

/** The date in KeePass 1.x's 5 packed bytes; null for "never" (2999-12-28). */
function packedDate(b: Uint8Array): Date | null {
  if (b.length < 5) return null
  const year = (b[0] << 6) | (b[1] >> 2)
  const month = ((b[1] & 3) << 2) | (b[2] >> 6)
  const day = (b[2] >> 1) & 31
  const hour = ((b[2] & 1) << 4) | (b[3] >> 4)
  const minute = ((b[3] & 15) << 2) | (b[4] >> 6)
  const second = b[4] & 63
  if (year >= 2999 || year < 1970 || month < 1 || month > 12 || day < 1) return null
  return new Date(year, month - 1, day, hour, minute, second)
}

/** A KeePass 1.x field's text: UTF-8, ending with a zero byte. */
const cString = (b: Uint8Array): string => {
  const end = b.indexOf(0)
  return new TextDecoder().decode(end < 0 ? b : b.subarray(0, end))
}

interface KdbGroup {
  id: number
  name: string
  icon: number
  level: number
}

/** The groups and entries of a decrypted KeePass 1.x database. */
function kdbContents(content: Uint8Array, groupCount: number, entryCount: number): KeePass1Import {
  const view = new DataView(content.buffer, content.byteOffset, content.byteLength)
  let at = 0
  /** Reads one record's fields until the end marker, calling `field` for each. */
  const record = (field: (type: number, data: Uint8Array) => void): void => {
    for (;;) {
      if (at + 6 > content.length) throw new KeePassRefused('damaged')
      const type = view.getUint16(at, true)
      const size = view.getUint32(at + 2, true)
      at += 6
      if (at + size > content.length) throw new KeePassRefused('damaged')
      const data = content.subarray(at, at + size)
      at += size
      if (type === 0xffff) return
      field(type, data)
    }
  }
  const u32 = (d: Uint8Array): number => (d.length >= 4 ? new DataView(d.buffer, d.byteOffset, 4).getUint32(0, true) : 0)
  const u16 = (d: Uint8Array): number => (d.length >= 2 ? new DataView(d.buffer, d.byteOffset, 2).getUint16(0, true) : 0)

  const groups: KdbGroup[] = []
  for (let i = 0; i < groupCount; i++) {
    const g: KdbGroup = { id: 0, name: '', icon: 48, level: 0 }
    record((type, d) => {
      if (type === 1) g.id = u32(d)
      else if (type === 2) g.name = cString(d)
      else if (type === 7) g.icon = u32(d)
      else if (type === 8) g.level = u16(d)
    })
    groups.push(g)
  }
  // The tree, from the groups' order and levels.
  const paths = new Map<number, string[]>()
  const stack: string[] = []
  const out: KeePass1Import = { entries: [], groups: [], meta: 0 }
  for (const g of groups) {
    stack.length = Math.min(stack.length, g.level)
    const path = [...stack, g.name || 'Group']
    stack.push(g.name || 'Group')
    paths.set(g.id, path)
    out.groups.push({ path, icon: g.icon })
  }

  for (let i = 0; i < entryCount; i++) {
    const e = emptyEntry()
    const names = new FieldNames(e)
    let group = 0
    let attachName = ''
    let attachData: Uint8Array | null = null
    record((type, d) => {
      switch (type) {
        case 2:
          group = u32(d)
          break
        case 3:
          e.icon = u32(d)
          break
        case 4:
          e.title = cString(d)
          break
        case 5:
          e.url = cString(d)
          break
        case 6:
          e.username = cString(d)
          break
        case 7:
          e.password = cString(d)
          break
        case 8:
          e.notes = cString(d)
          break
        case 9:
          e.created = packedDate(d)
          break
        case 10:
          e.modified = packedDate(d)
          break
        case 11:
          e.accessed = packedDate(d)
          break
        case 12:
          e.expires = packedDate(d)
          break
        case 13:
          attachName = cString(d)
          break
        case 14:
          attachData = d
          break
      }
    })
    // KeePass's own data, kept as entries.
    if (attachName === 'bin-stream' && e.title === 'Meta-Info' && e.username === 'SYSTEM' && e.url === '$') {
      out.meta++
      continue
    }
    if (attachData && attachName) names.attach(attachName, (attachData as Uint8Array).slice().buffer as ArrayBuffer)
    e.path = paths.get(group) ?? []
    out.entries.push(e)
  }
  return out
}

/** Reads a KeePass 1.x database with its master password and/or key file. */
export async function readKdb(data: ArrayBuffer, password: string | null, keyFile: ArrayBuffer | null): Promise<KeePass1Import> {
  if (data.byteLength < HEADER_SIZE || !isKdb(data)) throw new KeePassRefused('not-format')
  const view = new DataView(data)
  const flags = view.getUint32(8, true)
  const version = view.getUint32(12, true)
  if ((version & 0xffffff00) !== (0x00030004 & 0xffffff00)) throw new KeePassRefused('not-format')
  if (flags & FLAG_TWOFISH) throw new KeePassRefused('twofish')
  if (!(flags & FLAG_RIJNDAEL)) throw new KeePassRefused('not-format')
  const bytes = new Uint8Array(data)
  const masterSeed = bytes.slice(16, 32)
  const iv = bytes.slice(32, 48)
  const groupCount = view.getUint32(48, true)
  const entryCount = view.getUint32(52, true)
  const contentHash = bytes.slice(56, 88)
  const transformSeed = bytes.slice(88, 120)
  const rounds = view.getUint32(120, true)
  if (rounds > MAX_ROUNDS) throw new KeePassRefused('damaged')
  const body = bytes.slice(HEADER_SIZE)
  if (body.length === 0 || body.length % 16) throw new KeePassRefused('damaged')

  const fileKey = keyFile ? await kdbKeyFileKey(keyFile) : null
  const forms = password ? passwordForms(password) : [null]
  const seedKey = await subtle().importKey('raw', transformSeed, 'AES-CBC', false, ['encrypt'])
  for (const form of forms) {
    const passwordKey = form ? await sha256(form) : null
    const composite = passwordKey && fileKey ? await sha256(passwordKey, fileKey) : (passwordKey ?? fileKey)
    if (!composite) throw new WrongPasswordError()
    const transformed = await sha256(await transformBlock(composite.subarray(0, 16), seedKey, rounds), await transformBlock(composite.subarray(16, 32), seedKey, rounds))
    const finalKey = await sha256(masterSeed, transformed)
    let content: Uint8Array
    try {
      const key = await subtle().importKey('raw', finalKey, 'AES-CBC', false, ['decrypt'])
      content = new Uint8Array(await subtle().decrypt({ name: 'AES-CBC', iv }, key, body))
    } catch {
      continue
    }
    const hash = await sha256(content)
    if (hash.every((b, i) => b === contentHash[i])) return kdbContents(content, groupCount, entryCount)
  }
  throw new WrongPasswordError()
}

// ---------------------------------------------------------------- XML exports

/** The root element's name of an XML file: "KeePassFile" (2.x), "pwlist" (1.x). */
export function xmlRoot(text: string): string {
  try {
    return kdbxweb.XmlUtils.parse(text).documentElement?.nodeName ?? ''
  } catch {
    return ''
  }
}

/** A KeePass 1.x XML time: local, "2006-11-10T13:32:12". */
function xmlTime(text: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(text.trim())
  if (!m || Number(m[1]) >= 2999) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
}

/** The `<pwlist>` export of KeePass 1.x. */
export function readKeePass1Xml(text: string): KeePass1Import {
  let doc: Document
  try {
    doc = kdbxweb.XmlUtils.parse(text)
  } catch {
    throw new KeePassRefused('not-format')
  }
  if (doc.documentElement?.nodeName !== 'pwlist') throw new KeePassRefused('not-format')
  const out: KeePass1Import = { entries: [], groups: [], meta: 0 }
  const seen = new Set<string>()
  const children = (el: Element): Element[] => Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1)
  for (const item of children(doc.documentElement).filter((n) => n.nodeName === 'pwentry')) {
    const e = emptyEntry()
    const names = new FieldNames(e)
    let attachName = ''
    let attachData = ''
    for (const f of children(item)) {
      const value = f.textContent ?? ''
      switch (f.nodeName) {
        case 'group': {
          const tree = f.getAttribute('tree')
          e.path = [...(tree ? tree.split('\\') : []), value].map((p) => p.trim()).filter(Boolean)
          break
        }
        case 'title':
          e.title = value
          break
        case 'username':
          e.username = value
          break
        case 'url':
          e.url = value
          break
        case 'password':
          e.password = value
          break
        case 'notes':
          e.notes = value
          break
        case 'image':
          e.icon = Number.parseInt(value, 10) || 0
          break
        case 'creationtime':
          e.created = xmlTime(value)
          break
        case 'lastmodtime':
          e.modified = xmlTime(value)
          break
        case 'lastaccesstime':
          e.accessed = xmlTime(value)
          break
        case 'expiretime':
          e.expires = f.getAttribute('expires') === 'false' ? null : xmlTime(value)
          break
        case 'attachdesc':
          attachName = value
          break
        case 'attachment':
          attachData = value
          break
      }
    }
    if (attachName && attachData) {
      try {
        const bin = atob(attachData.replace(/\s/g, ''))
        names.attach(attachName, Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer)
      } catch {
        // Not base64: the attachment is left out.
      }
    }
    for (let i = 1; i <= e.path.length; i++) {
      const key = e.path.slice(0, i).join('\u0000')
      if (!seen.has(key)) {
        seen.add(key)
        out.groups.push({ path: e.path.slice(0, i), icon: 48 })
      }
    }
    out.entries.push(e)
  }
  return out
}

/** The XML export of KeePass 2.x (or KeePassXC), as a database. */
export async function readKeePass2Xml(text: string): Promise<Kdbx> {
  try {
    const db = await kdbxweb.Kdbx.loadXml(text, makeCredentials('x'))
    customDataRead(db)
    return db
  } catch {
    throw new KeePassRefused('not-format')
  }
}

/** Another KDBX database, with its credentials. */
export async function readKdbx(data: ArrayBuffer, password: string | null, keyFile: ArrayBuffer | null): Promise<Kdbx> {
  if (password === null && !keyFile) throw new WrongPasswordError()
  try {
    return await openDatabase(data, password ?? '', keyFile)
  } catch (err) {
    if (err instanceof WrongKeyError) throw new WrongPasswordError()
    if (err instanceof NotKeePassError) throw new KeePassRefused('not-format')
    throw new KeePassRefused('damaged')
  }
}
