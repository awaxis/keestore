/**
 * Puts imported entries into a database (CR-063): a new group under the one chosen, their groups below it.
 * Nothing that was there changes; the caller records the new group as one step to undo.
 */
import * as kdbxweb from 'kdbxweb'
import { fieldText, importItem, isInside, recycleBin, StdField, type Entry, type Group, type Kdbx } from '../kdbx/database'
import type { ImportedEntry } from '../kdbx/importEntry'
import type { ImportedGroup } from '../kdbx/importKeePass'

const GROUP_ICON = 48

/** What makes two entries look the same: title, user name, URL and password. */
const sameness = (title: string, username: string, url: string, password: string): string => [title, username, url, password].join('\u0000')

function entrySameness(e: Entry): string {
  return sameness(fieldText(e, StdField.Title), fieldText(e, StdField.UserName), fieldText(e, StdField.URL), fieldText(e, StdField.Password))
}

/** What looks like an entry of the database already (outside its Recycle Bin). */
function knownEntries(db: Kdbx): Set<string> {
  const bin = recycleBin(db)
  const known = new Set<string>()
  for (const e of db.getDefaultGroup().allEntries()) if (!isInside(e, bin)) known.add(entrySameness(e))
  return known
}

/**
 * Makes the group `name` under `parent`, with the entries and their groups, and puts it last among the parent's
 * groups. `groups`: groups to make even when empty, with their icons (KeePass 1.x, CR-065). Answers the group, how
 * many groups were made below it, and how many entries look like one already there.
 */
export async function addImported(db: Kdbx, parent: Group, name: string, entries: ImportedEntry[], made: ImportedGroup[] = []): Promise<{ group: Group; groups: number; duplicates: number }> {
  const known = knownEntries(db)

  const top = kdbxweb.KdbxGroup.create(name, parent)
  top.icon = GROUP_ICON
  const byPath = new Map<string, Group>([['', top]])
  let groups = 0
  const groupFor = (path: string[]): Group => {
    let group = top
    for (let i = 0; i < path.length; i++) {
      const key = path.slice(0, i + 1).join('\u0000')
      let next = byPath.get(key)
      if (!next) {
        next = kdbxweb.KdbxGroup.create(path[i], group)
        next.icon = GROUP_ICON
        group.groups.push(next)
        byPath.set(key, next)
        groups++
      }
      group = next
    }
    return group
  }
  for (const g of made) if (g.path.length) groupFor(g.path).icon = g.icon

  let duplicates = 0
  for (const e of entries) {
    const group = groupFor(e.path)
    const entry = kdbxweb.KdbxEntry.create(db.meta, group)
    entry.icon = e.icon ?? 0
    entry.fields.set(StdField.Title, e.title)
    entry.fields.set(StdField.UserName, e.username)
    entry.fields.set(StdField.Password, kdbxweb.ProtectedValue.fromString(e.password))
    entry.fields.set(StdField.URL, e.url)
    entry.fields.set(StdField.Notes, e.notes)
    for (const f of e.fields) entry.fields.set(f.key, f.protected ? kdbxweb.ProtectedValue.fromString(f.value) : f.value)
    entry.tags = e.tags
    for (const a of e.attachments) entry.binaries.set(a.name, await db.createBinary(a.data))
    const now = new Date()
    entry.times.creationTime = e.created ?? now
    entry.times.lastModTime = e.modified ?? e.created ?? now
    if (e.accessed) entry.times.lastAccessTime = e.accessed
    if (e.expires) {
      entry.times.expires = true
      entry.times.expiryTime = e.expires
    }
    group.entries.push(entry)
    if (known.has(sameness(e.title, e.username, e.url, e.password))) duplicates++
  }

  parent.groups.push(top)
  return { group: top, groups, duplicates }
}

/**
 * Copies another KeePass database (CR-065) into the group `name` made under `parent`: its groups and entries, with
 * their history, attachments, icons and settings, under new identities. Its Recycle Bin stays behind.
 */
export function addKdbx(db: Kdbx, parent: Group, name: string, src: Kdbx): { group: Group; groups: number; duplicates: number } {
  const known = knownEntries(db)
  const top = kdbxweb.KdbxGroup.create(name, parent)
  top.icon = GROUP_ICON
  const root = src.getDefaultGroup()
  const bin = recycleBin(src)
  for (const g of root.groups) if (g !== bin) importItem(db, src, g, top)
  for (const e of root.entries) importItem(db, src, e, top)
  let groups = 0
  let duplicates = 0
  for (const g of top.allGroups()) if (g !== top) groups++
  for (const e of top.allEntries()) if (known.has(entrySameness(e))) duplicates++
  parent.groups.push(top)
  return { group: top, groups, duplicates }
}

/** What another KeePass database holds, outside its Recycle Bin; and how much is in the bin. */
export function kdbxCounts(src: Kdbx): { entries: number; groups: number; deleted: number } {
  const bin = recycleBin(src)
  const root = src.getDefaultGroup()
  let entries = 0
  let groups = 0
  let deleted = 0
  for (const e of root.allEntries()) {
    if (isInside(e, bin)) deleted++
    else entries++
  }
  for (const g of root.allGroups()) if (g !== root && g !== bin && !isInside(g, bin)) groups++
  return { entries, groups, deleted }
}
