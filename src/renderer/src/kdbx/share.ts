/**
 * Secure sharing (CR-072): the share database, and the record of the shares made from a database.
 *
 * A share is a new KDBX 4 database holding a copy of the chosen entries, or of a group with its subgroups. It keeps
 * what the recipient needs to use them (fields, custom fields, tags, icons, one-time password settings, attachments
 * when asked) and never what belongs to the sender's own use: history, auto-type, browser decisions, passkeys.
 */
import * as kdbxweb from 'kdbxweb'
import type { ShareRefView } from '../../../shared/engine'
import { neverExpires, type ShareExclude, type ShareListed, type ShareRecord, type ShareStatus } from '../../../shared/share'
import { createDatabase, exportGroup, importItem, isInside, itemsOf, fieldText, isProtected, recycleBin, type Entry, type Group, type Kdbx, type KdfStrength } from './database'
import { entriesIn, FieldRefs, hasReference, type Resolved } from './fieldRefs'
import { MONOSPACE } from './notes'
import { isPasskeyField } from './passkey'
import { applyShareExclude, effectiveExclude, inheritedExclude, isFieldExcluded, shareExcludeOf, type InheritedExclude } from './shareExclude'

/** The link key can't be guessed: the KDF only has to be there. A share password gets the usual strength. */
export const LIGHT_KDF: KdfStrength = { memoryMiB: 1, iterations: 1, parallelism: 1 }

/** Marks a database as a share, with the format's version. */
export const SHARE_MARK = 'KeeStore.Share'

/** The shares made from a database: a JSON array of ShareRecord. */
export const SHARES_KEY = 'KeeStore.Shares'

export interface ShareOptions {
  /** The share's name, shown as its root group and tab. */
  title: string
  attachments: boolean
  /** CR-077: one entry shared: what it keeps out, instead of its own exclusions. A group: its own rules (fields). */
  exclude?: ShareExclude
}

/** Keeps only the custom data a recipient sees (monospace notes); browser settings and the like stay home. */
function ownData(data: Map<string, kdbxweb.KdbxCustomDataItem> | undefined): Map<string, kdbxweb.KdbxCustomDataItem> | undefined {
  const mono = data?.get(MONOSPACE)
  return mono ? new Map([[MONOSPACE, mono]]) : undefined
}

/** CR-080: what each copy's source entry inherits from the groups above it (a copy has a new UUID, and no source groups). */
type Inherited = Map<Entry, InheritedExclude[]>

function stripEntry(e: Entry, attachments: boolean, inherited: Inherited, exclude?: ShareExclude): void {
  // CR-077: what the entry keeps out of shares (read before its custom data goes); CR-080: plus what its groups in
  // the database keep out, which the Share dialog can't take back.
  applyShareExclude(e, effectiveExclude(exclude ?? shareExcludeOf(e), inherited.get(e) ?? []))
  e.history = []
  e.autoType.items = []
  e.autoType.defaultSequence = undefined
  e.autoType.enabled = true
  for (const key of [...e.fields.keys()]) if (isPasskeyField(key)) e.fields.delete(key)
  e.customData = ownData(e.customData)
  if (!attachments) e.binaries.clear()
}

function stripGroup(g: Group, attachments: boolean, inherited: Inherited, exclude?: ShareExclude): void {
  g.customData = ownData(g.customData)
  g.enableAutoType = null
  g.defaultAutoTypeSeq = undefined
  for (const e of g.entries) stripEntry(e, attachments, inherited, exclude)
  for (const c of g.groups) stripGroup(c, attachments, inherited, exclude)
}

/** What is shared, and what each source entry keeps out of it, as the Share dialog leaves the exclusions. */
function shareScope(src: Kdbx, items: (Entry | Group)[], exclude?: ShareExclude): { kept: (Entry | Group)[]; group: Group | null; replaced?: { group: Group; fields: readonly string[] }; excludeOf: (e: Entry) => ShareExclude } {
  const bin = recycleBin(src)
  const kept = items.filter((i) => !isInside(i, bin))
  const group = kept.length === 1 && 'groups' in kept[0] ? (kept[0] as Group) : null
  const replaced = group && exclude ? { group, fields: exclude.fields } : undefined
  const alone = !group && kept.length === 1 ? kept[0] : null
  return { kept, group, replaced, excludeOf: (e) => effectiveExclude(e === alone && exclude ? exclude : shareExcludeOf(e), inheritedExclude(e, replaced)) }
}

