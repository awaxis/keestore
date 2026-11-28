/**
 * Database side of the KeePassXC-Browser protocol: connections ("associations"),
 * login lookup by URL, per-site access decisions and saving logins.
 *
 * Everything is stored where KeePassXC stores it, so a database works with both
 * apps: connection keys in the database custom data (KPXC_BROWSER_<name>), access
 * decisions in the entry custom data ("KeePassXC-Browser Settings"), and new logins
 * in the "KeePassXC-Browser Passwords" group.
 */
import * as kdbxweb from 'kdbxweb'
import { addEntry, fieldText, findEntry, isExpired, isInside, recycleBin, StdField, type Entry, type Group, type Kdbx } from './database'

const KEY_PREFIX = 'KPXC_BROWSER_'
const CREATED_PREFIX = '_CREATED_'
const ENTRY_SETTINGS = 'KeePassXC-Browser Settings'
const HIDE_ENTRY = 'BrowserHideEntry'
const SKIP_AUTO_SUBMIT = 'BrowserSkipAutoSubmit'
export const BROWSER_GROUP_NAME = 'KeePassXC-Browser Passwords'
const BROWSER_ICON = 1

// ---------------------------------------------------------------- identifiers

/** 32 lowercase hex digits, the form KeePassXC uses for UUIDs in the protocol. */
export function uuidHex(uuid: kdbxweb.KdbxUuid): string {
  return [...new Uint8Array(uuid.bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function uuidFromHex(hex: string): kdbxweb.KdbxUuid | null {
  if (!/^[0-9a-f]{32}$/i.test(hex)) return null
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 16; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return new kdbxweb.KdbxUuid(bytes.buffer)
}

/** SHA-256 (hex) of the root group's UUID: how the extension recognises a database. */
export async function databaseHash(db: Kdbx): Promise<string> {
  const data = new TextEncoder().encode(uuidHex(db.getDefaultGroup().uuid))
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ---------------------------------------------------------------- connections

export interface BrowserConnection {
  id: string
  key: string
  created: string
}

export function browserConnections(db: Kdbx): BrowserConnection[] {
  const out: BrowserConnection[] = []
  for (const [k, item] of db.meta.customData) {
    if (!k.startsWith(KEY_PREFIX) || !item.value) continue
    const id = k.slice(KEY_PREFIX.length)
    out.push({ id, key: item.value, created: db.meta.customData.get(CREATED_PREFIX + id)?.value ?? '' })
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

export function connectionKey(db: Kdbx, id: string): string | null {
  return db.meta.customData.get(KEY_PREFIX + id)?.value ?? null
}

export function addConnection(db: Kdbx, id: string, key: string): void {
  const now = new Date()
  db.meta.customData.set(KEY_PREFIX + id, { value: key, lastModified: now })
  db.meta.customData.set(CREATED_PREFIX + id, { value: now.toLocaleString(), lastModified: now })
}

export function removeConnection(db: Kdbx, id: string): void {
  db.meta.customData.delete(KEY_PREFIX + id)
  db.meta.customData.delete(CREATED_PREFIX + id)
}

/** Whether any of the keys the extension sent belongs to this database. */
export function isConnected(db: Kdbx, keys: { id: string; key: string }[]): boolean {
  return keys.some((k) => typeof k?.id === 'string' && !!k.id && connectionKey(db, k.id) === k.key)
}

// ---------------------------------------------------------------- URL matching

function parseUrl(raw: string): { url: URL; explicitScheme: boolean } | null {
  const text = raw.trim()
  if (!text) return null
  const explicitScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
  try {
    const url = new URL(explicitScheme ? text : `https://${text}`)
    return url.hostname ? { url, explicitScheme } : null
  } catch {
    return null
  }
}

/** The URL field plus KeePassXC's additional URLs (KP2A_URL, KP2A_URL_1, …). */
export function entryUrls(e: Entry): string[] {
  const urls = [fieldText(e, StdField.URL)]
  for (const key of e.fields.keys()) if (/^KP2A_URL(_\d+)?$/.test(key)) urls.push(fieldText(e, key))
  return urls.filter((u) => u.trim())
}

/**
 * How well an entry URL matches the page: 0 = no match. Exact URLs rank highest, then
 * the same host with a matching path, the same host, and finally a parent domain
 * (an entry for example.com also matches login.example.com).
 */
export function urlMatchScore(entryUrl: string, siteUrl: string): number {
  const entry = parseUrl(entryUrl)
  const site = parseUrl(siteUrl)
  if (!entry || !site) return 0
  const e = entry.url
  const s = site.url
  if (entry.explicitScheme && e.protocol !== s.protocol) return 0
  if (e.port && e.port !== s.port) return 0
  const eh = e.hostname.toLowerCase()
  const sh = s.hostname.toLowerCase()
  if (eh === sh) {
    if (`${e.origin}${e.pathname}` === `${s.origin}${s.pathname}`) return 100
    if (e.pathname !== '/' && s.pathname.startsWith(e.pathname)) return 90
    return 80
  }
  if (sh.endsWith(`.${eh}`)) return 60
  return 0
}

// ---------------------------------------------------------------- access decisions

interface EntryAccess {
  Allow: string[]
  Deny: string[]
  Realm: string
}

function readAccess(e: Entry): EntryAccess | null {
  const raw = e.customData?.get(ENTRY_SETTINGS)?.value
  if (!raw) return null
  try {
    const o = JSON.parse(raw)
    return {
      Allow: Array.isArray(o.Allow) ? o.Allow.map(String) : [],
      Deny: Array.isArray(o.Deny) ? o.Deny.map(String) : [],
      Realm: typeof o.Realm === 'string' ? o.Realm : ''
    }
  } catch {
    return null
  }
}

/** Remembers that the user allowed or denied this entry for these hosts. */
export function rememberAccess(e: Entry, hosts: string[], allow: boolean): void {
  const access = readAccess(e) ?? { Allow: [], Deny: [], Realm: '' }
  for (const host of hosts.filter(Boolean)) {
    access.Allow = access.Allow.filter((h) => h !== host)
    access.Deny = access.Deny.filter((h) => h !== host)
    ;(allow ? access.Allow : access.Deny).push(host)
  }
  e.customData ??= new Map()
  e.customData.set(ENTRY_SETTINGS, { value: JSON.stringify(access), lastModified: new Date() })
}

const hostOf = (url: string): string => parseUrl(url)?.url.hostname ?? ''

// ---------------------------------------------------------------- finding logins

export interface LoginMatches {
  /** Entries the user already allowed for this site. */
  allowed: Entry[]
  /** Matching entries the user hasn't decided about yet. */
  toConfirm: Entry[]
  siteHost: string
  formHost: string
}

export function findLogins(db: Kdbx, siteUrl: string, formUrl: string): LoginMatches {
  const bin = recycleBin(db)
  const siteHost = hostOf(siteUrl)
  const formHost = hostOf(formUrl)
  const scored: { e: Entry; score: number }[] = []
  for (const e of db.getDefaultGroup().allEntries()) {
    if (isInside(e, bin) || e.customData?.get(HIDE_ENTRY)?.value === 'true') continue
    const score = Math.max(0, ...entryUrls(e).map((u) => urlMatchScore(u, siteUrl)))
    if (score > 0) scored.push({ e, score })
  }
  scored.sort((a, b) => b.score - a.score || fieldText(a.e, StdField.Title).localeCompare(fieldText(b.e, StdField.Title)))

  const allowed: Entry[] = []
  const toConfirm: Entry[] = []
  for (const { e } of scored) {
    // As in KeePassXC: expired credentials are never sent to the browser.
    if (isExpired(e)) continue
    const access = readAccess(e)
    if (access) {
      const isAllowed = (h: string): boolean => access.Allow.includes(h)
      if (isAllowed(siteHost) && (!formHost || isAllowed(formHost))) {
        allowed.push(e)
        continue
      }
      if (access.Deny.includes(siteHost) || (formHost && access.Deny.includes(formHost))) continue
    }
    toConfirm.push(e)
  }
  return { allowed, toConfirm, siteHost, formHost }
}

/** An entry as the extension expects it in a get-logins reply. */
export function loginJson(e: Entry): Record<string, unknown> {
  const out: Record<string, unknown> = {
    login: fieldText(e, StdField.UserName),
    password: fieldText(e, StdField.Password),
    name: fieldText(e, StdField.Title),
    uuid: uuidHex(e.uuid),
    group: e.parentGroup?.name ?? '',
    stringFields: [...e.fields.keys()].filter((k) => k.startsWith('KPH: ')).map((k) => ({ [k]: fieldText(e, k) }))
  }
  const skip = e.customData?.get(SKIP_AUTO_SUBMIT)?.value
  if (skip) out.skipAutoSubmit = skip
  return out
}

// ---------------------------------------------------------------- saving logins

/** The group new browser logins go to, created on first use as KeePassXC does. */
function browserGroup(db: Kdbx): Group {
  const bin = recycleBin(db)
  for (const g of db.getDefaultGroup().allGroups()) {
    if (g.name === BROWSER_GROUP_NAME && !isInside(g, bin)) return g
  }
  const g = db.createGroup(db.getDefaultGroup(), BROWSER_GROUP_NAME)
  g.icon = BROWSER_ICON
  return g
}

export function findGroupByHex(db: Kdbx, hex: string): Group | undefined {
  const uuid = uuidFromHex(hex)
  const g = uuid ? db.getGroup(uuid) : undefined
  return g && !isInside(g, recycleBin(db)) ? g : undefined
}

export function findEntryByHex(db: Kdbx, hex: string): Entry | undefined {
  const uuid = uuidFromHex(hex)
  return uuid ? findEntry(db, uuid.id) : undefined
}

export function addLogin(db: Kdbx, p: { url: string; login: string; password: string; groupUuid?: string }): Entry {
  const site = parseUrl(p.url)?.url
  const group = (p.groupUuid && findGroupByHex(db, p.groupUuid)) || browserGroup(db)
  const e = addEntry(db, group)
  e.icon = BROWSER_ICON
  e.fields.set(StdField.Title, site ? site.host : p.url)
  e.fields.set(StdField.UserName, p.login)
  e.fields.set(StdField.Password, kdbxweb.ProtectedValue.fromString(p.password))
  e.fields.set(StdField.URL, p.url)
  return e
}

/** Updates username and password, keeping the old version in the history. Returns false when nothing changed. */
export function updateLogin(e: Entry, login: string, password: string): boolean {
  if (fieldText(e, StdField.UserName) === login && fieldText(e, StdField.Password) === password) return false
  e.pushHistory()
  e.fields.set(StdField.UserName, login)
  e.fields.set(StdField.Password, kdbxweb.ProtectedValue.fromString(password))
  e.times.update()
  return true
}

// ---------------------------------------------------------------- groups

export interface GroupJson {
  name: string
  uuid: string
  children: GroupJson[]
}

export function groupTree(db: Kdbx): GroupJson[] {
  const bin = recycleBin(db)
  const walk = (g: Group): GroupJson => ({
    name: g.name ?? '',
    uuid: uuidHex(g.uuid),
    children: g.groups.filter((c) => c !== bin).map(walk)
  })
  return [walk(db.getDefaultGroup())]
}

/** Finds a group by a path like "Internet/Shops" below the root group. */
export function findGroupByPath(db: Kdbx, path: string): Group | undefined {
  let g: Group | undefined = db.getDefaultGroup()
  for (const name of path.split('/').filter(Boolean)) {
    g = g?.groups.find((c) => c.name === name)
    if (!g) return undefined
  }
  return g
}

/** Creates the missing groups of a path like "Internet/Shops". Returns the last one. */
export function createGroupPath(db: Kdbx, path: string): Group {
  let g = db.getDefaultGroup()
  for (const name of path.split('/').filter(Boolean)) {
    g = g.groups.find((c) => c.name === name) ?? db.createGroup(g, name)
  }
  return g
}
