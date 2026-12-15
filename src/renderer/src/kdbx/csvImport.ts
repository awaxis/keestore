/**
 * CSV import (CR-063): reading the text (encoding, separator, quotes), recognising the exports of known
 * apps from their header, and turning rows into entries as the column mapping says. Pure functions:
 * the vault engine runs them on the file's bytes, the window only sees a preview.
 */
import type { ColumnTarget, CsvOptions, CsvEncoding, ImportField } from '@shared/engine'
import { parseTotp, writeTotp } from './totp'
import { nextUrlKey } from './urls'

// ---------------------------------------------------------------- text

export const DEFAULT_CSV_OPTIONS: CsvOptions = {
  encoding: 'auto',
  separator: '',
  qualifier: '"',
  escape: 'double',
  header: null,
  trim: true,
  skipEmpty: true,
  dateOrder: 'auto',
  groupSeparator: '/'
}

const startsWith = (b: Uint8Array, ...sig: number[]): boolean => sig.every((v, i) => b[i] === v)

/** The text of the file, and the encoding read: from its byte order mark, else UTF-8 when valid, else Windows-1252. */
export function decodeCsv(data: ArrayBuffer, encoding: CsvEncoding): { text: string; encoding: Exclude<CsvEncoding, 'auto'> } {
  const bytes = new Uint8Array(data)
  let chosen: Exclude<CsvEncoding, 'auto'>
  if (encoding !== 'auto') chosen = encoding
  else if (startsWith(bytes, 0xef, 0xbb, 0xbf)) chosen = 'utf-8'
  else if (startsWith(bytes, 0xff, 0xfe)) chosen = 'utf-16le'
  else if (startsWith(bytes, 0xfe, 0xff)) chosen = 'utf-16be'
  else {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      chosen = 'utf-8'
    } catch {
      chosen = 'windows-1252'
    }
  }
  // The decoder drops the byte order mark of its own encoding.
  return { text: new TextDecoder(chosen).decode(bytes), encoding: chosen }
}

/** The records of a CSV text. Values may span several lines inside the qualifier. */
export function parseCsv(text: string, o: Pick<CsvOptions, 'separator' | 'qualifier' | 'escape' | 'trim' | 'skipEmpty'>, limit = Infinity): string[][] {
  const sep = o.separator || ','
  const q = o.qualifier
  const records: string[][] = []
  let record: string[] = []
  let value = ''
  let quoted = false
  let wasQuoted = false
  /** A quoted value ended: spaces up to the separator are left out. */
  let closed = false
  const endValue = (): void => {
    record.push(o.trim && !wasQuoted ? value.trim() : value)
    value = ''
    wasQuoted = false
    closed = false
  }
  const endRecord = (): void => {
    endValue()
    if (!o.skipEmpty || record.some((v) => v !== '')) records.push(record)
    record = []
  }
  for (let i = 0; i < text.length && records.length < limit; i++) {
    const c = text[i]
    if (quoted) {
      if (o.escape === 'backslash' && c === '\\' && i + 1 < text.length) value += text[++i]
      else if (c === q && o.escape === 'double' && text[i + 1] === q) value += text[++i]
      else if (c === q) {
        quoted = false
        closed = true
      } else value += c
    } else if (c === q && !value.trim()) {
      // A qualifier opens a value only at its start; spaces before it go.
      quoted = true
      wasQuoted = true
      value = ''
    } else if (c === sep) endValue()
    else if (closed && (c === ' ' || c === '\t')) continue
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      endRecord()
    } else value += c
  }
  if (records.length < limit && (value !== '' || record.length || wasQuoted)) endRecord()
  return records
}

/** The field separator used in the text: the candidate giving the same number of fields (more than one) on most lines. */
export function detectSeparator(text: string, o: Pick<CsvOptions, 'qualifier' | 'escape'>): string {
  let best = { sep: ',', score: 0 }
  for (const sep of [',', ';', '\t', '|']) {
    const rows = parseCsv(text, { ...o, separator: sep, trim: false, skipEmpty: true }, 20)
    if (!rows.length) continue
    const counts = new Map<number, number>()
    for (const r of rows) counts.set(r.length, (counts.get(r.length) ?? 0) + 1)
    const [width, same] = [...counts].sort((a, b) => b[1] - a[1])[0]
    const score = width > 1 ? same * 1000 + width : 0
    if (score > best.score) best = { sep, score }
  }
  return best.sep
}

// ---------------------------------------------------------------- formats

/** A header name reduced to letters and digits, for comparing. */
const norm = (h: string): string => h.toLowerCase().replace(/[^a-z0-9]/g, '')