/** Whether a value goes through a field that its entry keeps out of shares: a reference doesn't bring it back (CR-068). */
const bringsExcluded = (r: Resolved, excludeOf: (e: Entry) => ShareExclude): Entry | undefined => r.used.find((u) => excludeOf(u.entry).fields.includes(u.field))?.entry

/**
 * CR-068: the fields of what is to be shared that take their value from an entry outside it, that are left empty because
 * their source is kept out of shares, or that can't be resolved. For the Share dialog: names, never a value.
 */
export function shareRefs(src: Kdbx, items: (Entry | Group)[], exclude?: ShareExclude): ShareRefView[] {
  const { kept, excludeOf } = shareScope(src, items, exclude)
  const refs = new FieldRefs(src)
  const bin = recycleBin(src)
  const inside = entriesIn(kept)
  const out: ShareRefView[] = []
  for (const e of inside) {
    if (isInside(e, bin)) continue
    const left = excludeOf(e).fields
    for (const field of e.fields.keys()) {
      if (!hasReference(fieldText(e, field)) || isPasskeyField(field) || isFieldExcluded(field, left)) continue
      const r = refs.read(e, field)
      const title = refs.shown(e, 'Title')
      const closed = bringsExcluded(r, excludeOf)
      const outside = r.used.find((u) => !inside.has(u.entry))?.entry
      if (closed) out.push({ title, field, state: 'excluded', source: refs.shown(closed, 'Title') })
      else if (r.unresolved) out.push({ title, field, state: 'unresolved', source: '' })
      else if (outside) out.push({ title, field, state: 'sent', source: refs.shown(outside, 'Title') })
    }
  }
  return out
}

/**
 * The share database: `items` are entries, or one group (with its subgroups, which becomes the root). Encrypted with
 * the link key as a key file, and the share password if any. Items in the source's recycle bin are left out.
 */
export function buildShare(src: Kdbx, items: (Entry | Group)[], options: ShareOptions, linkKey: ArrayBuffer, password: string): { db: Kdbx; entries: number } {
  const kdf = password ? undefined : LIGHT_KDF
  const bin = recycleBin(src)
  const { kept, group, replaced, excludeOf } = shareScope(src, items, options.exclude)
  const refs = new FieldRefs(src)
  let db: Kdbx
  // CR-080: each copy with what its source entry inherits, read in the source database. A group share changed in the
  // Share dialog: the group's own rules as chosen there (the groups above's still apply).
  const inherited: Inherited = new Map()
  const copied = (from: Entry, copy: Entry): void => {
    inherited.set(copy, inheritedExclude(from, replaced))
    // CR-068: the recipient hasn't the entries that fields refer to, and a copy has another UUID: values are sent.
    for (const field of from.fields.keys()) {
      if (!hasReference(fieldText(from, field))) continue
      const r = refs.read(from, field)
      const text = bringsExcluded(r, excludeOf) ? '' : r.text
      copy.fields.set(field, isProtected(from, field) || r.secret ? kdbxweb.ProtectedValue.fromString(text) : text)
    }
  }
  if (group) {
    // The recycle bin, inside the shared group, isn't part of what is shared.
    db = exportGroup(src, group, password, linkKey, kdf, bin, copied)
  } else {
    db = createDatabase(options.title, password, linkKey, kdf)
    for (const e of kept) if (!('groups' in e)) copied(e, importItem(db, src, e, db.getDefaultGroup()))
  }
  const root = db.getDefaultGroup()
  // No recycle bin: a share is read only.
  const ownBin = recycleBin(db)
  if (ownBin) root.groups.splice(root.groups.indexOf(ownBin), 1)
  db.meta.recycleBinEnabled = false
  db.meta.recycleBinUuid = undefined
  root.name = options.title
  db.meta.name = options.title
  // Exclusions chosen in the Share dialog for one entry replace its own; each entry of a group keeps its own.
  stripGroup(root, options.attachments, inherited, !group && kept.length === 1 ? options.exclude : undefined)
  db.cleanup({ customIcons: true, binaries: true })
  db.meta.customData.set(SHARE_MARK, { value: JSON.stringify({ v: 1 }), lastModified: new Date() })
  let entries = 0
  const count = (g: Group): void => {
    entries += g.entries.length
    g.groups.forEach(count)
  }
  count(root)
  return { db, entries }
}

