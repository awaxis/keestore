/**
 * Exports (CR-066): the entries of a scope (the database, a group, entries) as CSV or KeePass XML, in clear. The vault
 * engine makes the file for the main process only, which encrypts it if asked and writes it.
 */
import * as kdbxweb from 'kdbxweb'
import type { CustomField, ExportCount, ExportOptions } from '@shared/engine'
import { fieldText, isInside, makeCredentials, recycleBin, StdField, type Entry, type Group, type Kdbx } from './database'
import { customDataRead } from './customData'
import { isTotpField, readTotp, writeTotp } from './totp'
import { isUrlField } from './urls'

/** The scope's group is no longer in the database. */
export class ScopeGoneError extends Error {}

/** An entry of the export, with the names of its groups from the top (the root's name first). */
interface Exported {
  entry: Entry
  path: string[]
}

/** The groups and entries of the scope, in the order of the tree. Throws when the scope's items are gone. */
function scopeItems(db: Kdbx, options: ExportOptions): { entries: Exported[]; groups: Group[] } {
  const bin = recycleBin(db)
  const left = (item: Entry | Group): boolean => !options.recycleBin && !!bin && isInside(item, bin)
  const root = db.getDefaultGroup()
  const pathOf = (g: Group | undefined): string[] => {
    const names: string[] = []
    for (let x = g; x; x = x.parentGroup) names.unshift(x.name ?? '')
    return names
  }
  const entries: Exported[] = []
  const groups: Group[] = []
  const walk = (g: Group): void => {
    if (left(g)) return
    groups.push(g)
    for (const e of g.entries) entries.push({ entry: e, path: pathOf(g) })
    for (const c of g.groups) walk(c)
  }
  const scope = options.scope
  if (scope.kind === 'database') walk(root)
  else if (scope.kind === 'group') {
    const g = [...root.allGroups()].find((x) => x.uuid.id === scope.group)
    if (!g) throw new ScopeGoneError()
    // A group the user picked is exported even when it is in the Recycle Bin.
    const was = options.recycleBin
    options = { ...options, recycleBin: was || (!!bin && isInside(g, bin)) }
    walk(g)
  } else {
    const wanted = new Set(scope.entries)
    for (const e of root.allEntries()) if (wanted.has(e.uuid.id)) entries.push({ entry: e, path: pathOf(e.parentGroup) })
  }
  return { entries, groups }
}

export function exportCount(db: Kdbx, options: ExportOptions): ExportCount {
  const { entries, groups } = scopeItems(db, options)
  return { entries: entries.length, groups: Math.max(0, groups.length - (options.scope.kind === 'entries' ? 0 : 1)) }
}

// ---------------------------------------------------------------- CSV

const quote = (v: string): string => `"${v.replace(/"/g, '""')}"`
const csvLine = (values: string[]): string => values.map(quote).join(',')
const isoTime = (d: Date | undefined): string => (d ? d.toISOString().replace(/\.\d{3}Z$/, 'Z') : '')

function customFields(e: Entry): CustomField[] {
  const out: CustomField[] = []
  for (const [key, v] of e.fields) {
    if ((Object.values(StdField) as string[]).includes(key)) continue
    out.push({ key, value: v instanceof kdbxweb.ProtectedValue ? v.getText() : v, protected: v instanceof kdbxweb.ProtectedValue })
  }
  return out
}

/** The entry's one-time password as an otpauth URI, whichever fields hold it. */
function totpUri(e: Entry, fields: CustomField[]): string {
  const otp = fields.find((f) => f.key === 'otp')?.value
  if (otp && /^otpauth:/i.test(otp.trim())) return otp.trim()
  const t = readTotp(fields)
  if (!t) return ''
  return writeTotp([], t, fieldText(e, StdField.Title), fieldText(e, StdField.UserName)).find((f) => f.key === 'otp')?.value ?? ''
}

/** The scope as CSV, UTF-8 with a header row, in the chosen style. */
export function toCsv(db: Kdbx, options: ExportOptions): string {
  const style = options.csv?.style ?? 'keepass'
  const { entries } = scopeItems(db, options)
  const text = (e: Entry, key: string): string => fieldText(e, key)
  const lines: string[] = []
  if (style === 'browser') {
    lines.push(csvLine(['name', 'url', 'username', 'password', 'note']))
    for (const { entry: e } of entries) lines.push(csvLine([text(e, StdField.Title), text(e, StdField.URL), text(e, StdField.UserName), text(e, StdField.Password), text(e, StdField.Notes)]))
  } else if (style === 'keepass1') {
    lines.push(csvLine(['Account', 'Login Name', 'Password', 'Web Site', 'Comments']))
    for (const { entry: e } of entries) lines.push(csvLine([text(e, StdField.Title), text(e, StdField.UserName), text(e, StdField.Password), text(e, StdField.URL), text(e, StdField.Notes)]))
  } else {
    const more = options.csv ?? { customFields: false, tags: false, expiry: false, urls: false }
    const custom = new Map<string, true>()
    if (more.customFields) for (const { entry: e } of entries) for (const f of customFields(e)) if (!isTotpField(f.key) && !isUrlField(f.key)) custom.set(f.key, true)
    const head = ['Group', 'Title', 'Username', 'Password', 'URL', 'Notes', 'TOTP', 'Icon', 'Last Modified', 'Created']
    if (more.tags) head.push('Tags')
    if (more.expiry) head.push('Expires')
    if (more.urls) head.push('Additional URLs')
    lines.push(csvLine([...head, ...custom.keys()]))
    for (const { entry: e, path } of entries) {
      const fields = customFields(e)
      const row = [path.join('/'), text(e, StdField.Title), text(e, StdField.UserName), text(e, StdField.Password), text(e, StdField.URL), text(e, StdField.Notes), totpUri(e, fields), String(e.icon ?? 0), isoTime(e.times.lastModTime), isoTime(e.times.creationTime)]
      if (more.tags) row.push(e.tags.join(','))
      if (more.expiry) row.push(e.times.expires ? isoTime(e.times.expiryTime) : '')
      if (more.urls) row.push(fields.filter((f) => isUrlField(f.key)).map((f) => f.value).join('\n'))
      for (const key of custom.keys()) row.push(fields.find((f) => f.key === key)?.value ?? '')
      lines.push(csvLine(row))
    }
  }
  return lines.join('\r\n') + '\r\n'
}