const SYNONYMS: Record<ImportField, string[]> = {
  title: ['title', 'name', 'account', 'accountname', 'entry', 'entryname', 'itemname', 'sitename', 'service'],
  username: ['username', 'user', 'login', 'loginname', 'loginusername', 'userid', 'benutzername', 'utilisateur', 'identifiant'],
  email: ['email', 'emailaddress', 'mail', 'courriel'],
  password: ['password', 'pass', 'passwd', 'pwd', 'loginpassword', 'motdepasse', 'passwort'],
  url: ['url', 'urls', 'website', 'websiteurl', 'loginuri', 'uri', 'link', 'site', 'siteweb', 'webadresse'],
  notes: ['notes', 'note', 'comments', 'comment', 'extra', 'description', 'remarques'],
  group: ['group', 'folder', 'vault', 'grouping', 'grouppath', 'path', 'groupe', 'dossier', 'gruppe', 'ordner'],
  tags: ['tags', 'tag', 'labels', 'label'],
  totp: ['totp', 'otp', 'otpauth', 'logintotp', 'onetimepassword', '2fa', 'twofactor', 'authenticator'],
  created: ['created', 'creationtime', 'createtime', 'timecreated', 'datecreated', 'creationdate', 'createdat'],
  modified: ['lastmodified', 'modified', 'modifytime', 'timepasswordchanged', 'modificationtime', 'lastmodificationtime', 'datemodified', 'updated', 'updatedat'],
  expires: ['expires', 'expiry', 'expirytime', 'expirationdate', 'expiration', 'expiresat'],
  icon: ['icon'],
  fields: ['fields', 'customfields']
}
const FIELD_OF = new Map<string, ImportField>(Object.entries(SYNONYMS).flatMap(([field, names]) => names.map((n) => [n, field as ImportField])))

/** Columns of known exports that hold nothing for KeePass. */
const IGNORED = new Set(['guid', 'httprealm', 'formactionorigin', 'timelastused', 'favorite', 'reprompt', 'type', 'archived', 'id', 'uuid'])

interface Format {
  id: string
  /** The normalized header names it has. */
  has: string[]
}

/** Known exports, most specific first: their header gives them away. */
const FORMATS: Format[] = [
  { id: 'bitwarden', has: ['folder', 'favorite', 'type', 'name', 'fields', 'loginuri', 'loginusername', 'loginpassword'] },
  { id: 'proton', has: ['name', 'url', 'email', 'username', 'password', 'note', 'totp', 'vault'] },
  { id: '1password', has: ['title', 'url', 'username', 'password', 'otpauth', 'favorite', 'archived'] },
  { id: 'firefox', has: ['url', 'username', 'password', 'httprealm', 'formactionorigin'] },
  { id: 'keepassxc', has: ['group', 'title', 'username', 'password', 'url', 'notes', 'totp', 'icon', 'lastmodified', 'created'] },
  { id: 'safari', has: ['title', 'url', 'username', 'password', 'notes', 'otpauth'] },
  { id: 'keepass', has: ['account', 'loginname', 'password', 'website', 'comments'] },
  { id: 'chrome', has: ['name', 'url', 'username', 'password'] }
]

/** The names shown for the formats recognised. */
export const FORMAT_NAMES: Record<string, string> = {
  keepass: 'KeePass CSV',
  keepassxc: 'KeePassXC CSV',
  chrome: 'Chrome, Edge, Brave, Opera, Vivaldi',
  firefox: 'Firefox',
  safari: 'Safari',
  bitwarden: 'Bitwarden CSV',
  '1password': '1Password CSV',
  proton: 'Proton Pass CSV'
}

export function detectFormat(headers: string[]): string | null {
  const names = new Set(headers.map(norm))
  return FORMATS.find((f) => f.has.every((h) => names.has(h)))?.id ?? null
}

/** Whether a first record looks like a header: two or more of its names are known. */
export function looksLikeHeader(record: string[]): boolean {
  return record.filter((h) => FIELD_OF.has(norm(h)) || IGNORED.has(norm(h))).length >= 2
}

/** Without a header: KeePass 1.x's order (title, user name, password, URL, notes), the rest ignored. */
const BY_POSITION: ImportField[] = ['title', 'username', 'password', 'url', 'notes']

/** The mapping suggested for these columns. Unknown names become custom fields: nothing is lost. */
export function suggestMapping(headers: string[] | null, width: number): ColumnTarget[] {
  if (!headers) return Array.from({ length: width }, (_, i): ColumnTarget => (BY_POSITION[i] ? { kind: 'field', field: BY_POSITION[i] } : { kind: 'ignore' }))
  const used = new Set<ImportField>()
  return Array.from({ length: width }, (_, i): ColumnTarget => {
    const name = headers[i] ?? ''
    const n = norm(name)
    const field = FIELD_OF.get(n)
    // A field taken by an earlier column: notes and URLs gather several, the others become custom fields.
    if (field && (!used.has(field) || field === 'notes' || field === 'url')) {
      used.add(field)
      return { kind: 'field', field }
    }
    if (!n || IGNORED.has(n)) return { kind: 'ignore' }
    return { kind: 'custom', name: name.trim(), protected: /pass|secret|pin|cvv|cvc|key/i.test(name) }
  })
}

