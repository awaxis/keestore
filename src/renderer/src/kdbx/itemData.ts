/**
 * kdbxweb's copyFrom, which its merge and history use, leaves out the custom data of entries
 * and groups, the tags of groups and the quality check setting of entries. These put them back.
 */
import * as kdbxweb from 'kdbxweb'

type Entry = kdbxweb.KdbxEntry
type Item = Entry | kdbxweb.KdbxGroup

/** The same properties in a new object: items never share a map. */
function carry(from: Item, to: Item): void {
  to.customData = from.customData ? new Map(from.customData) : undefined
  if (from instanceof kdbxweb.KdbxEntry && to instanceof kdbxweb.KdbxEntry) to.qualityCheck = from.qualityCheck
  if (from instanceof kdbxweb.KdbxGroup && to instanceof kdbxweb.KdbxGroup) to.tags = [...from.tags]
}

/** Adds the current version to the entry's history, with its custom data. */
export function pushHistory(entry: Entry): void {
  entry.pushHistory()
  carry(entry, entry.history[entry.history.length - 1])
}

/** For an entry copied from another database: its history is a copy too, in the same order. */
export function carryHistory(from: Entry, to: Entry): void {
  to.history.forEach((v, i) => from.history[i] && carry(from.history[i], v))
}

interface Before {
  time: number
  versions: Map<number, Item>
}

const versionsOf = (item: Item): Item[] => (item instanceof kdbxweb.KdbxEntry ? [...item.history, item] : [item])

/** A copy of what merging loses. Take it before merging. */
export function itemsBefore(db: kdbxweb.Kdbx): Map<string, Before> {
  const out = new Map<string, Before>()
  for (const item of db.getDefaultGroup().allGroupsAndEntries()) {
    const versions = new Map<number, Item>()
    for (const v of versionsOf(item)) {
      const copy = v instanceof kdbxweb.KdbxEntry ? new kdbxweb.KdbxEntry() : new kdbxweb.KdbxGroup()
      carry(v, copy)
      versions.set(v.lastModTime, copy)
    }
    out.set(item.uuid.id, { time: item.lastModTime, versions })
  }
  return out
}

/** After merging: each item, and each version, takes these from the side it came from. */
export function settleItems(db: kdbxweb.Kdbx, local: Map<string, Before>, disk: Map<string, Before>): void {
  for (const item of db.getDefaultGroup().allGroupsAndEntries()) {
    const l = local.get(item.uuid.id)
    const d = disk.get(item.uuid.id)
    // As in kdbxweb: the file's item only replaces ours if it is newer.
    const won = d && (!l || d.time > l.time) ? d : l
    const current = won?.versions.get(won.time)
    if (current) carry(current, item)
    if (!(item instanceof kdbxweb.KdbxEntry)) continue
    for (const v of item.history) {
      const from = l?.versions.get(v.lastModTime) ?? d?.versions.get(v.lastModTime)
      if (from) carry(from, v)
    }
  }
}
