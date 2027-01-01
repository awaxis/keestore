/** What the Overview page shows of a database (CR-096). */
import { ATTENTION, OVERVIEW_ENTRIES, type OverviewView } from '../../../shared/engine'
import { isInside, recycleBin, templatesGroup, type Entry, type Kdbx } from '../kdbx/database'
import { FieldRefs } from '../kdbx/fieldRefs'
import { conditionCounts } from '../kdbx/search'
import { sharedEntries } from '../kdbx/share'
import { entryRow } from './views'

/** `used`: IDs, last used first, of any database. Deleted entries, the recycle bin and the templates are left out. */
export function overviewOf(db: Kdbx, used: readonly string[]): OverviewView {
  const bin = recycleBin(db)
  const templates = templatesGroup(db)
  const entries = new Map<string, Entry>()
  for (const e of db.getDefaultGroup().allEntries()) if (!isInside(e, bin) && !isInside(e, templates)) entries.set(e.uuid.id, e)
  const recent: Entry[] = []
  for (const id of new Set(used)) {
    const e = entries.get(id)
    if (e) recent.push(e)
    if (recent.length === OVERVIEW_ENTRIES) break
  }
  for (const e of recent) entries.delete(e.uuid.id)
  const time = (e: Entry): number => e.times.lastModTime?.getTime() ?? 0
  const changed = [...entries.values()].sort((a, b) => time(b) - time(a)).slice(0, OVERVIEW_ENTRIES - recent.length)
  const shared = sharedEntries(db)
  const refs = new FieldRefs(db)
  const rows = (list: Entry[]): OverviewView['used'] => list.map((e) => entryRow(db, e, shared, refs))
  return { name: db.meta.name?.trim() ?? '', description: db.meta.desc?.trim() ?? '', used: rows(recent), changed: rows(changed), attention: conditionCounts(db, ATTENTION) }
}
