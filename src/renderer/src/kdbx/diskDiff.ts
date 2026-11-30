/**
 * After merging the file on disk into the open database: does the result hold anything
 * the file lacks? It does after unsaved edits, but also when the file went back to an older
 * version (another app dropping its autosaved changes, a restored backup, a cloud drive
 * conflict). Such changes exist only in memory, so the database must count as edited.
 */
import * as kdbxweb from 'kdbxweb'
import type { collectAccess } from './browserAccess'

type Kdbx = kdbxweb.Kdbx
type Access = ReturnType<typeof collectAccess>

/** Files store times to the second; times set by the app have milliseconds until reopened. */
const second = (t: Date | number | undefined): number => Math.floor(Number(t ?? 0) / 1000)

function accessKey(access: Access): string {
  const sides = [...access].map(([id, { access: a }]) => JSON.stringify([id, [...a.Allow].sort(), [...a.Deny].sort()]))
  return sides.sort().join('\n')
}

function metaDiffers(a: kdbxweb.KdbxMeta, b: kdbxweb.KdbxMeta): boolean {
  const newer = (['nameChanged', 'descChanged', 'defaultUserChanged', 'recycleBinChanged', 'entryTemplatesGroupChanged', 'keyChanged', 'settingsChanged'] as const).some(
    (k) => second(a[k]) > second(b[k])
  )
  const other = (['historyMaxItems', 'historyMaxSize', 'keyChangeRec', 'keyChangeForce', 'mntncHistoryDays', 'color'] as const).some((k) => a[k] !== b[k])
  const data = a.customData.size !== b.customData.size || [...a.customData].some(([k, v]) => b.customData.get(k)?.value !== v.value)
  // Icons only in the file are unused ones, which merging removes.
  return newer || other || data || [...a.customIcons.keys()].some((k) => !b.customIcons.has(k))
}

/** `db` is the result of merging `disk`. Group and entry custom data other than browser decisions is not compared: it follows the item's newer version. */
export function hasMoreThanDisk(db: Kdbx, disk: Kdbx, access: Access, diskAccess: Access): boolean {
  const there = new Map<string, kdbxweb.KdbxGroup | kdbxweb.KdbxEntry>()
  const items = (d: Kdbx): (kdbxweb.KdbxGroup | kdbxweb.KdbxEntry)[] => [...d.getDefaultGroup().allGroupsAndEntries()]
  for (const item of items(disk)) there.set(item.uuid.id, item)
  const here = items(db)
  // Same number and each one found there: so nothing was deleted here only, either.
  if (here.length !== there.size) return true
  for (const item of here) {
    const other = there.get(item.uuid.id)
    if (!other || item.parentGroup?.uuid.id !== other.parentGroup?.uuid.id) return true
    if (second(item.times.lastModTime) > second(other.times.lastModTime)) return true
    if (item instanceof kdbxweb.KdbxEntry && other instanceof kdbxweb.KdbxEntry) {
      const versions = new Set([other, ...other.history].map((v) => second(v.times.lastModTime)))
      if (item.history.some((v) => !versions.has(second(v.times.lastModTime)))) return true
    }
  }
  return metaDiffers(db.meta, disk.meta) || accessKey(access) !== accessKey(diskAccess)
}

/**
 * kdbxweb's merge takes the file's version of an entry for one deleted elsewhere when it is
 * already in the history of a newer entry here, and drops it. This puts it back.
 */
export function keepDiskVersions(db: Kdbx, disk: Kdbx): void {
  if (db.meta.historyMaxItems === 0) return
  const there = new Map([...disk.getDefaultGroup().allEntries()].map((e) => [e.uuid.id, e]))
  for (const entry of db.getDefaultGroup().allEntries()) {
    const other = there.get(entry.uuid.id)
    if (!other) continue
    const time = second(other.times.lastModTime)
    if (second(entry.times.lastModTime) <= time || entry.history.some((v) => second(v.times.lastModTime) === time)) continue
    const version = new kdbxweb.KdbxEntry()
    version.copyFrom(other)
    entry.history.push(version)
    entry.history.sort((x, y) => x.lastModTime - y.lastModTime)
  }
}
