/**
 * Which logins a site may get without asking. KeeStore remembers decisions on this
 * computer, so accepting a request never changes the database. Decisions already in the
 * database (made by KeePassXC, or by earlier versions of KeeStore) still count.
 */
import type * as kdbxweb from 'kdbxweb'
import type { BrowserOptions, BrowserSite } from '../../../shared/engine'

type Entry = kdbxweb.KdbxEntry
type Kdbx = kdbxweb.Kdbx

/** Decisions kept on this computer: decisionId → allowed. */
export type Decisions = Record<string, boolean>

export const ENTRY_SETTINGS = 'KeePassXC-Browser Settings'

// ---------------------------------------------------------------- on this computer

/**
 * Names a decision in the settings file. The hash covers the database's and the entry's
 * UUIDs, which are random and only found inside the encrypted database, so the settings
 * file doesn't reveal which sites you have logins for.
 */
export async function decisionId(db: Kdbx, e: Entry, host: string): Promise<string> {
  const data = new TextEncoder().encode(`${db.getDefaultGroup().uuid.id}|${e.uuid.id}|${host}`)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** The decision for an entry on a host. This computer's decision wins over the database's. */
export async function decisionFor(db: Kdbx, e: Entry, host: string, decisions: Decisions): Promise<boolean | undefined> {
  const id = await decisionId(db, e, host)
  if (Object.hasOwn(decisions, id)) return decisions[id]
  const access = parseAccess(e.customData?.get(ENTRY_SETTINGS)?.value)
  if (access?.Allow.includes(host)) return true
  if (access?.Deny.includes(host)) return false
  return undefined
}

// ---------------------------------------------------------------- in the database

interface Access {
  Allow: string[]
  Deny: string[]
}

function parseAccess(raw: string | undefined): Access | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw)
    if (!o || typeof o !== 'object') return null
    return {
      ...o,
      Allow: Array.isArray(o.Allow) ? o.Allow.map(String) : [],
      Deny: Array.isArray(o.Deny) ? o.Deny.map(String) : []
    }
  } catch {
    return null
  }
}

interface Side {
  access: Access
  itemTime: number | undefined
  entryTime: number
}

/** The decisions stored in a database, by entry. Take it before merging: merging replaces them. */
export function collectAccess(db: Kdbx): Map<string, Side> {
  const out = new Map<string, Side>()
  for (const e of db.getDefaultGroup().allEntries()) {
    const item = e.customData?.get(ENTRY_SETTINGS)
    const access = parseAccess(item?.value)
    if (access) out.set(e.uuid.id, { access, itemTime: item?.lastModified?.getTime(), entryTime: e.times.lastModTime?.getTime() ?? 0 })
  }
  return out
}

/**
 * Combines the decisions of both sides after a merge, which on its own keeps only one
 * side's. If they disagree about a host the most recent wins; if that can't be told, deny.
 */
export function combineAccess(db: Kdbx, local: Map<string, Side>, remote: Map<string, Side>): void {
  for (const e of db.getDefaultGroup().allEntries()) {
    const a = local.get(e.uuid.id)
    const b = remote.get(e.uuid.id)
    if (!a && !b) continue
    let access: Access
    if (a && b) {
      const order = a.itemTime !== undefined && b.itemTime !== undefined ? a.itemTime - b.itemTime : a.entryTime - b.entryTime
      const [older, newer] = order < 0 ? [a.access, b.access] : [b.access, a.access]
      const decided = new Map<string, boolean>()
      const read = (side: Access): void => {
        side.Deny.forEach((h) => decided.set(h, false))
        side.Allow.forEach((h) => decided.set(h, true))
      }
      read(older)
      read(newer)
      if (order === 0) [...older.Deny, ...newer.Deny].forEach((h) => decided.set(h, false))
      const hosts = (allowed: boolean): string[] => [...decided].filter(([, v]) => v === allowed).map(([h]) => h)
      access = { ...older, ...newer, Allow: hosts(true), Deny: hosts(false) }
    } else {
      access = (a ?? b)!.access
    }
    const current = parseAccess(e.customData?.get(ENTRY_SETTINGS)?.value)
    const same = (x: string[], y: string[]): boolean => x.length === y.length && x.every((h) => y.includes(h))
    if (current && same(current.Allow, access.Allow) && same(current.Deny, access.Deny)) continue
    const times = [a?.itemTime, b?.itemTime].filter((t) => t !== undefined)
    // A new map: a merged entry can share its map with the database it came from.
    e.customData = new Map(e.customData ?? [])
    e.customData.set(ENTRY_SETTINGS, { value: JSON.stringify(access), lastModified: times.length ? new Date(Math.max(...times)) : undefined })
  }
}