// ---------------------------------------------------------------- KeePass 1.x XML

const xmlEscape = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r?\n/g, '&#10;')
const pad = (n: number): string => String(n).padStart(2, '0')
/** KeePass 1.x XML times: local, to the second. */
const localTime = (d: Date | undefined): string => (d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : '')
const uuidHex = (e: Entry): string => Array.from(new Uint8Array(e.uuid.toBytes() ?? new ArrayBuffer(0)), (b) => b.toString(16).padStart(2, '0')).join('')

/** The `<pwlist>` of KeePass 1.x: groups (as paths below the root) and the standard fields of each entry. */
export function toKeePass1Xml(db: Kdbx, options: ExportOptions): string {
  const { entries } = scopeItems(db, options)
  const out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', '<pwlist>']
  for (const { entry: e, path } of entries) {
    // KeePass 1.x has no root group: the root's own name is left out.
    const groups = path.slice(1)
    const group = groups[groups.length - 1] ?? (path[0] || 'General')
    const tree = groups.slice(0, -1).join('\\')
    out.push('<pwentry>')
    out.push(`\t<group${tree ? ` tree="${xmlEscape(tree)}"` : ''}>${xmlEscape(group)}</group>`)
    out.push(`\t<title>${xmlEscape(fieldText(e, StdField.Title))}</title>`)
    out.push(`\t<username>${xmlEscape(fieldText(e, StdField.UserName))}</username>`)
    out.push(`\t<url>${xmlEscape(fieldText(e, StdField.URL))}</url>`)
    out.push(`\t<password>${xmlEscape(fieldText(e, StdField.Password))}</password>`)
    out.push(`\t<notes>${xmlEscape(fieldText(e, StdField.Notes))}</notes>`)
    out.push(`\t<uuid>${uuidHex(e)}</uuid>`)
    out.push(`\t<image>${e.icon ?? 0}</image>`)
    out.push(`\t<creationtime>${localTime(e.times.creationTime)}</creationtime>`)
    out.push(`\t<lastmodtime>${localTime(e.times.lastModTime)}</lastmodtime>`)
    out.push(`\t<lastaccesstime>${localTime(e.times.lastAccessTime)}</lastaccesstime>`)
    out.push(e.times.expires && e.times.expiryTime ? `\t<expiretime expires="true">${localTime(e.times.expiryTime)}</expiretime>` : '\t<expiretime expires="false">2999-12-28T23:59:59</expiretime>')
    out.push('</pwentry>')
  }
  out.push('</pwlist>')
  return out.join('\n') + '\n'
}

// ---------------------------------------------------------------- KeePass 2.x XML

/**
 * The scope as KeePass 2.x XML: everything about it (custom fields, attachments, history, icons, tags, auto-type),
 * secrets in clear, as KeePass writes it. A group becomes the root; entries keep their groups, and nothing else.
 */
export async function toKeePass2Xml(db: Kdbx, options: ExportOptions): Promise<string> {
  const { entries, groups } = scopeItems(db, options)
  const keepEntries = new Set(entries.map((x) => x.entry.uuid.id))
  const keepGroups = new Set(groups.map((g) => g.uuid.id))
  if (options.scope.kind === 'entries') for (const { entry } of entries) for (let g = entry.parentGroup; g; g = g.parentGroup) keepGroups.add(g.uuid.id)
  // A copy of the database, cut down to the scope: the open one is never changed.
  const copy = await kdbxweb.Kdbx.loadXml(await db.saveXml(), makeCredentials('x'))
  customDataRead(copy)
  const prune = (g: Group): void => {
    g.groups = g.groups.filter((c) => keepGroups.has(c.uuid.id))
    g.entries = g.entries.filter((e) => keepEntries.has(e.uuid.id))
    for (const c of g.groups) prune(c)
  }
  let root = copy.getDefaultGroup()
  if (options.scope.kind === 'group') {
    const id = options.scope.group
    root = [...root.allGroups()].find((g) => g.uuid.id === id) ?? root
    copy.groups = [root]
    root.parentGroup = undefined
  }
  prune(root)
  copy.deletedObjects = []
  if (!options.recycleBin || !keepGroups.has(copy.meta.recycleBinUuid?.id ?? '')) copy.meta.recycleBinUuid = undefined
  return copy.saveXml(true)
}
