/**
 * Puts imported entries into a database (CR-063): a new group under the one chosen, their groups below it.
 * Nothing that was there changes; the caller records the new group as one step to undo.
 */
import * as kdbxweb from 'kdbxweb'
import { fieldText, isInside, recycleBin, StdField, type Entry, type Group, type Kdbx } from '../kdbx/database'
import type { ImportedEntry } from '../kdbx/importEntry'

const GROUP_ICON = 48

/** What makes two entries look the same: title, user name, URL and password. */
const sameness = (title: string, username: string, url: string, password: string): string => [title, username, url, password].join('\u0000')

function entrySameness(e: Entry): string {
  return sameness(fieldText(e, StdField.Title), fieldText(e, StdField.UserName), fieldText(e, StdField.URL), fieldText(e, StdField.Password))
}

/**
 * Makes the group `name` under `parent`, with the entries and their groups, and puts it last among the parent's
 * groups. Answers the group, how many groups were made below it, and how many entries look like one already there.
 */
export async function addImported(db: Kdbx, parent: Group, name: string, entries: ImportedEntry[]): Promise<{ group: Group; groups: number; duplicates: number }> {
  const bin = recycleBin(db)
  const known = new Set<string>()
  for (const e of db.getDefaultGroup().allEntries()) if (!isInside(e, bin)) known.add(entrySameness(e))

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