// ---------------------------------------------------------------- an entry's browser settings (CR-070)

/** KeePassXC's names for an entry's Browser Integration options, in its custom data ("Plugin Data"). */
export const HIDE_ENTRY = 'BrowserHideEntry'
export const SKIP_AUTO_SUBMIT = 'BrowserSkipAutoSubmit'
export const ONLY_HTTP_AUTH = 'BrowserOnlyHttpAuth'
export const NOT_HTTP_AUTH = 'BrowserNotHttpAuth'


const isOn = (e: Entry, key: string): boolean => e.customData?.get(key)?.value === 'true'

export function browserOptions(e: Entry): BrowserOptions {
  const access = parseAccess(e.customData?.get(ENTRY_SETTINGS)?.value)
  return {
    hide: isOn(e, HIDE_ENTRY),
    skipAutoSubmit: isOn(e, SKIP_AUTO_SUBMIT),
    httpAuth: isOn(e, ONLY_HTTP_AUTH) ? 'only' : isOn(e, NOT_HTTP_AUTH) ? 'never' : 'any',
    allow: access?.Allow ?? [],
    deny: access?.Deny ?? []
  }
}

/** Writes the options as KeePassXC does: "true", or no item. The sites' item keeps what else KeePassXC put in it. */
export function setBrowserOptions(e: Entry, o: BrowserOptions): void {
  const before = browserOptions(e)
  const same = (x: string[], y: string[]): boolean => x.length === y.length && x.every((h, i) => h === y[i])
  if (
    before.hide === o.hide &&
    before.skipAutoSubmit === o.skipAutoSubmit &&
    before.httpAuth === o.httpAuth &&
    same(before.allow, o.allow) &&
    same(before.deny, o.deny)
  )
    return
  // A new map: an entry can share its map with its history or a merged database.
  const data = new Map(e.customData ?? [])
  const flag = (key: string, on: boolean): void => {
    if (on) data.set(key, { value: 'true', lastModified: new Date() })
    else data.delete(key)
  }
  flag(HIDE_ENTRY, o.hide)
  flag(SKIP_AUTO_SUBMIT, o.skipAutoSubmit)
  flag(ONLY_HTTP_AUTH, o.httpAuth === 'only')
  flag(NOT_HTTP_AUTH, o.httpAuth === 'never')
  if (!same(before.allow, o.allow) || !same(before.deny, o.deny)) {
    const access = parseAccess(data.get(ENTRY_SETTINGS)?.value)
    const next = { ...(access ?? {}), Allow: o.allow, Deny: o.deny }
    const others = Object.keys(next).filter((k) => k !== 'Allow' && k !== 'Deny')
    if (!o.allow.length && !o.deny.length && !others.length) data.delete(ENTRY_SETTINGS)
    else data.set(ENTRY_SETTINGS, { value: JSON.stringify(next), lastModified: new Date() })
  }
  e.customData = data
}


/**
 * The sites an entry is allowed or denied for. Those of this computer are kept by a hash only: they are found for
 * the sites KeeStore can name, those of the entry's URLs and those the entry lists.
 */
export async function browserSites(db: Kdbx, e: Entry, hosts: string[], decisions: Decisions): Promise<BrowserSite[]> {
  const o = browserOptions(e)
  const out: BrowserSite[] = []
  for (const host of new Set([...hosts, ...o.allow, ...o.deny].filter(Boolean))) {
    const id = await decisionId(db, e, host)
    if (Object.hasOwn(decisions, id)) out.push({ host, allowed: decisions[id], where: 'computer', id })
  }
  for (const host of o.allow) out.push({ host, allowed: true, where: 'entry' })
  for (const host of o.deny) out.push({ host, allowed: false, where: 'entry' })
  return out
}