// ---------------------------------------------------------------- values

/** The order of day, month and year in the dates of a column, read from its values. */
export function dateOrderOf(values: string[]): 'dmy' | 'mdy' | 'ymd' {
  for (const v of values) {
    const m = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})/.exec(v.trim())
    if (!m) continue
    if (m[1].length === 4) return 'ymd'
    if (Number(m[1]) > 12) return 'dmy'
    if (Number(m[2]) > 12) return 'mdy'
  }
  return 'dmy'
}

/** A date as exports write them: ISO, seconds or milliseconds since 1970, or day, month and year in `order`. */
export function parseDate(value: string, order: 'dmy' | 'mdy' | 'ymd'): Date | null {
  const v = value.trim()
  if (!v) return null
  if (/^\d{9,13}$/.test(v)) {
    const n = Number(v)
    return new Date(n > 1e11 ? n : n * 1000)
  }
  const m = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(v)
  if (m && !(m[1].length === 4 && /^\d{4}-\d{2}-\d{2}T/.test(v))) {
    const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const [y, mo, d] = m[1].length === 4 || order === 'ymd' ? [a, b, c] : order === 'mdy' ? [c, a, b] : [c, b, a]
    const year = y < 100 ? 2000 + y : y
    const date = new Date(year, mo - 1, d, Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0))
    return date.getMonth() === mo - 1 && date.getDate() === d ? date : null
  }
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : new Date(t)
}

