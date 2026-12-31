/**
 * Database side of the KeePassXC-Browser protocol: connections ("associations"),
 * login lookup by URL, per-site access decisions and saving logins.
 *
 * Connections and logins are stored where KeePassXC stores them, so a database works with
 * both apps: connection keys in the database custom data (KPXC_BROWSER_<name>), and new
 * logins in the "KeePassXC-Browser Passwords" group. Access decisions: see browserAccess.ts.
 */
import * as kdbxweb from 'kdbxweb'
import { templatesGroup, addEntry, fieldText, findEntry, isExpired, isInside, recycleBin, StdField, type Entry, type Group, type Kdbx } from './database'
import { FieldRefs, urlWithoutReferences } from './fieldRefs'
import { decisionFor, HIDE_ENTRY, NOT_HTTP_AUTH, ONLY_HTTP_AUTH, SKIP_AUTO_SUBMIT, type Decisions } from './browserAccess'
import { pushHistory } from './itemData'
import { totpCode } from './totp'
import { isUrlField, parseUrl } from './urls'

const KEY_PREFIX = 'KPXC_BROWSER_'
const CREATED_PREFIX = '_CREATED_'
export { HIDE_ENTRY }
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

/** The URL field plus KeePassXC's additional URLs (KP2A_URL, KP2A_URL_1, …). */
export function entryUrls(e: Entry, refs?: FieldRefs): string[] {
  const read = (key: string): string => refs?.shown(e, key) ?? fieldText(e, key)
  const urls = [read(StdField.URL)]
  for (const key of e.fields.keys()) if (isUrlField(key)) urls.push(read(key))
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

/** A site as the extension's requests name it. */
export const hostOf = (url: string): string => parseUrl(url)?.url.hostname ?? ''

// ---------------------------------------------------------------- finding logins

export interface LoginMatches {
  /** Entries the user already allowed for this site. */
  allowed: Entry[]
  /** Matching entries the user hasn't decided about yet. */
  toConfirm: Entry[]
  siteHost: string
  formHost: string
}

/** `decisions` are the ones remembered on this computer. `expired`: expired entries too (CR-060). */
/** `httpAuth`: asked for the browser's sign-in dialog; entries say whether they are for it (CR-070), as in KeePassXC. */
export async function findLogins(db: Kdbx, siteUrl: string, formUrl: string, decisions: Decisions = {}, expired = false, httpAuth = false): Promise<LoginMatches> {
  const bin = recycleBin(db)
  const templates = templatesGroup(db)
  const siteHost = hostOf(siteUrl)
  const formHost = hostOf(formUrl)
  const refs = new FieldRefs(db)
  const scored: { e: Entry; score: number }[] = []
  for (const e of db.getDefaultGroup().allEntries()) {
    if (isInside(e, bin) || isInside(e, templates) || e.customData?.get(HIDE_ENTRY)?.value === 'true') continue
    if (e.customData?.get(httpAuth ? NOT_HTTP_AUTH : ONLY_HTTP_AUTH)?.value === 'true') continue
    const score = Math.max(0, ...entryUrls(e, refs).map((u) => urlMatchScore(u, siteUrl)))
    if (score > 0) scored.push({ e, score })
  }
  scored.sort((a, b) => b.score - a.score || refs.shown(a.e, StdField.Title).localeCompare(refs.shown(b.e, StdField.Title)))

  const allowed: Entry[] = []
  const toConfirm: Entry[] = []
  for (const { e } of scored) {
    // As in KeePassXC, expired credentials aren't sent to the browser, unless the user wants them.
    if (!expired && isExpired(e)) continue
    const answers = await Promise.all([siteHost, formHost].filter(Boolean).map((h) => decisionFor(db, e, h, decisions)))
    if (answers.includes(false)) continue
    if (answers.length && answers.every((a) => a === true)) {
      allowed.push(e)
      continue
    }
    toConfirm.push(e)
  }
  return { allowed, toConfirm, siteHost, formHost }
}

/** An entry as the extension expects it in a get-logins reply. */
export async function loginJson(e: Entry, refs: FieldRefs): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {
    login: refs.text(e, StdField.UserName),
    password: refs.text(e, StdField.Password),
    name: refs.shown(e, StdField.Title),
    uuid: uuidHex(e.uuid),
    group: e.parentGroup?.name ?? '',
    stringFields: [...e.fields.keys()].filter((k) => k.startsWith('KPH: ')).map((k) => ({ [k]: refs.text(e, k) }))
  }
  const skip = e.customData?.get(SKIP_AUTO_SUBMIT)?.value
  if (skip) out.skipAutoSubmit = skip
  // Without it the extension doesn't offer a code. It asks for a fresh one (get-totp) when filling.
  const totp = refs.totp(e)
  if (totp) out.totp = await totpCode(totp)
  return out
}

// ---------------------------------------------------------------- one-time codes

/**
 * The entries each connection received in a get-logins reply. get-totp names an entry but no
 * site, so the access already given to its login is what allows its code. It ends with the
 * unlocked database: unlocking makes a new Kdbx.
 */
const released = new WeakMap<Kdbx, Map<string, Set<string>>>()

type Key = { id: string; key: string }
const keyName = (k: Key): string => JSON.stringify([k.id, k.key])

export function releaseEntry(db: Kdbx, keys: Key[], e: Entry): void {
  const byKey = released.get(db) ?? new Map<string, Set<string>>()
  released.set(db, byKey)
  for (const k of keys) {
    if (!isConnected(db, [k])) continue
    const ids = byKey.get(keyName(k)) ?? new Set<string>()
    byKey.set(keyName(k), ids.add(e.uuid.id))
  }
}

/** The current code of an entry this connection received. Null when it may not have it or there is none. */
export async function codeFor(db: Kdbx, keys: Key[], hex: string, expired = false): Promise<string | null> {
  const e = findEntryByHex(db, hex)
  if (!e || !keys.some((k) => isConnected(db, [k]) && released.get(db)?.get(keyName(k))?.has(e.uuid.id))) return null
  // What findLogins leaves out may have changed since.
  if (isInside(e, recycleBin(db)) || isInside(e, templatesGroup(db)) || e.customData?.get(HIDE_ENTRY)?.value === 'true' || (!expired && isExpired(e))) return null
  const totp = new FieldRefs(db).totp(e)
  return totp && totpCode(totp)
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
  // Sent by the extension: a page must not be able to write a reference to another entry (CR-068).
  const url = urlWithoutReferences(p.url)
  e.fields.set(StdField.Title, site ? site.host : url)
  e.fields.set(StdField.UserName, p.login)
  e.fields.set(StdField.Password, kdbxweb.ProtectedValue.fromString(p.password))
  e.fields.set(StdField.URL, url)
  return e
}

/**
 * Updates username and password, keeping the old version in the history. Returns false when nothing changed. A field
 * that refers to another entry keeps its reference while its value is the same (CR-068).
 */
export function updateLogin(e: Entry, login: string, password: string, refs: FieldRefs): boolean {
  const newLogin = refs.text(e, StdField.UserName) !== login
  const newPassword = refs.text(e, StdField.Password) !== password
  if (!newLogin && !newPassword) return false
  pushHistory(e)
  if (newLogin) e.fields.set(StdField.UserName, login)
  if (newPassword) e.fields.set(StdField.Password, kdbxweb.ProtectedValue.fromString(password))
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