/** Whether a database is a share (opened from a link). */
export const isShare = (db: Kdbx): boolean => db.meta.customData.has(SHARE_MARK)

const isText = (v: unknown, max = 1024): v is string => typeof v === 'string' && v.length <= max

function validRecord(v: unknown): v is ShareRecord {
  if (!v || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  return (
    isText(r.id, 64) &&
    isText(r.service, 256) &&
    isText(r.token, 256) &&
    isText(r.created, 64) &&
    isText(r.expires, 64) &&
    typeof r.views === 'number' &&
    (r.kind === 'entry' || r.kind === 'group') &&
    Array.isArray(r.items) &&
    r.items.every((i) => isText(i, 64)) &&
    isText(r.title) &&
    (r.link === undefined || isText(r.link, 512)) &&
    (r.keySeparate === undefined || typeof r.keySeparate === 'boolean') &&
    (r.recipients === undefined || (Array.isArray(r.recipients) && r.recipients.length <= 20 && r.recipients.every((x) => !!x && typeof x === 'object' && isText((x as { id?: unknown }).id, 64) && isText((x as { email?: unknown }).email, 254))))
  )
}

/** The shares recorded in a database; anything unreadable is skipped. */
export function readShares(db: Kdbx): ShareRecord[] {
  try {
    const list: unknown = JSON.parse(db.meta.customData.get(SHARES_KEY)?.value ?? '[]')
    return Array.isArray(list) ? list.filter(validRecord) : []
  } catch {
    return []
  }
}

function writeShares(db: Kdbx, list: ShareRecord[]): void {
  if (list.length) db.meta.customData.set(SHARES_KEY, { value: JSON.stringify(list), lastModified: new Date() })
  else db.meta.customData.delete(SHARES_KEY)
}

/**
 * CR-076: what the service said of the shares this session (kept in memory only). A share it says is gone (revoked
 * elsewhere, burned) is treated as an expired one: hidden, and its record dropped when the next share is made.
 */
const statuses = new Map<string, ShareStatus>()

export function setShareStatuses(list: readonly ShareStatus[]): void {
  for (const s of list) statuses.set(s.id, s)
}

/** Expired, or gone on the service: not a live share. */
const expired = (r: ShareRecord, now: Date): boolean =>
  (!neverExpires(r.expires) && !(new Date(r.expires).getTime() > now.getTime())) || statuses.get(r.id)?.gone === true

/** A live share to ask the service about: never its token. `item`: the (first) item shared, to show it. */
export interface ShareToCheck {
  id: string
  service: string
  title: string
  kind: 'entry' | 'group'
  item: string | null
}

/** The live shares to ask the service about (CR-076). */
export const shareIdsToCheck = (db: Kdbx, now = new Date()): ShareToCheck[] =>
  readShares(db)
    .filter((r) => !expired(r, now))
    .map((r) => ({ id: r.id, service: r.service, title: r.title, kind: r.kind, item: r.items[0] ?? null }))

/** Records a share made, and forgets those that have expired. */
export function addShare(db: Kdbx, record: ShareRecord, now = new Date()): void {
  writeShares(db, [...readShares(db).filter((r) => r.id !== record.id && !expired(r, now)), record])
}

/** Forgets a share (revoked). Answers whether it was recorded. */
export function removeShare(db: Kdbx, id: string): boolean {
  const list = readShares(db)
  const kept = list.filter((r) => r.id !== id)
  if (kept.length === list.length) return false
  writeShares(db, kept)
  return true
}

/** The live shares holding an item, newest first, without their owner tokens. */
export function sharesOf(db: Kdbx, kind: 'entry' | 'group', id: string, now = new Date()): ShareListed[] {
  return readShares(db)
    .filter((r) => r.kind === kind && r.items.includes(id) && !expired(r, now))
    .sort((a, b) => b.created.localeCompare(a.created))
    .map(({ token: _token, ...listed }) => {
      const status = statuses.get(listed.id)
      return status ? { ...listed, viewsLeft: status.viewsLeft, ...(status.recipients ? { recipientStatus: status.recipients } : {}) } : listed
    })
}

/** The groups shared by a live link (not their subgroups). */
export const sharedGroupIds = (db: Kdbx, now = new Date()): Set<string> =>
  new Set(readShares(db).flatMap((r) => (r.kind === 'group' && !expired(r, now) ? r.items : [])))

/** The entries in a live share, shared on their own or in a shared group (search: has:share). */
export const sharedEntries = (db: Kdbx, now = new Date()): Set<Entry> => entriesOf(db, (r) => !expired(r, now))

/** The entries whose share has expired or is gone, and that are in no live one (search: has:expired-share, CR-096). */
export function expiredShareEntries(db: Kdbx, now = new Date()): Set<Entry> {
  const live = sharedEntries(db, now)
  return new Set([...entriesOf(db, (r) => expired(r, now))].filter((e) => !live.has(e)))
}

function entriesOf(db: Kdbx, which: (r: ShareRecord) => boolean): Set<Entry> {
  const out = new Set<Entry>()
  for (const r of readShares(db)) {
    if (!which(r)) continue
    for (const item of itemsOf(db, r.kind, r.items)) {
      if (r.kind === 'entry') out.add(item as Entry)
      else for (const e of (item as Group).allEntries()) out.add(e)
    }
  }
  return out
}

/** The newest live link holding an item: a share of its own, else the share of a group it is in (Copy Share Link). */
export function shareLinkOf(db: Kdbx, kind: 'entry' | 'group', item: Entry | Group, now = new Date()): string | null {
  const live = readShares(db)
    .filter((r) => !!r.link && !expired(r, now))
    .sort((a, b) => b.created.localeCompare(a.created))
  const own = live.find((r) => r.kind === kind && r.items.includes(item.uuid.id))
  if (own) return own.link ?? null
  for (let g = item.parentGroup; g; g = g.parentGroup) {
    const id = g.uuid.id
    const r = live.find((x) => x.kind === 'group' && x.items.includes(id))
    if (r) return r.link ?? null
  }
  return null
}

/** A share's record, owner token included (main process only, to revoke it). */
export const shareRecord = (db: Kdbx, id: string): ShareRecord | undefined => readShares(db).find((r) => r.id === id)

/**
 * Merges the share records of two copies of a database, share by share as pinned searches are: one added on either
 * side is kept, one revoked on either side (in the base, missing on a side) stays revoked.
 */
export function mergeShares(base: string | undefined, local: string | undefined, remote: string | undefined): string | undefined {
  const parse = (v: string | undefined): Map<string, ShareRecord> => {
    try {
      const list: unknown = JSON.parse(v ?? '[]')
      return new Map((Array.isArray(list) ? list.filter(validRecord) : []).map((r) => [r.id, r]))
    } catch {
      return new Map()
    }
  }
  const [b, l, r] = [parse(base), parse(local), parse(remote)]
  const out: ShareRecord[] = []
  for (const id of new Set([...l.keys(), ...r.keys()])) {
    if (b.has(id) && (!l.has(id) || !r.has(id))) continue
    out.push((l.get(id) ?? r.get(id))!)
  }
  if (!out.length) return undefined
  const merged = JSON.stringify(out)
  if (remote !== undefined && merged === JSON.stringify([...r.values()])) return remote
  if (local !== undefined && merged === JSON.stringify([...l.values()])) return local
  return merged
}