/** Several URLs in one value, as some exports write them (comma or line separated). */
function splitUrls(value: string): string[] {
  const v = value.trim()
  if (!v) return []
  if ((v.match(/:\/\//g) ?? []).length < 2 && !v.includes('\n')) return [v]
  return v.split(/\s*[\n,]\s*/).map((u) => u.trim()).filter(Boolean)
}

/** The host of a URL, for an entry without a title. */
function hostOf(url: string): string {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

// ---------------------------------------------------------------- entries

export interface ImportedField {
  key: string
  value: string
  protected: boolean
}

/** An entry read from a row, as the vault puts it in the database. */
export interface ImportedEntry {
  /** Its group, below the import's group: names from the top. */
  path: string[]
  title: string
  username: string
  password: string
  url: string
  notes: string
  tags: string[]
  icon: number | null
  created: Date | null
  modified: Date | null
  expires: Date | null
  /** Custom fields: additional URLs and the one-time password included. */
  fields: ImportedField[]
}

export interface CsvTable {
  headers: string[] | null
  rows: string[][]
  /** The options as read: encoding, separator and header resolved. */
  options: CsvOptions
  format: string | null
}

/** Reads the file's records with these options; what they leave to be found ('auto', '' or null) is found. */
export function readTable(data: ArrayBuffer, asked: CsvOptions): CsvTable {
  const { text, encoding } = decodeCsv(data, asked.encoding)
  const separator = asked.separator || detectSeparator(text, asked)
  const records = parseCsv(text, { ...asked, separator })
  const header = asked.header ?? (records.length > 0 && looksLikeHeader(records[0]))
  const headers = header ? (records[0] ?? []) : null
  const rows = header ? records.slice(1) : records
  return { headers, rows, options: { ...asked, encoding, separator, header }, format: headers ? detectFormat(headers) : null }
}

/** The number of columns: the widest record. */
export const tableWidth = (t: CsvTable): number => Math.max(t.headers?.length ?? 0, ...t.rows.slice(0, 1000).map((r) => r.length), 0)

/** Whether a column shows as dots in the preview: it holds secrets. */
export const hiddenColumn = (target: ColumnTarget | undefined): boolean =>
  !!target && ((target.kind === 'field' && (target.field === 'password' || target.field === 'totp' || target.field === 'fields')) || (target.kind === 'custom' && target.protected))

/** The first rows as the preview shows them: secrets as dots. */
export function previewRows(t: CsvTable, mapping: ColumnTarget[], count: number): string[][] {
  return t.rows.slice(0, count).map((r) => r.map((v, i) => (v && hiddenColumn(mapping[i]) ? '••••••••' : v)))
}

const STANDARD = new Set(['Title', 'UserName', 'Password', 'URL', 'Notes'])

/** A name no other field of the entry has. */
function freeName(name: string, taken: Set<string>): string {
  const base = name.trim() || 'Field'
  let key = STANDARD.has(base) ? `${base} (2)` : base
  for (let i = 2; taken.has(key); i++) key = `${base} (${i})`
  taken.add(key)
  return key
}

/**
 * The entries of the rows, as the mapping says, and the rows left out (nothing mapped in them).
 * `noTitle`: the title of an entry with neither title, URL nor user name.
 */
export function rowsToEntries(t: CsvTable, mapping: ColumnTarget[], noTitle: string): { entries: ImportedEntry[]; empty: number[] } {
  const header = (i: number): string => t.headers?.[i]?.trim() || `#${i + 1}`
  const orders = new Map<number, 'dmy' | 'mdy' | 'ymd'>()
  const orderOf = (i: number): 'dmy' | 'mdy' | 'ymd' => {
    const asked = t.options.dateOrder
    if (asked !== 'auto') return asked
    if (!orders.has(i)) orders.set(i, dateOrderOf(t.rows.slice(0, 500).map((r) => r[i] ?? '')))
    return orders.get(i)!
  }
  const notesColumns = mapping.filter((m) => m.kind === 'field' && m.field === 'notes').length
  // KeePassXC writes the root group's name first in every path.
  const groupColumn = mapping.findIndex((m) => m.kind === 'field' && m.field === 'group')
  const splitPath = (v: string): string[] => v.split(t.options.groupSeparator).map((p) => p.trim()).filter(Boolean)
  const firsts = groupColumn >= 0 ? new Set(t.rows.map((r) => splitPath(r[groupColumn] ?? '')[0]).filter(Boolean)) : new Set<string>()
  const dropRoot = t.format === 'keepassxc' && firsts.size === 1

  const entries: ImportedEntry[] = []
  const empty: number[] = []
  t.rows.forEach((row, r) => {
    const e: ImportedEntry = { path: [], title: '', username: '', password: '', url: '', notes: '', tags: [], icon: null, created: null, modified: null, expires: null, fields: [] }
    const taken = new Set<string>()
    const urls: string[] = []
    const notes: string[] = []
    let email = ''
    let totp = ''
    let any = false
    mapping.forEach((m, i) => {
      const raw = row[i] ?? ''
      const v = raw.trim()
      if (m.kind === 'ignore' || !v) return
      any = true
      if (m.kind === 'custom') {
        e.fields.push({ key: freeName(m.name || header(i), taken), value: raw, protected: m.protected })
        return
      }
      switch (m.field) {
        case 'title':
          e.title ||= v
          break
        case 'username':
          e.username ||= v
          break
        case 'email':
          email ||= v
          break
        case 'password':
          e.password ||= raw
          break
        case 'url':
          urls.push(...splitUrls(v))
          break
        case 'notes':
          notes.push(notesColumns > 1 ? `${header(i)}: ${raw}` : raw)
          break
        case 'group': {
          const path = splitPath(v)
          e.path = dropRoot ? path.slice(1) : path
          break
        }
        case 'tags':
          for (const tag of v.split(/[,;]/).map((x) => x.trim())) if (tag && !e.tags.includes(tag)) e.tags.push(tag)
          break
        case 'totp':
          totp ||= v
          break
        case 'created':
          e.created = parseDate(v, orderOf(i))
          break
        case 'modified':
          e.modified = parseDate(v, orderOf(i))
          break
        case 'expires':
          e.expires = parseDate(v, orderOf(i))
          break
        case 'icon': {
          const n = Number(v)
          if (Number.isInteger(n) && n >= 0 && n < 69) e.icon = n
          break
        }
        case 'fields':
          // Bitwarden writes "name: value" lines.
          for (const line of raw.split(/\r?\n/)) {
            const at = line.indexOf(': ')
            if (at > 0) e.fields.push({ key: freeName(line.slice(0, at), taken), value: line.slice(at + 2), protected: false })
            else if (line.trim()) notes.push(line)
          }
          break
      }
    })
    if (!any) return empty.push(r + 1)
    // An e-mail address is the user name when there is none; otherwise a field of its own.
    if (email && !e.username) e.username = email
    else if (email) e.fields.push({ key: freeName('Email', taken), value: email, protected: false })
    const [first, ...more] = [...new Set(urls)]
    e.url = first ?? ''
    for (const u of more) {
      const key = nextUrlKey([...taken])
      taken.add(key)
      e.fields.push({ key, value: u, protected: false })
    }
    e.notes = notes.join(notesColumns > 1 ? '\n\n' : '\n')
    e.title ||= hostOf(e.url) || e.username || noTitle
    if (totp) {
      const parsed = parseTotp(totp)
      if (parsed && /^otpauth:/i.test(totp)) e.fields.push({ key: freeName('otp', taken), value: totp, protected: true })
      else if (parsed) for (const f of writeTotp([], parsed, e.title, e.username)) e.fields.push({ key: freeName(f.key, taken), value: f.value, protected: f.protected })
      // A value that can't be read stays, as it was.
      else e.fields.push({ key: freeName('TOTP', taken), value: totp, protected: true })
    }
    entries.push(e)
  })
  return { entries, empty }
}
